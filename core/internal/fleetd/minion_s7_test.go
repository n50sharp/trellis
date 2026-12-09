package fleetd

// T082 minion tests (spec 007 scenarios 1, 3 to 7) on tailnet.FakeNet with the in-process natsx server.
// The overlord join endpoint is test-only (made with core/internal/join), served next to the real front door.

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/join"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/tailnet"
)

type idleLn struct {
	net.Listener
	done chan struct{}
	once sync.Once
}

func (l *idleLn) Accept() (net.Conn, error) { <-l.done; return nil, net.ErrClosed }
func (l *idleLn) Close() error              { l.once.Do(func() { close(l.done) }); return nil }

// fdNode serves h on the overlord's :4443 instead of the runtime's own front door.
type fdNode struct {
	*reNode
	h http.Handler
}

func (n *fdNode) Listen(network, addr string) (net.Listener, error) {
	ln, err := n.reNode.Listen(network, addr)
	if err != nil || addr != ":"+PortFrontDoor {
		return ln, err
	}
	go func() { _ = http.Serve(ln, n.h) }()
	return &idleLn{Listener: ln, done: make(chan struct{})}, nil
}

// sniffNode records the NATS CONNECT auth_token of the minion and strips it, so the sprint-6 overlord
// (which knows no credential tokens yet) admits the connection by WhoIs and registry.
type sniffNode struct {
	*reNode
	mu     sync.Mutex
	tokens []string
}

func (n *sniffNode) Dial(ctx context.Context, network, addr string) (net.Conn, error) {
	c, err := n.reNode.Dial(ctx, network, addr)
	if err != nil || !strings.HasSuffix(addr, ":"+PortNATS) {
		return c, err
	}
	return &sniffConn{Conn: c, n: n}, nil
}

func (n *sniffNode) connects() []string {
	n.mu.Lock()
	defer n.mu.Unlock()
	return slices.Clone(n.tokens)
}

type sniffConn struct {
	net.Conn
	n    *sniffNode
	done bool
}

func (c *sniffConn) Write(b []byte) (int, error) {
	i := bytes.Index(b, []byte("\r\n"))
	var m map[string]any
	if c.done || !bytes.HasPrefix(b, []byte("CONNECT ")) || i < 0 || json.Unmarshal(b[8:i], &m) != nil {
		return c.Conn.Write(b)
	}
	c.done = true
	tok, _ := m["auth_token"].(string)
	c.n.mu.Lock()
	c.n.tokens = append(c.n.tokens, tok)
	c.n.mu.Unlock()
	delete(m, "auth_token")
	nb, _ := json.Marshal(m)
	if _, err := c.Conn.Write(append(append([]byte("CONNECT "), nb...), b[i:]...)); err != nil {
		return 0, err
	}
	return len(b), nil
}

type joinSrv struct {
	ov           *side
	rt           atomic.Pointer[Runtime]
	key          ed25519.PrivateKey // realm key
	ttl          time.Duration
	outcome      atomic.Value
	forbidInvite atomic.Bool
	joins        atomic.Int32
	invite       atomic.Value
}

func (j *joinSrv) issue(id, tk, pub string) cred.Credential {
	rt := j.rt.Load()
	c, _, err := cred.Issue(j.key, cred.Credential{NodeID: id, TailnetKey: tk, NodePub: pub, Scopes: DefaultScopes,
		Realm: rt.ident.RealmID(), Epoch: rt.ident.Epoch()}, j.ttl)
	if err != nil {
		panic(err)
	}
	return c
}

