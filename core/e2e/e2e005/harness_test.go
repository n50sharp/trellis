//go:build e2e && privileged

// Privileged harness for core/e2e/e2e005 (spec 005 acceptance suite, scenarios 1 to 8).
// Reuses the sprint 3/4 pattern: real trellis-boot + trellisd serve, real OS agent account and
// sandbox/fence, real vault + Cedar policy + egress proxy, real trellis-aux + node.db + ledger.db,
// real trellis-agent + trellis CLI, scripted fake upstreams, and a settable test clock.
// Spec: specs/005-m1-agent-works-unattended/spec.md, plan.md.
package e2e005_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fence"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/proc"
	"trellis.dev/core/internal/release"
)

const (
	e5UpstreamHost = "trellis-test-upstream.test"

	e5ModelPrimary  = "e5-claude"
	e5ModelFallback = "e5-gpt"
	e5ModelJob      = "e5-job"

	e5CLITimeout = 150 * time.Second
)

type syncBuf struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuf) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuf) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// testClock is a thread-safe settable clock used for deterministic budget rollover and cron tests.
type testClock struct {
	mu sync.Mutex
	t  time.Time
}

func newTestClock(t time.Time) *testClock { return &testClock{t: t} }

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *testClock) Set(t time.Time) {
	c.mu.Lock()
	c.t = t
	c.mu.Unlock()
}

func (c *testClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type e5Env struct {
	repoRoot    string
	policyDir   string
	trellisdExe string
	bootExe     string
	nodeExe     string
}

type e5Leftovers struct {
	root, agent, osUser, hostsPath string
	madeRunDirs                    []string
	uid                            int
	outsidePaths                   []string
}

type e5Suite struct {
	env     e5Env
	auxDir  string
	nodeExe string
	top     *testing.T
	clk     *testClock

	root, stateDir, ledgerPath, homesDir, wsDir, archiveDir string
	releaseRoot, slot, cfgDir, auxStateDir, policyDir       string
	egressPath, coreConfigPath, bootBin, bootState          string
	sandboxToml                                             string
	coreEP, auxEP                                           string
	cliMain, auxMain                                        string

	agent   string
	ag      accounts.Agent
	secrets map[string]string

	hostIP    string
	anth, oai *fakeUpstream
	web       *fakeWebServer

	boot     *managedProc
	auxMu    sync.Mutex
	aux      *managedProc
	auxProcs []*managedProc
	auxEnv   []string
	cliLog   syncBuf

	leftovers *e5Leftovers

	// Scenario 1 & 2 window/records tracked for Scenario 8 audit export verification.
	s12Since, s12Until string
	s12ExpectedSeqs    []int64
}

func resolveE5Env(t *testing.T) e5Env {
	t.Helper()
	repoRoot := findRepoRoot(t)
	nodeExe, err := exec.LookPath("node")
	if err != nil {
		t.Fatalf("node (Node 26) must be on PATH: %v", err)
	}
	nodeReal, err := filepath.EvalSymlinks(nodeExe)
	if err != nil {
		t.Fatalf("resolve node %s: %v", nodeExe, err)
	}

	archDir := "amd64"
	if runtime.GOARCH == "arm64" {
		archDir = "arm64"
	}
	platDir := runtime.GOOS + "-" + archDir

	var trellisdExe, bootExe string
	candidates := []string{}
	if v := strings.TrimSpace(os.Getenv("TRELLIS_E2E_BIN_DIR")); v != "" {
		candidates = append(candidates, v)
	}
	candidates = append(candidates, filepath.Join(repoRoot, "bin", platDir))

	for _, dir := range candidates {
		td := filepath.Join(dir, "trellisd"+exeSuffix())
		bt := filepath.Join(dir, "trellis-boot"+exeSuffix())
		if _, e1 := os.Stat(td); e1 == nil {
			if _, e2 := os.Stat(bt); e2 == nil {
				trellisdExe, bootExe = td, bt
				break
			}
		}
	}

	if trellisdExe == "" {
		coreDir := filepath.Join(repoRoot, "core")
		if _, err := os.Stat(filepath.Join(coreDir, "go.mod")); err != nil {
			t.Fatalf("trellisd/trellis-boot not found in %v and core/go.mod missing", candidates)
		}
		buildDir := makeTempRoot(t, "trellis-test-e5-bin-")
		trellisdExe = filepath.Join(buildDir, "trellisd"+exeSuffix())
		bootExe = filepath.Join(buildDir, "trellis-boot"+exeSuffix())
		for _, tgt := range []struct{ out, pkg string }{
			{trellisdExe, "./cmd/trellisd"},
			{bootExe, "./cmd/trellis-boot"},
		} {
			cmd := exec.Command("go", "build", "-o", tgt.out, tgt.pkg)
			cmd.Dir = coreDir
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("go build %s: %v\n%s", tgt.pkg, err, string(out))
			}
		}
	}

	return e5Env{
		repoRoot:    repoRoot,
		policyDir:   filepath.Join(repoRoot, "policy"),
		trellisdExe: trellisdExe,
		bootExe:     bootExe,
		nodeExe:     nodeReal,
	}
}

