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
	if _, err := runner.Run(context.Background(), g, batAct); codeOfWin(err) != errs.EBadRequest || len(calls) != 0 {
		t.Fatalf("non-.exe exec.raw: err=%v calls=%d", err, len(calls))
	}
	if err := validateWindowsExecRaw([]string{`\\server\share\tool.exe`}); codeOfWin(err) != errs.EBadRequest {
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
	if err := runWrite(juncTarget, "escape"); codeOfWin(err) != errs.EForbidden {
		t.Fatalf("junction escape: err=%v, want E_FORBIDDEN", err)
	}
	if _, err := os.Stat(filepath.Join(realDest, "escaped.txt")); !os.IsNotExist(err) {
		t.Fatal("junction write touched target directory")
	}

	// Reject symlink if this process is allowed to create symlinks.
	symTarget := filepath.Join(base, "sym.txt")
	if err := os.Symlink(target, symTarget); err == nil {
		if err := runWrite(symTarget, "escape"); codeOfWin(err) != errs.EForbidden {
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
	if _, err := runner.Run(context.Background(), badSig, act); codeOfWin(err) != errs.EBadSignature {
		t.Fatalf("tampered grant: %v", err)
	}
	// Wrong node id is refused.
	runnerOther := &WindowsRunner{Trust: trust, NodeID: "n-other"}
	if _, err := runnerOther.Run(context.Background(), g, act); codeOfWin(err) != errs.EForbidden {
		t.Fatalf("wrong node id: %v", err)
	}
	// Expired grant is refused.
	runnerExp := &WindowsRunner{Trust: trust, NodeID: "n-win", Now: func() time.Time { return time.Now().Add(time.Hour) }}
	if _, err := runnerExp.Run(context.Background(), g, act); codeOfWin(err) != errs.EExpired {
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
	if _, err := failRunner.Run(context.Background(), g, act); codeOfWin(err) != errs.EInternal || called {
		t.Fatalf("token error: err=%v called=%v", err, called)
	}
}