func (j *joinSrv) ServeHTTP(w http.ResponseWriter, q *http.Request) {
	var req join.Request
	if json.NewDecoder(q.Body).Decode(&req) != nil || join.Verify(req, q.Header.Get(join.SignatureHeader)) != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"outcome": join.Deny, "reason": join.ReasonBadSignature})
		return
	}
	j.joins.Add(1)
	j.invite.Store(req.Invite)
	p, err := j.ov.node.WhoIs(q.Context(), q.RemoteAddr)
	reg := j.rt.Load().reg
	switch out, _ := j.outcome.Load().(string); {
	case err != nil:
		writeJSON(w, http.StatusForbidden, map[string]string{"outcome": join.Deny, "reason": "whois"})
	case req.Invite != "" && j.forbidInvite.Load():
		writeJSON(w, http.StatusForbidden, map[string]string{"outcome": join.Deny, "reason": "used_invite"})
	case out == join.Approve:
		n, err := reg.Get(q.Context(), p.NodeKey)
		if err != nil {
			n, _ = reg.Add(q.Context(), p.NodeKey, req.NodePub, p.Host, req.OS)
		}
		_ = j.rt.Load().ensureNode(q.Context(), n.NodeID) // as GET /v1/node does: streams and sender key
		j.rt.Load().syncNodes(q.Context())
		writeJSON(w, http.StatusOK, map[string]any{"outcome": out, "reason": "invite_valid", "node_id": n.NodeID,
			"scopes": DefaultScopes, "credential": j.issue(n.NodeID, p.NodeKey, req.NodePub)})
	case out == join.Quarantine:
		writeJSON(w, http.StatusAccepted, map[string]string{"outcome": out, "reason": "no_invite"})
	default:
		writeJSON(w, http.StatusForbidden, map[string]string{"outcome": join.Deny, "reason": "used_invite"})
	}
}

type s7 struct {
	fn *tailnet.FakeNet
	ov *side
	js *joinSrv
}

func newS7(t *testing.T, outcome string, ttl time.Duration) *s7 {
	t.Helper()
	s := &s7{fn: tailnet.NewFakeNet()}
	s.ov = newSide(t, s.fn, "trellis-overlord-o", tailnet.TagOverlord)
	s.js = &joinSrv{ov: s.ov, ttl: ttl}
	s.js.outcome.Store(outcome)
	mux := http.NewServeMux()
	mux.Handle("POST /v1/join", s.js)
	mux.HandleFunc("/", func(w http.ResponseWriter, q *http.Request) { s.js.rt.Load().frontDoor().ServeHTTP(w, q) })
	if err := s.ov.start(t, realm.RoleOverlord, func(c *Config) {
		c.NewNode = func(tailnet.Config) (tailnet.Node, error) {
			return &fdNode{reNode: &reNode{FakeNode: s.ov.node}, h: mux}, nil
		}
	}); err != nil {
		t.Fatal(err)
	}
	s.js.rt.Store(s.ov.rt)
	b, err := os.ReadFile(filepath.Join(s.ov.dir, "realm", realm.RealmKeyFile))
	seed, _ := hex.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || len(seed) != ed25519.SeedSize {
		t.Fatalf("realm key: %v", err)
	}
	s.js.key = ed25519.NewKeyFromSeed(seed)
	return s
}

