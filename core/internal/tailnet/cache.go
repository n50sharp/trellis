package tailnet

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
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
	return &OverlordCache{
		dir:  dir,
		path: filepath.Join(dir, OverlordCacheFile),
	}, nil
}

// Path returns the full path to overlord.json.
func (c *OverlordCache) Path() string {
	return c.path
}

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
	data = append(data, '\n')

	tmp, err := os.CreateTemp(c.dir, "overlord-*.json.tmp")
	if err != nil {
		return fmt.Errorf("tailnet: create temp cache file: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}

	if _, err := tmp.Write(data); err != nil {
		cleanup()
		return fmt.Errorf("tailnet: write temp cache file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		cleanup()
		return fmt.Errorf("tailnet: sync temp cache file: %w", err)
	}
	if err := tmp.Chmod(0o600); err != nil {
		cleanup()
		return fmt.Errorf("tailnet: chmod temp cache file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return fmt.Errorf("tailnet: close temp cache file: %w", err)
	}
	if err := os.Rename(tmpName, c.path); err != nil {
		_ = os.Remove(tmpName)
		return fmt.Errorf("tailnet: rename cache file: %w", err)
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

// Reconnect connects to the overlord in strict preference order:
//  1. cached address (from overlord.json or pin.LastAddr),
//  2. pinned/cached node key in the peer list,
//  3. tag:trellis-overlord discovery via FindOverlord.
//
// When Cache is provided, a successful peer-list or discovery connection
// persists the updated overlord coordinates atomically.
func Reconnect(ctx context.Context, req ReconnectRequest) (ReconnectResult, error) {
	if req.Node == nil {
		return ReconnectResult{}, errs.New(errs.EBadRequest, "tailnet: node is required")
	}
	dialFn := req.DialAddr
	if dialFn == nil {
		port := strings.TrimSpace(req.Port)
		if port == "" {
			return ReconnectResult{}, errs.New(errs.EBadRequest, "tailnet: Port or DialAddr is required")
		}
		dialFn = func(ctx context.Context, addr string) (net.Conn, error) {
			return req.Node.Dial(ctx, "tcp", net.JoinHostPort(addr, port))
		}
	}

	var cached CachedOverlord
	if req.Cache != nil {
		if loaded, ok, err := req.Cache.Load(); err == nil && ok {
			cached = loaded
		}
	}

	// 1. Cached address first (works even when Peers(ctx) is failing).
	if cachedAddr := firstNonEmpty(cached.LastAddr, req.Pin.LastAddr); cachedAddr != "" {
		if conn, err := dialFn(ctx, cachedAddr); err == nil {
			peer := Peer{
				NodeKey: firstNonEmpty(req.Pin.OverlordNodeKey, cached.NodeKey),
				Host:    firstNonEmpty(cached.Host, req.Pin.Host),
				Online:  true,
			}
			if ip, perr := netip.ParseAddr(cachedAddr); perr == nil {
				peer.Addrs = []netip.Addr{ip}
			}
			return ReconnectResult{
				Conn:   conn,
				Peer:   peer,
				Addr:   cachedAddr,
				Source: SourceCachedAddr,
			}, nil
		}
	}

	peers, err := req.Node.Peers(ctx)
	if err != nil {
		return ReconnectResult{}, err
	}

	// 2. By node key in the peer list.
	targetKey := firstNonEmpty(req.Pin.OverlordNodeKey, cached.NodeKey)
	var rejected []Rejected
	if targetKey != "" {
		for _, p := range peers {
			if !p.Online || p.NodeKey != targetKey {
				continue
			}
			if req.Pin.Verify != nil {
				if verr := req.Pin.Verify(ctx, p); verr != nil {
					if p.HasTag(TagOverlord) {
						rejected = append(rejected, Rejected{
							Peer:   p.Clone(),
							Reason: classifyVerifyErr(verr, p, req.Pin),
							Detail: verr.Error(),
						})
					}
					break
				}
			}
			if addr, ok := p.Addr(); ok {
				if conn, derr := dialFn(ctx, addr.String()); derr == nil {
					rejected = append(rejected, collectRejectedOverlords(ctx, peers, req.Pin, p.NodeKey)...)
					saveOverlordCache(req.Cache, p, addr.String(), req.Pin, cached, req.Epoch)
					return ReconnectResult{
						Conn:     conn,
						Peer:     p.Clone(),
						Addr:     addr.String(),
						Source:   SourceNodeKey,
						Rejected: rejected,
					}, nil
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
	if discPin.OverlordNodeKey == "" && discPin.Verify == nil {
		return ReconnectResult{}, errs.New(errs.EBadRequest, "tailnet: overlord pin requires OverlordNodeKey or Verify")
	}

	ov, discRejected, err := findOverlordInPeers(ctx, peers, discPin)
	if err != nil {
		return ReconnectResult{Rejected: discRejected}, err
	}
	addr, ok := ov.Addr()
	if !ok {
		return ReconnectResult{Rejected: discRejected}, errs.New(errs.EUnavailable, "tailnet: discovered overlord has no address")
	}
	conn, err := dialFn(ctx, addr.String())
	if err != nil {
		return ReconnectResult{Rejected: discRejected}, err
	}
	saveOverlordCache(req.Cache, ov, addr.String(), req.Pin, cached, req.Epoch)
	return ReconnectResult{
		Conn:     conn,
		Peer:     ov,
		Addr:     addr.String(),
		Source:   SourceDiscovery,
		Rejected: discRejected,
	}, nil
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
	ep := prev.Epoch
	if epoch > ep {
		ep = epoch
	}
	_ = cache.Save(CachedOverlord{
		NodeKey:  p.NodeKey,
		RealmID:  firstNonEmpty(pin.RealmID, prev.RealmID),
		Epoch:    ep,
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
