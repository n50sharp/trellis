package proc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

// ---- fakes at the process edge ----

type fakeLauncher struct {
	mu       sync.Mutex
	gate     func() error
	seq      int
	specs    []supervisor.Spec
	byID     map[string]*supervisor.Launch
	byPID    map[int]*supervisor.Launch
	watchers map[string]chan supervisor.ExitEvent
	signals  []string
}

func newFakeLauncher() *fakeLauncher {
	return &fakeLauncher{byID: map[string]*supervisor.Launch{}, byPID: map[int]*supervisor.Launch{}, watchers: map[string]chan supervisor.ExitEvent{}}
}

func (f *fakeLauncher) Launch(_ context.Context, spec supervisor.Spec) (*supervisor.Launch, error) {
	if f.gate != nil {
		if err := f.gate(); err != nil {
			return nil, err
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seq++
	l := &supervisor.Launch{ID: fmt.Sprintf("l-%d", f.seq), PID: 1000 + f.seq, Principal: spec.Principal, Kind: spec.Kind,
		OSUser: spec.OSUser, Exe: spec.Exe, StartedAt: time.Unix(int64(f.seq), 0).UTC(), State: supervisor.StateRunning}
	f.specs = append(f.specs, spec)
	f.byID[l.ID] = l
	f.byPID[l.PID] = l
	return l, nil
}

func (f *fakeLauncher) add(l supervisor.Launch) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.byID[l.ID] = &l
	f.byPID[l.PID] = &l
}

func (f *fakeLauncher) Lookup(pid int) (*supervisor.Launch, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	l, ok := f.byPID[pid]
	if !ok || l.State != supervisor.StateRunning {
		return nil, false
	}
	cp := *l
	return &cp, true
}

func (f *fakeLauncher) Get(id string) (*supervisor.Launch, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	l, ok := f.byID[id]
	if !ok {
		return nil, false
	}
	cp := *l
	return &cp, true
}

func (f *fakeLauncher) Signal(id string, sig supervisor.Signal) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.byID[id]; !ok {
		return errs.New(errs.E_NOT_FOUND, "no launch")
	}
	f.signals = append(f.signals, id+":"+string(sig))
	return nil
}

func (f *fakeLauncher) List() []*supervisor.Launch {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []*supervisor.Launch
	for i := 1; i <= 100; i++ {
		for _, l := range f.byID {
			if l.StartedAt.Unix() == int64(i) {
				cp := *l
				out = append(out, &cp)
			}
		}
	}
	return out
}

func (f *fakeLauncher) Watch(id string) (<-chan supervisor.ExitEvent, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	ch := make(chan supervisor.ExitEvent, 1)
	f.watchers[id] = ch
	return ch, nil
}

// exit ends a fake launch as the supervisor would.
func (f *fakeLauncher) exit(id string) {
	f.mu.Lock()
	l := f.byID[id]
	l.State = supervisor.StateExited
	delete(f.byPID, l.PID)
	ch := f.watchers[id]
	f.mu.Unlock()
	ch <- supervisor.ExitEvent{LaunchID: id}
	close(ch)
}

type fakeAccounts struct{ agents []accounts.Agent }

func (a *fakeAccounts) List(context.Context) ([]accounts.Agent, error) { return a.agents, nil }
func (a *fakeAccounts) HomePath(n string) string                       { return "/home/" + n }
func (a *fakeAccounts) WorkspacePath(n string) string                  { return "/ws/" + n }
func (a *fakeAccounts) Credential(string) (string, error)              { return "pw-not-logged", nil }

type fakeListener struct {
	closeOnce sync.Once
	closed    chan struct{}
}

func (l *fakeListener) Accept() (api.Conn, error) { <-l.closed; return nil, net.ErrClosed }
func (l *fakeListener) Close() error              { l.closeOnce.Do(func() { close(l.closed) }); return nil }
func (l *fakeListener) Addr() string              { return "fake" }

// ---- fixture ----

type fixture struct {
	svc      *Service
	launcher *fakeLauncher
	listens  int
	resolver map[string]func(api.Peer) (string, error)
	auxRoot  string
	script   string
	nodeExe  string
	agent    accounts.Agent
	mu       sync.Mutex
}

const agentUID = 4242

