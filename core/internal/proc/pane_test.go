package proc

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/pane"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

func fakeBrowserBin(t *testing.T, script string) (string, string) {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "chrome-headless-shell")
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(script))
	return bin, hex.EncodeToString(sum[:])
}

func TestPaneLaunchValidationAndHashMismatch(t *testing.T) {
	f := newFixture(t)
	bin, sum := fakeBrowserBin(t, "#!/bin/sh\nexit 0\n")
	f.svc.SetPaneConfig(pane.Config{Enabled: true, ChromiumPath: bin, ChromiumSHA256: sum})

	valid := func() LaunchParams {
		return LaunchParams{
			Kind:       KindPane,
			OwnerAgent: "coder",
			AppOrigin:  "https://shop.example",
			Viewport:   &Viewport{W: 1280, H: 800},
			ProxyPort:  20001,
		}
	}

	bad := []struct {
		name string
		mod  func(*LaunchParams)
		code string
	}{
		{"bad agent", func(p *LaunchParams) { p.OwnerAgent = "Bad" }, errs.E_BAD_REQUEST},
		{"unknown agent", func(p *LaunchParams) { p.OwnerAgent = "ghost" }, errs.E_NOT_FOUND},
		{"caller argv rejected", func(p *LaunchParams) { p.Argv = []string{"--remote-debugging-port=9222"} }, errs.E_BAD_REQUEST},
		{"caller env rejected", func(p *LaunchParams) { p.Env = map[string]string{"FOO": "bar"} }, errs.E_BAD_REQUEST},
		{"origin with path", func(p *LaunchParams) { p.AppOrigin = "https://shop.example/cart" }, errs.E_BAD_REQUEST},
		{"origin with query", func(p *LaunchParams) { p.AppOrigin = "https://shop.example?a=1" }, errs.E_BAD_REQUEST},
		{"origin with userinfo", func(p *LaunchParams) { p.AppOrigin = "https://u@shop.example" }, errs.E_BAD_REQUEST},
		{"nil viewport", func(p *LaunchParams) { p.Viewport = nil }, errs.E_BAD_REQUEST},
		{"zero viewport", func(p *LaunchParams) { p.Viewport = &Viewport{W: 0, H: 800} }, errs.E_BAD_REQUEST},
		{"bad proxy port", func(p *LaunchParams) { p.ProxyPort = 0 }, errs.E_BAD_REQUEST},
	}
	for _, tc := range bad {
		t.Run(tc.name, func(t *testing.T) {
			p := valid()
			tc.mod(&p)
			_, e := f.svc.Launch(context.Background(), p)
			wantCode(t, e, tc.code)
		})
	}

	// Binary hash mismatch refuses before launching anything.
	f.svc.SetPaneConfig(pane.Config{Enabled: true, ChromiumPath: bin, ChromiumSHA256: strings.Repeat("0", 64)})
	_, e := f.svc.Launch(context.Background(), valid())
	wantCode(t, e, errs.E_BAD_SIGNATURE)
	if len(f.launcher.specs) != 0 {
		t.Fatalf("launcher called on hash mismatch: %d specs", len(f.launcher.specs))
	}
}

