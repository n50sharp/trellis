package fleetd

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/netpolicy"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/vault"
)

// Integration tests on tailnet.FakeNet with the real in-process natsx server, real SQLite and
// real signatures (no network beyond loopback).

// reNode lets a test restart a core on the same FakeNode: Close closes only the listeners this
// core opened and takes the node offline; Start brings it back.
type reNode struct {
	*tailnet.FakeNode
	mu  sync.Mutex
	lns []net.Listener
}

func (n *reNode) Listen(network, addr string) (net.Listener, error) {
	ln, err := n.FakeNode.Listen(network, addr)
	if err == nil {
		n.mu.Lock()
		n.lns = append(n.lns, ln)
		n.mu.Unlock()
	}
	return ln, err
}

func (n *reNode) Start(context.Context) error { n.SetOnline(true); return nil }

func (n *reNode) Close() error {
	n.mu.Lock()
	defer n.mu.Unlock()
	for _, ln := range n.lns {
		_ = ln.Close()
	}
	n.lns = nil
	n.SetOnline(false)
	return nil
}

type side struct {
	dir  string
	node *tailnet.FakeNode
	led  *ledger.Writer
	rt   *Runtime
}

func newSide(t *testing.T, fn *tailnet.FakeNet, host, tag string) *side {
	t.Helper()
	dir := t.TempDir()
	if _, err := vault.Open(dir); err != nil {
		t.Fatal(err)
	}
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), ledgerNodeID(host))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	return &side{dir: dir, node: fn.AddNode(tailnet.Peer{Host: host, Tags: []string{tag}, Online: true}), led: w}
}

func (s *side) start(t *testing.T, role realm.Role, mod func(*Config)) error {
	t.Helper()
	cfg := Config{StateDir: s.dir, LedgerNode: s.led.NodeID(), Role: role, Ledger: s.led,
		NewNode:    func(tailnet.Config) (tailnet.Node, error) { return &reNode{FakeNode: s.node}, nil },
		ProbeEvery: 200 * time.Millisecond, RetryEvery: 100 * time.Millisecond, Logf: t.Logf}
	if mod != nil {
		mod(&cfg)
	}
	rt, err := New(cfg)
	if err != nil {
		return err
	}
	if err := rt.Start(context.Background()); err != nil {
		return err
	}
	s.rt = rt
	t.Cleanup(rt.Close)
	return nil
}

func (s *side) stop() { s.rt.Close() }

func (s *side) count(t *testing.T, kind string) int {
	t.Helper()
	evs, err := s.led.Read(1, 100000)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, e := range evs {
		if e.Kind == kind {
			n++
		}
	}
	return n
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// ledgerNodeID is the ledger node id a test side opens with (a test may set every side to "n-local").
var ledgerNodeID = defaultLedgerNodeID

func defaultLedgerNodeID(host string) string { return "n-" + host }

// fleetPair starts an overlord, pins and registers a minion and waits for its link.
func fleetPair(t *testing.T, fn *tailnet.FakeNet, mods ...func(*Config)) (ov, mn *side) {
	t.Helper()
	var mod func(*Config)
	if len(mods) > 0 {
		mod = mods[0]
	}
	ov = newSide(t, fn, "trellis-overlord-o", tailnet.TagOverlord)
	if err := ov.start(t, realm.RoleOverlord, mod); err != nil {
		t.Fatal(err)
	}
	return ov, addMinion(t, fn, ov, "trellis-m-a", "a", mod)
}

// addMinion pins, registers and starts one more minion of ov and waits for its link.
func addMinion(t *testing.T, fn *tailnet.FakeNet, ov *side, host, name string, mod func(*Config)) (mn *side) {
	t.Helper()
	mn = newSide(t, fn, host, tailnet.TagMinion)
	pin := filepath.Join(t.TempDir(), "pin.json")
	self := ov.node.Self()
	addr, _ := self.Addr()
	if err := realm.Export(pin, ov.rt.ident, self.NodeKey, addr.String(), self.Host); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(mn.dir, pin, false); err != nil {
		t.Fatal(err)
	}
	pub, err := NodePub(mn.dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ov.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, pub, name, "linux"); err != nil {
		t.Fatal(err)
	}
	if err := mn.start(t, realm.RoleMinion, mod); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)
	return mn
}

func waitUp(t *testing.T, mn *side) {
	t.Helper()
	waitFor(t, "minion link up", func() bool {
		st, _ := mn.rt.Status(context.Background())
		return st.Link == "up"
	})
}

func selfID(mn *side) string { id, _ := mn.rt.selfID.Load().(string); return id }

