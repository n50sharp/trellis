package tailnet

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"trellis.dev/core/internal/errs"
)

// OverlordCacheFile is the filename inside <StateDir>/tailnet holding the
// last known good overlord record.
const OverlordCacheFile = "overlord.json"

// CachedOverlord stores the last good overlord coordinates on disk so a minion
// can reconnect even when peer discovery is temporarily unavailable.
type CachedOverlord struct {
	NodeKey  string `json:"node_key"`
	RealmID  string `json:"realm_id"`
	Epoch    uint64 `json:"epoch"`
	LastAddr string `json:"last_addr"`
	Host     string `json:"host"`
}

// OverlordCache persists CachedOverlord atomically at <StateDir>/tailnet/overlord.json.
type OverlordCache struct {
	mu   sync.Mutex
	dir  string
	path string
}

// NewOverlordCache returns a cache rooted at <stateDir>/tailnet/overlord.json.
func NewOverlordCache(stateDir string) (*OverlordCache, error) {
	dir, err := Config{StateDir: stateDir}.TailnetDir()
	if err != nil {
		return nil, err
	}
	return &OverlordCache{dir: dir, path: filepath.Join(dir, OverlordCacheFile)}, nil
}

// Path returns the full path to overlord.json.
func (c *OverlordCache) Path() string { return c.path }

// Load reads overlord.json. When the file does not exist, ok is false and err is nil.
func (c *OverlordCache) Load() (CachedOverlord, bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	raw, err := os.ReadFile(c.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return CachedOverlord{}, false, nil
		}
		return CachedOverlord{}, false, fmt.Errorf("tailnet: read overlord cache: %w", err)
	}
	var out CachedOverlord
	if err := json.Unmarshal(raw, &out); err != nil {
		return CachedOverlord{}, false, fmt.Errorf("tailnet: decode overlord cache: %w", err)
	}
	return out, true, nil
}

// Save atomically writes entry to <StateDir>/tailnet/overlord.json.
func (c *OverlordCache) Save(entry CachedOverlord) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := os.MkdirAll(c.dir, 0o700); err != nil {
		return fmt.Errorf("tailnet: create cache dir %q: %w", c.dir, err)
	}
	data, err := json.MarshalIndent(entry, "", "  ")
	if err != nil {
		return fmt.Errorf("tailnet: encode overlord cache: %w", err)
	}
	return writeAtomicFile(c.dir, c.path, append(data, '\n'), func(dir, pattern string) (atomicFile, error) {
		return os.CreateTemp(dir, pattern)
	})
}

type atomicFile interface {
	Write([]byte) (int, error)
	Sync() error
	Chmod(os.FileMode) error
	Close() error
	Name() string
}

func writeAtomicFile(dir, path string, payload []byte, createTemp func(string, string) (atomicFile, error)) error {
	tmp, err := createTemp(dir, "overlord-*.json.tmp")
	if err != nil {
		return fmt.Errorf("tailnet: create temp cache file: %w", err)
	}
	tmpName := tmp.Name()
	n, err := tmp.Write(payload)
	if err == nil && n != len(payload) {
		err = io.ErrShortWrite
	}
	if err == nil {
		err = tmp.Sync()
	}
	if err == nil {
		err = tmp.Chmod(0o600)
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmpName, path)
	}
	if err != nil {
		_ = os.Remove(tmpName)
		return fmt.Errorf("tailnet: write overlord cache: %w", err)
	}
	return nil
}

// ReconnectSource indicates which step of the reconnect order succeeded.
type ReconnectSource string

const (
	SourceCachedAddr ReconnectSource = "cached_addr"
	SourceNodeKey    ReconnectSource = "node_key"
	SourceDiscovery  ReconnectSource = "discovery"
)

// ReconnectRequest configures an overlord reconnection attempt.
type ReconnectRequest struct {
	Node     Node
	Pin      OverlordPin
	Cache    *OverlordCache
	Epoch    uint64
	Port     string
	DialAddr func(ctx context.Context, addr string) (net.Conn, error)
}

// ReconnectResult holds the established connection, matched peer, and any
// rejected tag:trellis-overlord candidates seen during discovery.
type ReconnectResult struct {
	Conn     net.Conn
	Peer     Peer
	Addr     string
	Source   ReconnectSource
	Rejected []Rejected
}

