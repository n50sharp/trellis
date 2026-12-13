package broker

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/policy"
)

// helperStubArg makes the test binary act as `trellisd helper` (TestMain in runner_test.go).
const helperStubArg = "broker-helper-stub"

func helperStub() int { return ServeHelper(context.Background(), os.Stdin, os.Stdout) }

func newHelper(t *testing.T, stateDir string) *HelperRunner {
	return &HelperRunner{Exe: testExe(t), Args: []string{helperStubArg}, StateDir: stateDir, NodeID: "n-test", Timeout: 20 * time.Second}
}

func TestTrustStoreFileRoundTrip(t *testing.T) {
	s, err := LoadOrCreateNodeKey(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "trust.json")
	if err := WriteTrustStore(p, NewTrustStore(s)); err != nil {
		t.Fatal(err)
	}
	ts, err := LoadTrustStore(p)
	if err != nil {
		t.Fatal(err)
	}
	if k, ok := ts.key(s.KeyID); !ok || !k.Equal(s.Public()) {
		t.Fatal("key lost in round trip")
	}
	os.WriteFile(p, []byte(`{"keys":{}}`), 0o600)
	if _, err := LoadTrustStore(p); codeOf(err) != errs.E_UNAVAILABLE {
		t.Fatalf("empty trust store: %v", err)
	}
}

// The broker runs an approved action through a real helper child process (the test binary re-executed as
// the helper); the child re-verifies the grant from the trust store file and refuses a replay on its own.
func TestHelperRunnerThroughBroker(t *testing.T) {
	e := newEnv(t, policy.Ask)
	state := filepath.Join(e.dir, "state")
	h := newHelper(t, state)
	s, err := New(Config{StateDir: state, NodeID: "n-test", Policy: fakeDecider{policy.Ask}, Recorder: e.rec, Blobs: e.blobs,
		Runner: h, Resolver: FileResolver{Commands: DefaultCommands()}, Now: e.clk.Now})
	if err != nil {
		t.Fatal(err)
	}
	if err := h.PublishTrust(s.Trust); err != nil {
		t.Fatal(err)
	}
	target := abs(t, "motd")
	tk, err := s.Escalate(ctx(), "agent:coder", escParams(OpFSWriteOutside, FSWriteArgs{Path: target, Content: "hello\n"}, 0))
	if err != nil || tk.State != StatePending {
		t.Fatalf("escalate: %+v %v", tk, err)
	}
	dt, err := s.Decide(ctx(), "admin", tk.RequestID, true, "")
	if err != nil || dt.State != StateDone || dt.Result == nil || dt.Result.ExitCode != 0 {
		t.Fatalf("decide: %+v %v", dt, err)
	}
	if b, _ := os.ReadFile(target); string(b) != "hello\n" {
		t.Fatalf("content %q", b)
	}
	got := e.records(t, tk.Digest)
	if got[len(got)-2].Kind != "grant_used" || got[len(got)-1].State != StateDone {
		t.Fatalf("records %v", got)
	}

	// The same grant sent straight to the helper again: refused by the helper's own table.
	r, _ := s.store.Get(tk.RequestID)
	g, _ := s.Signer.Sign(Grant{GrantID: dt.GrantID, RequestID: tk.RequestID, ActionDigest: tk.Digest, NodeID: "n-test",
		Expires: time.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano), SingleUse: true, Approver: "admin"})
	os.Remove(target)
	if _, err := h.Run(ctx(), g, r.Action()); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("helper replay: %v", err)
	}
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatal("replay wrote the file")
	}

	// exec.raw through the helper: argv only, transcript from the child.
	exe := testExe(t)
	a := Action{Op: OpExecRaw, Args: rawJSON(ExecRawArgs{Argv: []string{exe, fakeCmdArg, "exit=4"}})}
	a.Binary = exe
	a.BinarySHA256, _ = HashFile(exe)
	d, _ := a.Digest()
	g, _ = s.Signer.Sign(Grant{GrantID: "g-raw", RequestID: "r-raw", ActionDigest: d, NodeID: "n-test",
		Expires: time.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano), SingleUse: true, Approver: "admin"})
	tr, err := h.Run(ctx(), g, a)
	if err != nil || tr.ExitCode != 4 || tr.PID <= 0 || tr.Exe != exe || tr.OSUser == "" || !strings.Contains(string(tr.Stdout), "args=exit=4") {
		t.Fatalf("exec.raw via helper: %+v %v", tr, err)
	}
	// a changed argument under the same grant is refused by the helper
	a.Args = rawJSON(ExecRawArgs{Argv: []string{exe, fakeCmdArg, "exit=0"}})
	g.GrantID = "g-raw2"
	g, _ = s.Signer.Sign(g)
	if _, err := h.Run(ctx(), g, a); codeOf(err) != errs.E_FORBIDDEN {
		t.Fatalf("changed arg: %v", err)
	}
}

func TestHelperRunnerFailures(t *testing.T) {
	// no trust store published
	h := newHelper(t, t.TempDir())
	a := Action{Op: OpFSWriteOutside, Binary: "builtin:fs.write_outside", Args: rawJSON(FSWriteArgs{Path: abs(t, "f"), Content: "x"})}
	if _, err := h.Run(ctx(), Grant{}, a); codeOf(err) != errs.E_UNAVAILABLE {
		t.Fatalf("no trust store: %v", err)
	}
	// a helper binary that does not speak the protocol
	h.Args = []string{fakeCmdArg}
	if _, err := h.Run(ctx(), Grant{}, a); codeOf(err) != errs.E_INTERNAL {
		t.Fatalf("bad helper: %v", err)
	}
	// a helper that hangs
	h.Args, h.Timeout = []string{fakeCmdArg, "sleep=1500ms"}, 200*time.Millisecond
	if _, err := h.Run(ctx(), Grant{}, a); codeOf(err) != errs.E_TIMEOUT {
		t.Fatalf("hung helper: %v", err)
	}
}

func TestHelperRunnerDenyRoots(t *testing.T) {
	e := newEnv(t, policy.Permit)
	state := filepath.Join(e.dir, "state")
	deny := t.TempDir()
	h := newHelper(t, state)
	h.DenyRoots = []string{deny}
	s, err := New(Config{StateDir: state, NodeID: "n-test", Policy: fakeDecider{policy.Permit}, Recorder: e.rec, Blobs: e.blobs,
		Runner: h, Resolver: FileResolver{Commands: DefaultCommands()}, Now: e.clk.Now})
	if err != nil {
		t.Fatal(err)
	}
	if err := h.PublishTrust(s.Trust); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(deny, "sub", "motd")
	tk, err := s.Escalate(ctx(), "agent:coder", escParams(OpFSWriteOutside, FSWriteArgs{Path: target, Content: "nope"}, 0))
	if err != nil || tk.State != StateFailed || tk.Result == nil || !strings.Contains(tk.Result.Error, errs.E_FORBIDDEN) {
		t.Fatalf("deny root via helper: tk=%+v err=%v", tk, err)
	}
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatal("denied helper write created target")
	}
}
