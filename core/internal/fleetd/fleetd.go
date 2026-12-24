// Package fleetd is the fleet runtime of trellisd: it wires the fleet packages realm,
// registry, tailnet, natsx, fleet and netpolicy into one object per core, for both roles.
//
// Implements specs/006-m2-the-fleet/spec.md scenarios 1 to 9 and 11 and design decisions 1 to 8;
// docs/spec/03-architecture.md K12 (realm authority, probe-before-start, `/v1/realm` on tsnet :4443),
// K13 (registry), K14 (NATS on tsnet :4222) and the listener row (a minion opens no listener).
//
// Overlord: tsnet node trellis-overlord-<host>; realm.CreateOnce; front door :4443 (GET /v1/realm,
// GET /v1/node); start-up probe of other tag:trellis-overlord peers, then realm.Overlord.Start;
// natsx on :4222 admitting registered minions by WhoIs + registry; one CMD_<id> and EVT_<id> stream
// per active node; a fleet.Link over the in-process NATS client; a loop every ProbeEvery that probes
// peers again and syncs streams for new nodes.
//
// Minion: tsnet node trellis-m-<host>, outbound only; pin store; FindOverlord by tag, else
// tailnet.Reconnect (cached address verified, never trusted blind); NATS client over tsnet; Dedupe
// and Outbox in fleet.db; the outbox drains on every (re)connect; every overlord message is fenced
// (PinStore.Fence), its epoch persisted (PinStore.Observe) and fed to the two-signer detector.
//
// Heartbeat plugs in through Config.Heartbeat; see HeartbeatHook.
package fleetd

import (
	"cmp"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/heartbeat"
	"trellis.dev/core/internal/lannet"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/tailnet"
)

// Ports on the overlord's tsnet node (architecture listener row).
const (
	PortFrontDoor = "4443"
	PortNATS      = "4222"
	// Principal is the ledger principal of events the fleet runtime appends.
	Principal = "core:fleet"
)

// HeartbeatHook is the plug for the heartbeat card. It is called once per link: on the
// overlord after the link is up (register the tracker with r.OnKind("heartbeat", ...)), on a
// minion after every (re)connect (start the sender; it must stop when ctx is done, which happens
// when that session ends). Use r.Link() to send and r.Registry() on the overlord.
type HeartbeatHook func(ctx context.Context, r *Runtime, role realm.Role)

// Config configures a Runtime.
type Config struct {
	StateDir       string
	LedgerNode     string // ledger node id, for realm_created
	Role           realm.Role
	Host           string // host part of the tsnet hostname; default os.Hostname
	Ledger         realm.Appender
	Tailnet        tailnet.Config // AuthKey, ControlURL, Ephemeral; StateDir and Hostname are filled in
	NewNode        func(tailnet.Config) (tailnet.Node, error)
	ForceRealm     bool          // --force-realm typed at the console
	ProbeEvery     time.Duration // overlord probe and stream sync; default 30 s
	RetryEvery     time.Duration // minion reconnect backoff; default 2 s
	HeartbeatS     int
	CoreVersion    string
	OS             string
	Heartbeat      HeartbeatHook
	Logf           func(format string, args ...any)
	Policy         *policy.Engine  // overlord node.join decisions
	Recorder       *audit.Recorder // join, revoke, scope_change, key_rotated, degraded events
	PolicySource   string          // as api.Server.PolicySource; "none" is the no-bundle mode
	GetDir         string          // overlord: directory served at /get/ on :4443
	CredTTLS       int             // channel credential lifetime; default 3600
	RequireCred    bool            // overlord: NATS admission needs a credential; default false
	KeyRotateDays  int             // minion: node key age before rotation; default 90
	LeaseS         int             // lease in heartbeat.reply; default 90
	Blobs          *blob.Store     // object transfer source and target
	Stop           *stop.Store     // minion: local stop for node.pause and node.kill
	MaxObjectBytes int64           // largest object over the link; default 64 MiB
	ReplEvery      time.Duration   // minion: ledger push interval; default 1 s
	TailnetWait    time.Duration   // minion: longest wait for the tailnet node at start; default 15 s
	RejoinEvery    time.Duration   // minion: least time between two tailnet node rebuilds; default 60 s
	RejoinAfter    int             // minion: failed sessions in a row before the tailnet node is rebuilt; default 5
	Local          bool            // a group on a plain local network, no Tailscale: Host is the computer's own name, NewNode gives a lannet.Node
	PageCert       *lannet.Cert    // local overlord: the certificate of its pages
}