func findRepoRoot(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatalf("Getwd: %v", err)
	}
	for i := 0; i < 8; i++ {
		if _, err := os.Stat(filepath.Join(dir, "policy", "default.cedar")); err == nil {
			if _, err := os.Stat(filepath.Join(dir, "aux", "package.json")); err == nil {
				return dir
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	t.Fatalf("could not find repo root from cwd")
	return ""
}

func setupE5(t *testing.T, env e5Env) *e5Suite {
	t.Helper()
	s := &e5Suite{
		env:       env,
		nodeExe:   env.nodeExe,
		top:       t,
		clk:       newTestClock(time.Date(2026, 11, 21, 23, 55, 0, 0, time.UTC)),
		secrets:   map[string]string{},
		leftovers: &e5Leftovers{},
	}
	t.Cleanup(func() { s.checkLeftovers(t) })

	s.auxDir = strings.TrimSpace(os.Getenv("TRELLIS_E2E_AUX_DIR"))
	if s.auxDir == "" {
		s.auxDir = filepath.Join(env.repoRoot, "aux")
	}
	if _, err := os.Stat(filepath.Join(s.auxDir, "node_modules", ".pnpm")); err != nil {
		t.Fatalf("aux workspace %s has no node_modules/.pnpm (%v): run `pnpm install --frozen-lockfile --offline` first", s.auxDir, err)
	}

	s.root = makeTempRoot(t, "trellis-test-e5-")
	s.leftovers.root = s.root
	s.stateDir = filepath.Join(s.root, "core")
	s.ledgerPath = filepath.Join(s.stateDir, "ledger.db")
	s.homesDir = filepath.Join(s.root, "agents")
	s.wsDir = filepath.Join(s.root, "ws")
	s.archiveDir = filepath.Join(s.root, "archive")
	s.releaseRoot = filepath.Join(s.root, "rel")
	s.cfgDir = filepath.Join(s.root, "auxcfg")
	s.auxStateDir = filepath.Join(s.root, "auxstate")
	s.policyDir = filepath.Join(s.root, "policy")
	s.egressPath = filepath.Join(s.root, "egress.toml")
	s.coreConfigPath = filepath.Join(s.root, "core.toml")
	s.bootBin = filepath.Join(s.root, "bin")
	s.bootState = filepath.Join(s.root, "boot")
	s.sandboxToml = filepath.Join(s.root, "sandbox.toml")
	for _, d := range []string{s.stateDir, s.cfgDir, filepath.Join(s.cfgDir, "agents"), s.auxStateDir, s.policyDir, s.bootBin, s.bootState} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.Chmod(s.stateDir, 0o700)

	// Create primary agent OS user while core is stopped.
	s.agent = "e5" + randHex4(t)
	s.leftovers.agent = s.agent
	s.leftovers.osUser = accounts.OSUserName(s.agent)
	common := []string{
		"--ledger", s.ledgerPath,
		"--state-dir", s.stateDir,
		"--homes-dir", s.homesDir,
		"--workspaces-dir", s.wsDir,
		"--archive-dir", s.archiveDir,
	}
	t.Cleanup(func() {
		args := append(append([]string{"ctl", "agent", "remove", "--no-archive"}, common...), s.agent)
		if out, err := exec.Command(env.trellisdExe, args...).CombinedOutput(); err != nil {
			t.Logf("cleanup: trellisd ctl agent remove %s: %v\n%s", s.agent, err, out)
		}
	})
	if out, err := exec.Command(env.trellisdExe, append(append([]string{"ctl", "agent", "create"}, common...), s.agent)...).CombinedOutput(); err != nil {
		t.Fatalf("trellisd ctl agent create %s: %v\n%s", s.agent, err, out)
	}
	mgr, err := accounts.NewManager(accounts.Config{
		HomesDir: s.homesDir, WorkspacesDir: s.wsDir, ArchiveDir: s.archiveDir, StateDir: s.stateDir,
	})
	if err != nil {
		t.Fatalf("accounts.NewManager: %v", err)
	}
	list, err := mgr.List(context.Background())
	if err != nil {
		t.Fatalf("accounts List: %v", err)
	}
	for _, a := range list {
		if a.Name == s.agent {
			s.ag = a
		}
	}
	if s.ag.Name == "" {
		t.Fatalf("agent %s missing after ctl agent create", s.agent)
	}
	s.leftovers.uid = s.ag.UID

	// Stage signed aux bundle (including scheduler & checkpoints relative imports).
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	bundleDir, sig := stageAuxBundle005(t, s.auxDir, filepath.Join(s.root, "stage"), "5.0.0", priv)
	w, err := ledger.Open(s.ledgerPath, "n-e2e-005")
	if err != nil {
		t.Fatalf("ledger.Open %s: %v", s.ledgerPath, err)
	}
	rmgr, err := release.NewManager(release.Config{
		Root: s.releaseRoot, Ledger: w, Principal: "admin",
		PinnedKey: pub, PinnedKeyID: "k1", ProbationDuration: time.Millisecond,
	})
	if err != nil {
		_ = w.Close()
		t.Fatalf("release.NewManager: %v", err)
	}
	if err := rmgr.Stage(bundleDir, sig); err != nil {
		_ = w.Close()
		t.Fatalf("release Stage: %v", err)
	}
	if err := rmgr.Activate(); err != nil {
		_ = w.Close()
		t.Fatalf("release Activate: %v", err)
	}
	time.Sleep(5 * time.Millisecond)
	if err := rmgr.Healthy(); err != nil {
		_ = w.Close()
		t.Fatalf("release Healthy: %v", err)
	}
	if s.slot, err = rmgr.SlotDir(release.SlotA); err != nil {
		_ = w.Close()
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	_ = os.RemoveAll(bundleDir)
	prepareAuxBundlePermissions(t, s.releaseRoot)

	s.cliMain = filepath.Join(s.slot, "packages", "cli", "src", "main.ts")
	s.auxMain = filepath.Join(s.slot, "packages", "aux-node", "src", "main.ts")
	s.selfCheckBundle(t)

	// Start fake model upstreams and fake web server on non-loopback IPv4.
	s.hostIP = firstNonLoopbackIPv4(t)
	s.anth = startFakeUpstream(t, "anthropic", s.hostIP, s.defaultScript)
	s.oai = startFakeUpstream(t, "openai", s.hostIP, s.defaultScript)
	s.web = startFakeWebServer(t, s.hostIP, "<html><body><p>Hello from test web.</p></body></html>")

	s.leftovers.hostsPath = hostsFilePath()
	addHostsEntries(t, s.leftovers.hostsPath, s.hostIP, e5UpstreamHost)

	s.writeConfigs(t)

	// Network fence for the agent OS user.
	tgt := agentUserRange(t, s.ag, 0)
	if err := fence.Apply([]fence.UserRange{tgt}); err != nil {
		t.Fatalf("fence.Apply for %s: %v", s.ag.OSUser, err)
	}
	t.Cleanup(func() {
		if err := fence.Remove(); err != nil {
			t.Errorf("cleanup fence.Remove: %v", err)
		}
	})
	prepareCoreRunDir(t, &s.leftovers.madeRunDirs)

	copyBinaryFile(t, env.trellisdExe, filepath.Join(s.bootBin, "trellisd"+exeSuffix()), 0o755)
	s.coreEP = endpointFor(t, s.root, "e5-core")
	s.auxEP = endpointFor(t, s.root, "e5-aux")
	mustWrite(t, s.sandboxToml, []byte("schema_version = 1\n\n[linux]\nmode = \"auto\"\n"))

	s.startCore(t)

	t.Cleanup(func() {
		s.killRunningAgents(t)
	})

	// Put credential pool secrets + openai secret into vault (never logged).
	s.secrets["anthropic.a"] = "sk-ant-a-" + randHexN(t, 16)
	s.secrets["anthropic.b"] = "sk-ant-b-" + randHexN(t, 16)
	s.secrets["openai"] = "sk-oai-" + randHexN(t, 16)
	for _, name := range []string{"anthropic.a", "anthropic.b", "openai"} {
		cmd := exec.Command(env.trellisdExe, "ctl", "secret", "put", name, "--scope", "node", "--state-dir", s.stateDir)
		cmd.Stdin = strings.NewReader(s.secrets[name] + "\n")
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("ctl secret put %s: %v\n%s", name, err, redactAll(out, s.secrets))
		}
	}

	s.startAux(t)
	return s
}

func (s *e5Suite) startCore(t *testing.T) {
	t.Helper()
	owner := s.top
	if owner == nil {
		owner = t
	}
	p := startManagedProc(owner, s.env.bootExe, []string{
		"run", "--bin-dir", s.bootBin, "--state-dir", s.bootState, "--",
		"--ledger", s.ledgerPath, endpointFlag(), s.coreEP, "--policy", s.policyDir,
		"--state-dir", s.stateDir, "--node-id", "n-e2e-005",
		"--egress", s.egressPath, "--core-config", s.coreConfigPath,
		"--node", s.nodeExe, "--release-root", s.releaseRoot,
		"--homes-dir", s.homesDir, "--workspaces-dir", s.wsDir,
		"--sandbox-config", s.sandboxToml,
	})
	s.boot = p
	owner.Cleanup(func() {
		if t.Failed() {
			t.Logf("trellis-boot/trellisd stdout:\n%s\ntrellis-boot/trellisd stderr:\n%s", p.stdoutString(), p.stderrString())
		}
	})
	waitForBootReadyAndHello(t, s.coreEP, filepath.Join(s.bootState, "boot.status"), p, 60*time.Second)
}

func (s *e5Suite) kill9Core(t *testing.T) {
	t.Helper()
	if s.boot != nil {
		s.boot.kill9()
		s.boot = nil
	}
}

func (s *e5Suite) startAux(t *testing.T) {
	t.Helper()
	owner := s.top
	if owner == nil {
		owner = t
	}
	cmd := exec.Command(s.nodeExe, s.auxMain,
		"--socket", s.coreEP,
		"--aux-socket", s.auxEP,
		"--aux-config", s.cfgDir,
		"--aux-state", s.auxStateDir,
		"--interval-ms", "1000",
	)
	if len(s.auxEnv) > 0 {
		cmd.Env = append(os.Environ(), s.auxEnv...)
	}
	p := startManagedCommand(owner, cmd)
	s.auxMu.Lock()
	s.aux = p
	s.auxProcs = append(s.auxProcs, p)
	n := len(s.auxProcs)
	s.auxMu.Unlock()
	owner.Cleanup(func() {
		if t.Failed() {
			t.Logf("trellis-aux #%d stdout:\n%s\ntrellis-aux #%d stderr:\n%s", n, p.stdoutString(), n, p.stderrString())
		}
	})
	deadline := time.Now().Add(30 * time.Second)
	for {
		if strings.Contains(p.stdoutString(), "READY") {
			r := s.cli(t, "agent", "list", "--json")
			if r.code == 0 {
				return
			}
		}
		if err, exited := p.waitExit(0); exited {
			t.Fatalf("trellis-aux exited before READY: %v\nstdout:\n%s\nstderr:\n%s", err, p.stdoutString(), p.stderrString())
		}
		if time.Now().After(deadline) {
			t.Fatalf("trellis-aux not READY on %s after 30s\nstdout:\n%s\nstderr:\n%s", s.auxEP, p.stdoutString(), p.stderrString())
		}
		time.Sleep(150 * time.Millisecond)
	}
}

func (s *e5Suite) stopAux(t *testing.T) {
	t.Helper()
	s.auxMu.Lock()
	p := s.aux
	s.auxMu.Unlock()
	if p != nil {
		p.stop()
	}
}

func (s *e5Suite) kill9Aux(t *testing.T) {
	t.Helper()
	s.auxMu.Lock()
	p := s.aux
	s.auxMu.Unlock()
	if p != nil {
		p.kill9()
	}
}

func (s *e5Suite) killRunningAgents(t *testing.T) {
	raw, err := s.coreCall("proc.list", map[string]any{"filter": map[string]any{"kind": "agent", "state": "running"}})
	if err != nil {
		return
	}
	var res proc.ListResult
	if json.Unmarshal(raw, &res) != nil {
		return
	}
	for _, l := range res.Launches {
		_, _ = s.coreCall("proc.signal", map[string]any{"launch_id": l.LaunchID, "signal": "kill"})
	}
	if len(res.Launches) > 0 {
		time.Sleep(500 * time.Millisecond)
	}
}

func (s *e5Suite) writeConfigs(t *testing.T) {
	t.Helper()
	schema, err := os.ReadFile(filepath.Join(s.env.policyDir, "schema.cedarschema"))
	if err != nil {
		t.Fatal(err)
	}
	pol, err := os.ReadFile(filepath.Join(s.env.policyDir, "default.cedar"))
	if err != nil {
		t.Fatal(err)
	}
	extra := fmt.Sprintf(`

// spec-005 e2e (test copy only): allow net.request to fake upstream/web host for the test agent.
@id("e2e-005-permit-test-upstream")
permit (
	principal == Agent::"%s",
	action == Action::"net.request",
	resource is Resource
)
when {
	resource.host == "%s" &&
	context.risk >= 1 &&
	context.risk <= 3
};
`, s.agent, e5UpstreamHost)
	mustWrite(t, filepath.Join(s.policyDir, "schema.cedarschema"), schema)
	mustWrite(t, filepath.Join(s.policyDir, "default.cedar"), append(pol, []byte(extra)...))

	egress := fmt.Sprintf(`# spec-005 e2e egress profiles
[profile.anthropic]
base_url = "http://%[1]s:%[2]d"
secret = "anthropic"
header = "x-api-key"
model = true
provider = "anthropic"
pool = ["a", "b"]
timeout_s = 60
agents = ["%[5]s"]

[profile.openai]
base_url = "http://%[1]s:%[3]d"
secret = "openai"
header = "Authorization"
scheme = "Bearer"
model = true
provider = "openai"
timeout_s = 60
agents = ["%[5]s"]

[profile.web]
base_url = "http://%[1]s:%[4]d"
timeout_s = 30
agents = ["%[5]s"]
`, e5UpstreamHost, s.anth.port(), s.oai.port(), s.web.port(), s.agent)
	mustWrite(t, s.egressPath, []byte(egress))

	// Core budget config (high default initially; Scenario 7 sets a tight per-agent daily limit).
	mustWrite(t, s.coreConfigPath, []byte("[budget]\ntimezone = \"UTC\"\nagent_daily_usd = 10.0\nnode_monthly_usd = 100.0\n"))

	model := func(id, provider, api, profile string) string {
		return fmt.Sprintf(`[model.%q]
provider = %q
api = %q
egress_profile = %q
context_window = 200000
max_output = 4096
cost_input = 3.0
cost_output = 15.0
cost_cache_read = 0.3
cost_cache_write = 3.75
capabilities = ["text", "tools"]

`, id, provider, api, profile)
	}
	models := "# spec-005 e2e model catalog\n\n" +
		model(e5ModelPrimary, "anthropic", "anthropic-messages", "anthropic") +
		model(e5ModelFallback, "openai", "openai-completions", "openai") +
		model(e5ModelJob, "openai", "openai-completions", "openai")
	mustWrite(t, filepath.Join(s.cfgDir, "models.toml"), []byte(models))

	profile := fmt.Sprintf(`# spec-005 e2e agent profile
persona = "You are the trellis spec-005 end-to-end test agent."
role = "tester"
model = %q
fallback = [%q]
toolsets = ["files", "terminal", "web"]

[caps]
turns = 12
tool_calls = 60
input_tokens = 50000000
wall_s = 300
`, e5ModelPrimary, e5ModelFallback)
	mustWrite(t, filepath.Join(s.cfgDir, "agents", s.agent+".toml"), []byte(profile))

	mustWrite(t, filepath.Join(s.cfgDir, "context.toml"), []byte("schema_version = 1\n[handover]\ndaily = \"03:00\"\n"))
}

func (s *e5Suite) defaultScript(format string, r *upstreamRequest, nth int) upstreamReply {
	return upstreamReply{Text: []string{"ok from " + format + " (" + r.Marker + ")"}}
}

func (s *e5Suite) selfCheckBundle(t *testing.T) {
	t.Helper()
	out, err := exec.Command(s.nodeExe, s.cliMain, "--help").CombinedOutput()
	if err != nil || !strings.Contains(string(out), "usage: trellis") {
		t.Fatalf("staged CLI --help failed: %v\n%s", err, out)
	}
	for _, check := range []struct {
		file, exp string
	}{
		{filepath.Join(s.slot, "packages", "agent-runtime", "src", "loop.ts"), "AgentRuntime"},
		{filepath.Join(s.slot, "packages", "aux-node", "src", "api.ts"), "startAuxApiServer"},
	} {
		script := "import(require('node:url').pathToFileURL(process.argv[1]).href).then(m=>{if(!m[process.argv[2]])throw new Error('missing '+process.argv[2]);console.log('LOADED')})"
		out, err = exec.Command(s.nodeExe, "-e", script, check.file, check.exp).CombinedOutput()
		if err != nil || !strings.Contains(string(out), "LOADED") {
			t.Fatalf("staged %s check failed: %v\n%s", check.file, err, out)
		}
	}
}

// ---------------------------------------------------------------------------------------------------------
// CLI and RPC helpers

type e5CLI struct {
	args           []string
	code           int
	stdout, stderr string
}

func (r e5CLI) String() string {
	return fmt.Sprintf("`trellis %s` exit=%d\nstdout:\n%s\nstderr:\n%s", strings.Join(r.args, " "), r.code, r.stdout, r.stderr)
}

func (s *e5Suite) cli(t *testing.T, args ...string) e5CLI {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), e5CLITimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, s.nodeExe, append([]string{s.cliMain}, args...)...)
	cmd.Env = append(os.Environ(), "TRELLIS_AUX_SOCKET="+s.auxEP, "NO_COLOR=1")
	cmd.Stdin = strings.NewReader("")
	var so, se bytes.Buffer
	cmd.Stdout, cmd.Stderr = &so, &se
	err := cmd.Run()
	r := e5CLI{args: args, stdout: so.String(), stderr: se.String()}
	var ee *exec.ExitError
	switch {
	case err == nil:
	case errors.As(err, &ee):
		r.code = ee.ExitCode()
	default:
		r.code = -1
		r.stderr += "\n[test] run error: " + err.Error()
	}
	if ctx.Err() != nil {
		r.stderr += fmt.Sprintf("\n[test] killed after %s", e5CLITimeout)
	}
	_, _ = s.cliLog.Write([]byte(r.String() + "\n"))
	return r
}