// Reconnect connects to the overlord in order: cached address, pinned/cached
// node key in the peer list, then tag:trellis-overlord discovery.
func Reconnect(ctx context.Context, req ReconnectRequest) (ReconnectResult, error) {
	if req.Node == nil {
		return ReconnectResult{}, errs.New(errs.E_BAD_REQUEST, "tailnet: node is required")
	}
	dialFn := req.DialAddr
	if dialFn == nil {
		port := strings.TrimSpace(req.Port)
		if port == "" {
			return ReconnectResult{}, errs.New(errs.E_BAD_REQUEST, "tailnet: Port or DialAddr is required")
		}
		dialFn = func(ctx context.Context, addr string) (net.Conn, error) {
			return req.Node.Dial(ctx, "tcp", net.JoinHostPort(addr, port))
		}
	}

	var (
		cached    CachedOverlord
		hasCached bool
	)
	if req.Cache != nil {
		if loaded, ok, err := req.Cache.Load(); err == nil && ok {
			realmMismatch := req.Pin.RealmID != "" && loaded.RealmID != req.Pin.RealmID
			keyMismatch := req.Pin.OverlordNodeKey != "" && loaded.NodeKey != req.Pin.OverlordNodeKey
			if !realmMismatch && !keyMismatch {
				cached = loaded
				hasCached = true
			}
		}
	}

	expectedKey := firstNonEmpty(req.Pin.OverlordNodeKey, cached.NodeKey)
	if expectedKey == "" && req.Pin.Verify == nil {
		return ReconnectResult{}, errs.New(errs.E_BAD_REQUEST, "tailnet: overlord pin requires OverlordNodeKey or Verify")
	}

	var step1Rejected []Rejected
	// 1. Cached address first (works even when Peers(ctx) is failing),
	// verifying the dialed peer via WhoIs and Pin (NodeKey / Verify).
	cachedAddr := ""
	if hasCached {
		cachedAddr = cached.LastAddr
	}
	if cachedAddr == "" {
		cachedAddr = req.Pin.LastAddr
	}
	if cachedAddr != "" {
		if conn, err := dialFn(ctx, cachedAddr); err == nil {
			peer, rej, ok := verifyCachedConn(ctx, req.Node, conn, cachedAddr, expectedKey, req.Pin, req.DialAddr != nil)
			if ok {
				return ReconnectResult{Conn: conn, Peer: peer, Addr: cachedAddr, Source: SourceCachedAddr}, nil
			}
			_ = conn.Close()
			if rej != nil {
				step1Rejected = append(step1Rejected, *rej)
			}
		}
	}

	peers, err := req.Node.Peers(ctx)
	if err != nil {
		return ReconnectResult{Rejected: step1Rejected}, err
	}

	// 2. By node key in the peer list.
	targetKey := expectedKey
	if targetKey != "" {
		for _, p := range peers {
			if !p.Online || p.NodeKey != targetKey {
				continue
			}
			if req.Pin.Verify != nil && req.Pin.Verify(ctx, p) != nil {
				break
			}
			if addr, ok := p.Addr(); ok {
				if conn, derr := dialFn(ctx, addr.String()); derr == nil {
					rej := mergeRejected(step1Rejected, collectRejectedOverlords(ctx, peers, req.Pin, p.NodeKey))
					saveOverlordCache(req.Cache, p, addr.String(), req.Pin, cached, req.Epoch)
					return ReconnectResult{Conn: conn, Peer: p.Clone(), Addr: addr.String(), Source: SourceNodeKey, Rejected: rej}, nil
				}
			}
			break
		}
	}

	// 3. Tag discovery.
	discPin := req.Pin
	if discPin.OverlordNodeKey == "" && discPin.Verify == nil && cached.NodeKey != "" {
		discPin.OverlordNodeKey = cached.NodeKey
	}
	ov, discRejected, err := findOverlordInPeers(ctx, peers, discPin)
	allRejected := mergeRejected(step1Rejected, discRejected)
	if err != nil {
		return ReconnectResult{Rejected: allRejected}, err
	}
	addr, ok := ov.Addr()
	if !ok {
		return ReconnectResult{Rejected: allRejected}, errs.New(errs.E_UNAVAILABLE, "tailnet: discovered overlord has no address")
	}
	conn, err := dialFn(ctx, addr.String())
	if err != nil {
		return ReconnectResult{Rejected: allRejected}, err
	}
	saveOverlordCache(req.Cache, ov, addr.String(), req.Pin, cached, req.Epoch)
	return ReconnectResult{Conn: conn, Peer: ov, Addr: addr.String(), Source: SourceDiscovery, Rejected: allRejected}, nil
}