func TestPaneLaunchBuildsSpecAndProfile(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux sandbox spec test")
	}
	f := newFixture(t)
	bin, sum := fakeBrowserBin(t, "#!/bin/sh\nexit 0\n")
	f.svc.SetPaneConfig(pane.Config{Enabled: true, ChromiumPath: bin, ChromiumSHA256: sum})
	f.svc.Sandbox = sandbox.Mechanism{Name: sandbox.ModeBwrap}

	res, e := f.svc.Launch(context.Background(), LaunchParams{
		Kind:       KindPane,
		OwnerAgent: "coder",
		AppOrigin:  "https://shop.example",
		Viewport:   &Viewport{W: 1280, H: 800},
		ProxyPort:  20001,
	})
	if e != nil {
		t.Fatalf("Launch pane: %v", e)
	}
	if res.LaunchID == "" || res.OSUser != "trellis-a-coder" || res.Endpoint != "" {
		t.Fatalf("unexpected LaunchResult: %+v", res)
	}
	if len(f.launcher.specs) != 1 {
		t.Fatalf("specs = %d, want 1", len(f.launcher.specs))
	}
	spec := f.launcher.specs[0]
	if spec.Kind != supervisor.KindAgent || spec.Principal != "agent:coder" || spec.OSUser != "trellis-a-coder" {
		t.Fatalf("spec = %+v", spec)
	}
	if len(spec.ExtraFiles) != 3 {
		t.Fatalf("bwrap ExtraFiles len = %d, want 3 (cdpIn, cdpOut, seccomp)", len(spec.ExtraFiles))
	}
	joined := strings.Join(spec.Args, " ")
	if !strings.Contains(joined, "--seccomp 5 -- "+bin) {
		t.Fatalf("bwrap args missing --seccomp 5 -- binary: %q", spec.Args)
	}
	if strings.Contains(joined, "core") {
		t.Fatalf("pane sandbox must not mount core socket: %q", spec.Args)
	}
	prof := filepath.Join(f.agent.Home, "panes", pane.Slug("https://shop.example"))
	fi, err := os.Stat(prof)
	if err != nil || fi.Mode().Perm() != 0o700 {
		t.Fatalf("profile dir %s = (%v, %v), want 0700", prof, fi, err)
	}
	f.launcher.exit(res.LaunchID)
}

func TestPaneLaunchAndCDPRelayRoundTrip(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux pane launch test")
	}
	mech := sandbox.Probe()
	if mech.Name == sandbox.ModeNone {
		t.Skipf("no Linux sandbox on host: %s", mech.Reason)
	}
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	ws, home := filepath.Join(dir, "ws", "coder"), filepath.Join(dir, "home", "coder")
	for _, d := range []string{ws, home} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	// Fake Chromium echoes raw NUL-delimited bytes from fd 3 (CDP in) to fd 4 (CDP out).
	bin, sum := fakeBrowserBin(t, "#!/bin/sh\nexec cat <&3 >&4\n")
	ag := accounts.Agent{Name: "coder", OSUser: me.Username, UID: os.Getuid(), GID: os.Getgid(), Home: home, Workspace: ws}
	launcher := supervisor.NewLauncher()
	svc := &Service{
		Launcher: launcher,
		Accounts: &fakeAccounts{agents: []accounts.Agent{ag}},
		Sandbox:  mech,
		SelfExe:  exe,
	}
	svc.SetPaneConfig(pane.Config{Enabled: true, ChromiumPath: bin, ChromiumSHA256: sum})

	srv := &api.Server{Principal: func(api.Peer) (string, error) { return "aux", nil }}
	svc.Register(srv)
	svc.RegisterPaneCDP(srv)

	res, e := svc.Launch(context.Background(), LaunchParams{
		Kind:       KindPane,
		OwnerAgent: "coder",
		AppOrigin:  "https://shop.example",
		Viewport:   &Viewport{W: 1280, H: 800},
		ProxyPort:  20001,
	})
	if e != nil {
		t.Fatalf("Launch pane: %v", e)
	}
	t.Cleanup(func() { _ = launcher.Signal(res.LaunchID, supervisor.SignalKill) })

	// Connect via api.Server pane.cdp takeover.
	c1, s1 := net.Pipe()
	done1 := make(chan struct{})
	go func() {
		defer close(done1)
		srv.ServeConn(context.Background(), &pipeConn{s1})
	}()
	t.Cleanup(func() { _ = c1.Close() })
	_ = c1.SetDeadline(time.Now().Add(3 * time.Second))

	req, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "pane.cdp",
		"params": map[string]string{"pane_id": res.LaunchID},
	})
	if _, err := c1.Write(append(req, '\n')); err != nil {
		t.Fatal(err)
	}
	r1 := bufio.NewReader(c1)
	line, err := r1.ReadString('\n')
	if err != nil || !bytes.Contains([]byte(line), []byte(`"ok":true`)) {
		t.Fatalf("pane.cdp response = %q (%v)", line, err)
	}

	// Second concurrent pane.cdp gets E_CONFLICT.
	c2, s2 := net.Pipe()
	done2 := make(chan struct{})
	go func() { defer close(done2); srv.ServeConn(context.Background(), &pipeConn{s2}) }()
	_ = c2.SetDeadline(time.Now().Add(2 * time.Second))
	_, _ = c2.Write(append(req, '\n'))
	line2, err := bufio.NewReader(c2).ReadString('\n')
	if err != nil || !bytes.Contains([]byte(line2), []byte(errs.E_CONFLICT)) {
		t.Fatalf("second pane.cdp = %q (%v), want E_CONFLICT", line2, err)
	}
	_ = c2.Close()
	<-done2

	// Round-trip two NUL-delimited CDP messages through the real sandboxed child fds 3/4.
	for _, msg := range []string{
		`{"id":1,"method":"Browser.getVersion"}` + "\x00",
		`{"id":2,"method":"Runtime.evaluate","params":{"expression":"1+1"}}` + "\x00",
	} {
		if _, err := c1.Write([]byte(msg)); err != nil {
			t.Fatalf("write cdp: %v", err)
		}
		got, err := r1.ReadString(0)
		if err != nil || got != msg {
			t.Fatalf("cdp echo = (%q, %v), want %q", got, err, msg)
		}
	}

	// Kill child via proc.signal -> relay must cut immediately.
	if _, e := svc.Signal(context.Background(), "aux", SignalParams{LaunchID: res.LaunchID, Signal: "kill"}); e != nil {
		t.Fatalf("proc.signal kill: %v", e)
	}
	if _, err := r1.ReadByte(); err == nil {
		t.Fatal("expected stream EOF after pane process exit")
	}
	<-done1
}