func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	f := &fixture{launcher: newFakeLauncher(), resolver: map[string]func(api.Peer) (string, error){}}
	f.auxRoot = filepath.Join(dir, "releases", "aux", "a")
	if err := os.MkdirAll(filepath.Join(f.auxRoot, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	f.script = filepath.Join(f.auxRoot, "bin", "trellis-agent.js")
	if err := os.WriteFile(f.script, []byte("// agent\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	f.nodeExe = filepath.Join(dir, "bin", "node")
	ws, home := filepath.Join(dir, "ws", "coder"), filepath.Join(dir, "home", "coder")
	f.agent = accounts.Agent{Name: "coder", OSUser: "trellis-a-coder", UID: agentUID, GID: agentUID, Home: home, Workspace: ws}
	f.svc = &Service{
		Launcher: f.launcher,
		Accounts: &fakeAccounts{agents: []accounts.Agent{f.agent, {Name: "other", OSUser: "trellis-a-other", UID: 4343, Home: home + "o", Workspace: ws + "o"}}},
		NodeExe:  f.nodeExe,
		AuxRoot:  func() string { return f.auxRoot },
		Sandbox:  sandbox.Mechanism{Name: sandbox.ModeLandlock},
		SelfExe:  "/opt/trellis/bin/trellisd",
		CoreDir:  filepath.Join(dir, "core"),
		Serve: func(ctx context.Context, ln api.Listener, principal func(api.Peer) (string, error)) error {
			f.mu.Lock()
			f.resolver[ln.Addr()] = principal
			f.mu.Unlock()
			_, _ = ln.Accept()
			return nil
		},
	}
	f.svc.listen = func(ag accounts.Agent, path string) (api.Listener, func(api.Peer) error, error) {
		f.mu.Lock()
		f.listens++
		f.mu.Unlock()
		return &fakeListener{closed: make(chan struct{})}, func(p api.Peer) error {
			if p.UID != ag.UID {
				return errors.New("wrong uid")
			}
			return nil
		}, nil
	}
	return f
}

func (f *fixture) params() LaunchParams {
	return LaunchParams{Kind: "agent", OwnerAgent: "coder", Argv: []string{f.nodeExe, f.script, "--session", "s1"},
		Env: map[string]string{"TRELLIS_LOG_LEVEL": "debug"}}
}

func wantCode(t *testing.T, e *errs.Error, code string) {
	t.Helper()
	if e == nil || e.Code != code {
		t.Fatalf("error = %v, want %s", e, code)
	}
}

// ---- tests ----

func TestLaunchRejects(t *testing.T) {
	f := newFixture(t)
	outside := filepath.Join(filepath.Dir(f.auxRoot), "evil.js")
	if err := os.WriteFile(outside, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(f.auxRoot, "bin", "link.js")
	linkErr := os.Symlink(outside, link)

	cases := []struct {
		name string
		mod  func(p *LaunchParams)
		code string
	}{
		{"kind plugin", func(p *LaunchParams) { p.Kind = "plugin" }, errs.E_BAD_REQUEST},
		{"kind empty", func(p *LaunchParams) { p.Kind = "" }, errs.E_BAD_REQUEST},
		{"bad agent name", func(p *LaunchParams) { p.OwnerAgent = "Bad/Name" }, errs.E_BAD_REQUEST},
		{"unknown agent", func(p *LaunchParams) { p.OwnerAgent = "ghost" }, errs.E_NOT_FOUND},
		{"argv too short", func(p *LaunchParams) { p.Argv = p.Argv[:1] }, errs.E_BAD_REQUEST},
		{"argv0 not node", func(p *LaunchParams) { p.Argv[0] = "/bin/sh" }, errs.E_BAD_REQUEST},
		{"script relative", func(p *LaunchParams) { p.Argv[1] = "bin/trellis-agent.js" }, errs.E_BAD_REQUEST},
		{"script outside slot", func(p *LaunchParams) { p.Argv[1] = outside }, errs.E_BAD_REQUEST},
		{"script dotdot", func(p *LaunchParams) { p.Argv[1] = filepath.Join(f.auxRoot, "..", "evil.js") }, errs.E_BAD_REQUEST},
		{"script is slot dir", func(p *LaunchParams) { p.Argv[1] = f.auxRoot }, errs.E_BAD_REQUEST},
		{"script is a dir", func(p *LaunchParams) { p.Argv[1] = filepath.Join(f.auxRoot, "bin") }, errs.E_BAD_REQUEST},
		{"script missing", func(p *LaunchParams) { p.Argv[1] = filepath.Join(f.auxRoot, "nope.js") }, errs.E_BAD_REQUEST},
		{"node option before script", func(p *LaunchParams) { p.Argv = []string{f.nodeExe, "--inspect", f.script} }, errs.E_BAD_REQUEST},
		{"nul in argv", func(p *LaunchParams) { p.Argv = append(p.Argv, "a\x00b") }, errs.E_BAD_REQUEST},
		{"env PATH", func(p *LaunchParams) { p.Env = map[string]string{"PATH": "/tmp"} }, errs.E_BAD_REQUEST},
		{"env NODE_OPTIONS", func(p *LaunchParams) { p.Env = map[string]string{"NODE_OPTIONS": "--require x"} }, errs.E_BAD_REQUEST},
		{"env lowercase", func(p *LaunchParams) { p.Env = map[string]string{"TRELLIS_x": "1"} }, errs.E_BAD_REQUEST},
		{"env digit", func(p *LaunchParams) { p.Env = map[string]string{"TRELLIS_A1": "1"} }, errs.E_BAD_REQUEST},
		{"env core key", func(p *LaunchParams) { p.Env = map[string]string{EnvCoreSocket: "/tmp/x.sock"} }, errs.E_BAD_REQUEST},
		{"env agent key", func(p *LaunchParams) { p.Env = map[string]string{EnvAgent: "other"} }, errs.E_BAD_REQUEST},
		{"negative caps", func(p *LaunchParams) { p.Caps.MemBytes = -1 }, errs.E_BAD_REQUEST},
	}
	if linkErr == nil {
		cases = append(cases, struct {
			name string
			mod  func(p *LaunchParams)
			code string
		}{"symlink out of slot", func(p *LaunchParams) { p.Argv[1] = link }, errs.E_BAD_REQUEST})
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := f.params()
			tc.mod(&p)
			_, e := f.svc.Launch(context.Background(), p)
			wantCode(t, e, tc.code)
		})
	}
	if len(f.launcher.specs) != 0 || f.listens != 0 {
		t.Fatalf("a rejected launch reached the launcher (%d) or opened an endpoint (%d)", len(f.launcher.specs), f.listens)
	}

	t.Run("no active slot", func(t *testing.T) {
		f.svc.AuxRoot = func() string { return "" }
		defer func() { f.svc.AuxRoot = func() string { return f.auxRoot } }()
		_, e := f.svc.Launch(context.Background(), f.params())
		wantCode(t, e, errs.E_UNAVAILABLE)
	})
	t.Run("slot switched", func(t *testing.T) {
		other := filepath.Join(filepath.Dir(f.auxRoot), "b")
		if err := os.MkdirAll(other, 0o755); err != nil {
			t.Fatal(err)
		}
		f.svc.AuxRoot = func() string { return other }
		defer func() { f.svc.AuxRoot = func() string { return f.auxRoot } }()
		_, e := f.svc.Launch(context.Background(), f.params())
		wantCode(t, e, errs.E_BAD_REQUEST)
	})
}

func TestLaunchStopped(t *testing.T) {
	f := newFixture(t)
	f.svc.Gate = func() error { return errs.New(errs.E_STOPPED, "local stop is set") }
	_, e := f.svc.Launch(context.Background(), f.params())
	wantCode(t, e, errs.E_STOPPED)
	if f.listens != 0 {
		t.Fatal("stopped launch opened an endpoint")
	}

	// The launcher's own Gate (supervisor.Launcher.Gate) also refuses; the endpoint closes again.
	f.svc.Gate = nil
	f.launcher.gate = func() error { return errs.New(errs.E_STOPPED, "local stop is set") }
	_, e = f.svc.Launch(context.Background(), f.params())
	wantCode(t, e, errs.E_STOPPED)
	if f.svc.EndpointOpen("coder") {
		t.Fatal("endpoint left open after a refused launch")
	}
}

func TestLaunchSpecEnvAndEndpointLifetime(t *testing.T) {
	f := newFixture(t)
	res, e := f.svc.Launch(context.Background(), f.params())
	if e != nil {
		t.Fatalf("Launch: %v", e)
	}
	endpoint := agentEndpoint(f.svc.CoreDir, "coder")
	if res.Endpoint != endpoint || res.OSUser != "trellis-a-coder" || res.LaunchID == "" {
		t.Fatalf("result = %+v", res)
	}
	spec := f.launcher.specs[0]
	if spec.Principal != "agent:coder" || spec.Kind != supervisor.KindAgent || spec.OSUser != "trellis-a-coder" || spec.Dir != f.agent.Workspace {
		t.Fatalf("spec identity = %+v", spec)
	}
	env := map[string]string{}
	for _, kv := range spec.Env {
		k, v, _ := strings.Cut(kv, "=")
		env[k] = v
	}
	want := map[string]string{
		EnvAgent: "coder", EnvCoreSocket: endpoint, EnvWorkspace: f.agent.Workspace,
		"TRELLIS_LOG_LEVEL": "debug",
	}
	for k, v := range osEnv(f.agent) {
		want[k] = v
	}
	if len(env) != len(want) {
		t.Fatalf("env = %v, want exactly %v", env, want)
	}
	for k, v := range want {
		if env[k] != v {
			t.Fatalf("env[%s] = %q, want %q", k, env[k], v)
		}
	}
	if runtime.GOOS == "windows" {
		if spec.Exe != f.nodeExe || spec.Password == "" {
			t.Fatalf("windows spec exe=%q password set=%v", spec.Exe, spec.Password != "")
		}
	} else {
		args := strings.Join(spec.Args, " ")
		if spec.Exe != "/opt/trellis/bin/trellisd" || spec.Password != "" {
			t.Fatalf("linux spec exe = %q", spec.Exe)
		}
		for _, frag := range []string{
			"sandbox-exec --landlock",
			"--workspace " + f.agent.Workspace,
			"--home " + f.agent.Home,
			"--ro " + f.auxRoot,
			"--ro " + filepath.Dir(f.nodeExe),
			"--socket " + endpoint,
			"-- " + f.nodeExe + " " + f.script + " --session s1",
		} {
			if !strings.Contains(args, frag) {
				t.Fatalf("sandbox args %q lack %q", args, frag)
			}
		}
	}

	// One endpoint per agent: a second launch reuses it; it closes after the last exit.
	res2, e := f.svc.Launch(context.Background(), f.params())
	if e != nil {
		t.Fatalf("second Launch: %v", e)
	}
	if f.listens != 1 {
		t.Fatalf("listens = %d, want 1", f.listens)
	}
	f.launcher.exit(res.LaunchID)
	waitFor(t, func() bool { return f.svc.EndpointOpen("coder") }, true)
	f.launcher.exit(res2.LaunchID)
	waitFor(t, func() bool { return f.svc.EndpointOpen("coder") }, false)

	// The next launch opens a fresh endpoint.
	if _, e := f.svc.Launch(context.Background(), f.params()); e != nil {
		t.Fatalf("third Launch: %v", e)
	}
	if f.listens != 2 || !f.svc.EndpointOpen("coder") {
		t.Fatalf("listens = %d open = %v, want a reopened endpoint", f.listens, f.svc.EndpointOpen("coder"))
	}
}

func waitFor(t *testing.T, cond func() bool, want bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cond() == want {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("condition never became %v", want)
}

func TestAgentPrincipalResolution(t *testing.T) {
	f := newFixture(t)
	f.launcher.add(supervisor.Launch{ID: "l-coder", PID: 500, Principal: "agent:coder", Kind: supervisor.KindAgent, State: supervisor.StateRunning})
	f.launcher.add(supervisor.Launch{ID: "l-other", PID: 700, Principal: "agent:other", Kind: supervisor.KindAgent, State: supervisor.StateRunning})
	f.launcher.add(supervisor.Launch{ID: "l-aux", PID: 800, Principal: "aux", Kind: supervisor.KindAux, State: supervisor.StateRunning})
	procs := map[int]ProcInfo{
		500: {PPID: 1, Start: 100},
		501: {PPID: 500, Start: 110}, // bwrap child
		502: {PPID: 501, Start: 120}, // node under bwrap
		503: {PPID: 500, Start: 90},  // "child" older than the launch: recycled pid
		600: {PPID: 1, Start: 50},    // unrelated process of the same user
		601: {PPID: 600, Start: 60},
		701: {PPID: 700, Start: 300}, // child of the other agent's launch
		801: {PPID: 800, Start: 300}, // child of aux
		900: {PPID: 900, Start: 1},   // self-parented
	}
	f.svc.procInfo = func(pid int) (ProcInfo, error) {
		pi, ok := procs[pid]
		if !ok {
			return ProcInfo{}, errors.New("no such process")
		}
		return pi, nil
	}
	f.svc.peerCheck = f.svc.pidIsLaunchOf // the Linux parent walk, on every GOOS
	resolve := f.svc.agentPrincipal("coder", func(p api.Peer) error {
		if p.UID != agentUID {
			return errors.New("wrong uid")
		}
		return nil
	})
	for _, tc := range []struct {
		pid, uid int
		ok       bool
	}{
		{500, agentUID, true},
		{501, agentUID, true},
		{502, agentUID, true},
		{502, 0, false}, // right pid, wrong user
		{503, agentUID, false},
		{600, agentUID, false},
		{601, agentUID, false},
		{700, agentUID, false},
		{701, agentUID, false},
		{801, agentUID, false},
		{900, agentUID, false},
		{999, agentUID, false},
	} {
		got, err := resolve(api.Peer{PID: tc.pid, UID: tc.uid})
		if tc.ok && (err != nil || got != "agent:coder") {
			t.Errorf("pid %d uid %d: (%q, %v), want agent:coder", tc.pid, tc.uid, got, err)
		}
		if !tc.ok && err == nil {
			t.Errorf("pid %d uid %d: resolved %q, want refusal", tc.pid, tc.uid, got)
		}
	}
	// Once the launch exits, its children are nobody.
	f.launcher.mu.Lock()
	f.launcher.byPID[500].State = supervisor.StateExited
	f.launcher.mu.Unlock()
	if got, err := resolve(api.Peer{PID: 502, UID: agentUID}); err == nil {
		t.Fatalf("child of an exited launch resolved %q", got)
	}
}

func openLedger(t *testing.T) *ledger.Writer {
	t.Helper()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	return w
}

func TestSignalAppendsProcSignaled(t *testing.T) {
	f := newFixture(t)
	f.svc.Ledger = openLedger(t)
	res, e := f.svc.Launch(context.Background(), f.params())
	if e != nil {
		t.Fatal(e)
	}
	f.launcher.add(supervisor.Launch{ID: "l-aux", PID: 800, Principal: "aux", Kind: supervisor.KindAux, State: supervisor.StateRunning, StartedAt: time.Unix(50, 0)})

	if _, e := f.svc.Signal(context.Background(), "aux", SignalParams{LaunchID: res.LaunchID, Signal: "pause"}); e != nil {
		t.Fatalf("pause: %v", e)
	}
	if _, e := f.svc.Signal(context.Background(), "admin", SignalParams{LaunchID: res.LaunchID, Signal: "kill"}); e != nil {
		t.Fatalf("kill: %v", e)
	}
	_, e = f.svc.Signal(context.Background(), "aux", SignalParams{LaunchID: res.LaunchID, Signal: "hup"})
	wantCode(t, e, errs.E_BAD_REQUEST)
	_, e = f.svc.Signal(context.Background(), "aux", SignalParams{LaunchID: "l-none", Signal: "stop"})
	wantCode(t, e, errs.E_NOT_FOUND)
	_, e = f.svc.Signal(context.Background(), "aux", SignalParams{LaunchID: "l-aux", Signal: "kill"})
	wantCode(t, e, errs.E_FORBIDDEN)
	_, e = f.svc.Signal(context.Background(), "aux", SignalParams{Signal: "kill"})
	wantCode(t, e, errs.E_BAD_REQUEST)

	if got := strings.Join(f.launcher.signals, ","); got != res.LaunchID+":pause,"+res.LaunchID+":kill" {
		t.Fatalf("launcher signals = %s", got)
	}
	evs, err := f.svc.Ledger.Read(0, 100)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, ev := range evs {
		if ev.Kind != EventProcSignaled {
			continue
		}
		var p struct {
			LaunchID  string         `json:"launch_id"`
			Principal string         `json:"principal"`
			Signal    string         `json:"signal"`
			By        string         `json:"by"`
			Audit     map[string]any `json:"audit"`
		}
		if err := json.Unmarshal(ev.Payload, &p); err != nil {
			t.Fatal(err)
		}
		if p.LaunchID != res.LaunchID || p.Principal != "agent:coder" || p.Audit["action_digest"] == nil || ev.AgentID != "coder" || ev.Principal != p.By {
			t.Fatalf("proc.signaled = %s (agent_id %q principal %q)", ev.Payload, ev.AgentID, ev.Principal)
		}
		got = append(got, p.Signal+"/"+p.By)
	}
	if strings.Join(got, ",") != "pause/aux,kill/admin" {
		t.Fatalf("proc.signaled events = %v", got)
	}
	if err := f.svc.Ledger.Verify(0); err != nil {
		t.Fatalf("ledger verify: %v", err)
	}
}

func TestListFiltersAndPages(t *testing.T) {
	f := newFixture(t)
	var ids []string
	for i := 0; i < 3; i++ {
		res, e := f.svc.Launch(context.Background(), f.params())
		if e != nil {
			t.Fatal(e)
		}
		ids = append(ids, res.LaunchID)
	}
	f.launcher.add(supervisor.Launch{ID: "l-aux", PID: 800, Principal: "aux", Kind: supervisor.KindAux, State: supervisor.StateRunning, StartedAt: time.Unix(50, 0)})
	f.launcher.exit(ids[0])

	all, e := f.svc.List(ListParams{})
	if e != nil || len(all.Launches) != 4 {
		t.Fatalf("List all = %+v %v", all, e)
	}
	mine, _ := f.svc.List(ListParams{Filter: ListFilter{OwnerAgent: "coder", State: "running"}})
	if len(mine.Launches) != 2 || mine.Launches[0].LaunchID != ids[1] || mine.Launches[0].Endpoint == "" || mine.Launches[0].OwnerAgent != "coder" {
		t.Fatalf("List running coder = %+v", mine.Launches)
	}
	aux, _ := f.svc.List(ListParams{Filter: ListFilter{Kind: "aux"}})
	if len(aux.Launches) != 1 || aux.Launches[0].OwnerAgent != "" {
		t.Fatalf("List aux = %+v", aux.Launches)
	}
	page, _ := f.svc.List(ListParams{Limit: 2})
	if len(page.Launches) != 2 || page.NextCursor != page.Launches[1].LaunchID {
		t.Fatalf("page 1 = %+v", page)
	}
	rest, _ := f.svc.List(ListParams{Limit: 2, Cursor: page.NextCursor})
	if len(rest.Launches) != 2 || rest.NextCursor != "" || rest.Launches[0].LaunchID == page.Launches[1].LaunchID {
		t.Fatalf("page 2 = %+v", rest)
	}
	_, e = f.svc.List(ListParams{Filter: ListFilter{State: "zombie"}})
	wantCode(t, e, errs.E_BAD_REQUEST)
	_, e = f.svc.List(ListParams{Limit: 501})
	wantCode(t, e, errs.E_BAD_REQUEST)
	_, e = f.svc.List(ListParams{Cursor: "l-missing"})
	wantCode(t, e, errs.E_BAD_REQUEST)

	raw, _ := json.Marshal(all)
	for _, leak := range []string{"pw-not-logged", "password", "TRELLIS_LOG_LEVEL", `"env"`} {
		if strings.Contains(string(raw), leak) {
			t.Fatalf("proc.list leaks %q: %s", leak, raw)
		}
	}
}

// TestRegisteredMethods drives the three methods through api.Server dispatch, so the
// permission table and the JSON shapes are the real ones.
func TestRegisteredMethods(t *testing.T) {
	f := newFixture(t)
	srv := &api.Server{Principal: func(api.Peer) (string, error) { return "aux", nil }, Logf: func(string, ...any) {}}
	f.svc.Register(srv)

	call := func(principal, method string, params any) (json.RawMessage, string) {
		t.Helper()
		ln := newPipeListener()
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		go func() {
			_ = srv.ServeWith(ctx, ln, func(api.Peer) (string, error) { return principal, nil })
		}()
		return ln.call(t, method, params)
	}

	res, errCode := call("aux", "proc.launch", f.params())
	if errCode != "" {
		t.Fatalf("proc.launch: %s", errCode)
	}
	var lr LaunchResult
	if err := json.Unmarshal(res, &lr); err != nil || lr.LaunchID == "" {
		t.Fatalf("proc.launch result %s", res)
	}
	if _, errCode = call("agent:coder", "proc.launch", f.params()); errCode != errs.E_FORBIDDEN {
		t.Fatalf("agent proc.launch = %q, want E_FORBIDDEN", errCode)
	}
	if _, errCode = call("aux", "proc.launch", json.RawMessage(`{"kind":7}`)); errCode != errs.E_BAD_REQUEST {
		t.Fatalf("malformed proc.launch = %q", errCode)
	}
	if res, errCode = call("admin", "proc.list", map[string]any{"filter": map[string]string{"owner_agent": "coder"}}); errCode != "" || !strings.Contains(string(res), lr.LaunchID) {
		t.Fatalf("admin proc.list = %s %s", res, errCode)
	}
	if res, errCode = call("aux", "proc.signal", SignalParams{LaunchID: lr.LaunchID, Signal: "resume"}); errCode != "" || !strings.Contains(string(res), `"ok":true`) {
		t.Fatalf("proc.signal = %s %s", res, errCode)
	}
}

// TestAgentPrincipalJobMembership covers the Windows pid check (section 2.1): the client
// must be inside the Job Object of a running launch of the agent (IsProcessInJob, faked
// here). Membership decides, not ancestry.
func TestAgentPrincipalJobMembership(t *testing.T) {
	f := newFixture(t)
	at := func(i int64) time.Time { return time.Unix(i, 0).UTC() }
	f.launcher.add(supervisor.Launch{ID: "l-coder", PID: 500, Principal: "agent:coder", Kind: supervisor.KindAgent, State: supervisor.StateRunning, StartedAt: at(1)})
	f.launcher.add(supervisor.Launch{ID: "l-other", PID: 700, Principal: "agent:other", Kind: supervisor.KindAgent, State: supervisor.StateRunning, StartedAt: at(2)})
	f.launcher.add(supervisor.Launch{ID: "l-aux", PID: 800, Principal: "aux", Kind: supervisor.KindAux, State: supervisor.StateRunning, StartedAt: at(3)})
	f.launcher.add(supervisor.Launch{ID: "l-stale", PID: 550, Principal: "agent:coder", Kind: supervisor.KindAgent, State: supervisor.StateRunning, StartedAt: at(4)})
	// pid 550 now maps to a different record (recycled): the stale launch must not vouch.
	f.launcher.mu.Lock()
	f.launcher.byPID[550] = &supervisor.Launch{ID: "l-recycled", PID: 550, Principal: "agent:other", Kind: supervisor.KindAgent, State: supervisor.StateRunning}
	f.launcher.mu.Unlock()

	jobs := map[int][]int{ // launch pid -> processes inside its Job Object
		500: {500, 502, 900}, // 900: in the job but not a descendant of 500
		700: {700, 701},
		800: {800, 801},
		550: {555},
	}
	var calls int
	f.svc.jobMember = func(client, launch int, still func() bool) (bool, error) {
		calls++
		if !still() {
			return false, errors.New("launch pid recycled")
		}
		for _, p := range jobs[launch] {
			if p == client {
				return true, nil
			}
		}
		return false, nil
	}
	f.svc.peerCheck = f.svc.pidInLaunchJob
	resolve := f.svc.agentPrincipal("coder", func(p api.Peer) error {
		if p.SID != "S-coder" {
			return errors.New("wrong SID")
		}
		return nil
	})
	for _, tc := range []struct {
		pid int
		sid string
		ok  bool
	}{
		{500, "S-coder", true},
		{502, "S-coder", true},
		{900, "S-coder", true},  // job member, whoever its parent is
		{501, "S-coder", false}, // child that left the job (breakaway): not confined, refused
		{502, "S-other", false}, // right job, wrong account
		{701, "S-coder", false}, // the other agent's job
		{801, "S-coder", false}, // aux's job
		{555, "S-coder", false}, // job of a launch record whose pid was recycled
		{0, "S-coder", false},
	} {
		got, err := resolve(api.Peer{PID: tc.pid, SID: tc.sid})
		if tc.ok && (err != nil || got != "agent:coder") {
			t.Errorf("pid %d sid %s: (%q, %v), want agent:coder", tc.pid, tc.sid, got, err)
		}
		if !tc.ok && err == nil {
			t.Errorf("pid %d sid %s: resolved %q, want refusal", tc.pid, tc.sid, got)
		}
	}
	if calls == 0 {
		t.Fatal("job membership was never consulted")
	}
	// Once the launch exits, its job vouches for nobody.
	f.launcher.mu.Lock()
	f.launcher.byID["l-coder"].State = supervisor.StateExited
	f.launcher.byPID[500].State = supervisor.StateExited
	f.launcher.mu.Unlock()
	if got, err := resolve(api.Peer{PID: 900, SID: "S-coder"}); err == nil {
		t.Fatalf("member of an exited launch's job resolved %q", got)
	}
}

// slowListener holds its Close until gate opens, like a named pipe or socket whose close
// is still in progress; the path is busy until then.
type slowListener struct {
	fakeListener
	started chan struct{}
	gate    chan struct{}
	busy    *atomic.Int32
}

func (l *slowListener) Close() error {
	l.closeOnce.Do(func() {
		close(l.started)
		<-l.gate
		l.busy.Add(-1)
		close(l.closed)
	})
	return nil
}

// TestReleaseAcquireRace: a launch of the same agent while its last launch's endpoint is
// still closing waits for the close and opens a fresh endpoint (review finding on T024).
func TestReleaseAcquireRace(t *testing.T) {
	f := newFixture(t)
	var busy atomic.Int32
	var mu sync.Mutex
	var lns []*slowListener
	f.svc.listen = func(ag accounts.Agent, path string) (api.Listener, func(api.Peer) error, error) {
		if busy.Load() > 0 {
			return nil, nil, errors.New("address already in use")
		}
		busy.Add(1)
		l := &slowListener{fakeListener: fakeListener{closed: make(chan struct{})}, started: make(chan struct{}), gate: make(chan struct{}), busy: &busy}
		mu.Lock()
		lns = append(lns, l)
		mu.Unlock()
		return l, func(api.Peer) error { return nil }, nil
	}
	res, e := f.svc.Launch(context.Background(), f.params())
	if e != nil {
		t.Fatalf("Launch: %v", e)
	}
	f.launcher.exit(res.LaunchID)
	first := lns[0]
	select {
	case <-first.started:
	case <-time.After(2 * time.Second):
		t.Fatal("release did not start closing the endpoint")
	}
	if f.svc.EndpointOpen("coder") {
		t.Fatal("a closing endpoint reported open")
	}

	done := make(chan *errs.Error, 1)
	go func() {
		_, e := f.svc.Launch(context.Background(), f.params())
		done <- e
	}()
	select {
	case e := <-done:
		t.Fatalf("launch finished while the old endpoint was still closing: %v", e)
	case <-time.After(100 * time.Millisecond):
	}
	close(first.gate)
	select {
	case e := <-done:
		if e != nil {
			t.Fatalf("launch after the close: %v", e)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("launch never finished")
	}
	mu.Lock()
	n := len(lns)
	mu.Unlock()
	if n != 2 || !f.svc.EndpointOpen("coder") {
		t.Fatalf("listeners = %d open = %v, want a fresh endpoint", n, f.svc.EndpointOpen("coder"))
	}
	close(lns[1].gate)
}

func TestRunning(t *testing.T) {
	f := newFixture(t)
	f.launcher.add(supervisor.Launch{ID: "l-coder", PID: 500, Principal: "agent:coder", Kind: supervisor.KindAgent, State: supervisor.StateRunning})
	f.launcher.add(supervisor.Launch{ID: "l-aux", PID: 800, Principal: "aux", Kind: supervisor.KindAux, State: supervisor.StateRunning})
	f.launcher.add(supervisor.Launch{ID: "l-old", PID: 501, Principal: "agent:coder", Kind: supervisor.KindAgent, State: supervisor.StateExited})
	for _, c := range []struct {
		agent, id string
		want      bool
	}{{"coder", "l-coder", true}, {"other", "l-coder", false}, {"coder", "l-old", false}, {"aux", "l-aux", false}, {"coder", "", false}, {"coder", "nope", false}} {
		if got := f.svc.Running(c.agent, c.id); got != c.want {
			t.Fatalf("Running(%q, %q) = %v", c.agent, c.id, got)
		}
	}
}
