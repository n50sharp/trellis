// Tests for the broker, budget and helper wiring of trellisd serve.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
)

// TestMain lets the test binary act as `trellisd helper`, so the default HelperRunner (os.Executable +
// "helper") runs the real helper code path in a child.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "helper" {
		os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
	}
	os.Exit(m.Run())
}

type fixedDecider struct{ effect policy.Effect }

func (f fixedDecider) Decide(policy.Request) policy.Decision {
	return policy.Decision{Effect: f.effect, Reasons: []string{}, PolicyIDs: []string{"test"}, BundleVersion: "v1"}
}

func TestHelperSubcommand(t *testing.T) {
	var out, errb bytes.Buffer
	if code := run([]string{"helper", "extra"}, &out, &errb); code != 2 {
		t.Fatalf("extra args: %d", code)
	}
	helperStdin = strings.NewReader(`{"trust_store":"` + filepath.ToSlash(filepath.Join(t.TempDir(), "none.json")) + `","node_id":"n"}`)
	defer func() { helperStdin = os.Stdin }()
	if code := run([]string{"helper"}, &out, &errb); code != 0 {
		t.Fatalf("helper exit %d: %s", code, errb.String())
	}
	var resp broker.HelperResponse
	if err := json.Unmarshal(out.Bytes(), &resp); err != nil || resp.Error == nil || resp.Error.Code != errs.E_UNAVAILABLE {
		t.Fatalf("response %s: %v", out.String(), err)
	}
}

func TestServeBrokerEscalations(t *testing.T) {
	for _, effect := range []policy.Effect{policy.Ask, policy.Permit} {
		t.Run(string(effect), func(t *testing.T) { testServeBroker(t, effect) })
	}
}

func testServeBroker(t *testing.T, effect policy.Effect) {
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	bs, err := blob.New(filepath.Join(dir, "blobs"))
	if err != nil {
		t.Fatal(err)
	}
	var principal atomic.Value
	principal.Store("agent:coder")
	srv := &api.Server{Ledger: w, Blobs: bs, NodeID: "n-test", Principal: func(api.Peer) (string, error) { return principal.Load().(string), nil }}
	ctx, cancel := context.WithCancel(context.Background())
	ws := filepath.Join(dir, "workspaces")
	b, err := serveBroker(ctx, srv, w, brokerSetup{StateDir: filepath.Join(dir, "state"), NodeID: "n-test",
		Policy: fixedDecider{effect}, DenyRoots: []string{ws}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "state", "broker", broker.TrustStoreFile)); err != nil || b.Signer == nil {
		t.Fatalf("trust store not published: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "state", broker.ApprovalKeyFile)); err != nil {
		t.Fatalf("node approval key not in the vault directory: %v", err)
	}
	epFlag, ep := testCtlEndpoint(t)
	ln, err := api.Listen(ep)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	defer func() { cancel(); _ = ln.Close(); <-done }()
	sock, pipe := ep, ""
	if epFlag == "--pipe" {
		sock, pipe = "", ep
	}
	call := func(as, method string, params any) broker.Ticket {
		t.Helper()
		principal.Store(as)
		var tk broker.Ticket
		if err := callCoreRPC(sock, pipe, method, params, &tk); err != nil {
			t.Fatalf("%s as %s: %v", method, as, err)
		}
		return tk
	}

	target := filepath.Join(t.TempDir(), "motd")
	args, _ := json.Marshal(broker.FSWriteArgs{Path: target, Content: "hello\n"})
	wait := 5000
	if effect == policy.Ask {
		wait = 0
	}
	tk := call("agent:coder", "escalate", broker.EscalateParams{Op: broker.OpFSWriteOutside, Args: args,
		Justification: "write motd", SessionID: "s1", WaitMS: &wait})
	if effect == policy.Ask {
		if tk.State != broker.StatePending {
			t.Fatalf("ask: %+v", tk)
		}
		// An agent cannot decide; the admin can.
		principal.Store("agent:coder")
		if err := callCoreRPC(sock, pipe, "approvals.decide", api.ApprovalsDecideParams{ID: tk.RequestID, Decision: "approve"}, nil); err == nil {
			t.Fatal("agent approved its own request")
		}
		tk = call("admin", "approvals.decide", api.ApprovalsDecideParams{ID: tk.RequestID, Decision: "approve"})
	}
	want := broker.StateDone
	if runtime.GOOS == "windows" {
		want = broker.StateFailed // the Windows helper table is a stub
	}
	if tk.State != want || tk.Result == nil || tk.GrantID == "" {
		t.Fatalf("final ticket: %+v", tk)
	}
	if runtime.GOOS != "windows" {
		if got, _ := os.ReadFile(target); string(got) != "hello\n" {
			t.Fatalf("helper did not write: %q", got)
		}
	} else if !strings.Contains(tk.Result.Error, errs.E_UNAVAILABLE) && !strings.Contains(tk.Result.Error, "not available") {
		t.Fatalf("windows error: %+v", tk.Result)
	}

	evs, err := w.Read(1, 0)
	if err != nil {
		t.Fatal(err)
	}
	var kinds []string
	for _, ev := range evs {
		kinds = append(kinds, ev.Kind)
	}
	got := strings.Join(kinds, ",")
	for _, k := range []string{"escalation", "grant_used"} {
		if !strings.Contains(got, k) {
			t.Fatalf("ledger %s lacks %s", got, k)
		}
	}
	if effect == policy.Ask && !strings.Contains(got, "approval_requested") || effect == policy.Ask && !strings.Contains(got, "approval_decided") {
		t.Fatalf("ask ledger %s lacks approval records", got)
	}
	// The ledger still verifies after the broker's appends.
	if err := w.Verify(1); err != nil {
		t.Fatalf("ledger verify: %v", err)
	}
}

func TestServeBudget(t *testing.T) {
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	h := &egress.Handler{}
	srv := &api.Server{Ledger: w, HTTP: h}
	cfg := filepath.Join(dir, "core.toml")
	os.WriteFile(cfg, []byte("[budget]\nagent_daily_usd = 5.0\nnode_monthly_usd = 100.0\n"), 0o600)
	bc, err := budget.LoadConfig(cfg)
	if err != nil {
		t.Fatal(err)
	}
	b, err := serveBudget(srv, w, bc, dir)
	if err != nil || b == nil || srv.Budget != b || h.Budget == nil {
		t.Fatalf("budget wiring: %v", err)
	}
	if b.DayLimit("coder") != 5.0 {
		t.Fatalf("day limit %v", b.DayLimit("coder"))
	}
	// missing file = defaults; a broken file is an error
	if bc, err = budget.LoadConfig(filepath.Join(dir, "absent.toml")); err != nil {
		t.Fatalf("missing config: %v", err)
	}
	if _, err := serveBudget(&api.Server{Ledger: w}, w, bc, dir); err != nil {
		t.Fatalf("missing config: %v", err)
	}
	os.WriteFile(cfg, []byte("[budget]\nagent_daily_usd = lots\n"), 0o600)
	if _, err := budget.LoadConfig(cfg); err == nil {
		t.Fatal("broken config accepted")
	}
}