func TestRealChromePaneSmoke(t *testing.T) {
	chrome := strings.TrimSpace(os.Getenv("TRELLIS_TEST_CHROME"))
	if chrome == "" {
		t.Skip("TRELLIS_TEST_CHROME not set")
	}
	if runtime.GOOS != "linux" {
		t.Skip("Linux only")
	}
	raw, err := os.ReadFile(chrome)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(raw)
	mech := sandbox.Probe()
	if mech.Name == sandbox.ModeNone {
		t.Skipf("no Linux sandbox: %s", mech.Reason)
	}
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	ws, home := filepath.Join(dir, "ws"), filepath.Join(dir, "home")
	_ = os.MkdirAll(ws, 0o700)
	_ = os.MkdirAll(home, 0o700)
	ag := accounts.Agent{Name: "coder", OSUser: me.Username, UID: os.Getuid(), GID: os.Getgid(), Home: home, Workspace: ws}
	launcher := supervisor.NewLauncher()
	svc := &Service{Launcher: launcher, Accounts: &fakeAccounts{agents: []accounts.Agent{ag}}, Sandbox: mech, SelfExe: exe}
	svc.SetPaneConfig(pane.Config{Enabled: true, ChromiumPath: chrome, ChromiumSHA256: hex.EncodeToString(sum[:])})
	srv := &api.Server{Principal: func(api.Peer) (string, error) { return "aux", nil }}
	svc.RegisterPaneCDP(srv)

	res, e := svc.Launch(context.Background(), LaunchParams{
		Kind: KindPane, OwnerAgent: "coder", AppOrigin: "https://shop.example",
		Viewport: &Viewport{W: 1280, H: 800}, ProxyPort: 20001,
	})
	if e != nil {
		t.Fatalf("Launch real chrome: %v", e)
	}
	defer func() { _ = launcher.Signal(res.LaunchID, supervisor.SignalKill) }()

	c, s := net.Pipe()
	done := make(chan struct{})
	go func() { defer close(done); srv.ServeConn(context.Background(), &pipeConn{s}) }()
	defer func() { _ = c.Close(); <-done }()
	_ = c.SetDeadline(time.Now().Add(5 * time.Second))
	req, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "pane.cdp", "params": map[string]string{"pane_id": res.LaunchID}})
	_, _ = c.Write(append(req, '\n'))
	r := bufio.NewReader(c)
	if _, err := r.ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	_, _ = c.Write([]byte(`{"id":1,"method":"Browser.getVersion"}` + "\x00"))
	resp, err := r.ReadString(0)
	if err != nil || !strings.Contains(resp, `"product"`) {
		t.Fatalf("Browser.getVersion = (%q, %v)", resp, err)
	}
}

