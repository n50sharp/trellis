package proc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/supervisor"
)

// agentScript is the stand-in trellis-agent: it calls core.hello on its own endpoint and
// on another agent's, connects to its agent bus, writes in its home and workspace, then
// writes a heartbeat file every 20ms. With argv[2] == "idle" it only stays alive.
const agentScript = `import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
const ws = process.env.TRELLIS_WORKSPACE;
function rpc(sock, method) {
  return new Promise((resolve) => {
    let buf = '';
    const c = net.createConnection(sock);
    c.on('connect', () => c.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }) + '\n'));
    c.on('data', (d) => { buf += d; const i = buf.indexOf('\n'); if (i >= 0) { resolve(JSON.parse(buf.slice(0, i))); c.destroy(); } });
    c.on('error', (e) => resolve({ transport_error: e.code || String(e) }));
    c.on('close', () => resolve({ transport_error: 'closed' }));
  });
}
if (process.argv[2] === 'idle') {
  setInterval(() => {}, 1000);
} else {
  const hello = await rpc(process.env.TRELLIS_CORE_SOCKET, 'core.hello');
  const other = process.env.TRELLIS_TEST_OTHER ? await rpc(process.env.TRELLIS_TEST_OTHER, 'core.hello') : null;
  const bus = await new Promise((resolve) => {
    const c = net.createConnection(process.env.TRELLIS_AUX_BUS);
    c.on('connect', () => { c.end('bus-hello\n'); resolve('connected'); });
    c.on('error', (e) => resolve(e.code || String(e)));
  });
  let homeWrite = 'ok';
  try { fs.writeFileSync(path.join(process.env.HOME || process.env.USERPROFILE, 'home.txt'), 'h'); } catch (e) { homeWrite = e.code || String(e); }
  let shadow = 'readable';
  try { fs.readFileSync('/etc/shadow'); } catch (e) { shadow = e.code || String(e); }
  fs.writeFileSync(path.join(ws, 'report.json'), JSON.stringify({ hello, other, bus, homeWrite, shadow, env: Object.keys(process.env) }));
  let n = 0;
  setInterval(() => { fs.writeFileSync(path.join(ws, 'beat'), String(++n)); }, 20);
}
`