type e5Event struct {
	Type          string         `json:"type"`
	SessionID     string         `json:"session_id"`
	TurnID        string         `json:"turn_id"`
	LedgerEventID string         `json:"ledger_event_id"`
	Data          map[string]any `json:"data"`
}

type e5Chat struct {
	run       e5CLI
	sessionID string
	turnID    string
	events    []e5Event
	text      string
	stop      string
}

func parseChatOutput(r e5CLI) e5Chat {
	c := e5Chat{run: r}
	for _, line := range strings.Split(r.stdout, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "{") {
			continue
		}
		var ev e5Event
		if json.Unmarshal([]byte(line), &ev) != nil {
			continue
		}
		if ev.Type == "" {
			if ev.SessionID != "" && c.sessionID == "" {
				c.sessionID, c.turnID = ev.SessionID, ev.TurnID
			}
			continue
		}
		c.events = append(c.events, ev)
		switch ev.Type {
		case "message_update":
			if d, ok := ev.Data["delta"].(string); ok && d != "" {
				c.text += d
			}
		case "turn_end":
			c.stop, _ = ev.Data["stop_reason"].(string)
		}
	}
	return c
}

func (s *e5Suite) chat(t *testing.T, args ...string) e5Chat {
	t.Helper()
	r := s.cli(t, append(append([]string{"chat", s.agent}, args...), "--json")...)
	return parseChatOutput(r)
}