func verifyCachedConn(ctx context.Context, node Node, conn net.Conn, cachedAddr, expectedKey string, pin OverlordPin, customDial bool) (Peer, *Rejected, bool) {
	remotePeer, err := lookupConnPeer(ctx, node, conn, cachedAddr, customDial)
	if err != nil {
		return Peer{}, nil, false
	}
	if expectedKey != "" && remotePeer.NodeKey != expectedKey {
		if remotePeer.HasTag(TagOverlord) {
			return Peer{}, &Rejected{
				Peer:   remotePeer.Clone(),
				Reason: ReasonImpostor,
				Detail: "node key at cached address does not match pinned overlord",
			}, false
		}
		return Peer{}, nil, false
	}
	if pin.Verify != nil {
		if verr := pin.Verify(ctx, remotePeer); verr != nil {
			if remotePeer.HasTag(TagOverlord) {
				return Peer{}, &Rejected{
					Peer:   remotePeer.Clone(),
					Reason: classifyVerifyErr(verr, remotePeer, pin),
					Detail: verr.Error(),
				}, false
			}
			return Peer{}, nil, false
		}
	}
	return remotePeer.Clone(), nil, true
}

func lookupConnPeer(ctx context.Context, node Node, conn net.Conn, cachedAddr string, customDial bool) (Peer, error) {
	var primary string
	if conn != nil && conn.RemoteAddr() != nil {
		ra := conn.RemoteAddr().String()
		if _, err := netip.ParseAddrPort(ra); err == nil {
			primary = ra
		} else if _, err := netip.ParseAddr(ra); err == nil {
			primary = ra
		}
	}
	if primary != "" {
		p, err := node.WhoIs(ctx, primary)
		if err == nil {
			return p, nil
		}
		var e *errs.Error
		if !customDial || cachedAddr == "" || primary == cachedAddr || !errors.As(err, &e) || e.Code != errs.E_NOT_FOUND {
			return Peer{}, err
		}
	}
	if cachedAddr == "" {
		return Peer{}, errs.New(errs.E_NOT_FOUND, "tailnet: cannot resolve remote peer address")
	}
	return node.WhoIs(ctx, cachedAddr)
}

func mergeRejected(first, second []Rejected) []Rejected {
	if len(first) == 0 {
		return second
	}
	if len(second) == 0 {
		return first
	}
	seen := make(map[string]struct{}, len(first)+len(second))
	out := make([]Rejected, 0, len(first)+len(second))
	for _, r := range first {
		seen[r.Peer.NodeKey] = struct{}{}
		out = append(out, r)
	}
	for _, r := range second {
		if _, ok := seen[r.Peer.NodeKey]; ok {
			continue
		}
		seen[r.Peer.NodeKey] = struct{}{}
		out = append(out, r)
	}
	return out
}

func collectRejectedOverlords(ctx context.Context, peers []Peer, pin OverlordPin, acceptedKey string) []Rejected {
	var rejected []Rejected
	for _, p := range peers {
		if !p.Online || !p.HasTag(TagOverlord) || p.NodeKey == acceptedKey {
			continue
		}
		if ok, rej := checkOverlordCandidate(ctx, p, pin); !ok {
			rejected = append(rejected, rej)
		}
	}
	return rejected
}

func saveOverlordCache(cache *OverlordCache, p Peer, addr string, pin OverlordPin, prev CachedOverlord, epoch uint64) {
	if cache == nil {
		return
	}
	if prev.Epoch > epoch {
		epoch = prev.Epoch
	}
	_ = cache.Save(CachedOverlord{
		NodeKey:  p.NodeKey,
		RealmID:  firstNonEmpty(pin.RealmID, prev.RealmID),
		Epoch:    epoch,
		LastAddr: addr,
		Host:     p.Host,
	})
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if v != "" {
			return v
		}
	}
	return ""
}