// Runtime is one core's fleet runtime.
type Runtime struct {
	ftls  frontTLS // https state of the overlord front door
	cfg   Config
	node  tailnet.Node
	linkp atomic.Pointer[fleet.Link]

	// overlord
	ident   *realm.Identity
	ov      *realm.Overlord
	reg     *registry.Registry
	ovd     *overlordSide
	tracker atomic.Pointer[heartbeat.Tracker] // set by Heartbeats

	// minion
	pins    atomic.Pointer[realm.PinStore]
	signerp atomic.Pointer[realm.TwoSigners]
	key     ed25519.PrivateKey
	selfID  atomic.Value // fleet node id (string)
	swap    *swapTransport
	leasep  atomic.Pointer[heartbeat.Lease] // last heartbeat.reply lease
	outbox  *fleet.Outbox
	kick    chan struct{}
	peer    atomic.Value // tailnet.Peer of the overlord
	up      atomic.Bool
	wasUp   atomic.Bool            // a session reached "linked" since the loop last looked (resets the redial backoff)
	sn      *swapNode              // minion: r.node, rebuildable (rejoin.go)
	ntc     atomic.Pointer[string] // minion: why the tailnet node is not joined, or nil
	ro      atomic.Uint64          // commands refused while read-only

	dedupe *fleet.Dedupe
	repl   *ReplServer // overlord: ledger.batch receiver (replicate_wire.go)
	ovx    overlordExt // overlord join state (join_server.go)
	mnx    minionExt   // minion join state (join_client.go)
	ext    extState    // state of both roles (hooks.go)
	nh     natsHooks   // live NATS connection hand-off (natshook.go)
	lan    localNode   // local overlord: r.node, with what only a lannet.Node can do
	noted  time.Time   // local group: when oncePerMinute last said yes

	mu       sync.Mutex
	handlers map[string]fleet.KindHandler
	subs     map[int]chan Delivery
	nextSub  int
	cancel   context.CancelFunc
	wg       sync.WaitGroup
	closers  []func()
}

// Hostname returns the tsnet hostname of a role: trellis-overlord-<host> or trellis-m-<host>.
func Hostname(role realm.Role, host string) string {
	h := strings.ToLower(strings.TrimSpace(host))
	if h == "" {
		h, _ = os.Hostname()
		h = strings.ToLower(h)
	}
	if i := strings.IndexByte(h, '.'); i > 0 {
		h = h[:i]
	}
	b := []byte(h)
	for i, c := range b {
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
			b[i] = '-'
		}
	}
	if role == realm.RoleOverlord {
		return "trellis-overlord-" + string(b)
	}
	return "trellis-m-" + string(b)
}

// New validates cfg; Start brings the runtime up.
func New(cfg Config) (*Runtime, error) {
	if !cfg.Role.Valid() || cfg.StateDir == "" || cfg.Ledger == nil {
		return nil, errs.New(errs.E_BAD_REQUEST, "fleetd: role, state dir and ledger are required")
	}
	if cfg.ProbeEvery <= 0 {
		cfg.ProbeEvery = 30 * time.Second
	}
	if cfg.RetryEvery <= 0 {
		cfg.RetryEvery = 2 * time.Second
	}
	if cfg.HeartbeatS <= 0 {
		cfg.HeartbeatS = 15
	}
	if cfg.OS == "" {
		cfg.OS = runtime.GOOS
	}
	if cfg.CoreVersion == "" {
		cfg.CoreVersion = "dev"
	}
	if cfg.Logf == nil {
		cfg.Logf = func(string, ...any) {}
	}
	cfg.CredTTLS, cfg.KeyRotateDays = cmp.Or(cfg.CredTTLS, 3600), cmp.Or(cfg.KeyRotateDays, 90)
	cfg.LeaseS, cfg.MaxObjectBytes = cmp.Or(cfg.LeaseS, 90), cmp.Or(cfg.MaxObjectBytes, 64<<20)
	cfg.TailnetWait, cfg.RejoinEvery = cmp.Or(cfg.TailnetWait, defaultTailnetWait), cmp.Or(cfg.RejoinEvery, defaultRejoinEvery)
	cfg.RejoinAfter = cmp.Or(cfg.RejoinAfter, defaultRejoinAfter)
	if cfg.Local && (cfg.NewNode == nil || cfg.Role == realm.RoleOverlord && cfg.PageCert == nil) {
		return nil, errs.New(errs.E_BAD_REQUEST, "fleetd: a local group needs a lannet node, and its overlord a page certificate")
	}
	if cfg.NewNode == nil {
		cfg.NewNode = func(c tailnet.Config) (tailnet.Node, error) { return tailnet.NewTSNet(c) }
	}
	cfg.Tailnet.StateDir = cfg.StateDir
	cfg.Tailnet.Hostname = Hostname(cfg.Role, cfg.Host)
	if cfg.Local { // no local network knows a name like trellis-overlord-ngom-pc
		cfg.Tailnet.Hostname = cfg.Host
	}
	return &Runtime{cfg: cfg, handlers: map[string]fleet.KindHandler{}, subs: map[int]chan Delivery{}}, nil
}