func writeAgentScript(t *testing.T, auxRoot string) string {
	t.Helper()
	p := filepath.Join(auxRoot, "trellis-agent.mjs")
	if err := os.WriteFile(p, []byte(agentScript), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

type agentScenario struct {
	svc           *Service
	agent, other  string
	workspace     string
	nodeExe       string
	script        string
	busLines      <-chan string
	shadowDenied  bool
	dial          func(path string) (io.ReadWriteCloser, error)
	checkEndpoint func(t *testing.T, path string) // optional OS check of the opened endpoint
}

type agentReport struct {
	Hello struct {
		Result struct {
			Principal string `json:"principal"`
		} `json:"result"`
		Error          json.RawMessage `json:"error"`
		TransportError string          `json:"transport_error"`
	} `json:"hello"`
	Other struct {
		Result         json.RawMessage `json:"result"`
		Error          json.RawMessage `json:"error"`
		TransportError string          `json:"transport_error"`
	} `json:"other"`
	Bus       string   `json:"bus"`
	HomeWrite string   `json:"homeWrite"`
	Shadow    string   `json:"shadow"`
	Env       []string `json:"env"`
}

// poll waits up to d for cond (short sleeps; no single sleep near 2s).
func poll(d time.Duration, cond func() bool) bool {
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		if cond() {
			return true
		}
		time.Sleep(20 * time.Millisecond)
	}
	return cond()
}

func readBeat(ws string) int {
	raw, err := os.ReadFile(filepath.Join(ws, "beat"))
	if err != nil {
		return -1
	}
	n, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil {
		return -1
	}
	return n
}

// helloOver calls core.hello over an endpoint and returns the resolved principal or "".
func helloOver(t *testing.T, sc *agentScenario, path string) string {
	t.Helper()
	c, err := sc.dial(path)
	if err != nil {
		return ""
	}
	defer c.Close()
	if _, err := c.Write([]byte(`{"jsonrpc":"2.0","id":1,"method":"core.hello","params":{}}` + "\n")); err != nil {
		return ""
	}
	type res struct {
		line string
		err  error
	}
	ch := make(chan res, 1)
	go func() {
		line, err := bufio.NewReader(c).ReadString('\n')
		ch <- res{line, err}
	}()
	select {
	case r := <-ch:
		var resp struct {
			Result struct {
				Principal string `json:"principal"`
			} `json:"result"`
		}
		if r.err != nil || json.Unmarshal([]byte(r.line), &resp) != nil {
			return ""
		}
		return resp.Result.Principal
	case <-time.After(2 * time.Second):
		return ""
	}
}

func runAgentScenario(t *testing.T, sc *agentScenario) {
	t.Helper()
	ctx := context.Background()
	svc := sc.svc

	idle, e := svc.Launch(ctx, LaunchParams{Kind: "agent", OwnerAgent: sc.other, Argv: []string{sc.nodeExe, sc.script, "idle"}, Bus: expectedBus(svc.busDir(), sc.other)})
	if e != nil {
		t.Fatalf("launch %s: %v", sc.other, e)
	}
	t.Cleanup(func() { _, _ = svc.Signal(ctx, "test", SignalParams{LaunchID: idle.LaunchID, Signal: "kill"}) })

	res, e := svc.Launch(ctx, LaunchParams{
		Kind: "agent", OwnerAgent: sc.agent, Argv: []string{sc.nodeExe, sc.script},
		Env: map[string]string{"TRELLIS_TEST_OTHER": idle.Endpoint}, Bus: expectedBus(svc.busDir(), sc.agent),
	})
	if e != nil {
		t.Fatalf("launch %s: %v", sc.agent, e)
	}
	t.Cleanup(func() { _, _ = svc.Signal(ctx, "test", SignalParams{LaunchID: res.LaunchID, Signal: "kill"}) })
	exitCh, err := svc.Launcher.Watch(res.LaunchID)
	if err != nil {
		t.Fatal(err)
	}
	if sc.checkEndpoint != nil {
		sc.checkEndpoint(t, res.Endpoint)
	}

	reportPath := filepath.Join(sc.workspace, "report.json")
	var rep agentReport
	var early *supervisor.ExitEvent
	if !poll(15*time.Second, func() bool {
		select {
		case ev := <-exitCh:
			early = &ev
			return true
		default:
		}
		raw, err := os.ReadFile(reportPath)
		return err == nil && json.Unmarshal(raw, &rep) == nil
	}) {
		t.Fatalf("agent wrote no report at %s", reportPath)
	}
	if early != nil {
		t.Fatalf("agent exited before reporting: %+v", *early)
	}
	t.Logf("agent report: %+v", rep)

	if rep.Hello.Result.Principal != "agent:"+sc.agent {
		t.Fatalf("core.hello on own endpoint = %+v, want principal agent:%s", rep.Hello, sc.agent)
	}
	if len(rep.Other.Result) != 0 {
		t.Fatalf("agent %s reached %s's endpoint: %s", sc.agent, sc.other, rep.Other.Result)
	}
	if rep.Bus != "connected" {
		t.Fatalf("bus connect = %q", rep.Bus)
	}
	select {
	case line := <-sc.busLines:
		if line != "bus-hello" {
			t.Fatalf("bus got %q", line)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("bus listener saw no client")
	}
	if rep.HomeWrite != "ok" {
		t.Fatalf("home write = %q", rep.HomeWrite)
	}
	if sc.shadowDenied && rep.Shadow == "readable" {
		t.Fatal("agent read /etc/shadow")
	}
	allowed := map[string]bool{"PWD": true} // bwrap sets PWD to the chdir target
	for k := range osEnv(accountsAgentFor(t, svc, sc.agent)) {
		allowed[strings.ToUpper(k)] = true
	}
	for _, k := range rep.Env {
		if !allowed[strings.ToUpper(k)] && !envKeyPattern.MatchString(k) && !strings.HasPrefix(k, "=") {
			t.Fatalf("agent env has unexpected key %q (all: %v)", k, rep.Env)
		}
	}

	// A process that is not a launch of the agent gets no principal on its endpoint.
	if got := helloOver(t, sc, res.Endpoint); got != "" {
		t.Fatalf("the test process resolved as %q on %s", got, res.Endpoint)
	}

	// pause stops the heartbeat, resume restarts it, kill ends the launch.
	if !poll(3*time.Second, func() bool { return readBeat(sc.workspace) > 0 }) {
		t.Fatal("no heartbeat")
	}
	if _, e := svc.Signal(ctx, "aux", SignalParams{LaunchID: res.LaunchID, Signal: "pause"}); e != nil {
		t.Fatalf("pause: %v", e)
	}
	time.Sleep(150 * time.Millisecond)
	paused := readBeat(sc.workspace)
	time.Sleep(300 * time.Millisecond)
	if now := readBeat(sc.workspace); now != paused {
		t.Fatalf("heartbeat moved while paused: %d -> %d", paused, now)
	}
	if _, e := svc.Signal(ctx, "aux", SignalParams{LaunchID: res.LaunchID, Signal: "resume"}); e != nil {
		t.Fatalf("resume: %v", e)
	}
	if !poll(3*time.Second, func() bool { return readBeat(sc.workspace) > paused }) {
		t.Fatal("heartbeat did not resume")
	}
	if _, e := svc.Signal(ctx, "aux", SignalParams{LaunchID: res.LaunchID, Signal: "kill"}); e != nil {
		t.Fatalf("kill: %v", e)
	}
	select {
	case <-exitCh:
	case <-time.After(5 * time.Second):
		t.Fatal("launch did not exit after kill")
	}
	if !poll(3*time.Second, func() bool { return !svc.EndpointOpen(sc.agent) }) {
		t.Fatal("endpoint still open after the agent's last launch exited")
	}
	if !svc.EndpointOpen(sc.other) {
		t.Fatalf("%s's endpoint closed while it still runs", sc.other)
	}
	if l, ok := svc.Launcher.Get(res.LaunchID); !ok || l.State != supervisor.StateExited {
		t.Fatalf("launch record after kill = %+v", l)
	}

	if svc.Ledger != nil {
		evs, err := svc.Ledger.Read(0, 1000)
		if err != nil {
			t.Fatal(err)
		}
		var sigs []string
		for _, ev := range evs {
			if ev.Kind == EventProcSignaled && strings.Contains(string(ev.Payload), res.LaunchID) {
				var p procSignaledPayload
				_ = json.Unmarshal(ev.Payload, &p)
				sigs = append(sigs, p.Signal)
			}
		}
		if strings.Join(sigs, ",") != "pause,resume,kill" {
			t.Fatalf("proc.signaled for %s = %v", res.LaunchID, sigs)
		}
	}
}

func accountsAgentFor(t *testing.T, svc *Service, name string) accounts.Agent {
	t.Helper()
	a, e := svc.findAgent(context.Background(), name)
	if e != nil {
		t.Fatal(e)
	}
	return a
}

type syncBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuf) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuf) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}
