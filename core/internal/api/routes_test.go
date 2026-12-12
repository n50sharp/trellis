// Golden route list (v1.2.0 N4): every core.v1 method with its permissions (docs/spec/05-design.md
// section 2.2), the answer it gives to absent, null, empty and unknown-field params, and the error for an
// unknown method. Written against the four-layer dispatch and kept unchanged when the route table replaced it.
package api

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/release"
)

// goldenPerms is every method with its callers in table order: X aux, G agent, P plugin, A admin.
var goldenPerms = map[string]string{
	"core.hello": "XGPA", "health.ping": "XG", "ledger.append": "XG", "ledger.read": "XGA",
	"ledger.query": "XGA", "ledger.subscribe": "X", "ledger.head": "XGA", "ledger.verify": "XA",
	"ledger.redact": "A", "audit.export": "A", "blob.put": "XGP", "blob.get": "XGPA",
	"policy.decide": "XG", "policy.status": "XGA", "escalate": "G", "escalation.status": "GXA",
	"escalation.consume": "X", "approvals.list": "A", "approvals.show": "A", "approvals.decide": "A",
	"net.request": "GPX", "secret.list": "XGA", "secret.put": "A", "secret.rotate": "A",
	"secret.revoke": "A", "proc.launch": "X", "pane.cdp": "X", "pane.open": "GX",
	"pane.snapshot": "GX", "pane.act": "GX", "pane.lease": "GX", "pane.list": "GX",
	"pane.canvas_show": "GX", "proc.signal": "XA", "proc.list": "XA", "bus.attach": "X",
	"bus.connect": "G", "profile.create": "X", "profile.delete": "X", "fleet.send": "XA",
	"fleet.request": "XA", "fleet.subscribe": "XA", "fleet.status": "XGA", "policy.check": "XA",
	"policy.versions": "XA", "release.apply": "X", "term.run": "X", "fleet.invites": "X",
	"provider.setup": "X", "backup.run": "XA", "backup.status": "XA", "realm.status": "XA",
	"realm.promote": "A", "fleet.doctor": "A", "node.list": "A", "node.approve": "A",
	"node.revoke": "A", "node.scope_set": "A", "fleet.send_object": "XA", "release.status": "XA",
	"release.stage": "A", "release.activate": "A", "release.rollback": "A", "release.quarantine": "A",
	"gate.run": "X", "gate.report": "X", "stop.status": "XGA", "stop.set": "A",
	"stop.clear": "A", "node.restart": "XA", "telemetry.flight_recorder": "XA",
	"identity.verify_assertion": "X", "sign.verify": "X", "live.publish": "X", "live.subscribe": "X",
	"live.reply": "X", "budget.status": "GA", "budget.set": "A",
}

