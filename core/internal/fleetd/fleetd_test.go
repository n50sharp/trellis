package fleetd

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/natsx"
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
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-"+host)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	return &side{dir: dir, node: fn.AddNode(tailnet.Peer{Host: host, Tags: []string{tag}, Online: true}), led: w}
}

func (s *side) start(t *testing.T, role realm.Role, mod func(*Config)) error {
	t.Helper()
	cfg := Config{StateDir: s.dir, LedgerNode: "n-" + s.node.Self().Host, Role: role, Ledger: s.led,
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
	mn = newSide(t, fn, "trellis-m-a", tailnet.TagMinion)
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
	if _, err := ov.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, pub, "a", "linux"); err != nil {
		t.Fatal(err)
	}
	if err := mn.start(t, realm.RoleMinion, mod); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)
	return ov, mn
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
