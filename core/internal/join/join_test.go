package join

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
)

var t0 = time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)

func engine(t *testing.T) *policy.Engine {
	t.Helper()
	b, err := policy.LoadBundleFromDir(filepath.Join("..", "..", "..", "policy"))
	if err != nil {
		t.Fatal(err)
	}
	e, err := policy.NewEngine(b)
	if err != nil {
		t.Fatal(err)
	}
	return e
}

func deps(t *testing.T) Deps {
	t.Helper()
	reg, err := registry.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reg.Close() })
	reg.Now = func() time.Time { return t0 }
	return Deps{Registry: reg, Policy: engine(t), Now: func() time.Time { return t0 }}
}

type node struct {
	pub  string
	priv ed25519.PrivateKey
}

func newNode(t *testing.T) node {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return node{hex.EncodeToString(pub), priv}
}

func (n node) req(invite string) Request {
	nb := make([]byte, 16)
	rand.Read(nb)
	return Request{V: 1, NodePub: n.pub, Hostname: "body-name", OS: "linux", Arch: "amd64",
		Versions: Versions{Core: "0.7.0"}, Nonce: hex.EncodeToString(nb),
		TS: t0.Format(time.RFC3339), Invite: invite}
}

func (n node) sign(t *testing.T, r Request) string {
	t.Helper()
	s, err := Sign(r, n.priv)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func peer(key, host string, tags ...string) tailnet.Peer {
	if tags == nil {
		tags = []string{TagPending}
	}
	return tailnet.Peer{NodeKey: key, Host: host, Tags: tags, Online: true}
}

func eval(t *testing.T, d Deps, p tailnet.Peer, n node, r Request) Response {
	t.Helper()
	resp, _ := Evaluate(context.Background(), d, p, n.sign(t, r), r)
	return resp
}

func TestSignVerify(t *testing.T) {
	n := newNode(t)
	r := n.req("")
	sig := n.sign(t, r)
	if err := Verify(r, sig); err != nil {
		t.Fatal(err)
	}
	r.Arch = "arm64"
	if Verify(r, sig) == nil {
		t.Fatal("tampered body verified")
	}
	if Verify(r, "!!") == nil {
		t.Fatal("garbage signature verified")
	}
}

func TestApproveWithInviteIdentityFromPeer(t *testing.T) {
	d := deps(t)
	tok, err := d.Registry.MintInvite(context.Background(), time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	n := newNode(t)
	resp, m := Evaluate(context.Background(), d, peer("nodekey:a", "whois-host"), n.sign(t, n.req(tok)), n.req(tok))
	// The second req() gets a fresh nonce, so the signature above does not match: bad_signature.
	if resp.Outcome != Deny || resp.Reason != ReasonBadSignature {
		t.Fatalf("mismatched signature: %+v", resp)
	}
	r := n.req(tok)
	resp, m = Evaluate(context.Background(), d, peer("nodekey:a", "whois-host"), n.sign(t, r), r)
	if resp.Outcome != Approve || resp.Reason != "permit-node-join-invited" || resp.NodeID == "" || len(resp.Scopes) != 2 {
		t.Fatalf("approve: %+v", resp)
	}
	if m.Outcome != Approve || m.NodeID != resp.NodeID || m.Reason != resp.Reason || m.By == "" {
		t.Fatalf("membership: %+v", m)
	}
	row, err := d.Registry.Get(context.Background(), "nodekey:a")
	if err != nil {
		t.Fatal(err)
	}
	if row.Host != "whois-host" || row.State != registry.StateActive || row.NodePub != n.pub || row.DuplicateOf != "" {
		t.Fatalf("row: %+v", row)
	}
	if ok, _ := d.Registry.Active(context.Background(), "nodekey:a"); !ok {
		t.Fatal("approved row not active")
	}
}

func TestQuarantineWithoutInvite(t *testing.T) {
	d := deps(t)
	n := newNode(t)
	resp, m := Evaluate(context.Background(), d, peer("nodekey:q", "h"), n.sign(t, n.req("")), Request{})
	if resp.Outcome != Deny || resp.Reason != ReasonBadRequest {
		t.Fatalf("empty body: %+v", resp)
	}
	r := n.req("")
	resp, m = Evaluate(context.Background(), d, peer("nodekey:q", "h"), n.sign(t, r), r)
	if resp.Outcome != Quarantine || resp.Reason != ReasonNoRule || resp.NodeID == "" || resp.Scopes != nil {
		t.Fatalf("quarantine: %+v", resp)
	}
	if m.Outcome != Quarantine {
		t.Fatalf("membership: %+v", m)
	}
	row, _ := d.Registry.Get(context.Background(), "nodekey:q")
	if row.State != registry.StateQuarantined {
		t.Fatalf("row state %q", row.State)
	}
	if ok, _ := d.Registry.Active(context.Background(), "nodekey:q"); ok {
		t.Fatal("quarantined row is active")
	}
	// Re-join of a quarantined row stays quarantined, no event.
	r = n.req("")
	resp, m = Evaluate(context.Background(), d, peer("nodekey:q", "h"), n.sign(t, r), r)
	if resp.Outcome != Quarantine || resp.NodeID != row.NodeID || m.Outcome != "" {
		t.Fatalf("re-join quarantined: %+v %+v", resp, m)
	}
}

func TestDenyPaths(t *testing.T) {
	ctx := context.Background()
	d := deps(t)
	n := newNode(t)
	other := newNode(t)
	bound, err := d.Registry.Add(ctx, "nodekey:bound", other.pub, "bound-host", "linux")
	if err != nil {
		t.Fatal(err)
	}
	revoked := newNode(t)
	rv, _ := d.Registry.Add(ctx, "nodekey:rv", revoked.pub, "rv-host", "linux")
	if err := d.Registry.Revoke(ctx, rv.NodeID); err != nil {
		t.Fatal(err)
	}
	used, _ := d.Registry.MintInvite(ctx, time.Hour)
	if st, _ := d.Registry.ConsumeInvite(ctx, used, "n_x"); st != registry.InviteValid {
		t.Fatal(st)
	}

	stale := n.req("")
	stale.TS = t0.Add(-61 * time.Second).Format(time.RFC3339)
	future := n.req("")
	future.TS = t0.Add(61 * time.Second).Format(time.RFC3339)
	badTS := n.req("")
	badTS.TS = "yesterday"
	v2 := n.req("")
	v2.V = 2

	for _, c := range []struct {
		name   string
		p      tailnet.Peer
		signer node
		r      Request
		reason string
	}{
		{"version", peer("nodekey:n", "h"), n, v2, ReasonBadRequest},
		{"no peer key", peer("", "h"), n, n.req(""), ReasonBadRequest},
		{"wrong signer", peer("nodekey:n", "h"), other, n.req(""), ReasonBadSignature},
		{"stale ts", peer("nodekey:n", "h"), n, stale, ReasonStaleTS},
		{"future ts", peer("nodekey:n", "h"), n, future, ReasonStaleTS},
		{"bad ts", peer("nodekey:n", "h"), n, badTS, ReasonStaleTS},
		{"untagged", peer("nodekey:n", "h", "tag:other"), n, n.req(""), ReasonBadTag},
		{"tailnet key bound", peer("nodekey:bound", "h"), n, n.req(""), ReasonTailnetKeyBound},
		{"revoked key, new tailnet key", peer("nodekey:new", "rv-host"), revoked, revoked.req(""), ReasonRevokedKey},
		{"revoked key, same tailnet key", peer("nodekey:rv", "rv-host"), revoked, revoked.req(""), ReasonRevokedKey},
		{"used invite", peer("nodekey:n", "h"), n, n.req(used), "forbid-node-join-used-invite"},
	} {
		t.Run(c.name, func(t *testing.T) {
			resp, m := Evaluate(ctx, d, c.p, c.signer.sign(t, c.r), c.r)
			if resp.Outcome != Deny || resp.Reason != c.reason || resp.NodeID != "" || resp.Scopes != nil {
				t.Fatalf("got %+v, want deny %s", resp, c.reason)
			}
			if m.Outcome != Deny || m.Reason != c.reason {
				t.Fatalf("membership %+v", m)
			}
		})
	}
	if _, err := d.Registry.Get(ctx, "nodekey:n"); err == nil {
		t.Fatal("a denied join created a row")
	}
	if b, _ := d.Registry.GetByID(ctx, bound.NodeID); b.NodePub != other.pub {
		t.Fatal("bound row changed")
	}
}

func TestReplayedNonce(t *testing.T) {
	d := deps(t)
	n := newNode(t)
	r := n.req("")
	sig := n.sign(t, r)
	if resp, _ := Evaluate(context.Background(), d, peer("nodekey:r", "h"), sig, r); resp.Outcome != Quarantine {
		t.Fatalf("first: %+v", resp)
	}
	resp, m := Evaluate(context.Background(), d, peer("nodekey:r", "h"), sig, r)
	if resp.Outcome != Deny || resp.Reason != ReasonReplayedNonce || m.Reason != ReasonReplayedNonce {
		t.Fatalf("replay: %+v", resp)
	}
}

func TestIdempotentRejoinOfManualRow(t *testing.T) {
	ctx := context.Background()
	d := deps(t)
	n := newNode(t)
	manual, err := d.Registry.Add(ctx, "nodekey:m", n.pub, "m-host", "windows")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		r := n.req("") // no invite needed
		resp, m := Evaluate(ctx, d, peer("nodekey:m", "m-host", TagMinion), n.sign(t, r), r)
		if resp.Outcome != Approve || resp.NodeID != manual.NodeID || len(resp.Scopes) != 2 {
			t.Fatalf("re-join %d: %+v", i, resp)
		}
		if m.Outcome != "" {
			t.Fatalf("re-join %d recorded an event: %+v", i, m)
		}
	}
	rows, _ := d.Registry.List(ctx)
	if len(rows) != 1 {
		t.Fatalf("rows = %d", len(rows))
	}
	// After a key rotation the old key stays valid during the grace period.
	nn := newNode(t)
	if err := d.Registry.RotateKey(ctx, manual.NodeID, nn.pub, 10*time.Minute); err != nil {
		t.Fatal(err)
	}
	r := n.req("")
	if resp, _ := Evaluate(ctx, d, peer("nodekey:m", "m-host"), n.sign(t, r), r); resp.Outcome != Approve {
		t.Fatalf("old key in grace: %+v", resp)
	}
}

func TestReinstallFlaggedDuplicate(t *testing.T) {
	ctx := context.Background()
	d := deps(t)
	old := newNode(t)
	oldRow, _ := d.Registry.Add(ctx, "nodekey:old", old.pub, "box", "linux")
	if err := d.Registry.SetState(ctx, oldRow.NodeID, registry.StateRevoked, "revoked by admin"); err != nil {
		t.Fatal(err)
	}
	tok, _ := d.Registry.MintInvite(ctx, time.Hour)
	n := newNode(t)
	r := n.req(tok)
	r.Hostname = "something-else" // body hostname never identity
	resp, _ := Evaluate(ctx, d, peer("nodekey:new", "box"), n.sign(t, r), r)
	if resp.Outcome != Approve {
		t.Fatalf("reinstall: %+v", resp)
	}
	row, _ := d.Registry.GetByID(ctx, resp.NodeID)
	if row.DuplicateOf != oldRow.NodeID || row.Host != "box" {
		t.Fatalf("new row: %+v", row)
	}
	if o, _ := d.Registry.GetByID(ctx, oldRow.NodeID); o.State != registry.StateRevoked {
		t.Fatalf("old row: %+v", o)
	}
	hosts, _ := d.Registry.ByHost(ctx, "something-else")
	if len(hosts) != 0 {
		t.Fatal("body hostname used as host")
	}
}

func TestInviteRacedByTwoJoins(t *testing.T) {
	ctx := context.Background()
	d := deps(t)
	tok, _ := d.Registry.MintInvite(ctx, time.Hour)
	var wg sync.WaitGroup
	out := make([]Response, 8)
	for i := range out {
		n := newNode(t)
		r := n.req(tok)
		sig := n.sign(t, r)
		key := "nodekey:race" + string(rune('0'+i))
		wg.Add(1)
		go func() {
			defer wg.Done()
			out[i], _ = Evaluate(ctx, d, peer(key, "race-host"), sig, r)
		}()
	}
	wg.Wait()
	approves := 0
	for _, r := range out {
		switch {
		case r.Outcome == Approve:
			approves++
		case r.Outcome == Deny && r.Reason == "forbid-node-join-used-invite":
		default:
			t.Fatalf("unexpected %+v", r)
		}
	}
	if approves != 1 {
		t.Fatalf("approves = %d", approves)
	}
}

// The join golden cases drive the same engine Evaluate uses; Evaluate maps permit/forbid/ask to approve/deny/quarantine.
func TestJoinGoldenCases(t *testing.T) {
	e := engine(t)
	files, _ := filepath.Glob(filepath.Join("..", "..", "..", "policy", "golden", "*join*.json"))
	if len(files) < 4 {
		t.Fatalf("join golden files: %v", files)
	}
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		var g struct {
			Request  policy.Request `json:"request"`
			Expected struct {
				Decision policy.Effect `json:"decision"`
			} `json:"expected"`
		}
		if err := json.Unmarshal(b, &g); err != nil {
			t.Fatal(err)
		}
		if got := e.Decide(g.Request).Effect; got != g.Expected.Decision {
			t.Fatalf("%s: %s, want %s", filepath.Base(f), got, g.Expected.Decision)
		}
	}
	// Each effect through Evaluate: permit (invite valid), forbid (invite used, minion tag, duplicate host), ask (none).
	ctx := context.Background()
	d := deps(t)
	tok, _ := d.Registry.MintInvite(ctx, time.Hour)
	a, b, c := newNode(t), newNode(t), newNode(t)
	ra, rb, rc := a.req(tok), b.req(tok), c.req("")
	if r := eval(t, d, peer("nodekey:ga", "g"), a, ra); r.Outcome != Approve {
		t.Fatalf("permit: %+v", r)
	}
	if r := eval(t, d, peer("nodekey:gb", "g", TagMinion), b, rb); r.Outcome != Deny || r.Reason != "forbid-node-join-used-invite" {
		t.Fatalf("forbid: %+v", r)
	}
	if r := eval(t, d, peer("nodekey:gc", "g"), c, rc); r.Outcome != Quarantine {
		t.Fatalf("ask: %+v", r)
	}
	if row, _ := d.Registry.Get(ctx, "nodekey:gc"); row.DuplicateOf == "" {
		t.Fatal("same-host quarantine not flagged duplicate_of")
	}
}