// goldenParams is each method's answer, on routeProbeServer, to params absent | null | {} | {"zz_unknown":1} | []:
// "ok" or "<error code>/<JSON-RPC code>".
var goldenParams = map[string]string{
	"approvals.decide":          "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"approvals.list":            "ok | ok | ok | ok | E_BAD_REQUEST/-32602",
	"approvals.show":            "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_NOT_FOUND/-32000 | E_NOT_FOUND/-32000 | E_BAD_REQUEST/-32602",
	"audit.export":              "ok | ok | ok | ok | E_BAD_REQUEST/-32602",
	"backup.run":                "E_BAD_REQUEST/-32000 | E_BAD_REQUEST/-32000 | E_BAD_REQUEST/-32000 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"backup.status":             "ok | ok | ok | ok | ok",
	"blob.get":                  "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"blob.put":                  "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | ok | ok | E_BAD_REQUEST/-32602",
	"budget.set":                "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"budget.status":             "ok | ok | ok | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"bus.attach":                "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"bus.connect":               "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"core.hello":                "ok | ok | ok | ok | E_BAD_REQUEST/-32602",
	"escalate":                  "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"escalation.consume":        "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"escalation.status":         "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_NOT_FOUND/-32000 | E_NOT_FOUND/-32000 | E_BAD_REQUEST/-32602",
	"fleet.doctor":              "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"fleet.invites":             "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"fleet.request":             "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"fleet.send":                "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"fleet.send_object":         "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"fleet.status":              "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"fleet.subscribe":           "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"gate.report":               "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"gate.run":                  "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"health.ping":               "ok | ok | ok | ok | E_BAD_REQUEST/-32602",
	"identity.verify_assertion": "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"ledger.append":             "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"ledger.head":               "ok | ok | ok | ok | ok",
	"ledger.query":              "ok | ok | ok | ok | E_BAD_REQUEST/-32602",
	"ledger.read":               "ok | ok | ok | ok | E_BAD_REQUEST/-32602",
	"ledger.redact":             "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"ledger.subscribe":          "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"ledger.verify":             "ok | ok | ok | ok | E_BAD_REQUEST/-32602",
	"live.publish":              "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"live.reply":                "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"live.subscribe":            "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"net.request":               "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"node.approve":              "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"node.list":                 "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"node.restart":              "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"node.revoke":               "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"node.scope_set":            "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"pane.act":                  "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"pane.canvas_show":          "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"pane.cdp":                  "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"pane.lease":                "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"pane.list":                 "E_BAD_REQUEST/-32000 | E_BAD_REQUEST/-32000 | E_BAD_REQUEST/-32000 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"pane.open":                 "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"pane.snapshot":             "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"policy.check":              "E_INTERNAL/-32000 | E_INTERNAL/-32000 | E_INTERNAL/-32000 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"policy.decide":             "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"policy.status":             "ok | ok | ok | ok | ok",
	"policy.versions":           "E_INTERNAL/-32000 | E_INTERNAL/-32000 | E_INTERNAL/-32000 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"proc.launch":               "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"proc.list":                 "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"proc.signal":               "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"profile.create":            "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"profile.delete":            "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"provider.setup":            "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"realm.promote":             "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"realm.status":              "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000",
	"release.activate":          "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"release.apply":             "E_INTERNAL/-32000 | E_INTERNAL/-32000 | E_INTERNAL/-32000 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
	"release.quarantine":        "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"release.rollback":          "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"release.stage":             "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"release.status":            "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"secret.list":               "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"secret.put":                "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"secret.revoke":             "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"secret.rotate":             "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"sign.verify":               "E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601 | E_NOT_FOUND/-32601",
	"stop.clear":                "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_BAD_REQUEST/-32602",
	"stop.set":                  "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_BAD_REQUEST/-32602",
	"stop.status":               "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_BAD_REQUEST/-32602",
	"telemetry.flight_recorder": "E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_UNAVAILABLE/-32000 | E_BAD_REQUEST/-32602",
	"term.run":                  "E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602 | E_BAD_REQUEST/-32602",
}

func permString(ps []PrincipalType) string {
	var b strings.Builder
	for _, p := range ps {
		b.WriteString(string(p))
	}
	return b.String()
}

func TestRoutesGoldenPermissions(t *testing.T) {
	got := map[string]string{}
	for m, ps := range MethodPermissions {
		got[m] = permString(ps)
	}
	for m, want := range goldenPerms {
		if got[m] != want {
			t.Errorf("%s: permissions %q, want %q", m, got[m], want)
		}
	}
	for m := range got {
		if _, ok := goldenPerms[m]; !ok {
			t.Errorf("%s: method not in the golden list", m)
		}
	}
	if len(OpPermissions) != 1 || permString(OpPermissions["escalate"]["app.act"]) != "X" || len(OpPermissions["escalate"]) != 1 {
		t.Errorf("OpPermissions = %v, want only escalate/app.act -> X", OpPermissions)
	}
}

// probePrincipal is an allowed caller of a method (aux first, then admin, agent, plugin) and one that is not.
func probePrincipal(perms string) (allowed, denied string) {
	names := []struct{ pt, name string }{{"X", "aux"}, {"A", "admin"}, {"G", "agent:coder"}, {"P", "plugin:p"}}
	for _, n := range names {
		if strings.Contains(perms, n.pt) {
			if allowed == "" {
				allowed = n.name
			}
		} else if denied == "" {
			denied = n.name
		}
	}
	return allowed, denied
}

type noRunner struct{}

func (noRunner) Run(context.Context, broker.Grant, broker.Action) (broker.Transcript, error) {
	return broker.Transcript{}, nil
}

