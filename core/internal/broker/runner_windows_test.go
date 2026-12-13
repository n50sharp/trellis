//go:build windows

package broker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

func codeOfWin(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func signTestAction(t *testing.T, stateDir, nodeID string, a Action) (*TrustStore, Grant) {
	t.Helper()
	signer, err := LoadOrCreateNodeKey(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	digest, err := a.Digest()
	if err != nil {
		t.Fatal(err)
	}
	g, err := signer.Sign(Grant{
		GrantID:      "g-win-1",
		RequestID:    "r-win-1",
		ActionDigest: digest,
		NodeID:       nodeID,
		Expires:      time.Now().Add(5 * time.Minute).UTC().Format(time.RFC3339Nano),
		SingleUse:    true,
		Approver:     "admin",
	})
	if err != nil {
		t.Fatal(err)
	}
	return NewTrustStore(signer), g
}

func TestWindowsPlatformCommandsAndEnv(t *testing.T) {
	t.Setenv("TRELLIS_SECRET_SHOULD_NOT_INHERIT", "leaked")
	t.Setenv("TEMP", `C:\CustomTemp`)

	cmds := winCommands()
	if cmds.ServiceRestartBin != `C:\Windows\System32\sc.exe` {
		t.Fatalf("ServiceRestartBin = %q", cmds.ServiceRestartBin)
	}
	if cmds.PkgInstallBin != "winget.exe" {
		t.Fatalf("PkgInstallBin = %q", cmds.PkgInstallBin)
	}

	steps, err := cmds.ServiceRestart("Spooler")
	if err != nil || len(steps) != 2 {
		t.Fatalf("ServiceRestart: %+v, %v", steps, err)
	}
	if steps[0].Binary != `C:\Windows\System32\sc.exe` || !slices.Equal(steps[0].Args, []string{"stop", "Spooler"}) {
		t.Fatalf("step[0] = %+v", steps[0])
	}
	if steps[1].Binary != `C:\Windows\System32\sc.exe` || !slices.Equal(steps[1].Args, []string{"start", "Spooler"}) {
		t.Fatalf("step[1] = %+v", steps[1])
	}
	if _, err := cmds.ServiceRestart("bad;name"); err == nil {
		t.Fatal("accepted invalid service name")
	}

	pkgStep, err := cmds.PkgInstall("Git.Git", "")
	if err != nil {
		t.Fatalf("PkgInstall: %v", err)
	}
	wantPkgArgs := []string{
		"install", "--id", "Git.Git", "--exact", "--silent",
		"--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity",
	}
	if pkgStep.Binary != "winget.exe" || !slices.Equal(pkgStep.Args, wantPkgArgs) {
		t.Fatalf("pkgStep = %+v, want args %v", pkgStep, wantPkgArgs)
	}
	pkgVer, err := cmds.PkgInstall("Git.Git", "2.47.0")
	if err != nil || !slices.Equal(pkgVer.Args, append(wantPkgArgs, "--version", "2.47.0")) {
		t.Fatalf("pkgVer = %+v, %v", pkgVer, err)
	}

	env := platformEnv()
	if len(env) != 2 {
		t.Fatalf("platformEnv = %v, want exactly 2 vars", env)
	}
	if !strings.HasPrefix(env[0], "SystemRoot=") {
		t.Fatalf("env[0] = %q, want SystemRoot=...", env[0])
	}
	root := strings.TrimPrefix(env[0], "SystemRoot=")
	if env[1] != "PATH="+root+`\System32` {
		t.Fatalf("env[1] = %q, want PATH=%s\\System32", env[1], root)
	}
	for _, kv := range env {
		if strings.Contains(kv, "TRELLIS_SECRET") || strings.HasPrefix(kv, "TEMP=") {
			t.Fatalf("inherited variable leaked into platformEnv: %q", kv)
		}
	}
}

func TestWindowsCommandTableExecutionInjected(t *testing.T) {
	t.Setenv("TRELLIS_LEAK_ENV", "nope")
	stateDir := filepath.Join(t.TempDir(), "state")

	type call struct {
		step CommandStep
		env  []string
	}
	var calls []call
	fakeExec := func(_ context.Context, step CommandStep, env []string, _ string, stdout, _ io.Writer) (int, int, error) {
		calls = append(calls, call{step: step, env: env})
		_, _ = fmt.Fprintf(stdout, "ran %s %v\n", step.Binary, step.Args)
		return 777, 0, nil
	}

	// service.restart via injected Exec (uses real sc.exe for binary digest if present, else custom resolver)
	if _, err := os.Stat(scExePath); err == nil {
		scSha, err := HashFile(scExePath)
		if err != nil {
			t.Fatal(err)
		}
		rawArgs, _ := json.Marshal(ServiceRestartArgs{Name: "Spooler"})
		act := Action{Op: OpServiceRestart, Binary: scExePath, BinarySHA256: scSha, Args: rawArgs}
		trust, g := signTestAction(t, stateDir, "n-win", act)
		runner := &WindowsRunner{Trust: trust, NodeID: "n-win", Exec: fakeExec}
		tr, err := runner.Run(context.Background(), g, act)
		if err != nil || tr.ExitCode != 0 || tr.PID != 777 || len(calls) != 2 {
			t.Fatalf("service.restart: tr=%+v err=%v calls=%+v", tr, err, calls)
		}
		if !slices.Equal(calls[0].step.Args, []string{"stop", "Spooler"}) ||
			!slices.Equal(calls[1].step.Args, []string{"start", "Spooler"}) {
			t.Fatalf("service.restart steps: %+v", calls)
		}
	}

	// pkg.install via injected Exec: never installs anything real.
	calls = nil
	pkgArgs, _ := json.Marshal(PkgInstallArgs{Name: "jq"})
	pkgAct := Action{Op: OpPkgInstall, Binary: "builtin:pkg.install", Args: pkgArgs}
	trust, g := signTestAction(t, stateDir, "n-win", pkgAct)
	runner := &WindowsRunner{Trust: trust, NodeID: "n-win", Exec: fakeExec}
	tr, err := runner.Run(context.Background(), g, pkgAct)
	if err != nil || tr.ExitCode != 0 || tr.PID != 777 || len(calls) != 1 {
		t.Fatalf("pkg.install: tr=%+v err=%v calls=%+v", tr, err, calls)
	}
	wantPkg := []string{
		"install", "--id", "jq", "--exact", "--silent",
		"--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity",
	}
	if !slices.Equal(calls[0].step.Args, wantPkg) {
		t.Fatalf("pkg.install args = %v, want %v", calls[0].step.Args, wantPkg)
	}
	if len(calls[0].env) != 2 || !strings.HasPrefix(calls[0].env[0], "SystemRoot=") || !strings.HasPrefix(calls[0].env[1], "PATH=") {
		t.Fatalf("pkg.install env = %v", calls[0].env)
	}

	// exec.raw rejects non-.exe and UNC paths.
	nonExe := filepath.Join(t.TempDir(), "script.bat")
	if err := os.WriteFile(nonExe, []byte("@echo hi\r\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	batSha, err := HashFile(nonExe)
	if err != nil {
		t.Fatal(err)
	}
	batArgs, _ := json.Marshal(ExecRawArgs{Argv: []string{nonExe}})
	batAct := Action{Op: OpExecRaw, Binary: nonExe, BinarySHA256: batSha, Args: batArgs}
	trust, g = signTestAction(t, stateDir, "n-win", batAct)
	calls = nil
	if _, err := runner.Run(context.Background(), g, batAct); codeOfWin(err) != errs.E_BAD_REQUEST || len(calls) != 0 {
		t.Fatalf("non-.exe exec.raw: err=%v calls=%d", err, len(calls))
	}
	if err := validateWindowsExecRaw([]string{`\\server\share\tool.exe`}); codeOfWin(err) != errs.E_BAD_REQUEST {
		t.Fatalf("UNC path accepted: %v", err)
	}
}

func TestWindowsFSWriteOutsideAtomicAndReparseReject(t *testing.T) {
	base := t.TempDir()
	target := filepath.Join(base, "sub", "out.txt")
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		t.Fatal(err)
	}

	stateDir := filepath.Join(t.TempDir(), "state")
	runWrite := func(p, content string) error {
		raw, _ := json.Marshal(FSWriteArgs{Path: p, Content: content})
		act := Action{Op: OpFSWriteOutside, Binary: "builtin:fs.write_outside", Args: raw}
		trust, g := signTestAction(t, stateDir, "n-win", act)
		runner := &WindowsRunner{Trust: trust, NodeID: "n-win"}
		_, err := runner.Run(context.Background(), g, act)
		return err
	}

	if err := runWrite(target, "first\n"); err != nil {
		t.Fatalf("first write: %v", err)
	}
	if err := runWrite(target, "second\n"); err != nil {
		t.Fatalf("overwrite: %v", err)
	}
	got, err := os.ReadFile(target)
	if err != nil || string(got) != "second\n" {
		t.Fatalf("read back = %q, %v", got, err)
	}

	// Reject writing through an NTFS directory junction (works without SeCreateSymbolicLinkPrivilege).
	realDest := filepath.Join(base, "real-dest")
	if err := os.MkdirAll(realDest, 0o700); err != nil {
		t.Fatal(err)
	}
	junction := filepath.Join(base, "junc")
	if out, err := exec.Command("cmd.exe", "/c", "mklink", "/J", junction, realDest).CombinedOutput(); err != nil {
		t.Fatalf("mklink /J: %v (%s)", err, out)
	}
	t.Cleanup(func() { _ = os.Remove(junction) })

	juncTarget := filepath.Join(junction, "escaped.txt")
	if err := runWrite(juncTarget, "escape"); codeOfWin(err) != errs.E_FORBIDDEN {
		t.Fatalf("junction escape: err=%v, want E_FORBIDDEN", err)
	}
	if _, err := os.Stat(filepath.Join(realDest, "escaped.txt")); !os.IsNotExist(err) {
		t.Fatal("junction write touched target directory")
	}

	// Reject symlink if this process is allowed to create symlinks.
	symTarget := filepath.Join(base, "sym.txt")
	if err := os.Symlink(target, symTarget); err == nil {
		if err := runWrite(symTarget, "escape"); codeOfWin(err) != errs.E_FORBIDDEN {
			t.Fatalf("symlink overwrite: err=%v, want E_FORBIDDEN", err)
		}
	}
}

func TestWindowsGrantReverificationInRunner(t *testing.T) {
	stateDir := filepath.Join(t.TempDir(), "state")
	target := filepath.Join(t.TempDir(), "file.txt")
	raw, _ := json.Marshal(FSWriteArgs{Path: target, Content: "x"})
	act := Action{Op: OpFSWriteOutside, Binary: "builtin:fs.write_outside", Args: raw}
	trust, g := signTestAction(t, stateDir, "n-win", act)
	runner := &WindowsRunner{Trust: trust, NodeID: "n-win"}

	// Tampered grant signature is refused.
	badSig := g
	badSig.Approver = "evil"
	if _, err := runner.Run(context.Background(), badSig, act); codeOfWin(err) != errs.E_BAD_SIGNATURE {
		t.Fatalf("tampered grant: %v", err)
	}
	// Wrong node id is refused.
	runnerOther := &WindowsRunner{Trust: trust, NodeID: "n-other"}
	if _, err := runnerOther.Run(context.Background(), g, act); codeOfWin(err) != errs.E_FORBIDDEN {
		t.Fatalf("wrong node id: %v", err)
	}
	// Expired grant is refused.
	runnerExp := &WindowsRunner{Trust: trust, NodeID: "n-win", Now: func() time.Time { return time.Now().Add(time.Hour) }}
	if _, err := runnerExp.Run(context.Background(), g, act); codeOfWin(err) != errs.E_EXPIRED {
		t.Fatalf("expired grant: %v", err)
	}
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatal("refused grant wrote target file")
	}
}

type fakeTokenSource struct {
	user string
	err  error
}

func (f fakeTokenSource) CurrentUser() (string, error) {
	return f.user, f.err
}

// TestWindowsHelperChild is invoked as a real child .exe by TestWindowsTranscriptIdentityFakeTokenSource.
// Because platformEnv() strips custom environment variables, it detects helper mode via -test.run in os.Args.
func TestWindowsHelperChild(t *testing.T) {
	if !slices.Contains(os.Args, "-test.run=^TestWindowsHelperChild$") {
		return
	}
	fmt.Printf("child-pid=%d\n", os.Getpid())
	for _, kv := range os.Environ() {
		fmt.Printf("env:%s\n", kv)
	}
}

func TestWindowsTranscriptIdentityFakeTokenSource(t *testing.T) {
	realUser, err := (windowsTokenSource{}).CurrentUser()
	if err != nil || strings.TrimSpace(realUser) == "" {
		t.Fatalf("windowsTokenSource.CurrentUser() = (%q, %v)", realUser, err)
	}

	selfExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.EqualFold(filepath.Ext(selfExe), ".exe") {
		t.Fatalf("test executable %q does not end with .exe", selfExe)
	}
	selfSha, err := HashFile(selfExe)
	if err != nil {
		t.Fatal(err)
	}

	t.Setenv("TRELLIS_MUST_NOT_LEAK", "secret-val")
	stateDir := filepath.Join(t.TempDir(), "state")
	rawArgs, _ := json.Marshal(ExecRawArgs{Argv: []string{selfExe, "-test.run=^TestWindowsHelperChild$"}})
	act := Action{Op: OpExecRaw, Binary: selfExe, BinarySHA256: selfSha, Args: rawArgs}
	trust, g := signTestAction(t, stateDir, "n-win", act)

	runner := &WindowsRunner{
		Trust:  trust,
		NodeID: "n-win",
		Tokens: fakeTokenSource{user: `NT AUTHORITY\SYSTEM`},
	}
	tr, err := runner.Run(context.Background(), g, act)
	if err != nil || tr.ExitCode != 0 {
		t.Fatalf("exec.raw helper child: tr=%+v err=%v stderr=%s", tr, err, tr.Stderr)
	}
	if tr.OSUser != `NT AUTHORITY\SYSTEM` {
		t.Fatalf("OSUser = %q, want NT AUTHORITY\\SYSTEM", tr.OSUser)
	}
	if tr.Exe != selfExe {
		t.Fatalf("Exe = %q, want %q", tr.Exe, selfExe)
	}
	if tr.PID <= 0 || tr.PID == os.Getpid() {
		t.Fatalf("PID = %d, want non-zero child pid != self (%d)", tr.PID, os.Getpid())
	}
	outStr := string(tr.Stdout)
	if !strings.Contains(outStr, fmt.Sprintf("child-pid=%d", tr.PID)) {
		t.Fatalf("stdout missing child-pid=%d:\n%s", tr.PID, outStr)
	}
	if strings.Contains(outStr, "TRELLIS_MUST_NOT_LEAK") {
		t.Fatalf("inherited env leaked into child:\n%s", outStr)
	}

	// Token source failure must abort before running the command.
	called := false
	failRunner := &WindowsRunner{
		Trust:  trust,
		NodeID: "n-win",
		Tokens: fakeTokenSource{err: errors.New("token read failed")},
		Exec: func(context.Context, CommandStep, []string, string, io.Writer, io.Writer) (int, int, error) {
			called = true
			return 0, 0, nil
		},
	}
	if _, err := failRunner.Run(context.Background(), g, act); codeOfWin(err) != errs.E_INTERNAL || called {
		t.Fatalf("token error: err=%v called=%v", err, called)
	}
}

func TestWindowsRunnerUsedGrantsAndDenyRoots(t *testing.T) {
	stateDir := filepath.Join(t.TempDir(), "state")
	usedPath := filepath.Join(stateDir, "used.json")
	used, err := OpenUsedGrants(usedPath)
	if err != nil {
		t.Fatal(err)
	}

	var calls int
	fakeExec := func(_ context.Context, _ CommandStep, _ []string, _ string, stdout, _ io.Writer) (int, int, error) {
		calls++
		_, _ = fmt.Fprintln(stdout, "ok")
		return 888, 0, nil
	}

	pkgArgs, _ := json.Marshal(PkgInstallArgs{Name: "jq"})
	pkgAct := Action{Op: OpPkgInstall, Binary: "builtin:pkg.install", Args: pkgArgs}
	trust, g := signTestAction(t, stateDir, "n-win", pkgAct)

	runner := &WindowsRunner{
		Trust:  trust,
		NodeID: "n-win",
		Used:   used,
		Tokens: fakeTokenSource{user: `NT AUTHORITY\SYSTEM`},
		Exec:   fakeExec,
	}
	tr, err := runner.Run(context.Background(), g, pkgAct)
	if err != nil || tr.ExitCode != 0 || calls != 1 {
		t.Fatalf("first run: tr=%+v err=%v calls=%d", tr, err, calls)
	}
	if tr, err := runner.Run(context.Background(), g, pkgAct); codeOfWin(err) != errs.E_CONFLICT || tr.ExitCode != -1 || calls != 1 {
		t.Fatalf("replay run: tr=%+v err=%v calls=%d, want E_CONFLICT and no exec", tr, err, calls)
	}
	// Reloading the durable table from disk still refuses the replayed grant.
	reloaded, err := OpenUsedGrants(usedPath)
	if err != nil {
		t.Fatal(err)
	}
	runner2 := &WindowsRunner{
		Trust:  trust,
		NodeID: "n-win",
		Used:   reloaded,
		Tokens: fakeTokenSource{user: `NT AUTHORITY\SYSTEM`},
		Exec:   fakeExec,
	}
	if _, err := runner2.Run(context.Background(), g, pkgAct); codeOfWin(err) != errs.E_CONFLICT || calls != 1 {
		t.Fatalf("reloaded replay: err=%v calls=%d, want E_CONFLICT", err, calls)
	}

	// DenyRoots refuses fs.write_outside at or inside any denied root (case-insensitively on Windows).
	ws := t.TempDir()
	sib := ws + "-other"
	if err := os.MkdirAll(sib, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sib) })

	runWrite := func(path string, deny []string) (Transcript, error) {
		raw, _ := json.Marshal(FSWriteArgs{Path: path, Content: "nope"})
		act := Action{Op: OpFSWriteOutside, Binary: "builtin:fs.write_outside", Args: raw}
		ts, grant := signTestAction(t, stateDir, "n-win", act)
		wr := &WindowsRunner{
			Trust:     ts,
			NodeID:    "n-win",
			DenyRoots: deny,
			Tokens:    fakeTokenSource{user: `NT AUTHORITY\SYSTEM`},
		}
		return wr.Run(context.Background(), grant, act)
	}

	deniedSub := filepath.Join(ws, "sub", "file.txt")
	for _, tc := range []struct {
		name string
		path string
		deny []string
	}{
		{name: "exact root", path: ws, deny: []string{ws}},
		{name: "nested path", path: deniedSub, deny: []string{ws}},
		{name: "case insensitive", path: deniedSub, deny: []string{strings.ToUpper(ws)}},
	} {
		tr, err := runWrite(tc.path, tc.deny)
		if codeOfWin(err) != errs.E_FORBIDDEN || tr.ExitCode != -1 {
			t.Fatalf("%s: tr=%+v err=%v, want E_FORBIDDEN and ExitCode -1", tc.name, tr, err)
		}
		if !strings.Contains(err.Error(), "inside an agent workspace or home") {
			t.Fatalf("%s: error %q missing workspace message", tc.name, err)
		}
	}
	if _, err := os.Stat(deniedSub); !os.IsNotExist(err) {
		t.Fatal("denied write created target")
	}

	// A sibling with a shared prefix is allowed.
	allowed := filepath.Join(sib, "ok.txt")
	if tr, err := runWrite(allowed, []string{ws}); err != nil || tr.ExitCode != 0 {
		t.Fatalf("sibling write: tr=%+v err=%v", tr, err)
	}
	if b, err := os.ReadFile(allowed); err != nil || string(b) != "nope" {
		t.Fatalf("sibling read back = %q, %v", b, err)
	}
}

