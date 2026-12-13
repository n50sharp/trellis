package broker

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

// fakeCmdArg makes the test binary act as a fake system command (systemctl, apt-get, any exec.raw target):
// it prints its arguments on stdout and its environment on stderr, then obeys "exit=N", "sleep=D" and
// "spam=N" (N bytes on stdout).
const fakeCmdArg = "broker-fake-cmd"

func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == fakeCmdArg {
		os.Exit(fakeCommand(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == helperStubArg {
		os.Exit(helperStub())
	}
	os.Exit(m.Run())
}

func fakeCommand(args []string) int {
	fmt.Println("args=" + strings.Join(args, " "))
	env := os.Environ()
	fmt.Fprintln(os.Stderr, "env="+strings.Join(env, "|"))
	code := 0
	for _, a := range args {
		switch {
		case strings.HasPrefix(a, "exit="):
			code, _ = strconv.Atoi(a[5:])
		case strings.HasPrefix(a, "sleep="):
			d, _ := time.ParseDuration(a[6:])
			time.Sleep(d)
		case strings.HasPrefix(a, "spam="):
			n, _ := strconv.Atoi(a[5:])
			os.Stdout.Write(bytes.Repeat([]byte("x"), n))
		}
	}
	return code
}

func testExe(t *testing.T) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return exe
}

// fakeCommands maps every op to the test binary acting as a fake command.
func fakeCommands(t *testing.T, timeout time.Duration) Commands {
	exe := testExe(t)
	argv := func(a any) ([]string, error) {
		switch v := a.(type) {
		case ServiceRestartArgs:
			return []string{fakeCmdArg, "restart", v.Name}, nil
		case PkgInstallArgs:
			return []string{fakeCmdArg, "install", "-y", "--no-install-recommends", v.Name}, nil
		}
		return nil, fmt.Errorf("unexpected args %T", a)
	}
	return Commands{
		OpFSWriteOutside: {},
		OpServiceRestart: {Path: exe, Argv: argv, Timeout: timeout},
		OpPkgInstall:     {Path: exe, Argv: argv, Env: []string{"DEBIAN_FRONTEND=noninteractive"}, Timeout: timeout},
		OpExecRaw:        {Timeout: timeout},
	}
}

type runnerEnv struct {
	signer *Signer
	runner *ExecRunner
	clk    *clock
}

func newRunnerEnv(t *testing.T, cmds Commands) *runnerEnv {
	t.Helper()
	signer, err := LoadOrCreateNodeKey(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	used, err := OpenUsedGrants(filepath.Join(t.TempDir(), "helper_used.json"))
	if err != nil {
		t.Fatal(err)
	}
	clk := newClock()
	return &runnerEnv{signer: signer, clk: clk, runner: &ExecRunner{Trust: NewTrustStore(signer), NodeID: "n-test",
		Used: used, Commands: cmds, Env: []string{"LANG=C", "TRELLIS_FIXED=1"}, Now: clk.Now}}
}

// action builds the action the broker would have approved for (op, args, cwd) with the runner's table.
func (e *runnerEnv) action(t *testing.T, op Op, args any, cwd string) Action {
	t.Helper()
	raw := rawJSON(args)
	typed, err := ParseArgs(op, raw)
	if err != nil {
		t.Fatal(err)
	}
	bin, sha, err := e.runner.Commands[op].resolve(op, typed)
	if err != nil {
		t.Fatal(err)
	}
	return Action{Op: op, Binary: bin, BinarySHA256: sha, Args: raw, Cwd: cwd}
}

func (e *runnerEnv) grant(t *testing.T, a Action, ttl time.Duration) Grant {
	t.Helper()
	d, err := a.Digest()
	if err != nil {
		t.Fatal(err)
	}
	g, err := e.signer.Sign(Grant{GrantID: "g-" + strconv.FormatInt(time.Now().UnixNano(), 36), RequestID: "r1", ActionDigest: d,
		NodeID: "n-test", Expires: e.clk.Now().Add(ttl).UTC().Format(time.RFC3339Nano), SingleUse: true, Approver: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	return g
}

// A changed argument (or cwd, op or binary) changes the digest, and the runner refuses the grant issued for
// the original action: nothing runs and nothing is written.
func TestRunnerRefusesChangedAction(t *testing.T) {
	e := newRunnerEnv(t, fakeCommands(t, 0))
	dir := t.TempDir()
	target := filepath.Join(dir, "motd")
	exe := testExe(t)
	cases := []struct {
		name     string
		op       Op
		args     any
		changed  func(Action) Action
		wantCode string
	}{
		{"fs content", OpFSWriteOutside, FSWriteArgs{Path: target, Content: "hi"}, func(a Action) Action {
			a.Args = rawJSON(FSWriteArgs{Path: target, Content: "pwned"})
			return a
		}, errs.E_FORBIDDEN},
		{"fs path", OpFSWriteOutside, FSWriteArgs{Path: target, Content: "hi"}, func(a Action) Action {
			a.Args = rawJSON(FSWriteArgs{Path: filepath.Join(dir, "other"), Content: "hi"})
			return a
		}, errs.E_FORBIDDEN},
		{"service name", OpServiceRestart, ServiceRestartArgs{Name: "nginx"}, func(a Action) Action {
			a.Args = rawJSON(ServiceRestartArgs{Name: "sshd"})
			return a
		}, errs.E_FORBIDDEN},
		{"pkg version", OpPkgInstall, PkgInstallArgs{Name: "jq"}, func(a Action) Action {
			a.Args = rawJSON(PkgInstallArgs{Name: "jq", Version: "1.0"})
			return a
		}, errs.E_FORBIDDEN},
		{"exec argv", OpExecRaw, ExecRawArgs{Argv: []string{exe, fakeCmdArg, "a"}}, func(a Action) Action {
			a.Args = rawJSON(ExecRawArgs{Argv: []string{exe, fakeCmdArg, "b"}})
			return a
		}, errs.E_FORBIDDEN},
		{"exec cwd", OpExecRaw, ExecRawArgs{Argv: []string{exe, fakeCmdArg}}, func(a Action) Action {
			a.Cwd = dir
			return a
		}, errs.E_FORBIDDEN},
		{"claimed binary", OpServiceRestart, ServiceRestartArgs{Name: "nginx"}, func(a Action) Action {
			a.Binary = filepath.Join(dir, "systemctl")
			return a
		}, errs.E_CONFLICT},
		{"claimed hash", OpServiceRestart, ServiceRestartArgs{Name: "nginx"}, func(a Action) Action {
			a.BinarySHA256 = "sha256:00"
			return a
		}, errs.E_CONFLICT},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			orig := e.action(t, c.op, c.args, "")
			g := e.grant(t, orig, time.Minute)
			changed := c.changed(orig)
			d1, _ := orig.Digest()
			d2, _ := changed.Digest()
			if d1 == d2 {
				t.Fatal("changed action has the same digest")
			}
			tr, err := e.runner.Run(ctx(), g, changed)
			wantCode(t, err, c.wantCode)
			if tr.PID != 0 || len(tr.Stdout) != 0 {
				t.Fatalf("refused action ran: %+v", tr)
			}
			if e.runner.Used.Used(g.GrantID) {
				t.Fatal("refused grant was consumed")
			}
		})
	}
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatalf("refused write created the file: %v", err)
	}
}

// A binary replaced after the approval no longer matches the approved hash.
func TestRunnerRefusesReplacedBinary(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "tool")
	if err := os.WriteFile(bin, []byte("v1"), 0o700); err != nil {
		t.Fatal(err)
	}
	e := newRunnerEnv(t, Commands{OpServiceRestart: {Path: bin, Argv: func(any) ([]string, error) { return nil, nil }}})
	a := e.action(t, OpServiceRestart, ServiceRestartArgs{Name: "nginx"}, "")
	g := e.grant(t, a, time.Minute)
	if err := os.WriteFile(bin, []byte("v2"), 0o700); err != nil {
		t.Fatal(err)
	}
	_, err := e.runner.Run(ctx(), g, a)
	wantCode(t, err, errs.E_CONFLICT)
}

