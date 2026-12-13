//go:build privileged && windows

// Privileged Windows broker channel and runner test (run as LocalSystem):
//   - Asserts the real named pipe DACL SDDL created by api.ListenWithSID contains SYSTEM (SY)
//     and only the target agent SID (no Everyone/Authenticated Users/Admins).
//   - Verifies per-call SID and PID plumbing with fakes over a real Windows named pipe.
//   - Verifies WindowsRunner token identity (NT AUTHORITY\SYSTEM) under LocalSystem.
package broker_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/errs"
)

func TestPrivilegedWindowsBrokerChannelPipeDACLAndSIDPlumbing(t *testing.T) {
	tu, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatalf("GetTokenUser: %v", err)
	}
	curSID := tu.User.Sid.String()
	if curSID != "S-1-5-18" {
		t.Fatalf("privileged Windows broker test must run as LocalSystem (got SID %s)", curSID)
	}

	// Synthetic agent SID (creating a second local test user is not required).
	const fakeAgentSID = "S-1-5-21-1111111111-2222222222-3333333333-1099"

	var (
		calls       atomic.Int32
		injectedSID atomic.Value
		pidValid    atomic.Bool
	)
	injectedSID.Store(fakeAgentSID)
	pidValid.Store(true)

	srv, _ := newWinBrokerServer(t, func(p api.Peer) (string, error) {
		calls.Add(1)
		// Inspect the real peer resolved from the pipe (under LocalSystem, p.SID == S-1-5-18)
		// and also test SID plumbing with an injected fake SID if overridden.
		effSID := p.SID
		if v, ok := injectedSID.Load().(string); ok && v != "" {
			effSID = v
		}
		if effSID != fakeAgentSID {
			return "admin", nil // non-agent SID -> escalate must be refused E_FORBIDDEN
		}
		if !pidValid.Load() || p.PID <= 0 {
			return "", errs.New(errs.E_UNAUTHENTICATED, "pid is not in active agent job")
		}
		return "agent:coder", nil
	})

	pipePath := winTestPipeName("priv-broker")
	ln, err := api.ListenWithSID(pipePath, fakeAgentSID)
	if err != nil {
		t.Fatalf("ListenWithSID: %v", err)
	}
	serveWinListener(t, srv, ln)

	// LocalSystem (SY) can open the pipe; inspect the kernel DACL SDDL on the real pipe handle.
	cl := dialWinPipe(t, ln.Addr())
	sd, err := windows.GetSecurityInfo(windows.Handle(cl.f.Fd()), windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatalf("GetSecurityInfo(pipe): %v", err)
	}
	sddl := sd.String()
	t.Logf("pipe %s DACL SDDL: %s", ln.Addr(), sddl)
	if !strings.HasPrefix(sddl, "D:P") {
		t.Fatalf("pipe DACL %q is not protected (missing D:P)", sddl)
	}
	if !strings.Contains(sddl, ";SY)") || !strings.Contains(sddl, ";"+fakeAgentSID+")") {
		t.Fatalf("pipe DACL %q missing SY or agent SID %s", sddl, fakeAgentSID)
	}
	for _, unexpected := range []string{";WD)", ";AU)", ";BU)", ";BA)"} {
		if strings.Contains(sddl, unexpected) {
			t.Fatalf("pipe DACL %q unexpectedly grants access to %s", sddl, unexpected)
		}
	}

	// 1. Valid agent SID + active PID -> escalate succeeds.
	var tk broker.Ticket
	if e := cl.call("escalate", map[string]any{
		"op":            "pkg.install",
		"args":          map[string]string{"name": "jq"},
		"justification": "priv channel test",
		"wait_ms":       0,
	}, &tk); e != nil || tk.State != broker.StatePending {
		t.Fatalf("call 1 (valid fake SID): tk=%+v err=%+v", tk, e)
	}

	// 2. PID invalidated on the same open pipe -> refused on next call (per-call check).
	pidValid.Store(false)
	if e := cl.call("escalate", map[string]any{
		"op":            "pkg.install",
		"args":          map[string]string{"name": "jq"},
		"justification": "after exit",
		"wait_ms":       0,
	}, nil); e == nil || e.Data.Code != errs.E_UNAUTHENTICATED {
		t.Fatalf("call 2 (pid invalid): got %+v, want %s", e, errs.E_UNAUTHENTICATED)
	}

	// 3. Real LocalSystem SID (not fakeAgentSID) calling escalate -> refused E_FORBIDDEN.
	pidValid.Store(true)
	injectedSID.Store("") // use real p.SID = S-1-5-18
	if e := cl.call("escalate", map[string]any{
		"op":            "pkg.install",
		"args":          map[string]string{"name": "jq"},
		"justification": "system calling agent escalate",
		"wait_ms":       0,
	}, nil); e == nil || e.Data.Code != errs.E_FORBIDDEN {
		t.Fatalf("call 3 (real SY SID vs agent): got %+v, want %s", e, errs.E_FORBIDDEN)
	}

	if got := calls.Load(); got != 3 {
		t.Fatalf("Principal called %d times, want 3 (once per call)", got)
	}
}

func TestPrivilegedWindowsRunnerAsLocalSystem(t *testing.T) {
	tu, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatalf("GetTokenUser: %v", err)
	}
	if tu.User.Sid.String() != "S-1-5-18" {
		t.Fatalf("must run as LocalSystem (got %s)", tu.User.Sid.String())
	}

	dir := t.TempDir()
	stateDir := filepath.Join(dir, "state")
	signer, err := broker.LoadOrCreateNodeKey(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	trust := broker.NewTrustStore(signer)

	target := filepath.Join(dir, "system-write.txt")
	rawArgs, _ := json.Marshal(broker.FSWriteArgs{Path: target, Content: "written by SYSTEM\n"})
	act := broker.Action{Op: broker.OpFSWriteOutside, Binary: "builtin:fs.write_outside", Args: rawArgs}
	digest, err := act.Digest()
	if err != nil {
		t.Fatal(err)
	}
	g, err := signer.Sign(broker.Grant{
		GrantID:      "g-priv-win-1",
		RequestID:    "r-priv-win-1",
		ActionDigest: digest,
		NodeID:       "n-priv-win",
		Expires:      time.Now().Add(5 * time.Minute).UTC().Format(time.RFC3339Nano),
		SingleUse:    true,
		Approver:     "admin",
	})
	if err != nil {
		t.Fatal(err)
	}

	runner := &broker.WindowsRunner{Trust: trust, NodeID: "n-priv-win"}
	tr, err := runner.Run(context.Background(), g, act)
	if err != nil || tr.ExitCode != 0 {
		t.Fatalf("WindowsRunner.Run: tr=%+v err=%v", tr, err)
	}
	if !strings.EqualFold(tr.OSUser, `NT AUTHORITY\SYSTEM`) {
		t.Fatalf("Transcript.OSUser = %q, want NT AUTHORITY\\SYSTEM", tr.OSUser)
	}
	if tr.PID != os.Getpid() || tr.Exe == "" {
		t.Fatalf("Transcript identity = %+v", tr)
	}
	got, err := os.ReadFile(target)
	if err != nil || string(got) != "written by SYSTEM\n" {
		t.Fatalf("read written file: %q, %v", got, err)
	}
}