func (s *e5Suite) mustChatOK(t *testing.T, args ...string) e5Chat {
	t.Helper()
	c := s.chat(t, args...)
	if c.run.code != 0 || c.stop != "end" || c.sessionID == "" {
		t.Fatalf("chat turn failed (want exit 0, stop_reason end; got stop=%q session=%q)\n%s", c.stop, c.sessionID, c.run)
	}
	return c
}

type e5RPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"data"`
}

func callJSONRPC(ep string, hello *struct {
	Method string
	Params any
}, method string, params any) (json.RawMessage, error) {
	conn, err := dialEndpoint(ep)
	if err != nil {
		return nil, fmt.Errorf("dial %s: %w", ep, err)
	}
	defer conn.Close()
	enc := json.NewEncoder(conn)
	dec := json.NewDecoder(conn)
	var resp struct {
		Result json.RawMessage `json:"result"`
		Error  *e5RPCError     `json:"error"`
	}
	if hello != nil {
		if err := enc.Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "method": hello.Method, "params": hello.Params}); err != nil {
			return nil, err
		}
		if err := dec.Decode(&resp); err != nil {
			return nil, fmt.Errorf("%s: %w", hello.Method, err)
		}
		if resp.Error != nil {
			return nil, fmt.Errorf("%s: %s %s", hello.Method, resp.Error.Data.Code, resp.Error.Message)
		}
	}
	resp.Result, resp.Error = nil, nil
	if err := enc.Encode(map[string]any{"jsonrpc": "2.0", "id": 2, "method": method, "params": params}); err != nil {
		return nil, err
	}
	if err := dec.Decode(&resp); err != nil {
		return nil, fmt.Errorf("%s: %w", method, err)
	}
	if resp.Error != nil {
		return nil, fmt.Errorf("%s: %s: %s", method, resp.Error.Data.Code, resp.Error.Message)
	}
	return resp.Result, nil
}

func (s *e5Suite) coreCall(method string, params any) (json.RawMessage, error) {
	hello := &struct {
		Method string
		Params any
	}{Method: "core.hello", Params: map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}}}
	return callJSONRPC(s.coreEP, hello, method, params)
}

func (s *e5Suite) auxCall(method string, params any) (json.RawMessage, error) {
	return callJSONRPC(s.auxEP, nil, method, params)
}

func (s *e5Suite) ledgerAll(t *testing.T) []api.EventRecord {
	t.Helper()
	var out []api.EventRecord
	from := int64(1)
	for {
		raw, err := s.coreCall("ledger.read", map[string]any{"from_seq": from, "limit": 500})
		if err != nil {
			t.Fatalf("ledger.read from %d: %v", from, err)
		}
		var res api.LedgerReadResult
		if err := json.Unmarshal(raw, &res); err != nil {
			t.Fatalf("ledger.read result: %v", err)
		}
		out = append(out, res.Events...)
		if len(res.Events) < 500 {
			return out
		}
		from = res.Events[len(res.Events)-1].Seq + 1
	}
}

func (s *e5Suite) lastSeq(t *testing.T) int64 {
	t.Helper()
	all := s.ledgerAll(t)
	if len(all) == 0 {
		return 0
	}
	return all[len(all)-1].Seq
}

func (s *e5Suite) ledgerAfter(t *testing.T, afterSeq int64) []api.EventRecord {
	t.Helper()
	var out []api.EventRecord
	for _, ev := range s.ledgerAll(t) {
		if ev.Seq > afterSeq {
			out = append(out, ev)
		}
	}
	return out
}

func payloadOf(ev api.EventRecord) map[string]any {
	m := map[string]any{}
	_ = json.Unmarshal(ev.Payload, &m)
	return m
}

func ofKind(evs []api.EventRecord, kind string) []api.EventRecord {
	var out []api.EventRecord
	for _, ev := range evs {
		if ev.Kind == kind {
			out = append(out, ev)
		}
	}
	return out
}

// ---------------------------------------------------------------------------------------------------------
// Aux bundle staging (packages: aux-node, agent-runtime, cli, scheduler, checkpoints)

func stageAuxBundle005(t *testing.T, auxDir, dst, version string, priv ed25519.PrivateKey) (string, []byte) {
	t.Helper()
	if err := os.MkdirAll(dst, 0o755); err != nil {
		t.Fatal(err)
	}
	auxReal, err := filepath.EvalSymlinks(auxDir)
	if err != nil {
		t.Fatal(err)
	}
	c := &depCopier{t: t, root: dst, packagesDir: filepath.Join(auxReal, "packages"), placed: map[string]string{}}
	for _, pkg := range []string{"aux-node", "agent-runtime", "cli", "scheduler", "checkpoints", "aux-sdk", "fleet", "mission"} {
		src := filepath.Join(auxReal, "packages", pkg)
		dstPkg := filepath.Join(dst, "packages", pkg)
		copyTreeNoSymlinks(t, filepath.Join(src, "src"), filepath.Join(dstPkg, "src"))
		copySingleFile(t, filepath.Join(src, "package.json"), filepath.Join(dstPkg, "package.json"), 0o644)
		c.placeDeps(src, dstPkg)
	}
	sort.Strings(c.workspace)
	for _, d := range c.workspace {
		stripSDKTypes(t, d)
	}
	var ts []string
	_ = filepath.WalkDir(filepath.Join(dst, "node_modules"), func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && isTSFile(d.Name()) {
			ts = append(ts, p)
		}
		return nil
	})
	if len(ts) > 0 {
		t.Fatalf("TypeScript left under node_modules of bundle: %v", ts)
	}
	return signAuxBundleWithKey(t, dst, version, priv)
}

func isTSFile(name string) bool {
	return strings.HasSuffix(name, ".ts") || strings.HasSuffix(name, ".mts") || strings.HasSuffix(name, ".cts")
}

type depCopier struct {
	t           *testing.T
	root        string
	packagesDir string
	placed      map[string]string
	workspace   []string
}

func resolveFrom(dir, name string) (string, bool) {
	for {
		if filepath.Base(dir) != "node_modules" {
			cand := filepath.Join(dir, "node_modules", filepath.FromSlash(name))
			if fi, err := os.Stat(cand); err == nil && fi.IsDir() {
				if real, err := filepath.EvalSymlinks(cand); err == nil {
					return real, true
				}
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", false
		}
		dir = parent
	}
}

func (c *depCopier) placeDeps(srcReal, dstPkg string) {
	raw, err := os.ReadFile(filepath.Join(srcReal, "package.json"))
	if err != nil {
		c.t.Fatalf("read %s/package.json: %v", srcReal, err)
	}
	var pj struct {
		Dependencies         map[string]string `json:"dependencies"`
		OptionalDependencies map[string]string `json:"optionalDependencies"`
		PeerDependencies     map[string]string `json:"peerDependencies"`
	}
	_ = json.Unmarshal(raw, &pj)
	type dep struct {
		name     string
		required bool
	}
	var deps []dep
	for n := range pj.Dependencies {
		deps = append(deps, dep{n, true})
	}
	for n := range pj.OptionalDependencies {
		if _, dup := pj.Dependencies[n]; !dup {
			deps = append(deps, dep{n, false})
		}
	}
	for n := range pj.PeerDependencies {
		if _, dup := pj.Dependencies[n]; !dup {
			deps = append(deps, dep{n, false})
		}
	}
	sort.Slice(deps, func(i, j int) bool { return deps[i].name < deps[j].name })
	for _, d := range deps {
		real, ok := resolveFrom(srcReal, d.name)
		if !ok {
			if d.required {
				c.t.Fatalf("dependency %s of %s is not installed", d.name, srcReal)
			}
			continue
		}
		c.place(d.name, real, dstPkg)
	}
}

func (c *depCopier) place(name, real, fromDst string) {
	loc := ""
	for dir := fromDst; ; dir = filepath.Dir(dir) {
		if filepath.Base(dir) != "node_modules" {
			cand := filepath.Join(dir, "node_modules", filepath.FromSlash(name))
			if r, ok := c.placed[cand]; ok {
				if r == real {
					return
				}
				loc = filepath.Join(fromDst, "node_modules", filepath.FromSlash(name))
				break
			}
		}
		if dir == c.root || filepath.Dir(dir) == dir {
			break
		}
	}
	if loc == "" {
		loc = filepath.Join(c.root, "node_modules", filepath.FromSlash(name))
	}
	if r, ok := c.placed[loc]; ok && r != real {
		c.t.Fatalf("bundle conflict at %s: %s vs %s", loc, real, r)
	}
	c.placed[loc] = real
	if rel, err := filepath.Rel(c.packagesDir, real); err == nil && !strings.HasPrefix(rel, "..") {
		copyTreeNoSymlinks(c.t, filepath.Join(real, "src"), filepath.Join(loc, "src"))
		copySingleFile(c.t, filepath.Join(real, "package.json"), filepath.Join(loc, "package.json"), 0o644)
		c.workspace = append(c.workspace, loc)
	} else {
		copyPackageFiles(c.t, real, loc)
	}
	c.placeDeps(real, loc)
}

func copyPackageFiles(t *testing.T, src, dst string) {
	t.Helper()
	err := filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if p != src && (d.Name() == "node_modules" || d.Name() == ".bin") {
				return filepath.SkipDir
			}
			return nil
		}
		if isTSFile(d.Name()) || strings.HasSuffix(d.Name(), ".map") {
			return nil
		}
		if d.Type()&fs.ModeSymlink != 0 {
			fi, err := os.Stat(p)
			if err != nil || !fi.Mode().IsRegular() {
				return nil
			}
		} else if !d.Type().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		copySingleFile(t, p, filepath.Join(dst, rel), 0o644)
		return nil
	})
	if err != nil {
		t.Fatalf("copy package %s -> %s: %v", src, dst, err)
	}
}

func stripSDKTypes(t *testing.T, sdkDir string) {
	t.Helper()
	nodeExe, err := exec.LookPath("node")
	if err != nil {
		t.Fatalf("stripSDKTypes: node not found: %v", err)
	}
	script := `