func TestRunnerGrantChecks(t *testing.T) {
	e := newRunnerEnv(t, fakeCommands(t, 0))
	target := abs(t, "app.conf")
	a := e.action(t, OpFSWriteOutside, FSWriteArgs{Path: target, Content: "k=v\n"}, "")

	// expired
	g := e.grant(t, a, time.Minute)
	e.clk.Add(2 * time.Minute)
	_, err := e.runner.Run(ctx(), g, a)
	wantCode(t, err, errs.E_EXPIRED)

	// untrusted key
	other, err := LoadOrCreateNodeKey(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	g = e.grant(t, a, time.Minute)
	forged, _ := other.Sign(g)
	_, err = e.runner.Run(ctx(), forged, a)
	wantCode(t, err, errs.E_BAD_SIGNATURE)

	// other node
	e.runner.NodeID = "n-other"
	_, err = e.runner.Run(ctx(), g, a)
	wantCode(t, err, errs.E_FORBIDDEN)
	e.runner.NodeID = "n-test"
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatal("a refused grant wrote the file")
	}

	// valid: runs once, a replay is refused by the runner's own used-grants table.
	tr, err := e.runner.Run(ctx(), g, a)
	if err != nil || tr.ExitCode != 0 || tr.OSUser == "" || tr.PID != os.Getpid() || tr.Exe != "builtin:fs.write_outside" {
		t.Fatalf("run: %+v %v", tr, err)
	}
	if tr.Started.IsZero() || tr.Finished.Before(tr.Started) || !strings.Contains(string(tr.Stdout), target) {
		t.Fatalf("transcript: %+v", tr)
	}
	got, _ := os.ReadFile(target)
	if string(got) != "k=v\n" {
		t.Fatalf("content %q", got)
	}
	if runtime.GOOS != "windows" {
		if fi, _ := os.Stat(target); fi.Mode().Perm() != 0o600 {
			t.Fatalf("mode %v", fi.Mode())
		}
	}
	_, err = e.runner.Run(ctx(), g, a)
	wantCode(t, err, errs.E_CONFLICT)

	// no trust store configured
	_, err = (&ExecRunner{}).Run(ctx(), g, a)
	wantCode(t, err, errs.E_UNAVAILABLE)
}