// minion pins a fresh minion (tag:trellis-pending), writes its invite and auth key files and starts it.
func (s *s7) minion(t *testing.T, mod func(*Config)) (*side, *sniffNode) {
	t.Helper()
	mn := newSide(t, s.fn, "trellis-m-a", join.TagPending)
	pin := filepath.Join(t.TempDir(), "pin.json")
	self := s.ov.node.Self()
	addr, _ := self.Addr()
	if err := realm.Export(pin, s.ov.rt.ident, self.NodeKey, addr.String(), self.Host); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(mn.dir, pin, false); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(mn.dir, "fleetd"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, v := range map[string]string{inviteFile: "inv-1", "authkey": "tskey-auth-test"} {
		if err := os.WriteFile(filepath.Join(mn.dir, "fleetd", name), []byte(v), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	sn := &sniffNode{reNode: &reNode{FakeNode: mn.node}}
	if err := mn.start(t, realm.RoleMinion, func(c *Config) {
		c.NewNode = func(tailnet.Config) (tailnet.Node, error) { return sn, nil }
		c.Tailnet.AuthKey = filepath.Join(mn.dir, "fleetd", "authkey")
		if mod != nil {
			mod(c)
		}
	}); err != nil {
		t.Fatal(err)
	}
	return mn, sn
}

func waitState(t *testing.T, mn *side, want string) {
	t.Helper()
	waitFor(t, "minion state "+want, func() bool { st, _ := mn.rt.Status(context.Background()); return st.State == want })
}

func gone(t *testing.T, p string) {
	t.Helper()
	if _, err := os.Stat(p); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("%s still present: %v", filepath.Base(p), err)
	}
}

func now3339() string { return time.Now().UTC().Format(time.RFC3339) }

func TestS7JoinApproveLinksUp(t *testing.T) {
	s := newS7(t, join.Approve, time.Hour)
	mn, sn := s.minion(t, nil)
	gone(t, filepath.Join(mn.dir, "fleetd", "authkey")) // removed once tsnet is logged in
	waitUp(t, mn)
	if inv, _ := s.js.invite.Load().(string); inv != "inv-1" || s.js.joins.Load() != 1 {
		t.Fatalf("join invite %q joins %d", inv, s.js.joins.Load())
	}
	gone(t, mn.rt.fpath(inviteFile))
	c, err := cred.LoadCred(mn.dir)
	if err != nil || c.NodeID != selfID(mn) || c.NodeID == "" {
		t.Fatalf("cred %+v %v", c, err)
	}
	if b, _ := os.ReadFile(mn.rt.fpath(scopesFile)); string(b) != `["view","pause_kill"]` {
		t.Fatalf("scopes.json %s", b)
	}
	if toks := sn.connects(); len(toks) != 1 || toks[0] != "" {
		t.Fatalf("NATS token without RequireCred: %q", toks)
	}
}

func TestS7RequireCredTokenAndRenewal(t *testing.T) {
	s := newS7(t, join.Approve, 2*time.Second)
	var renews atomic.Int32
	s.ov.rt.OnKind("cred.renew", func(env envelope.Envelope, m fleet.Msg) error {
		n, err := s.ov.rt.reg.GetByID(context.Background(), env.Sender)
		if err != nil {
			return err
		}
		renews.Add(1)
		return s.ov.rt.Link().Reply(env, m, "cred.renew.reply", map[string]any{"ok": true, "ts": now3339(),
			"credential": s.js.issue(n.NodeID, n.TailnetNodeKey, n.NodePub)})
	})
	mn, sn := s.minion(t, func(c *Config) { c.RequireCred = true })
	waitUp(t, mn)
	first, _ := cred.LoadCred(mn.dir)
	waitFor(t, "two renewals", func() bool { return renews.Load() >= 2 })
	waitUp(t, mn)
	toks := sn.connects()
	if len(toks) != 1 || !strings.HasPrefix(toks[0], "tc1.") {
		t.Fatalf("connects %q (link dropped or no credential token)", toks)
	}
	if got, err := cred.Verify(toks[0], s.js.key.Public().(ed25519.PublicKey), first.IssuedAt); err != nil || got.NodeID != selfID(mn) {
		t.Fatalf("presented token %+v %v", got, err)
	}
	if c, _ := cred.LoadCred(mn.dir); !c.Expires.After(first.Expires) {
		t.Fatalf("cred.json not renewed: %v <= %v", c.Expires, first.Expires)
	}
	// A refused renewal drops the session.
	s.ov.rt.OnKind("cred.renew", func(env envelope.Envelope, m fleet.Msg) error {
		return s.ov.rt.Link().Reply(env, m, "cred.renew.reply", map[string]any{"ok": false, "reason": "revoked", "ts": now3339()})
	})
	waitFor(t, "session dropped", func() bool { return !mn.rt.up.Load() || len(sn.connects()) > 1 })
}

func TestS7QuarantineWaitsThenActive(t *testing.T) {
	s := newS7(t, join.Quarantine, time.Hour)
	mn, sn := s.minion(t, nil)
	waitState(t, mn, StateQuarantined)
	time.Sleep(600 * time.Millisecond)
	if len(sn.connects()) != 0 || s.js.joins.Load() != 1 {
		t.Fatalf("quarantined minion used NATS (%d) or re-joined (%d)", len(sn.connects()), s.js.joins.Load())
	}
	if _, err := os.Stat(mn.rt.fpath(inviteFile)); err != nil {
		t.Fatalf("invite removed on quarantine: %v", err)
	}
	// trellisd node approve at the console: the row becomes active and GET /v1/node answers.
	if _, err := s.ov.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, mn.rt.NodePubHex(), "a", "linux"); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)
	gone(t, mn.rt.fpath(inviteFile))
}