// Start brings the tailnet node up and starts the role. An overlord returns E_CONFLICT when a
// foreign-realm overlord exists and ForceRealm is false (scenario 6).
func (r *Runtime) Start(ctx context.Context) error {
	ctx, r.cancel = context.WithCancel(ctx)
	var err error
	if r.cfg.Role == realm.RoleMinion {
		// A minion that cannot join the tailnet still starts its local side; startMinion keeps trying.
		r.sn = &swapNode{}
		r.node = r.sn
		r.onClose(func() { _ = r.sn.Close() })
		if n, jerr := r.startTailnet(ctx); jerr != nil && r.cfg.Local {
			r.Close()
			return jerr // a local node has nothing to wait for: this is a mistake in the settings or a damaged key
		} else if jerr != nil {
			r.cfg.Logf("fleetd: not connected to the overlord (tailnet): %v", jerr)
			r.setNotConnected("not connected to the overlord: this machine has not joined the tailnet yet; trying again")
		} else {
			r.sn.set(n)
		}
	} else {
		node, err := r.cfg.NewNode(r.cfg.Tailnet)
		if err != nil {
			return err
		}
		if err := node.Start(ctx); err != nil {
			_ = node.Close()
			return fmt.Errorf("fleetd: tailnet start: %w", err)
		}
		r.node = node
		r.onClose(func() { _ = node.Close() })
	}
	if r.dedupe, err = fleet.OpenDedupe(r.cfg.StateDir, nil); err != nil {
		r.Close()
		return err
	}
	r.onClose(func() { _ = r.dedupe.Close() })
	if r.cfg.Role == realm.RoleOverlord {
		err = r.startOverlord(ctx)
	} else {
		err = r.startMinion(ctx)
	}
	if err == nil {
		err = r.startExtras(ctx, r.cfg.Role)
	}
	if err != nil {
		r.Close()
	}
	return err
}

// Close stops every loop and closes what Start opened, in reverse order.
func (r *Runtime) Close() {
	if r.cancel != nil {
		r.cancel()
	}
	r.wg.Wait()
	r.mu.Lock()
	cl := r.closers
	r.closers = nil
	r.mu.Unlock()
	for i := len(cl) - 1; i >= 0; i-- {
		cl[i]()
	}
}

func (r *Runtime) onClose(f func()) {
	r.mu.Lock()
	r.closers = append(r.closers, f)
	r.mu.Unlock()
}

// Node returns the tailnet node (doctor probes through it).
func (r *Runtime) Node() tailnet.Node { return r.node }

// Link returns the fleet link (nil on a minion before its first contact).
func (r *Runtime) Link() *fleet.Link { return r.linkp.Load() }

// Registry returns the overlord's node registry (nil on a minion).
func (r *Runtime) Registry() *registry.Registry { return r.reg }

// OnKind registers the runtime's handler for kind (the heartbeat card uses this, not the link's
// OnKind, so fleet.subscribe still sees every verified message).
func (r *Runtime) OnKind(kind string, h fleet.KindHandler) {
	r.mu.Lock()
	r.handlers[kind] = h
	r.mu.Unlock()
}