func TestWindowsHelperDispatchesToWindowsRunner(t *testing.T) {
	dir := t.TempDir()
	stateDir := filepath.Join(dir, "state")
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	signer, err := LoadOrCreateNodeKey(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	trustPath := filepath.Join(stateDir, TrustStoreFile)
	if err := WriteTrustStore(trustPath, NewTrustStore(signer)); err != nil {
		t.Fatal(err)
	}
	usedPath := filepath.Join(stateDir, HelperUsedFile)
	denyRoot := filepath.Join(dir, "workspace")

	var calls []CommandStep
	fakeExec := func(_ context.Context, step CommandStep, _ []string, _ string, stdout, _ io.Writer) (int, int, error) {
		calls = append(calls, step)
		_, _ = fmt.Fprintf(stdout, "ran %s %v\n", step.Binary, step.Args)
		return 999, 0, nil
	}

	build := func(trust *TrustStore, nodeID string, deny []string, used *UsedGrants) Runner {
		r := newPlatformRunner(trust, nodeID, deny, used)
		wr, ok := r.(*WindowsRunner)
		if !ok {
			t.Fatalf("newPlatformRunner returned %T, want *WindowsRunner", r)
		}
		if wr.Trust != trust || wr.NodeID != "n-win" || !slices.Equal(wr.DenyRoots, deny) || wr.Used != used {
			t.Fatalf("newPlatformRunner wired unexpected fields: %+v", wr)
		}
		wr.Exec = fakeExec
		wr.Tokens = fakeTokenSource{user: `NT AUTHORITY\SYSTEM`}
		return wr
	}

	runHelper := func(grantID string, act Action) HelperResponse {
		t.Helper()
		digest, err := act.Digest()
		if err != nil {
			t.Fatal(err)
		}
		g, err := signer.Sign(Grant{
			GrantID:      grantID,
			RequestID:    "req-" + grantID,
			ActionDigest: digest,
			NodeID:       "n-win",
			Expires:      time.Now().Add(5 * time.Minute).UTC().Format(time.RFC3339Nano),
			SingleUse:    true,
			Approver:     "admin",
		})
		if err != nil {
			t.Fatal(err)
		}
		reqBytes, err := json.Marshal(HelperRequest{
			Grant:      g,
			Action:     act,
			TrustStore: trustPath,
			NodeID:     "n-win",
			UsedGrants: usedPath,
			DenyRoots:  []string{denyRoot},
		})
		if err != nil {
			t.Fatal(err)
		}
		var out strings.Builder
		if code := serveHelper(context.Background(), strings.NewReader(string(reqBytes)), &out, build); code != 0 {
			t.Fatalf("serveHelper exit = %d", code)
		}
		var resp HelperResponse
		if err := json.Unmarshal([]byte(out.String()), &resp); err != nil {
			t.Fatalf("decode HelperResponse (%s): %v", out.String(), err)
		}
		return resp
	}

	// 1. service.restart through the helper path reaches WindowsRunner.Exec (no real sc.exe runs).
	scSha, err := HashFile(scExePath)
	if err != nil {
		t.Fatalf("hash %s: %v", scExePath, err)
	}
	svcArgs, _ := json.Marshal(ServiceRestartArgs{Name: "Spooler"})
	svcResp := runHelper("g-svc-1", Action{Op: OpServiceRestart, Binary: scExePath, BinarySHA256: scSha, Args: svcArgs})
	if svcResp.Error != nil || svcResp.ExitCode != 0 || svcResp.PID != 999 || len(calls) != 2 {
		t.Fatalf("service.restart helper: resp=%+v calls=%+v", svcResp, calls)
	}
	if !slices.Equal(calls[0].Args, []string{"stop", "Spooler"}) || !slices.Equal(calls[1].Args, []string{"start", "Spooler"}) {
		t.Fatalf("service.restart helper args: %+v", calls)
	}

	// 2. pkg.install through the helper path reaches WindowsRunner.Exec (no real winget.exe runs).
	calls = nil
	pkgArgs, _ := json.Marshal(PkgInstallArgs{Name: "jq", Version: "1.7"})
	pkgAct := Action{Op: OpPkgInstall, Binary: "builtin:pkg.install", Args: pkgArgs}
	pkgResp := runHelper("g-pkg-1", pkgAct)
	if pkgResp.Error != nil || pkgResp.ExitCode != 0 || pkgResp.PID != 999 || len(calls) != 1 {
		t.Fatalf("pkg.install helper: resp=%+v calls=%+v", pkgResp, calls)
	}
	wantPkg := []string{
		"install", "--id", "jq", "--exact", "--silent",
		"--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity",
		"--version", "1.7",
	}
	if !slices.Equal(calls[0].Args, wantPkg) {
		t.Fatalf("pkg.install helper args = %v, want %v", calls[0].Args, wantPkg)
	}

	// 3. Replaying the same grant ID through the helper is refused with E_CONFLICT before Exec.
	calls = nil
	replayResp := runHelper("g-pkg-1", pkgAct)
	if replayResp.Error == nil || replayResp.Error.Code != errs.E_CONFLICT || len(calls) != 0 {
		t.Fatalf("replay helper: resp=%+v calls=%+v, want E_CONFLICT", replayResp, calls)
	}

	// 4. fs.write_outside under DenyRoots through the helper is refused with E_FORBIDDEN.
	deniedPath := filepath.Join(denyRoot, "sub", "out.txt")
	fsArgs, _ := json.Marshal(FSWriteArgs{Path: deniedPath, Content: "nope"})
	fsResp := runHelper("g-fs-1", Action{Op: OpFSWriteOutside, Binary: "builtin:fs.write_outside", Args: fsArgs})
	if fsResp.Error == nil || fsResp.Error.Code != errs.E_FORBIDDEN {
		t.Fatalf("deny root helper: resp=%+v, want E_FORBIDDEN", fsResp)
	}
	if _, err := os.Stat(deniedPath); !os.IsNotExist(err) {
		t.Fatal("denied helper write created target")
	}
}