func TestHostname(t *testing.T) {
	if got := Hostname(realm.RoleOverlord, "Box_1.lan"); got != "trellis-overlord-box-1" {
		t.Fatal(got)
	}
	if got := Hostname(realm.RoleMinion, "pc"); got != "trellis-m-pc" {
		t.Fatal(got)
	}
}

func TestFindByTagCommandsAndNoListener(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov, mn := fleetPair(t, fn)
	st, err := ov.rt.Status(context.Background())
	if err != nil || st.State != string(realm.StateActive) || len(st.Nodes) != 1 || st.RealmID == "" {
		t.Fatalf("overlord status %+v %v", st, err)
	}
	ms, _ := mn.rt.Status(context.Background())
	if ms.Overlord != ov.node.Self().NodeKey || ms.RealmID != st.RealmID || ms.NodeID == "" {
		t.Fatalf("minion status %+v", ms)
	}
	// The overlord receives the minion's hello (M2O through the outbox and EVT stream).
	ch, cancel := ov.rt.Subscribe([]string{"hello"})
	defer cancel()
	if _, err := mn.rt.Send(context.Background(), "admin", SendParams{Kind: "hello",
		Payload: json.RawMessage(`{"node_id":"x","os":"linux","versions":{"core":"t"}}`)}); err != nil {
		t.Fatal(err)
	}
	select {
	case d := <-ch:
		if d.From != ms.NodeID {
			t.Fatalf("hello from %q", d.From)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("no hello")
	}
	// The aux may not send core-only kinds; admin may.
	if _, err := ov.rt.Send(context.Background(), "aux", SendParams{Kind: "node.ping", To: ms.NodeID, Payload: json.RawMessage(`{"nonce":"x"}`)}); err == nil {
		t.Fatal("aux sent an origin C kind")
	}
	got := make(chan envelope.Envelope, 4)
	mn.rt.OnKind("node.ping", func(env envelope.Envelope, _ fleet.Msg) error { got <- env; return nil })
	if _, err := ov.rt.Send(context.Background(), "admin", SendParams{Kind: "node.ping", To: ms.NodeID, Payload: json.RawMessage(`{"nonce":"x"}`)}); err != nil {
		t.Fatal(err)
	}
	select {
	case env := <-got:
		if env.Realm != st.RealmID || env.Epoch != 1 {
			t.Fatalf("env %+v", env)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("no node.ping")
	}
	// Scenario 8: the minion opens no listener.
	addr, _ := mn.node.Self().Addr()
	for _, port := range []string{"443", PortFrontDoor, PortNATS, "22"} {
		if c, err := ov.node.Dial(context.Background(), "tcp", addr.String()+":"+port); err == nil {
			_ = c.Close()
			t.Fatalf("minion listens on %s", port)
		}
	}
}

// A Tailscale group must not notice that a group can be on a plain local network (v1.5.0 ax24): same status, key by key.
func TestTailscaleStatusHasNoNewKey(t *testing.T) {
	ov, mn := fleetPair(t, tailnet.NewFakeNet())
	keys := func(v any) string {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		m := map[string]json.RawMessage{}
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatal(err)
		}
		return strings.Join(slices.Sorted(maps.Keys(m)), " ")
	}
	if got := keys(ov.rt.RealmStatus()); got != "addr epoch host https_note node_key realm_id realm_pub role state" {
		t.Errorf("realm.status of the overlord: %s", got)
	}
	if got := keys(mn.rt.RealmStatus()); got != "addr epoch host node_key realm_id realm_pub role state" {
		t.Errorf("realm.status of a minion: %s", got)
	}
	for _, s := range []*side{ov, mn} {
		st, err := s.rt.Status(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		for k := range strings.FieldsSeq(keys(st)) {
			if !slices.Contains(strings.Fields("role realm_id epoch state node_id node_key node_pub overlord link outbox_depth read_only_refused "+
				"rejected overlord_peers nodes health lease_expires orphan degraded not_connected nous"), k) {
				t.Errorf("fleet.status (%s) has a new key %q", st.Role, k)
			}
		}
	}
}

func TestImpostorRejectedLinkStaysUp(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov, mn := fleetPair(t, fn)
	imp := newSide(t, fn, "trellis-overlord-evil", tailnet.TagOverlord)
	if err := imp.start(t, realm.RoleOverlord, nil); err == nil {
		t.Fatal("foreign-realm overlord started without --force-realm")
	}
	if err := imp.start(t, realm.RoleOverlord, func(c *Config) { c.ForceRealm = true }); err != nil {
		t.Fatal(err)
	}
	if imp.count(t, events.KindRealmConflict) == 0 {
		t.Fatal("no realm_conflict {forced}")
	}
	mn.stop() // a fresh session runs discovery with the impostor online
	if err := mn.start(t, realm.RoleMinion, nil); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)
	waitFor(t, "peer_rejected", func() bool { return mn.count(t, events.KindPeerRejected) > 0 })
	ms, _ := mn.rt.Status(context.Background())
	if ms.Overlord != ov.node.Self().NodeKey {
		t.Fatalf("minion linked to %s", ms.Overlord)
	}
}

func TestDiscoveryFailureUsesCachedOverlord(t *testing.T) {
	fn := tailnet.NewFakeNet()
	_, mn := fleetPair(t, fn)
	mn.stop()
	mn.node.SetPeersErr(fmt.Errorf("peer list unavailable"))
	if err := mn.start(t, realm.RoleMinion, nil); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)
}