// attach registers the fan-out handler for every kind on link l.
func (r *Runtime) attach(l *fleet.Link, gate func(envelope.Envelope) bool) error {
	for _, k := range fleet.DefaultKinds().Names() {
		if err := l.OnKind(k, func(env envelope.Envelope, m fleet.Msg) error {
			if gate != nil && !gate(env) {
				return nil
			}
			r.mu.Lock()
			h := r.handlers[env.Kind]
			for _, ch := range r.subs {
				select {
				case ch <- Delivery{Subject: m.Subject, From: m.From, Envelope: env}:
				default: // a slow subscriber loses messages, never blocks the link
				}
			}
			r.mu.Unlock()
			if h != nil {
				return h(env, m)
			}
			return nil
		}); err != nil {
			return err
		}
	}
	return nil
}

func (r *Runtime) appendEvent(kind string, payload map[string]any) {
	canon, err := envelope.Canonical(payload)
	if err == nil {
		_, err = r.cfg.Ledger.Append(context.Background(), []ledger.Event{{Kind: kind, Principal: Principal,
			Sensitivity: ledger.SensitivityInternal, Payload: canon}})
	}
	if err != nil {
		r.cfg.Logf("fleetd: append %s: %v", kind, err)
	}
}

// rejected appends peer_rejected for a refused message (loud, never silent: scenario 5).
func (r *Runtime) rejected(rej *fleet.Rejection) {
	r.cfg.Logf("fleetd: peer_rejected %s sender=%s kind=%s", rej.Reason, rej.Sender, rej.Kind)
	r.appendEvent(events.KindPeerRejected, rej.Fields())
}

// oncePerMinute holds down events that anybody on a local network can cause. Only the loop of the role calls it.
func (r *Runtime) oncePerMinute() bool {
	if time.Since(r.noted) < time.Minute {
		return false
	}
	r.noted = time.Now()
	return true
}

func (r *Runtime) rejectPeers(rs []tailnet.Rejected) {
	if r.cfg.Local && (len(rs) == 0 || !r.oncePerMinute()) {
		return
	}
	for _, x := range rs {
		addr := ""
		if a, ok := x.Peer.Addr(); ok {
			addr = a.String()
		}
		r.rejected(&fleet.Rejection{Reason: x.Reason, Sender: x.Peer.NodeKey, PeerAddr: addr, Detail: x.Detail})
	}
}

// loadNodeKey returns the minion's Ed25519 node key in <state>/fleetd/node.key, created once.
func loadNodeKey(stateDir string) (ed25519.PrivateKey, error) {
	dir := filepath.Join(stateDir, "fleetd")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	p := filepath.Join(dir, "node.key")
	if b, err := os.ReadFile(p); err == nil {
		seed, err := hex.DecodeString(strings.TrimSpace(string(b)))
		if err != nil || len(seed) != ed25519.SeedSize {
			return nil, errs.New(errs.E_INTERNAL, "fleetd: node.key is corrupt")
		}
		return ed25519.NewKeyFromSeed(seed), nil
	}
	seed := make([]byte, ed25519.SeedSize)
	if _, err := rand.Read(seed); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if os.IsExist(err) {
			return loadNodeKey(stateDir)
		}
		return nil, err
	}
	_, err = f.WriteString(hex.EncodeToString(seed))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return nil, err
	}
	return ed25519.NewKeyFromSeed(seed), nil
}

// NodePub returns the hex public node key of the minion in stateDir (created on first use); the
// admin passes it to `trellisd node add` on the overlord.
func NodePub(stateDir string) (string, error) {
	k, err := loadNodeKey(stateDir)
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(k.Public().(ed25519.PublicKey)), nil
}

func readSelfID(stateDir string) string {
	b, _ := os.ReadFile(filepath.Join(stateDir, "fleetd", "node_id"))
	return strings.TrimSpace(string(b))
}

func writeSelfID(stateDir, id string) error {
	return os.WriteFile(filepath.Join(stateDir, "fleetd", "node_id"), []byte(id+"\n"), 0o600)
}

func defaultPins(p envelope.Pins) envelope.Pins {
	p.KnownKinds = fleet.DefaultKinds().Known()
	p.PrivilegedKinds = envelope.DefaultPrivilegedKinds()
	return p
}

func mustJSON(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
