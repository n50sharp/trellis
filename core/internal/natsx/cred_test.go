package natsx

import (
	"crypto/ed25519"
	"crypto/rand"
	"net"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"trellis.dev/core/internal/cred"
)

// Credential admission (spec 007 design decision 7, T081 step 3) and Disconnect (revoke, sweep).
func TestCredAdmissionAndDisconnect(t *testing.T) {
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	_, other, _ := ed25519.GenerateKey(rand.Reader)
	f := newFakeNet()
	f.register("nk-a", "n_a", true)
	f.register("nk-b", "n_b", true)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Start(Config{StateDir: t.TempDir(), Listener: ln, WhoIs: f.whois, Lookup: f.lookup, RequireCred: true}); err == nil {
		t.Fatal("RequireCred without RealmPub started")
	}
	s, err := Start(Config{StateDir: t.TempDir(), Listener: ln, WhoIs: f.whois, Lookup: f.lookup, OnReject: f.onReject,
		RequireCred: true, RealmPub: pub})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Shutdown)
	issue := func(k ed25519.PrivateKey, id, tk string, at time.Time, ttl time.Duration) string {
		_, tok, err := cred.Issue(k, cred.Credential{NodeID: id, TailnetKey: tk, Realm: "r_x", Epoch: 1, IssuedAt: at}, ttl)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	connect := func(nodeKey, id, tok string) (*nats.Conn, error) {
		nc, err := nats.Connect("nats://"+s.Addr().String(), nats.SetCustomDialer(dialer{f, ident{nodeKey, []string{TagPending}}}),
			nats.NoReconnect(), nats.Timeout(3*time.Second), nats.Token(tok), nats.CustomInboxPrefix(InboxPrefix(id)))
		if err == nil {
			t.Cleanup(nc.Close)
		}
		return nc, err
	}
	now := time.Now()
	for _, c := range []struct{ name, tok, reason string }{
		{"no token", "", RejectCredMissing},
		{"wrong signer", issue(other, "n_a", "nk-a", now, time.Hour), RejectCredInvalid},
		{"another node's credential", issue(key, "n_b", "nk-b", now, time.Hour), RejectCredInvalid},
		{"empty tailnet_key", issue(key, "n_a", "", now, time.Hour), RejectCredInvalid},
		{"expired", issue(key, "n_a", "nk-a", now.Add(-2*time.Hour), time.Hour), RejectCredExpired},
	} {
		if _, err := connect("nk-a", "n_a", c.tok); err == nil {
			t.Fatalf("%s: admitted", c.name)
		}
		if !f.rejected(c.reason) {
			t.Fatalf("%s: no %s reject", c.name, c.reason)
		}
	}
	a, err := connect("nk-a", "n_a", issue(key, "n_a", "nk-a", now, time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	b, err := connect("nk-b", "n_b", issue(key, "n_b", "nk-b", now, 2*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	aExt, err := connect("nk-a", "n_a", issue(key, "n_a", "nk-a", now, 2*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	s.ExtendCred("n_a", now.Add(time.Hour))
	internal, err := s.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer internal.Close()
	if n := s.Disconnect(func(c Client) bool { return c.NodeID == "n_a" && c.Expires.Before(now.Add(30*time.Minute)) }); n != 0 {
		t.Fatalf("disconnected %d extended clients of n_a", n)
	}
	if n := s.Disconnect(func(c Client) bool { return c.NodeID == "n_a" }); n != 2 {
		t.Fatalf("disconnected %d clients of n_a, want 2", n)
	}
	waitClosed(t, a)
	waitClosed(t, aExt)
	aExt2, err := connect("nk-a", "n_a", issue(key, "n_a", "nk-a", now, 2*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	s.ExtendCred("n_a", now.Add(time.Hour))
	expired := func(c Client) bool { return !c.Expires.IsZero() && time.Now().After(c.Expires) }
	deadline := time.Now().Add(10 * time.Second)
	for s.Disconnect(expired) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("expired credential never swept")
		}
		time.Sleep(100 * time.Millisecond)
	}
	waitClosed(t, b)
	if aExt2.IsClosed() {
		t.Fatal("extended client was closed by expiry sweep")
	}
	if !internal.IsConnected() {
		t.Fatal("internal overlord client was disconnected")
	}
}

func waitClosed(t *testing.T, nc *nats.Conn) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !nc.IsClosed() {
		if time.Now().After(deadline) {
			t.Fatal("client still connected")
		}
		time.Sleep(20 * time.Millisecond)
	}
}