func TestHundredCommandsSurviveOverlordRestart(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov, mn := fleetPair(t, fn)
	id := selfID(mn)
	mn.stop()
	// Wait until the server dropped the stopped minion's pull requests; a command sent into a
	// stale pull is only redelivered after AckWait (30 s), which is correct but slow for a test.
	waitFor(t, "no waiting pulls", func() bool {
		c, err := ov.rt.ovd.js.Consumer(context.Background(), natsx.StreamName(id), natsx.ConsumerName(id))
		if err != nil {
			return false
		}
		info, err := c.Info(context.Background())
		return err == nil && info.NumWaiting == 0
	})
	for i := 0; i < 100; i++ {
		if _, err := ov.rt.Send(context.Background(), "admin", SendParams{Kind: "node.ping", To: id,
			Payload: json.RawMessage(fmt.Sprintf(`{"nonce":"%d"}`, i))}); err != nil {
			t.Fatalf("send %d: %v", i, err)
		}
	}
	ov.stop()
	if err := ov.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	seen := map[string]int{}
	if err := mn.start(t, realm.RoleMinion, func(c *Config) {
		c.Heartbeat = func(_ context.Context, r *Runtime, _ realm.Role) {
			r.OnKind("node.ping", func(env envelope.Envelope, _ fleet.Msg) error {
				mu.Lock()
				seen[env.MsgID]++
				mu.Unlock()
				return nil
			})
		}
	}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "100 commands", func() bool { mu.Lock(); defer mu.Unlock(); return len(seen) == 100 })
	if n := mn.rt.Link().Unhandled(); n != 0 {
		t.Fatalf("%d commands reached no handler", n)
	}
	time.Sleep(300 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	for m, n := range seen {
		if n != 1 {
			t.Fatalf("%s handled %d times", m, n)
		}
	}
	if len(seen) != 100 {
		t.Fatalf("got %d", len(seen))
	}
}

func TestOfflineOutboxDrainsInOrder(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov, mn := fleetPair(t, fn)
	ov.stop()
	waitFor(t, "link down", func() bool { st, _ := mn.rt.Status(context.Background()); return st.Link == "down" })
	for i := 0; i < 50; i++ {
		p := fmt.Sprintf(`{"node_id":"x","os":"linux","versions":{"core":"t","aux":"%03d"}}`, i)
		if _, err := mn.rt.Send(context.Background(), "admin", SendParams{Kind: "hello", Payload: json.RawMessage(p)}); err != nil {
			t.Fatal(err)
		}
	}
	mn.stop()
	if err := mn.start(t, realm.RoleMinion, nil); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var order []string
	if err := ov.start(t, realm.RoleOverlord, func(c *Config) {
		c.Heartbeat = func(_ context.Context, r *Runtime, _ realm.Role) {
			r.OnKind("hello", func(env envelope.Envelope, _ fleet.Msg) error {
				var h struct{ Versions map[string]string }
				_ = json.Unmarshal(env.Payload, &h)
				if a := h.Versions["aux"]; a != "" {
					mu.Lock()
					order = append(order, a)
					mu.Unlock()
				}
				return nil
			})
		}
	}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "50 queued messages", func() bool { mu.Lock(); defer mu.Unlock(); return len(order) >= 50 })
	time.Sleep(300 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if len(order) != 50 {
		t.Fatalf("got %d messages", len(order))
	}
	for i, a := range order {
		if a != fmt.Sprintf("%03d", i) {
			t.Fatalf("message %d is %s", i, a)
		}
	}
	if st, _ := mn.rt.Status(context.Background()); st.OutboxDepth != 0 {
		t.Fatalf("outbox depth %d", st.OutboxDepth)
	}
}

func TestSecondOverlordSameRealmIsStandby(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov := newSide(t, fn, "trellis-overlord-o", tailnet.TagOverlord)
	if err := ov.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	two := newSide(t, fn, "trellis-overlord-two", tailnet.TagOverlord)
	for _, f := range []string{realm.RealmIDFile, realm.RealmKeyFile, realm.EpochFile} {
		b, err := os.ReadFile(filepath.Join(ov.dir, realm.Dir, f))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(two.dir, realm.Dir), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(two.dir, realm.Dir, f), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := two.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	if st := two.rt.RealmStatus(); st.State != string(realm.StateStandby) || st.RealmID != ov.rt.ident.RealmID() {
		t.Fatalf("second overlord %+v", st)
	}
	if _, err := two.rt.Send(context.Background(), "admin", SendParams{Kind: "node.ping", To: "n_x", Payload: json.RawMessage(`{"nonce":"x"}`)}); err == nil {
		t.Fatal("standby overlord sent a command")
	}
	// Promote on the standby: the old one sees a higher epoch and demotes within a probe.
	if st, err := two.rt.Promote(context.Background()); err != nil || st.Epoch != 2 || st.State != string(realm.StateActive) {
		t.Fatalf("promote %+v %v", st, err)
	}
	waitFor(t, "demotion", func() bool { return !ov.rt.ov.Active() })
}

func TestS06SecondOverlordAndTwoSignersRepro(t *testing.T) {
	fn := tailnet.NewFakeNet()

	// 1. Overlords A, B, C start and stop as in TestS06_SecondOverlord.
	ovA := newSide(t, fn, "trellis-overlord-s06a", tailnet.TagOverlord)
	if err := ovA.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	ovB := newSide(t, fn, "trellis-overlord-s06b", tailnet.TagOverlord)
	for _, f := range []string{realm.RealmIDFile, realm.RealmKeyFile, realm.EpochFile} {
		b, err := os.ReadFile(filepath.Join(ovA.dir, realm.Dir, f))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(ovB.dir, realm.Dir), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(ovB.dir, realm.Dir, f), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := ovB.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	if st := ovB.rt.RealmStatus(); st.State != string(realm.StateStandby) {
		t.Fatalf("ovB state = %s, want standby", st.State)
	}
	ovB.stop()
	ovA.stop()

	// 2. Two-signer setup: twoSignerA active, minion pinned & registered & linked.
	tsA := newSide(t, fn, "trellis-overlord-s06tsa", tailnet.TagOverlord)
	if err := tsA.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	mn := newSide(t, fn, "trellis-m-s06mn", tailnet.TagMinion)
	pin := filepath.Join(t.TempDir(), "pin.json")
	selfA := tsA.node.Self()
	addrA, _ := selfA.Addr()
	if err := realm.Export(pin, tsA.rt.ident, selfA.NodeKey, addrA.String(), selfA.Host); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(mn.dir, pin, false); err != nil {
		t.Fatal(err)
	}
	pub, err := NodePub(mn.dir)
	if err != nil {
		t.Fatal(err)
	}
	recA, err := tsA.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, pub, "s06mn", "linux")
	if err != nil {
		t.Fatal(err)
	}
	if err := mn.start(t, realm.RoleMinion, nil); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)

	gotPing := make(chan envelope.Envelope, 4)
	mn.rt.OnKind("node.ping", func(env envelope.Envelope, _ fleet.Msg) error { gotPing <- env; return nil })
	if _, err := tsA.rt.Send(context.Background(), "admin", SendParams{Kind: "node.ping", To: recA.NodeID, Payload: json.RawMessage(`{"nonce":"signer1"}`)}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gotPing:
	case <-time.After(5 * time.Second):
		t.Fatal("timeout waiting for signer1 ping")
	}

	// 3. Clone realm identity to tsB, stop tsA, start tsB, register mn on tsB.
	tsB := newSide(t, fn, "trellis-overlord-s06tsb", tailnet.TagOverlord)
	for _, f := range []string{realm.RealmIDFile, realm.RealmKeyFile, realm.EpochFile} {
		b, err := os.ReadFile(filepath.Join(tsA.dir, realm.Dir, f))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(tsB.dir, realm.Dir), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(tsB.dir, realm.Dir, f), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	tsA.stop()
	if err := tsB.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	recB, err := tsB.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, pub, "s06mn", "linux")
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("recA.NodeID=%s recB.NodeID=%s", recA.NodeID, recB.NodeID)
	waitUp(t, mn)

	if _, err := tsB.rt.Send(context.Background(), "admin", SendParams{Kind: "node.ping", To: recB.NodeID, Payload: json.RawMessage(`{"nonce":"signer2"}`)}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "minion read-only on two_signers", func() bool {
		st, _ := mn.rt.Status(context.Background())
		return st.State == StateReadOnly && st.ReadOnly > 0
	})
}

// blackholeNode wraps a FakeNode so that once marked blackholed (simulating a tsnet peer whose
// process exited without Logout), Peers still sees it as Online: true while Dial to it blocks
// until ctx expires (just like gVisor TCP SYN backoff over WireGuard/DERP).
type blackholeNode struct {
	tailnet.Node
	blackholed func(addr string) bool
}

func (b *blackholeNode) Dial(ctx context.Context, network, addr string) (net.Conn, error) {
	if b.blackholed(addr) {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	return b.Node.Dial(ctx, network, addr)
}

func TestS06BlackholedStoppedOverlordReconnects(t *testing.T) {
	fn := tailnet.NewFakeNet()
	blackholed := map[string]bool{}
	var bhMu sync.Mutex
	markBlackhole := func(n *tailnet.FakeNode) {
		a, _ := n.Self().Addr()
		bhMu.Lock()
		blackholed[a.String()] = true
		bhMu.Unlock()
	}
	isBlackholed := func(addr string) bool {
		host, _, err := net.SplitHostPort(addr)
		if err != nil {
			host = addr
		}
		bhMu.Lock()
		defer bhMu.Unlock()
		return blackholed[host]
	}

	// Start and stop 2 earlier overlords, leaving them Online: true + blackholed like tsnet without Logout.
	ovA := newSide(t, fn, "trellis-overlord-bh-a", tailnet.TagOverlord)
	if err := ovA.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	ovA.stop()
	ovA.node.SetOnline(true)
	markBlackhole(ovA.node)

	ovB := newSide(t, fn, "trellis-overlord-bh-b", tailnet.TagOverlord)
	if err := ovB.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	ovB.stop()
	ovB.node.SetOnline(true)
	markBlackhole(ovB.node)

	tsA := newSide(t, fn, "trellis-overlord-bh-tsa", tailnet.TagOverlord)
	if err := tsA.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}

	mn := newSide(t, fn, "trellis-m-bh-mn", tailnet.TagMinion)
	pin := filepath.Join(t.TempDir(), "pin.json")
	selfA := tsA.node.Self()
	addrA, _ := selfA.Addr()
	if err := realm.Export(pin, tsA.rt.ident, selfA.NodeKey, addrA.String(), selfA.Host); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(mn.dir, pin, false); err != nil {
		t.Fatal(err)
	}
	pub, err := NodePub(mn.dir)
	if err != nil {
		t.Fatal(err)
	}
	recA, err := tsA.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, pub, "bh-mn", "linux")
	if err != nil {
		t.Fatal(err)
	}
	if err := mn.start(t, realm.RoleMinion, func(c *Config) {
		c.NewNode = func(tailnet.Config) (tailnet.Node, error) {
			return &blackholeNode{Node: &reNode{FakeNode: mn.node}, blackholed: isBlackholed}, nil
		}
	}); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)

	gotPing := make(chan envelope.Envelope, 4)
	mn.rt.OnKind("node.ping", func(env envelope.Envelope, _ fleet.Msg) error { gotPing <- env; return nil })
	if _, err := tsA.rt.Send(context.Background(), "admin", SendParams{Kind: "node.ping", To: recA.NodeID, Payload: json.RawMessage(`{"nonce":"signer1"}`)}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gotPing:
	case <-time.After(5 * time.Second):
		t.Fatal("timeout waiting for signer1")
	}

	// Prepare tsB with cloned realm, stop tsA (leaving tsA Online: true + blackholed so Reconnect(cachedAddr)
	// hits a blackholed dial while tsB is not started yet).
	tsB := newSide(t, fn, "trellis-overlord-bh-tsb", tailnet.TagOverlord)
	for _, f := range []string{realm.RealmIDFile, realm.RealmKeyFile, realm.EpochFile} {
		b, err := os.ReadFile(filepath.Join(tsA.dir, realm.Dir, f))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(tsB.dir, realm.Dir), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(tsB.dir, realm.Dir, f), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	tsA.stop()
	tsA.node.SetOnline(true)
	markBlackhole(tsA.node)

	// Wait long enough for mn to enter findOverlord -> Reconnect(cachedAddr) while tsB is still down.
	time.Sleep(300 * time.Millisecond)

	if err := tsB.start(t, realm.RoleOverlord, func(c *Config) {
		c.NewNode = func(tailnet.Config) (tailnet.Node, error) {
			return &blackholeNode{Node: &reNode{FakeNode: tsB.node}, blackholed: isBlackholed}, nil
		}
	}); err != nil {
		t.Fatal(err)
	}
	recB, err := tsB.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, pub, "bh-mn", "linux")
	if err != nil {
		t.Fatal(err)
	}

	// Must link up well before 60s (even with 3 blackholed peers; without dial timeout this hangs forever).
	waitFor(t, "minion link up to tsB", func() bool {
		st, _ := mn.rt.Status(context.Background())
		return st.Link == "up" && st.Overlord == tsB.node.Self().NodeKey
	})
	if got := mn.count(t, events.KindPeerRejected); got != 0 {
		t.Fatalf("stopped/unreachable overlords produced %d peer_rejected events, want 0", got)
	}

	if _, err := tsB.rt.Send(context.Background(), "admin", SendParams{Kind: "node.ping", To: recB.NodeID, Payload: json.RawMessage(`{"nonce":"signer2"}`)}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "minion read-only on two_signers", func() bool {
		st, _ := mn.rt.Status(context.Background())
		return st.State == StateReadOnly && st.ReadOnly > 0
	})
}