// routeProbeServer has a real ledger, policy, blob store, budget, broker and state dir; every other subsystem is off.
// The pane dial fails, so pane tools decode their params before they answer.
func routeProbeServer(t *testing.T, eng *policy.Engine, principal string) *Server {
	t.Helper()
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test01")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	bs, err := blob.New(filepath.Join(dir, "blobs"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := budget.Open(w, budget.Options{OverridesPath: filepath.Join(dir, "budget.json")})
	if err != nil {
		t.Fatal(err)
	}
	rec, err := audit.NewRecorder(w)
	if err != nil {
		t.Fatal(err)
	}
	br, err := broker.New(broker.Config{StateDir: filepath.Join(dir, "state"), NodeID: "n-test01", Recorder: rec,
		Blobs: bs, Runner: noRunner{}, Resolver: broker.FileResolver{}})
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{
		Ledger:    w,
		Policy:    eng,
		Blobs:     bs,
		Budget:    b,
		NodeID:    "n-test01",
		Principal: func(Peer) (string, error) { return principal, nil },
		Tail: TailConfig{StateDir: filepath.Join(dir, "state"), ReleaseInit: func() (*release.Manager, []ed25519.PublicKey, error) {
			return nil, nil, errors.New("no release slots in this test")
		}},
		PaneDial: func(context.Context) (net.Conn, error) { return nil, errors.New("no pane controller in this test") },
	}
	s.RegisterBroker(br)
	return s
}

func probeOutcome(t *testing.T, s *Server, method, params string) string {
	t.Helper()
	req := map[string]any{"jsonrpc": "2.0", "id": 1, "method": method}
	if params != "" {
		req["params"] = json.RawMessage(params)
	}
	line, _ := json.Marshal(req)
	resp := s.handleLine(context.Background(), Peer{PID: 1}, line)
	if resp.Error == nil {
		return "ok"
	}
	code := ""
	if resp.Error.Data != nil {
		code = string(resp.Error.Data.Code)
	}
	return fmt.Sprintf("%s/%d", code, resp.Error.Code)
}

func TestRoutesGoldenParams(t *testing.T) {
	eng, err := policy.LoadBundleFromDir(filepath.Join("..", "..", "..", "policy"))
	if err != nil {
		t.Fatal(err)
	}
	engine, err := policy.NewEngine(eng)
	if err != nil {
		t.Fatal(err)
	}
	methods := make([]string, 0, len(goldenPerms))
	for m := range goldenPerms {
		methods = append(methods, m)
	}
	sort.Strings(methods)
	got := map[string]string{}
	for _, m := range methods {
		allowed, denied := probePrincipal(goldenPerms[m])
		s := routeProbeServer(t, engine, allowed)
		var outs []string
		for _, p := range []string{"", "null", "{}", `{"zz_unknown":1}`, "[]"} {
			outs = append(outs, probeOutcome(t, s, m, p))
		}
		got[m] = strings.Join(outs, " | ")
		if denied != "" {
			if out := probeOutcome(t, routeProbeServer(t, engine, denied), m, "{}"); out != "E_FORBIDDEN/-32000" {
				t.Errorf("%s as %s: %s, want E_FORBIDDEN/-32000", m, denied, out)
			}
		}
	}
	if len(goldenParams) != len(methods) {
		t.Errorf("golden params list has %d methods, want %d", len(goldenParams), len(methods))
	}
	for _, m := range methods {
		if got[m] != goldenParams[m] {
			t.Errorf("%s: params answers %q, want %q", m, got[m], goldenParams[m])
		}
	}
}

func TestRoutesUnknownMethod(t *testing.T) {
	s := &Server{Principal: func(Peer) (string, error) { return "admin", nil }}
	resp := s.handleLine(context.Background(), Peer{PID: 1}, []byte(`{"jsonrpc":"2.0","id":1,"method":"no.such.method","params":{}}`))
	if resp.Error == nil || resp.Error.Code != rpcCodeMethodNotFound || resp.Error.Data == nil ||
		resp.Error.Data.Code != "E_NOT_FOUND" || resp.Error.Message != `E_NOT_FOUND: unknown method "no.such.method"` {
		t.Fatalf("unknown method: %+v", resp.Error)
	}
}