func TestS7QuarantineApproveDeletesInviteWithRequireCred(t *testing.T) {
	s := newS7(t, join.Quarantine, time.Hour)
	mn, _ := s.minion(t, func(c *Config) { c.RequireCred = true })
	waitState(t, mn, StateQuarantined)
	s.js.forbidInvite.Store(true)
	s.js.outcome.Store(join.Approve)
	if _, err := s.ov.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, mn.rt.NodePubHex(), "a", "linux"); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)
	gone(t, mn.rt.fpath(inviteFile))
	if inv, _ := s.js.invite.Load().(string); inv != "" {
		t.Fatalf("spent invite re-sent on post-quarantine re-join: %q", inv)
	}
	if c, err := cred.LoadCred(mn.dir); err != nil || c.NodeID != selfID(mn) {
		t.Fatalf("missing credential after quarantine->approve: %+v %v", c, err)
	}
}

func TestS7DenyStops(t *testing.T) {
	s := newS7(t, join.Deny, time.Hour)
	mn, sn := s.minion(t, nil)
	waitState(t, mn, StateDenied)
	time.Sleep(600 * time.Millisecond)
	if s.js.joins.Load() != 1 || len(sn.connects()) != 0 {
		t.Fatalf("denied minion retried: joins %d connects %d", s.js.joins.Load(), len(sn.connects()))
	}
	gone(t, mn.rt.fpath(inviteFile))
}

func rotateHandler(s *side, ok *atomic.Bool) fleet.KindHandler {
	return func(env envelope.Envelope, m fleet.Msg) error {
		var rr cred.RotationRequest
		_ = json.Unmarshal(env.Payload, &rr)
		rr.NodeID = env.Sender
		if !ok.Load() || cred.VerifyRotation(rr, time.Now()) != nil {
			return s.rt.Link().Reply(env, m, "key.rotate.reply", map[string]any{"ok": false, "reason": "refused", "ts": now3339()})
		}
		ctx := context.Background()
		if err := s.rt.reg.RotateKey(ctx, env.Sender, rr.NewPub, 10*time.Minute); err != nil {
			return err
		}
		s.rt.syncNodes(ctx)
		return s.rt.Link().Reply(env, m, "key.rotate.reply", map[string]any{"ok": true, "ts": now3339()})
	}
}