func TestSecondOverlordActivePreferredOverStandby(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ovA := newSide(t, fn, "trellis-overlord-active", tailnet.TagOverlord)
	if err := ovA.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	ovB := newSide(t, fn, "trellis-overlord-standby", tailnet.TagOverlord)
	for _, f := range []string{realm.RealmIDFile, realm.RealmKeyFile, realm.EpochFile} {
		b, err := os.ReadFile(filepath.Join(ovA.dir, realm.Dir, f))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(ovB.dir, realm.Dir), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(ovB.dir, realm.Dir, f), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := ovB.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	if st := ovB.rt.RealmStatus(); st.State != string(realm.StateStandby) {
		t.Fatalf("ovB state = %s, want standby", st.State)
	}

	// Point minion's pin at the standby overlord ovB, while minion is registered on active overlord ovA.
	mn := newSide(t, fn, "trellis-m-prefer-active", tailnet.TagMinion)
	pin := filepath.Join(t.TempDir(), "pin.json")
	selfB := ovB.node.Self()
	addrB, _ := selfB.Addr()
	if err := realm.Export(pin, ovB.rt.ident, selfB.NodeKey, addrB.String(), selfB.Host); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(mn.dir, pin, false); err != nil {
		t.Fatal(err)
	}
	pub, err := NodePub(mn.dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ovA.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, pub, "m1", "linux"); err != nil {
		t.Fatal(err)
	}
	if err := mn.start(t, realm.RoleMinion, nil); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)
	ms, _ := mn.rt.Status(context.Background())
	if ms.Overlord != ovA.node.Self().NodeKey {
		t.Fatalf("minion connected to %s, want active overlord %s", ms.Overlord, ovA.node.Self().NodeKey)
	}
	if got := mn.count(t, events.KindPeerRejected); got != 0 {
		t.Fatalf("unexpected peer_rejected events (%d) for standby same-realm overlord", got)
	}
}