func TestRunnerWriteOutsideRefusals(t *testing.T) {
	e := newRunnerEnv(t, fakeCommands(t, 0))
	ws := t.TempDir()
	e.runner.DenyRoots = []string{ws}
	run := func(path string) error {
		a := e.action(t, OpFSWriteOutside, FSWriteArgs{Path: path, Content: "x"}, "")
		_, err := e.runner.Run(ctx(), e.grant(t, a, time.Minute), a)
		return err
	}
	// inside the agent workspace: not an escalation
	wantCode(t, run(filepath.Join(ws, "sub", "f")), errs.E_FORBIDDEN)
	wantCode(t, run(ws), errs.E_FORBIDDEN)
	// a directory target
	dir := t.TempDir()
	wantCode(t, run(dir), errs.E_FORBIDDEN)
	// a sibling with a shared prefix is fine
	sib := ws + "-other"
	if err := os.MkdirAll(sib, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(sib) })
	if err := run(filepath.Join(sib, "f")); err != nil {
		t.Fatalf("sibling refused: %v", err)
	}
	// symlink escape: a link (in the path or as the target) is refused and the real file is untouched.
	real := filepath.Join(t.TempDir(), "secret")
	os.WriteFile(real, []byte("orig"), 0o600)
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(real, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	wantCode(t, run(link), errs.E_FORBIDDEN)
	linkDir := filepath.Join(t.TempDir(), "ldir")
	if err := os.Symlink(filepath.Dir(real), linkDir); err != nil {
		t.Fatal(err)
	}
	wantCode(t, run(filepath.Join(linkDir, "secret")), errs.E_FORBIDDEN)
	if b, _ := os.ReadFile(real); string(b) != "orig" {
		t.Fatalf("symlink target overwritten: %q", b)
	}
}