func TestPaneLaunchOwnsTunnel(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux sandbox spec test")
	}
	f := newFixture(t)
	bin, sum := fakeBrowserBin(t, "#!/bin/sh\nexit 0\n")
	f.svc.SetPaneConfig(pane.Config{Enabled: true, ChromiumPath: bin, ChromiumSHA256: sum})
	f.svc.Sandbox = sandbox.Mechanism{Name: sandbox.ModeBwrap}
	var bound string
	stopped := make(chan struct{})
	f.svc.PaneTunnel = func(agent, origin string) (int, string, func(string), func(), error) {
		if agent != "coder" || origin != "https://shop.example" {
			t.Errorf("hook(%q, %q)", agent, origin)
		}
		return 41234, "tok-1", func(id string) { bound = id }, func() { close(stopped) }, nil
	}
	params := LaunchParams{Kind: KindPane, OwnerAgent: "coder", AppOrigin: "https://shop.example",
		Viewport: &Viewport{W: 1280, H: 800}} // no proxy_port: core owns the tunnel
	res, e := f.svc.Launch(context.Background(), params)
	if e != nil {
		t.Fatalf("Launch pane: %v", e)
	}
	if res.ProxyToken != "tok-1" || bound != res.LaunchID {
		t.Fatalf("ProxyToken=%q bound=%q launch=%q", res.ProxyToken, bound, res.LaunchID)
	}
	if !strings.Contains(strings.Join(f.launcher.specs[0].Args, " "), "127.0.0.1:41234") {
		t.Fatalf("argv lacks hook port: %q", f.launcher.specs[0].Args)
	}
	f.launcher.exit(res.LaunchID)
	select {
	case <-stopped:
	case <-time.After(3 * time.Second):
		t.Fatal("tunnel stop not called on pane exit")
	}

	f.svc.PaneTunnel = func(string, string) (int, string, func(string), func(), error) {
		return 0, "", nil, nil, errors.New("no port")
	}
	if _, e := f.svc.Launch(context.Background(), params); e == nil || !strings.Contains(e.Message, "no port") {
		t.Fatalf("failing hook: %v", e)
	}
}

func TestPaneLaunchCaps(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux sandbox spec test")
	}
	custom := supervisor.Caps{MemBytes: 1 << 30, Procs: 64, CPUPct: 50}
	for _, tc := range []struct {
		name     string
		in, want supervisor.Caps
	}{
		{"default", supervisor.Caps{}, paneDefaultCaps},
		{"caller", custom, custom},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			bin, sum := fakeBrowserBin(t, "#!/bin/sh\nexit 0\n")
			f.svc.SetPaneConfig(pane.Config{Enabled: true, ChromiumPath: bin, ChromiumSHA256: sum})
			f.svc.Sandbox = sandbox.Mechanism{Name: sandbox.ModeBwrap}
			res, e := f.svc.Launch(context.Background(), LaunchParams{
				Kind: KindPane, OwnerAgent: "coder", AppOrigin: "https://shop.example",
				Viewport: &Viewport{W: 1280, H: 800}, ProxyPort: 20001, Caps: tc.in,
			})
			if e != nil {
				t.Fatalf("Launch pane: %v", e)
			}
			if len(f.launcher.specs) != 1 || f.launcher.specs[0].Caps != tc.want {
				t.Fatalf("spec caps = %+v, want %+v", f.launcher.specs, tc.want)
			}
			f.launcher.exit(res.LaunchID)
		})
	}
}