func TestSecondOverlordDemotedCachedOverlordSwitchesToActive(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ovA := newSide(t, fn, "trellis-overlord-dem-a", tailnet.TagOverlord)
	if err := ovA.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	mn := newSide(t, fn, "trellis-m-dem-switch", tailnet.TagMinion)
	pin := filepath.Join(t.TempDir(), "pin.json")
	selfA := ovA.node.Self()
	addrA, _ := selfA.Addr()
	if err := realm.Export(pin, ovA.rt.ident, selfA.NodeKey, addrA.String(), selfA.Host); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(mn.dir, pin, false); err != nil {
		t.Fatal(err)
	}
	pub, err := NodePub(mn.dir)
	if err != nil {
		t.Fatal(err)
	}
	recA, err := ovA.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, pub, "m1", "linux")
	if err != nil {
		t.Fatal(err)
	}
	if err := mn.start(t, realm.RoleMinion, nil); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)

	gotPing := make(chan envelope.Envelope, 8)
	mn.rt.OnKind("node.ping", func(env envelope.Envelope, _ fleet.Msg) error { gotPing <- env; return nil })
	if _, err := ovA.rt.Send(context.Background(), "admin", SendParams{Kind: "node.ping", To: recA.NodeID, Payload: json.RawMessage(`{"nonce":"before"}`)}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gotPing:
	case <-time.After(5 * time.Second):
		t.Fatal("timeout waiting for initial ping from ovA")
	}

	// Start standby ovB in the same realm and register mn on ovB too.
	ovB := newSide(t, fn, "trellis-overlord-dem-b", tailnet.TagOverlord)
	for _, f := range []string{realm.RealmIDFile, realm.RealmKeyFile, realm.EpochFile} {
		b, err := os.ReadFile(filepath.Join(ovA.dir, realm.Dir, f))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(ovB.dir, realm.Dir), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(ovB.dir, realm.Dir, f), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := ovB.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	if st := ovB.rt.RealmStatus(); st.State != string(realm.StateStandby) {
		t.Fatalf("ovB state = %s, want standby", st.State)
	}
	recB, err := ovB.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, pub, "m1", "linux")
	if err != nil {
		t.Fatal(err)
	}

	// Promote ovB -> ovA demotes while still online -> mn must leave demoted ovA and attach to ovB.
	if st, err := ovB.rt.Promote(context.Background()); err != nil || st.State != string(realm.StateActive) {
		t.Fatalf("promote ovB: %+v %v", st, err)
	}
	waitFor(t, "ovA demoted", func() bool { return !ovA.rt.ov.Active() })
	waitFor(t, "minion switched to active ovB", func() bool {
		st, _ := mn.rt.Status(context.Background())
		return st.Link == "up" && st.Overlord == ovB.node.Self().NodeKey
	})
	if _, err := ovB.rt.Send(context.Background(), "admin", SendParams{Kind: "node.ping", To: recB.NodeID, Payload: json.RawMessage(`{"nonce":"after"}`)}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gotPing:
	case <-time.After(5 * time.Second):
		t.Fatal("timeout waiting for ping from promoted ovB")
	}

	// Now force the Reconnect step-1 cached-addr path with demoted ovA in both PinStore and overlord.json
	// while Peers fails: verifyCachedConn must refuse demoted ovA (never link up on a non-active overlord,
	// never emit peer_rejected), and once Peers recovers, mn must switch cleanly to active ovB.
	mn.stop()
	ps, err := realm.OpenPinStore(mn.dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := ps.UpdateOverlord(selfA.NodeKey, addrA.String(), selfA.Host); err != nil {
		t.Fatal(err)
	}
	cache, err := tailnet.NewOverlordCache(mn.dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := cache.Save(tailnet.CachedOverlord{
		NodeKey:  selfA.NodeKey,
		RealmID:  ovA.rt.ident.RealmID(),
		Epoch:    1,
		LastAddr: addrA.String(),
		Host:     selfA.Host,
	}); err != nil {
		t.Fatal(err)
	}
	mn.node.SetPeersErr(fmt.Errorf("transient discovery outage"))
	if err := mn.start(t, realm.RoleMinion, nil); err != nil {
		t.Fatal(err)
	}
	time.Sleep(350 * time.Millisecond)
	if st, _ := mn.rt.Status(context.Background()); st.Link == "up" {
		t.Fatalf("minion linked to non-active cached overlord %s while Peers failed", st.Overlord)
	}
	mn.node.SetPeersErr(nil)
	waitFor(t, "minion recovers to active ovB", func() bool {
		st, _ := mn.rt.Status(context.Background())
		return st.Link == "up" && st.Overlord == ovB.node.Self().NodeKey
	})
	if got := mn.count(t, events.KindPeerRejected); got != 0 {
		t.Fatalf("unexpected peer_rejected events (%d) during standby/demoted failover", got)
	}

	// Also exercise Reconnect step 1 -> step 3 in a single findOverlord pass:
	// first Peers() call (FindOverlord) fails, forcing Reconnect; step 1 dials cached demoted ovA,
	// verify refuses it without peer_rejected, and step 3 (second Peers() call) connects to active ovB.
	mn.stop()
	if err := ps.UpdateOverlord(selfA.NodeKey, addrA.String(), selfA.Host); err != nil {
		t.Fatal(err)
	}
	if err := cache.Save(tailnet.CachedOverlord{
		NodeKey:  selfA.NodeKey,
		RealmID:  ovA.rt.ident.RealmID(),
		Epoch:    1,
		LastAddr: addrA.String(),
		Host:     selfA.Host,
	}); err != nil {
		t.Fatal(err)
	}
	var peerCalls atomicBoolCounter
	if err := mn.start(t, realm.RoleMinion, func(c *Config) {
		c.NewNode = func(tailnet.Config) (tailnet.Node, error) {
			return &failFirstPeersNode{Node: &reNode{FakeNode: mn.node}, failedOnce: &peerCalls}, nil
		}
	}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "minion falls through Reconnect step 1 (demoted ovA) to active ovB", func() bool {
		st, _ := mn.rt.Status(context.Background())
		return st.Link == "up" && st.Overlord == ovB.node.Self().NodeKey
	})
	if got := mn.count(t, events.KindPeerRejected); got != 0 {
		t.Fatalf("unexpected peer_rejected events (%d) on Reconnect fallback", got)
	}
}

type atomicBoolCounter struct {
	mu   sync.Mutex
	done bool
}

type failFirstPeersNode struct {
	tailnet.Node
	failedOnce *atomicBoolCounter
}

func (f *failFirstPeersNode) Peers(ctx context.Context) ([]tailnet.Peer, error) {
	f.failedOnce.mu.Lock()
	first := !f.failedOnce.done
	f.failedOnce.done = true
	f.failedOnce.mu.Unlock()
	if first {
		return nil, fmt.Errorf("injected FindOverlord Peers failure")
	}
	return f.Node.Peers(ctx)
}

// trellisd doctor reports peerapi_compiled_in (with the exact rebuild fix) when the binary still
// has Tailscale's PeerAPI server, on either role; the flag is injected so both build settings run here.
func TestDoctorPeerAPICompiledInFinding(t *testing.T) {
	setCompiled := func(t *testing.T, v bool) {
		old := peerAPICompiled
		peerAPICompiled = func() bool { return v }
		t.Cleanup(func() { peerAPICompiled = old })
	}
	hasPeerAPI := func(f []netpolicy.Finding) bool {
		for _, x := range f {
			if x.Code == CodePeerAPICompiledIn {
				if x.Fix != "rebuild with -tags ts_omit_peerapiserver" {
					t.Fatalf("peerapi finding fix = %q", x.Fix)
				}
				return true
			}
		}
		return false
	}
	ctx := context.Background()

	for _, compiled := range []bool{true, false} {
		t.Run(fmt.Sprintf("overlord_compiled_%v", compiled), func(t *testing.T) {
			setCompiled(t, compiled)
			r := &Runtime{cfg: Config{Role: realm.RoleOverlord}}
			f, err := r.Doctor(ctx)
			if err != nil {
				t.Fatalf("Doctor: %v", err)
			}
			if hasPeerAPI(f) != compiled || len(f) != map[bool]int{true: 1, false: 0}[compiled] {
				t.Fatalf("overlord findings = %+v, want peerapi finding only when compiled=%v", f, compiled)
			}
		})

		t.Run(fmt.Sprintf("minion_compiled_%v", compiled), func(t *testing.T) {
			setCompiled(t, compiled)
			fn := tailnet.NewFakeNet()
			ov := fn.AddNode(tailnet.Peer{Host: "trellis-ov", Tags: []string{"tag:trellis-overlord"}, Online: true})
			me := fn.AddNode(tailnet.Peer{Host: "trellis-mi", Tags: []string{"tag:trellis-minion"}, Online: true})
			for _, n := range []*tailnet.FakeNode{ov, me} {
				if err := n.Start(ctx); err != nil {
					t.Fatalf("Start: %v", err)
				}
				t.Cleanup(func() { _ = n.Close() })
			}
			for _, port := range []string{"443", "4443", "4222"} {
				ln, err := ov.Listen("tcp", ":"+port)
				if err != nil {
					t.Fatalf("Listen %s: %v", port, err)
				}
				t.Cleanup(func() { _ = ln.Close() })
				go func() {
					for {
						c, err := ln.Accept()
						if err != nil {
							return
						}
						_ = c.Close()
					}
				}()
			}
			r := &Runtime{cfg: Config{Role: realm.RoleMinion}, node: me}
			r.peer.Store(ov.Self())
			f, err := r.Doctor(ctx)
			if err != nil {
				t.Fatalf("Doctor: %v", err)
			}
			if hasPeerAPI(f) != compiled {
				t.Fatalf("minion findings = %+v, want peerapi finding=%v", f, compiled)
			}
			if compiled && f[0].Code != CodePeerAPICompiledIn {
				t.Fatalf("peerapi finding must come first, got %+v", f)
			}
			if want := map[bool]int{true: 1, false: 0}[compiled]; len(f) != want {
				t.Fatalf("minion findings = %+v, want %d (policy probe clean)", f, want)
			}
		})
	}
}