func TestRunnerTypedCommands(t *testing.T) {
	e := newRunnerEnv(t, fakeCommands(t, 5*time.Second))
	t.Setenv("TRELLIS_LEAK", "secret")

	a := e.action(t, OpServiceRestart, ServiceRestartArgs{Name: "nginx"}, "")
	tr, err := e.runner.Run(ctx(), e.grant(t, a, time.Minute), a)
	if err != nil || tr.ExitCode != 0 || tr.PID <= 0 || tr.Exe != testExe(t) {
		t.Fatalf("restart: %+v %v", tr, err)
	}
	if !strings.Contains(string(tr.Stdout), "args=restart nginx") {
		t.Fatalf("stdout %q", tr.Stdout)
	}
	// fixed environment only: nothing inherited from the caller
	env := string(tr.Stderr)
	if strings.Contains(env, "TRELLIS_LEAK") || !strings.Contains(env, "TRELLIS_FIXED=1") || !strings.Contains(env, "LANG=C") {
		t.Fatalf("environment %q", env)
	}

	a = e.action(t, OpPkgInstall, PkgInstallArgs{Name: "jq"}, "")
	tr, err = e.runner.Run(ctx(), e.grant(t, a, time.Minute), a)
	if err != nil || !strings.Contains(string(tr.Stdout), "args=install -y --no-install-recommends jq") ||
		!strings.Contains(string(tr.Stderr), "DEBIAN_FRONTEND=noninteractive") {
		t.Fatalf("install: %+v %v", tr, err)
	}

	// exec.raw: argv[0] absolute, argv only (shell metacharacters are plain arguments), non-zero exit is a result
	exe := testExe(t)
	cwd := t.TempDir()
	a = e.action(t, OpExecRaw, ExecRawArgs{Argv: []string{exe, fakeCmdArg, "$(id)", "a;b", "exit=3"}}, cwd)
	tr, err = e.runner.Run(ctx(), e.grant(t, a, time.Minute), a)
	if err != nil || tr.ExitCode != 3 || !strings.Contains(string(tr.Stdout), "args=$(id) a;b exit=3") {
		t.Fatalf("exec.raw: %+v %v", tr, err)
	}

	// output cap
	a = e.action(t, OpExecRaw, ExecRawArgs{Argv: []string{exe, fakeCmdArg, "spam=200000"}}, "")
	tr, err = e.runner.Run(ctx(), e.grant(t, a, time.Minute), a)
	if err != nil || len(tr.Stdout) != MaxOutputBytes+len(TruncatedMarker) || !bytes.HasSuffix(tr.Stdout, []byte(TruncatedMarker)) {
		t.Fatalf("cap: len %d %v", len(tr.Stdout), err)
	}
}

func TestRunnerTimeout(t *testing.T) {
	e := newRunnerEnv(t, fakeCommands(t, 200*time.Millisecond))
	a := e.action(t, OpExecRaw, ExecRawArgs{Argv: []string{testExe(t), fakeCmdArg, "sleep=1500ms"}}, "")
	start := time.Now()
	tr, err := e.runner.Run(ctx(), e.grant(t, a, time.Minute), a)
	wantCode(t, err, errs.E_TIMEOUT)
	if tr.PID <= 0 || time.Since(start) > 1400*time.Millisecond {
		t.Fatalf("timeout: %+v after %v", tr, time.Since(start))
	}
}

func TestRunnerUnavailableOp(t *testing.T) {
	e := newRunnerEnv(t, Commands{})
	a := Action{Op: OpServiceRestart, Binary: "/usr/bin/systemctl", Args: rawJSON(ServiceRestartArgs{Name: "x"})}
	_, err := e.runner.Run(ctx(), e.grant(t, a, time.Minute), a)
	wantCode(t, err, errs.E_UNAVAILABLE)
}

// The runner's platform table and the broker's resolver agree, so digests computed on both sides match.
func TestPlatformCommands(t *testing.T) {
	cmds := PlatformCommands()
	if runtime.GOOS == "windows" {
		for _, op := range Ops {
			if _, ok := cmds[op]; !ok {
				t.Fatalf("op %s missing", op)
			}
		}
		if cmds[OpServiceRestart].Path == "" || cmds[OpPkgInstall].Path == "" {
			t.Fatalf("windows table lacks binaries: %v", cmds)
		}
		return
	}
	for op, path := range DefaultCommands() {
		if cmds[op].Path != path {
			t.Fatalf("%s: runner %q, resolver %q", op, cmds[op].Path, path)
		}
	}
	for _, op := range Ops {
		if _, ok := cmds[op]; !ok {
			t.Fatalf("op %s missing", op)
		}
	}
	argv, _ := cmds[OpPkgInstall].Argv(PkgInstallArgs{Name: "jq", Version: "1.6-2"})
	if strings.Join(argv, " ") != "install -y --no-install-recommends -- jq=1.6-2" {
		t.Fatalf("apt argv %v", argv)
	}
	argv, _ = cmds[OpServiceRestart].Argv(ServiceRestartArgs{Name: "nginx.service"})
	if strings.Join(argv, " ") != "restart nginx.service" {
		t.Fatalf("systemctl argv %v", argv)
	}
	b, _ := json.Marshal(platformEnv())
	if !strings.Contains(string(b), "LANG=C") || !strings.Contains(string(b), "PATH=") || len(platformEnv()) > 4 {
		t.Fatalf("env %s", b)
	}
}