func TestS7KeyRotationSwitchAndRollback(t *testing.T) {
	ov, mn := fleetPair(t, tailnet.NewFakeNet())
	var ok atomic.Bool
	ov.rt.OnKind("key.rotate", rotateHandler(ov, &ok))
	old, oldFile := mn.rt.NodePubHex(), mn.rt.fpath("node.key")
	before, _ := os.ReadFile(oldFile)
	if err := mn.rt.RotateKey(context.Background()); err == nil {
		t.Fatal("refused rotation succeeded")
	}
	if after, _ := os.ReadFile(oldFile); !bytes.Equal(after, before) || mn.rt.NodePubHex() != old {
		t.Fatal("rollback did not restore the old key")
	}
	gone(t, oldFile+".old")
	ok.Store(true)
	if err := mn.rt.RotateKey(context.Background()); err != nil {
		t.Fatal(err)
	}
	gone(t, oldFile+".old")
	if pub, _ := NodePub(mn.dir); pub == old || pub != mn.rt.NodePubHex() {
		t.Fatalf("key not switched: file %s link %s old %s", pub, mn.rt.NodePubHex(), old)
	}
	// The overlord now knows only the new key: a hello sealed by it arrives.
	ch, cancel := ov.rt.Subscribe([]string{"hello"})
	defer cancel()
	if _, err := mn.rt.Send(context.Background(), "admin", SendParams{Kind: "hello",
		Payload: json.RawMessage(`{"node_id":"x","os":"linux","versions":{"core":"t"}}`)}); err != nil {
		t.Fatal(err)
	}
	select {
	case d := <-ch:
		if d.From != selfID(mn) {
			t.Fatalf("hello from %q", d.From)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("hello sealed by the new key not accepted")
	}
}

func TestS7CrashRecoveryKeyRotation(t *testing.T) {
	sendHello := func(t *testing.T, ov, mn *side) {
		t.Helper()
		ch, cancel := ov.rt.Subscribe([]string{"hello"})
		defer cancel()
		if _, err := mn.rt.Send(context.Background(), "admin", SendParams{Kind: "hello",
			Payload: json.RawMessage(`{"node_id":"x","os":"linux","versions":{"core":"t"}}`)}); err != nil {
			t.Fatal(err)
		}
		select {
		case d := <-ch:
			if d.From != selfID(mn) {
				t.Fatalf("hello from %q", d.From)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("hello not accepted after crash recovery")
		}
	}
	for _, tc := range []struct {
		name      string
		preRotate bool
		ok        bool
		wantNew   bool
	}{
		{name: "resends_and_commits_when_overlord_never_confirmed", ok: true, wantNew: true},
		{name: "rolls_back_when_overlord_refuses", ok: false, wantNew: false},
		{name: "keeps_new_key_when_overlord_already_confirmed_past_grace", preRotate: true, wantNew: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var ovMod func(*Config)
			if tc.preRotate {
				ovMod = func(c *Config) { c.HeartbeatS = 1; c.Heartbeat = Heartbeats(nil, nil) }
			}
			ov, mn := fleetPair(t, tailnet.NewFakeNet(), ovMod)
			var ok atomic.Bool
			ok.Store(tc.ok)
			ov.rt.OnKind("key.rotate", rotateHandler(ov, &ok))
			oldPub := mn.rt.NodePubHex()
			id := selfID(mn)
			mn.stop()

			_, newK, err := ed25519.GenerateKey(rand.Reader)
			if err != nil {
				t.Fatal(err)
			}
			newPub := hex.EncodeToString(newK.Public().(ed25519.PublicKey))
			if err := cred.WriteKeyAtomic(mn.dir, newK); err != nil {
				t.Fatal(err)
			}
			if tc.preRotate {
				if err := ov.rt.reg.RotateKey(context.Background(), id, newPub, -time.Minute); err != nil {
					t.Fatal(err)
				}
				ov.rt.syncNodes(context.Background())
			}
			if err := mn.start(t, realm.RoleMinion, ovMod); err != nil {
				t.Fatal(err)
			}
			waitUp(t, mn)
			wantPub := oldPub
			if tc.wantNew {
				wantPub = newPub
			}
			waitFor(t, "pending key resolved", func() bool {
				_, err := os.Stat(mn.rt.fpath(cred.KeyFile + ".old"))
				return errors.Is(err, fs.ErrNotExist)
			})
			pub, err := NodePub(mn.dir)
			if err != nil || pub != wantPub || mn.rt.NodePubHex() != wantPub {
				t.Fatalf("after recovery: file=%s mem=%s want=%s err=%v", pub, mn.rt.NodePubHex(), wantPub, err)
			}
			sendHello(t, ov, mn)
		})
	}
}

func TestS7KeyRotationWhenDue(t *testing.T) {
	s := newS7(t, join.Approve, time.Hour)
	var ok atomic.Bool
	ok.Store(true)
	s.ov.rt.OnKind("key.rotate", rotateHandler(s.ov, &ok))
	mn, _ := s.minion(t, func(c *Config) {
		pub, err := NodePub(c.StateDir)
		meta, _ := json.Marshal(map[string]any{"pub": pub, "created": time.Now().Add(-91 * 24 * time.Hour).UTC()})
		if err != nil || os.WriteFile(filepath.Join(c.StateDir, "fleetd", cred.MetaFile), meta, 0o600) != nil {
			t.Fatal(err)
		}
		c.KeyRotateDays = 90
	})
	first := mn.rt.NodePubHex()
	waitUp(t, mn)
	waitFor(t, "rotation of a 91-day-old key", func() bool { p, _ := NodePub(mn.dir); return p != first && p == mn.rt.NodePubHex() })
}

func TestS7RevokeStopsReconnects(t *testing.T) {
	ov, mn := fleetPair(t, tailnet.NewFakeNet())
	id := selfID(mn)
	if err := ov.rt.Link().Broadcast("sys.revoke", map[string]string{"node_id": "someone-else", "reason": "x", "ts": now3339()}); err != nil {
		t.Fatal(err)
	}
	// sys.revoke is a plain (non-durable) broadcast and the minion reports its link "up" right after
	// nc.Subscribe without a round trip (minion.go session), so a broadcast sent just after waitUp can
	// reach the server before the minion's SUB and be dropped (seen on Ryzen: 15 s timeout here).
	// Re-send the idempotent revoke until the minion reports it instead of relying on the first one.
	revoke := func() {
		if err := ov.rt.Link().Broadcast("sys.revoke", map[string]string{"node_id": id, "reason": "stolen laptop", "ts": now3339()}); err != nil {
			t.Fatal(err)
		}
	}
	revoke()
	last := time.Now()
	waitFor(t, "minion state "+StateRevoked, func() bool {
		if st, _ := mn.rt.Status(context.Background()); st.State == StateRevoked {
			return true
		}
		if time.Since(last) > 250*time.Millisecond {
			revoke()
			last = time.Now()
		}
		return false
	})
	waitFor(t, "link down", func() bool { st, _ := mn.rt.Status(context.Background()); return st.Link == "down" })
	if b, _ := os.ReadFile(mn.rt.fpath(revokedFile)); strings.TrimSpace(string(b)) != "stolen laptop" {
		t.Fatalf("revoked file %q", b)
	}
	time.Sleep(500 * time.Millisecond)
	if mn.rt.up.Load() {
		t.Fatal("revoked minion reconnected")
	}
	mn.stop()
	if err := mn.start(t, realm.RoleMinion, nil); err != nil {
		t.Fatal(err)
	}
	time.Sleep(500 * time.Millisecond)
	if st, _ := mn.rt.Status(context.Background()); st.State != StateRevoked || st.Link != "down" {
		t.Fatalf("after restart %+v", st)
	}
}

func TestS7ScopesAndStop(t *testing.T) {
	ov, mn := fleetPair(t, tailnet.NewFakeNet(), func(c *Config) {
		c.Stop, _ = stop.NewStore(stop.Config{StateDir: c.StateDir, Ledger: c.Ledger.(*ledger.Writer)})
	})
	id := selfID(mn)
	outOfScope := func() int {
		evs, _ := mn.led.Read(1, 100000)
		n := 0
		for _, e := range evs {
			if e.Kind == events.KindPeerRejected && strings.Contains(string(e.Payload), ReasonOutOfScope) {
				n++
			}
		}
		return n
	}
	// Narrow this node to no scopes, then a view-scoped command must be refused (obj.* needs no scope: a
	// delivery to a view-only node must arrive, spec 007 decision 6).
	mn.rt.saveScopes([]string{})
	if err := ov.rt.Link().SendTo("node.ping", id, map[string]string{"nonce": "s7"}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "out_of_scope refusal", func() bool { return outOfScope() == 1 })
	if err := ov.rt.Link().SendTo("scope.set", id, map[string]any{"scopes": []string{"view", "pause_kill", "work"}, "ts": now3339()}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "scope.set stored", func() bool {
		b, _ := os.ReadFile(mn.rt.fpath(scopesFile))
		return strings.Contains(string(b), "work")
	})
	if err := ov.rt.Link().SendTo("node.pause", id, map[string]string{"reason": "test"}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "pause reaches the local stop", func() bool { st, _ := mn.rt.cfg.Stop.Status(); return st.Local && !st.KillInflight })
	if err := ov.rt.Link().SendTo("node.kill", id, map[string]string{"reason": "test"}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "kill reaches the local stop", func() bool { st, _ := mn.rt.cfg.Stop.Status(); return st.Local && st.KillInflight })
	if err := ov.rt.Link().SendTo("node.ping", id, map[string]string{"nonce": "s7b"}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	if n := outOfScope(); n != 1 {
		t.Fatalf("view kind still refused after scope.set: %d", n)
	}
}