const fs = require("node:fs"), path = require("node:path"), { stripTypeScriptTypes } = require("node:module");
const dir = process.argv[1];
const re = /((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"']+)\.ts(["'])/g;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!e.name.endsWith(".ts")) continue;
    if (e.name.endsWith(".test.ts") || e.name.endsWith(".d.ts")) { fs.rmSync(p); continue; }
    const js = stripTypeScriptTypes(fs.readFileSync(p, "utf8"), { mode: "strip" }).replace(re, "$1$2.js$3");
    fs.writeFileSync(p.slice(0, -3) + ".js", js);
    fs.rmSync(p);
  }
};
walk(path.join(dir, "src"));
const pj = path.join(dir, "package.json");
fs.writeFileSync(pj, fs.readFileSync(pj, "utf8").replace(/(\.\/src\/[^"']*?)\.ts(["'])/g, "$1.js$2"));
`
	cmd := exec.Command(nodeExe, "-e", script, sdkDir)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("stripSDKTypes: %v\n%s", err, string(out))
	}
}

func signAuxBundleWithKey(t *testing.T, dir, version string, priv ed25519.PrivateKey) (string, []byte) {
	t.Helper()
	var files []release.ManifestFile
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() || filepath.Base(p) == release.ManifestFileName {
			return nil
		}
		rel, err := filepath.Rel(dir, p)
		if err != nil {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(b)
		files = append(files, release.ManifestFile{
			Path:   filepath.ToSlash(rel),
			SHA256: "sha256:" + hex.EncodeToString(sum[:]),
			Size:   int64(len(b)),
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	mBytes, err := json.MarshalIndent(release.Manifest{
		V: 1, Kind: release.BundleKindAux, Version: version, Files: files,
	}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	mustWrite(t, filepath.Join(dir, release.ManifestFileName), mBytes)
	sig, err := envelope.SignArtifact(envelope.ArtifactSig{
		V: envelope.CurrentVersion, Kind: release.BundleKindAux, Name: "trellis-aux",
		Version: version, Expires: time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339),
	}, mBytes, "k1", priv)
	if err != nil {
		t.Fatal(err)
	}
	sigBytes, err := json.Marshal(sig)
	if err != nil {
		t.Fatal(err)
	}
	return dir, sigBytes
}

// ---------------------------------------------------------------------------------------------------------
// Misc helpers

func waitForBootReadyAndHello(t *testing.T, ep, statusPath string, _ *managedProc, timeout time.Duration) {
	t.Helper()
	waitUntil(t, timeout, "trellis-boot status and core socket ready", func() bool {
		if _, err := os.Stat(statusPath); err != nil {
			return false
		}
		conn, err := dialEndpoint(ep)
		if err != nil {
			return false
		}
		defer conn.Close()
		_, err = callJSONRPC(ep, nil, "core.hello", map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}})
		return err == nil
	})
}

func waitUntil(t *testing.T, timeout time.Duration, desc string, pred func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if pred() {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out after %s waiting for: %s", timeout, desc)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func copyTreeNoSymlinks(t *testing.T, srcDir, dstDir string) {
	t.Helper()
	err := filepath.WalkDir(srcDir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(srcDir, p)
		if err != nil {
			return err
		}
		target := filepath.Join(dstDir, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if strings.HasSuffix(d.Name(), ".test.ts") {
			return nil
		}
		copySingleFile(t, p, target, 0o644)
		return nil
	})
	if err != nil {
		t.Fatalf("copyTreeNoSymlinks(%s -> %s): %v", srcDir, dstDir, err)
	}
}

func copySingleFile(t *testing.T, src, dst string, mode os.FileMode) {
	t.Helper()
	b, err := os.ReadFile(src)
	if err != nil {
		t.Fatalf("read %s: %v", src, err)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, b, mode); err != nil {
		t.Fatalf("write %s: %v", dst, err)
	}
}

func copyBinaryFile(t *testing.T, src, dst string, mode os.FileMode) {
	t.Helper()
	in, err := os.Open(src)
	if err != nil {
		t.Fatalf("open %s: %v", src, err)
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		t.Fatalf("create %s: %v", dst, err)
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		t.Fatalf("copy %s -> %s: %v", src, dst, err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
}

func mustWrite(t *testing.T, p string, b []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, b, 0o644); err != nil {
		t.Fatalf("write %s: %v", p, err)
	}
}

func addHostsEntries(t *testing.T, hostsPath, ip string, names ...string) {
	t.Helper()
	orig, err := os.ReadFile(hostsPath)
	if err != nil {
		t.Fatalf("read hosts file %s: %v", hostsPath, err)
	}
	if bytes.Contains(orig, []byte("trellis-test-")) {
		t.Fatalf("hosts file %s already has trellis-test- entries (uncleaned prior run)", hostsPath)
	}
	fi, _ := os.Stat(hostsPath)
	mode := os.FileMode(0o644)
	if fi != nil {
		mode = fi.Mode().Perm()
	}
	t.Cleanup(func() {
		if err := os.WriteFile(hostsPath, orig, mode); err != nil {
			t.Errorf("restore hosts file %s: %v", hostsPath, err)
		}
		flushDNS()
	})
	nl := "\n"
	if runtime.GOOS == "windows" {
		nl = "\r\n"
	}
	var add strings.Builder
	if len(orig) > 0 && !bytes.HasSuffix(orig, []byte("\n")) {
		add.WriteString(nl)
	}
	for _, n := range names {
		fmt.Fprintf(&add, "%s %s # trellis-test-e2e005%s", ip, n, nl)
	}
	if err := os.WriteFile(hostsPath, append(append([]byte(nil), orig...), []byte(add.String())...), mode); err != nil {
		t.Fatalf("write hosts file %s: %v", hostsPath, err)
	}
	flushDNS()
	for _, n := range names {
		deadline := time.Now().Add(10 * time.Second)
		for {
			addrs, err := net.LookupHost(n)
			if err == nil && len(addrs) > 0 && addrs[0] == ip {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("hosts entry %s -> %s not resolved after 10s: %v %v", n, ip, addrs, err)
			}
			time.Sleep(200 * time.Millisecond)
		}
	}
}

func firstNonLoopbackIPv4(t *testing.T) string {
	t.Helper()
	ifs, err := net.Interfaces()
	if err != nil {
		t.Fatalf("net.Interfaces: %v", err)
	}
	for _, ifc := range ifs {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			ipn, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip4 := ipn.IP.To4()
			if ip4 == nil || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() || ip4.IsUnspecified() {
				continue
			}
			return ip4.String()
		}
	}
	t.Fatalf("no up non-loopback IPv4 address for fake upstreams")
	return ""
}

func randHex4(t *testing.T) string { return randHexN(t, 2) }

func randHexN(t *testing.T, n int) string {
	t.Helper()
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

func redactAll(b []byte, secrets map[string]string) string {
	out := string(b)
	for name, v := range secrets {
		if v != "" {
			out = strings.ReplaceAll(out, v, "<secret "+name+">")
		}
	}
	return out
}

func (s *e5Suite) checkLeftovers(t *testing.T) {
	l := s.leftovers
	var left []string
	if l.root != "" {
		if _, err := os.Stat(l.root); err == nil {
			left = append(left, "directory "+l.root)
		}
	}
	if l.osUser != "" && userExists(l.osUser) {
		left = append(left, "OS user "+l.osUser)
	}
	for _, p := range l.outsidePaths {
		if _, err := os.Lstat(p); err == nil {
			left = append(left, "outside file "+p)
			_ = os.Remove(p)
		}
	}
	if l.hostsPath != "" {
		if b, err := os.ReadFile(l.hostsPath); err == nil && bytes.Contains(b, []byte("trellis-test-")) {
			left = append(left, "hosts entries in "+l.hostsPath)
		}
	}
	if st, err := fence.Check(); err == nil && st.TablePresent {
		left = append(left, fmt.Sprintf("network fence still installed: %+v", st))
	}
	if l.agent != "" {
		left = append(left, osLeftovers(l.agent, l.osUser, l.madeRunDirs, l.uid)...)
	}
	if len(left) > 0 {
		t.Errorf("LEFTOVERS after e2e005:\n  %s", strings.Join(left, "\n  "))
	}
}
