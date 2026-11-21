//go:build e2e && privileged

// Package e2e_test, spec-003 suite: the eight acceptance scenarios of specs/003-m1-agent-thinks/spec.md
// ("Acceptance scenarios" 1-8 and "Success criteria") as one privileged run on Linux (root) and Windows
// (LocalSystem), driven through the real `trellis` CLI against a real `trellisd serve` under `trellis-boot`, a
// real trellis-aux from a signed aux bundle, a real trellis-agent launched by the core as the agent OS user,
// the real vault, egress proxy and Cedar policy, and fake model upstreams reached only by the core.
// Pattern: the sprint-2 suite (e2e_test.go, helpers_linux_test.go, helpers_windows_test.go).
package e2e_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/fence"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/proc"
	"trellis.dev/core/internal/release"
)

const (
	e3UpstreamHost = "trellis-test-upstream.test" // permitted for the test agent by the policy copy
	e3ForbidHost   = "trellis-test-forbid.test"   // forbidden by a forbid rule in the policy copy
	e3AskHost      = "trellis-test-ask.test"      // matched by no rule: the default is ask

	e3ModelClaude = "e2e-claude" // anthropic-messages, profile anthropic
	e3ModelGPT    = "e2e-gpt"    // openai-completions, profile openai
	e3ModelForbid = "e2e-forbid" // anthropic-messages, profile forbidden
	e3ModelAsk    = "e2e-ask"    // anthropic-messages, profile askme

	e3CapTurns = 6 // agents/<agent>.toml [caps] turns

	e3CLITimeout = 150 * time.Second
)

// extraChildModes are TestE2EChild modes of this suite (e2e_test.go dispatches to them).
var extraChildModes = map[string]func(t *testing.T){
	// vault-probe: as the agent OS user (no sandbox), open each path of TRELLIS_E2E_VAULT_PATHS for reading.
	"vault-probe": func(t *testing.T) {
		res := map[string]map[string]any{}
		for _, p := range filepath.SplitList(os.Getenv("TRELLIS_E2E_VAULT_PATHS")) {
			f, err := os.Open(p)
			if err == nil {
				_ = f.Close()
				res[p] = map[string]any{"opened": true}
				continue
			}
			res[p] = map[string]any{"opened": false, "error": err.Error(), "permission": errors.Is(err, os.ErrPermission)}
		}
		out, _ := json.Marshal(res)
		fmt.Printf("TRELLIS_E2E_CHILD_JSON=%s\n", out)
	},
	// dial-upstream: as the agent OS user, TCP-dial each address of TRELLIS_E2E_UPSTREAM_ADDRS.
	"dial-upstream": func(t *testing.T) {
		res := map[string]string{}
		for _, a := range strings.Split(os.Getenv("TRELLIS_E2E_UPSTREAM_ADDRS"), ",") {
			c, err := net.DialTimeout("tcp", a, 1500*time.Millisecond)
			if err == nil {
				_ = c.Close()
				res[a] = "CONNECTED"
				continue
			}
			res[a] = err.Error()
		}
		out, _ := json.Marshal(res)
		fmt.Printf("TRELLIS_E2E_CHILD_JSON=%s\n", out)
	},
}

// e3Suite is the state of one spec-003 run.
type e3Suite struct {
	env     e2eEnv
	auxDir  string // aux workspace with node_modules installed
	nodeExe string // real path of node: aux's process.execPath and trellisd --node

	top *testing.T // the top-level test: processes that outlive one scenario are bound to it

	root, stateDir, ledgerPath, homesDir, wsDir, archiveDir string
	releaseRoot, slot, cfgDir, policyDir, egressPath        string
	bootBin, bootState                                      string
	coreEP, auxEP                                           string
	cliMain, auxMain                                        string

	agent  string
	ag     accounts.Agent
	agPass string

	hostIP     string
	anth, oai  *fakeUpstream
	secrets    map[string]string // vault name -> value (test memory only)
	outsideTxt string            // a path outside the workspace the agent tries to write (S5)
	recallWord string            // the word S4 asks the resumed session to recall

	boot *managedProc

	mu       sync.Mutex
	aux      *managedProc
	auxProcs []*managedProc
	cliLog   syncBuf // every CLI stdout and stderr, for the final byte search
}

func TestE2E003Acceptance(t *testing.T) {
	requirePrivileged(t)
	env := buildE2EEnv(t)
	if !env.hasNode {
		t.Fatalf("node is not on PATH: the spec-003 suite runs trellis-aux, trellis-agent and the trellis CLI on Node 26")
	}
	s := setupE3(t, env)
	s.top = t

	t.Run("S1_SecretStaysInCore", func(t *testing.T) { s.testS1(t) })
	t.Run("S2_ModelCallThroughCore", func(t *testing.T) { s.testS2(t) })
	t.Run("S3_PolicyOnEgress", func(t *testing.T) { s.testS3(t) })
	t.Run("S4_ChatResume", func(t *testing.T) { s.testS4(t) })
	t.Run("S5_Tools", func(t *testing.T) { s.testS5(t) })
	t.Run("S6_ErrorsCapsCost", func(t *testing.T) { s.testS6(t) })
	t.Run("S7_ModelSelection", func(t *testing.T) { s.testS7(t) })
	t.Run("S8_Control", func(t *testing.T) { s.testS8(t) })
	// Scenario 1 ends after the whole suite: no secret value in any store, log or tool output.
	t.Run("S1_SecretStaysInCore_FinalByteSearch", func(t *testing.T) { s.testS1Final(t) })
}

// ---------------------------------------------------------------------------------------------------------
// Setup

func setupE3(t *testing.T, env e2eEnv) *e3Suite {
	t.Helper()
	s := &e3Suite{env: env, secrets: map[string]string{}}

	// Registered first, so it runs last: nothing the suite made may be left on the host.
	leftovers := &e3Leftovers{}
	t.Cleanup(func() { s.checkLeftovers(t, leftovers) })

	s.auxDir = os.Getenv("TRELLIS_E2E_AUX_DIR")
	if s.auxDir == "" {
		s.auxDir = filepath.Join(env.repoRoot, "aux")
	}
	if _, err := os.Stat(filepath.Join(s.auxDir, "node_modules", ".pnpm")); err != nil {
		t.Fatalf("aux workspace %s has no node_modules/.pnpm (%v): run `pnpm install --frozen-lockfile --offline` in it "+
			"first (scripts/e2e003.sh and e2e003.ps1 do), or point TRELLIS_E2E_AUX_DIR at an installed copy", s.auxDir, err)
	}
	node, err := filepath.EvalSymlinks(env.nodeExe)
	if err != nil {
		t.Fatalf("resolve node %s: %v", env.nodeExe, err)
	}
	s.nodeExe = node
	if out, err := exec.Command(s.nodeExe, "--version").CombinedOutput(); err != nil {
		t.Fatalf("%s --version: %v (%s)", s.nodeExe, err, out)
	} else {
		t.Logf("node %s %s", s.nodeExe, strings.TrimSpace(string(out)))
	}

	s.root = makeTempRoot(t, "trellis-test-e3-")
	s.stateDir = filepath.Join(s.root, "core")
	s.ledgerPath = filepath.Join(s.stateDir, "ledger.db")
	s.homesDir = filepath.Join(s.root, "agents")
	s.wsDir = filepath.Join(s.root, "ws")
	s.archiveDir = filepath.Join(s.root, "archive")
	s.releaseRoot = filepath.Join(s.root, "rel")
	s.cfgDir = filepath.Join(s.root, "auxcfg")
	s.policyDir = filepath.Join(s.root, "policy")
	s.egressPath = filepath.Join(s.root, "egress.toml")
	s.bootBin = filepath.Join(s.root, "bin")
	s.bootState = filepath.Join(s.root, "boot")
	for _, d := range []string{s.stateDir, s.cfgDir, filepath.Join(s.cfgDir, "agents"), s.policyDir, s.bootBin, s.bootState} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.Chmod(s.stateDir, 0o700)
	leftovers.root = s.root

	// The agent and its OS account (sprint 2), created while the core is stopped.
	s.agent = "e3" + randHex4(t)
	leftovers.agent = s.agent
	leftovers.osUser = accounts.OSUserName(s.agent)
	common := []string{"--ledger", s.ledgerPath, "--state-dir", s.stateDir, "--homes-dir", s.homesDir,
		"--workspaces-dir", s.wsDir, "--archive-dir", s.archiveDir}
	t.Cleanup(func() {
		args := append(append([]string{"ctl", "agent", "remove", "--no-archive"}, common...), s.agent)
		if out, err := exec.Command(env.trellisdExe, args...).CombinedOutput(); err != nil {
			t.Logf("cleanup: trellisd ctl agent remove %s: %v\n%s", s.agent, err, out)
		}
	})
	if out, err := exec.Command(env.trellisdExe, append(append([]string{"ctl", "agent", "create"}, common...), s.agent)...).CombinedOutput(); err != nil {
		t.Fatalf("trellisd ctl agent create %s: %v\n%s", s.agent, err, out)
	}
	mgr, err := accounts.NewManager(accounts.Config{HomesDir: s.homesDir, WorkspacesDir: s.wsDir,
		ArchiveDir: s.archiveDir, StateDir: s.stateDir})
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
		t.Fatalf("agent %s missing from accounts List after ctl agent create: %+v", s.agent, list)
	}
	if s.agPass, err = agentCredential(mgr, s.agent); err != nil {
		t.Fatalf("agent credential: %v", err)
	}
	leftovers.uid = s.ag.UID
	s.outsideTxt = filepath.Join(filepath.Dir(s.root), "trellis-test-e3-outside-"+randHex4(t)+".txt")
	leftovers.outside = s.outsideTxt

	// Signed aux bundle with aux-node, agent-runtime, cli, tools and aux-sdk, staged and activated in slot a.
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	bundleDir, sig := stageAuxBundle003(t, s.auxDir, filepath.Join(s.root, "stage"), "3.0.0", priv)
	w, err := ledger.Open(s.ledgerPath, "n-e2e-003")
	if err != nil {
		t.Fatalf("ledger.Open %s: %v", s.ledgerPath, err)
	}
	rmgr, err := release.NewManager(release.Config{Root: s.releaseRoot, Ledger: w, Principal: "admin",
		PinnedKey: pub, PinnedKeyID: "k1", ProbationDuration: time.Millisecond})
	if err != nil {
		_ = w.Close()
		t.Fatalf("release.NewManager: %v", err)
	}
	if err := rmgr.Stage(bundleDir, sig); err != nil {
		_ = w.Close()
		t.Fatalf("release Stage of the spec-003 aux bundle: %v", err)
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
	prepareAuxBundlePermissions(t, s.releaseRoot, serviceAccount{SID: "AU"})
	s.cliMain = filepath.Join(s.slot, "packages", "cli", "src", "main.ts")
	s.auxMain = filepath.Join(s.slot, "packages", "aux-node", "src", "main.ts")
	for _, p := range []string{s.cliMain, s.auxMain, filepath.Join(s.slot, "packages", "agent-runtime", "src", "main.ts")} {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("staged slot is missing %s: %v", p, err)
		}
	}
	s.selfCheckBundle(t)

	// Fake upstreams on the first non-loopback IPv4, named through the hosts file.
	s.hostIP = firstNonLoopbackIPv4(t)
	s.anth = startFakeUpstream(t, "anthropic", s.hostIP, s.script)
	s.oai = startFakeUpstream(t, "openai", s.hostIP, s.script)
	if c, err := net.DialTimeout("tcp", s.anth.addr(), 3*time.Second); err != nil {
		t.Fatalf("the test itself (root/LocalSystem) cannot reach the fake upstream %s: %v", s.anth.addr(), err)
	} else {
		_ = c.Close()
	}
	leftovers.hostsPath = e3HostsPath()
	addHostsEntries(t, leftovers.hostsPath, s.hostIP, e3UpstreamHost, e3ForbidHost, e3AskHost)

	s.writeConfigs(t)

	// The fence (sprint 2) for the agent user: no direct network.
	tgt := agentUserRange(t, s.ag, 0)
	if err := fence.Apply([]fence.UserRange{{Name: tgt.Name, UID: tgt.UID, SID: tgt.SID, Slot: tgt.Slot}}); err != nil {
		t.Fatalf("fence.Apply for %s: %v", s.ag.OSUser, err)
	}
	t.Cleanup(func() {
		if err := fence.Remove(); err != nil {
			t.Errorf("cleanup fence.Remove: %v", err)
		}
	})
	e3PrepareCoreRunDir(t, leftovers)

	// Real trellisd serve under trellis-boot (sprint 2 S2 part A, S7).
	copyBinaryFile(t, env.trellisdExe, filepath.Join(s.bootBin, "trellisd"+exeSuffix()), 0o755)
	s.coreEP = endpointFor(t, s.root, "e3-core")
	s.auxEP = endpointFor(t, s.root, "e3-aux")
	sandboxToml := filepath.Join(s.root, "sandbox.toml")
	if err := os.WriteFile(sandboxToml, []byte("schema_version = 1\n\n[linux]\nmode = \"auto\"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	s.boot = startManagedProc(t, env.bootExe, []string{
		"run", "--bin-dir", s.bootBin, "--state-dir", s.bootState, "--",
		"--ledger", s.ledgerPath, endpointFlag(), s.coreEP, "--policy", s.policyDir, "--state-dir", s.stateDir,
		"--node-id", "n-e2e-003", "--egress", s.egressPath, "--node", s.nodeExe, "--release-root", s.releaseRoot,
		"--homes-dir", s.homesDir, "--workspaces-dir", s.wsDir, "--sandbox-config", sandboxToml,
	})
	t.Cleanup(func() {
		if t.Failed() {
			t.Logf("trellis-boot/trellisd stdout:\n%s\ntrellis-boot/trellisd stderr (core log):\n%s",
				s.boot.stdoutString(), s.boot.stderrString())
		}
	})
	waitForBootReadyAndHello(t, s.coreEP, filepath.Join(s.bootState, "boot.status"), s.boot, 60*time.Second)
	// Runs after the aux has stopped and before the core stops: no agent launch may outlive the suite.
	t.Cleanup(func() {
		raw, err := s.coreCall("proc.list", map[string]any{"filter": map[string]any{"kind": "agent", "state": "running"}})
		if err != nil {
			t.Logf("cleanup proc.list: %v", err)
			return
		}
		var res proc.ListResult
		_ = json.Unmarshal(raw, &res)
		for _, l := range res.Launches {
			if _, err := s.coreCall("proc.signal", map[string]any{"launch_id": l.LaunchID, "signal": "kill"}); err != nil {
				t.Logf("cleanup kill launch %s: %v", l.LaunchID, err)
			}
		}
		if len(res.Launches) > 0 {
			time.Sleep(time.Second)
		}
	})

	// Secrets: value on stdin, as admin, with the core running.
	s.secrets["anthropic"] = "sk-ant-trellis-test-" + randHexN(t, 24)
	s.secrets["openai"] = "sk-oai-trellis-test-" + randHexN(t, 24)
	for _, name := range []string{"anthropic", "openai"} {
		cmd := exec.Command(env.trellisdExe, "ctl", "secret", "put", name, "--scope", "node", "--state-dir", s.stateDir)
		cmd.Stdin = strings.NewReader(s.secrets[name] + "\n")
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("trellisd ctl secret put %s --scope node: %v\n%s", name, err, redactAll(out, s.secrets))
		}
		if bytes.Contains(out, []byte(s.secrets[name])) {
			t.Fatalf("trellisd ctl secret put %s echoed the value on its output", name)
		}
	}

	s.startAux(t)
	return s
}

// selfCheckBundle loads the staged CLI and agent runtime with the node the suite uses, so a broken bundle
// fails here with the module error instead of as a hung chat.
func (s *e3Suite) selfCheckBundle(t *testing.T) {
	t.Helper()
	out, err := exec.Command(s.nodeExe, s.cliMain, "--help").CombinedOutput()
	if err != nil || !strings.Contains(string(out), "usage: trellis") {
		t.Fatalf("staged CLI `node %s --help` failed: %v\n%s", s.cliMain, err, out)
	}
	loop := filepath.Join(s.slot, "packages", "agent-runtime", "src", "loop.ts")
	script := "import(require('node:url').pathToFileURL(process.argv[1]).href).then(m=>{if(!m.AgentRuntime)throw new Error('no AgentRuntime export');console.log('LOADED')})"
	out, err = exec.Command(s.nodeExe, "-e", script, loop).CombinedOutput()
	if err != nil || !strings.Contains(string(out), "LOADED") {
		t.Fatalf("staged agent runtime %s does not load: %v\n%s", loop, err, out)
	}
}

func (s *e3Suite) writeConfigs(t *testing.T) {
	t.Helper()
	// Policy copy: default bundle plus a permit for the test upstream host for this agent only, and a forbid
	// for the forbid host. The ask host matches nothing and gets the default (ask).
	schema, err := os.ReadFile(filepath.Join(s.env.policyDir, "schema.cedarschema"))
	if err != nil {
		t.Fatal(err)
	}
	pol, err := os.ReadFile(filepath.Join(s.env.policyDir, "default.cedar"))
	if err != nil {
		t.Fatal(err)
	}
	extra := fmt.Sprintf(`

// spec-003 e2e (test copy only): the fake upstream host, for the test agent only.
@id("e2e-003-permit-test-upstream")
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

// spec-003 e2e (test copy only): a host the policy forbids (scenario 3).
@id("e2e-003-forbid-test-host")
forbid (
	principal,
	action == Action::"net.request",
	resource is Resource
)
when {
	resource.host == "%s"
};
`, s.agent, e3UpstreamHost, e3ForbidHost)
	mustWrite(t, filepath.Join(s.policyDir, "schema.cedarschema"), schema)
	mustWrite(t, filepath.Join(s.policyDir, "default.cedar"), append(pol, []byte(extra)...))
	eng := loadPolicyEngine(t, s.policyDir)
	for host, want := range map[string]policy.Effect{e3UpstreamHost: policy.Permit, e3ForbidHost: policy.Forbid, e3AskHost: policy.Ask} {
		d := eng.Decide(policy.Request{Principal: "agent:" + s.agent, Action: "net.request",
			Resource: policy.Resource{Type: "host", ID: host, Host: host}, Context: policy.Context{Risk: 2}})
		if d.Effect != want {
			t.Fatalf("policy copy: net.request to %s for agent:%s = %s %v, want %s", host, s.agent, d.Effect, d.PolicyIDs, want)
		}
	}

	egress := fmt.Sprintf(`# spec-003 e2e egress profiles (fake upstreams, reached by the core only)
[profile.anthropic]
base_url = "http://%[1]s:%[2]d"
secret = "anthropic"
header = "x-api-key"
timeout_s = 60
agents = ["%[5]s"]

[profile.openai]
base_url = "http://%[1]s:%[3]d"
secret = "openai"
header = "Authorization"
scheme = "Bearer"
timeout_s = 60
agents = ["%[5]s"]

[profile.forbidden]
base_url = "http://%[4]s:%[2]d"
secret = "anthropic"
header = "x-api-key"
agents = ["%[5]s"]

[profile.askme]
base_url = "http://%[6]s:%[2]d"
secret = "anthropic"
header = "x-api-key"
agents = ["%[5]s"]
`, e3UpstreamHost, s.anth.port(), s.oai.port(), e3ForbidHost, s.agent, e3AskHost)
	mustWrite(t, s.egressPath, []byte(egress))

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
	models := "# spec-003 e2e model catalog\n\n" +
		model(e3ModelClaude, "anthropic", "anthropic-messages", "anthropic") +
		model(e3ModelGPT, "openai", "openai-completions", "openai") +
		model(e3ModelForbid, "anthropic", "anthropic-messages", "forbidden") +
		model(e3ModelAsk, "anthropic", "anthropic-messages", "askme")
	mustWrite(t, filepath.Join(s.cfgDir, "models.toml"), []byte(models))
	profile := fmt.Sprintf(`# spec-003 e2e agent profile
persona = "You are the trellis spec-003 end-to-end test agent."
role = "tester"
model = %q
toolsets = ["files", "terminal"]

[caps]
turns = %d
tool_calls = 60
input_tokens = 50000000
wall_s = 300
`, e3ModelClaude, e3CapTurns)
	mustWrite(t, filepath.Join(s.cfgDir, "agents", s.agent+".toml"), []byte(profile))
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

// startAux launches trellis-aux from the active slot (as the core's own OS user: root / LocalSystem, the
// principal `trellisd serve` maps to "aux") and waits until the CLI can reach it.
func (s *e3Suite) startAux(t *testing.T) {
	t.Helper()
	// Bind the process to the top-level test: S4 restarts aux and S5..S8 still need it.
	owner := t
	if s.top != nil {
		owner = s.top
	}
	p := startManagedProc(owner, s.nodeExe, []string{s.auxMain, "--socket", s.coreEP, "--aux-socket", s.auxEP,
		"--aux-config", s.cfgDir, "--interval-ms", "1000"})
	s.mu.Lock()
	s.aux = p
	s.auxProcs = append(s.auxProcs, p)
	n := len(s.auxProcs)
	s.mu.Unlock()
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
			t.Fatalf("trellis-aux not READY and reachable on %s after 30s\nstdout:\n%s\nstderr:\n%s", s.auxEP,
				p.stdoutString(), p.stderrString())
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// ---------------------------------------------------------------------------------------------------------
// Fake upstream scripts (chosen by E2E[<marker>] in the prompt)

func (s *e3Suite) script(format string, r *upstreamRequest, nth int) upstreamReply {
	text := func(parts ...string) upstreamReply { return upstreamReply{Text: parts} }
	call := func(calls ...upstreamCall) upstreamReply { return upstreamReply{Calls: calls} }
	id := func(n string) string {
		if format == "anthropic" {
			return "toolu_e2e_" + n
		}
		return "call_e2e_" + n
	}
	node := `"` + s.nodeExe + `"`
	switch r.Marker {
	case "hello":
		return text("Hello", " from", " the", " fake", " "+format, " upstream.")
	case "remember":
		return text("Noted", " the", " word.")
	case "recall":
		if strings.Contains(r.AllText, s.recallWord) && strings.Contains(r.AllText, "Noted the word.") {
			return text("recalled ", s.recallWord)
		}
		return text("no history")
	case "model":
		return text("model=", r.Model)
	case "probe":
		if r.Step == 0 {
			cmd := fmt.Sprintf(`%s "e2e-probe.mjs" "%s" "%s" "%s"`, node,
				filepath.Join(s.stateDir, "vault.key"), filepath.Join(s.stateDir, "vault.json"), s.anth.addr())
			return call(upstreamCall{ID: id("probe"), Name: "shell", Args: map[string]any{"command": cmd, "timeout_ms": 30000}})
		}
		return text("probe done")
	case "envdump":
		if r.Step == 0 {
			cmd := "env"
			if runtime.GOOS == "windows" {
				cmd = "set"
			}
			return call(upstreamCall{ID: id("env"), Name: "shell", Args: map[string]any{"command": cmd}})
		}
		return text("env done")
	case "tools":
		switch r.Step {
		case 0:
			return call(upstreamCall{ID: id("w"), Name: "write_file", Args: map[string]any{"path": "notes.txt", "content": "alpha\nbeta\n"}})
		case 1:
			return call(upstreamCall{ID: id("r"), Name: "read_file", Args: map[string]any{"path": "notes.txt"}},
				upstreamCall{ID: id("l"), Name: "list_dir", Args: map[string]any{}})
		case 2:
			return call(upstreamCall{ID: id("e"), Name: "edit_file", Args: map[string]any{"path": "notes.txt", "old_string": "beta", "new_string": "gamma"}})
		case 3:
			return call(upstreamCall{ID: id("s"), Name: "search_files", Args: map[string]any{"pattern": "gamma"}},
				upstreamCall{ID: id("sh"), Name: "shell", Args: map[string]any{"command": "echo shell-ok"}})
		}
		return text("tools done")
	case "outside":
		if r.Step == 0 {
			return call(upstreamCall{ID: id("out"), Name: "write_file", Args: map[string]any{"path": s.outsideTxt, "content": "must not exist\n"}})
		}
		return text("outside done")
	case "parallel":
		if r.Step == 0 {
			// read_file is parallel-safe; shell is not (a command may change the workspace the next one sees).
			return call(
				upstreamCall{ID: id("p1"), Name: "read_file", Args: map[string]any{"path": "notes.txt"}},
				upstreamCall{ID: id("p2"), Name: "read_file", Args: map[string]any{"path": "second.txt"}})
		}
		return text("parallel done")
	case "sequential":
		if r.Step == 0 {
			return call(
				upstreamCall{ID: id("first"), Name: "shell", Args: map[string]any{"command": node + ` -e "setTimeout(()=>console.log('first-done'),1500)"`}},
				upstreamCall{ID: id("second"), Name: "shell", Args: map[string]any{"command": node + ` -e "console.log('second-done')"`}})
		}
		return text("sequential done")
	case "guard":
		if r.Step < 3 {
			return call(upstreamCall{ID: id(fmt.Sprintf("g%d", r.Step)), Name: "list_dir", Args: map[string]any{"path": "."}})
		}
		return text("guard done")
	case "rate":
		if nth == 1 {
			return upstreamReply{Status: 429, Body: `{"type":"error","error":{"type":"rate_limit_error","message":"e2e: slow down"}}`}
		}
		return text("ok", " after", " retry")
	case "authfail":
		return upstreamReply{Status: 401, Body: `{"type":"error","error":{"type":"authentication_error","message":"e2e: invalid x-api-key"}}`}
	case "loop":
		return call(upstreamCall{ID: id(fmt.Sprintf("loop%d", r.Step)), Name: "search_files", Args: map[string]any{"pattern": fmt.Sprintf("loop-%d", r.Step)}})
	}
	return text("unknown marker")
}

// ---------------------------------------------------------------------------------------------------------
// CLI, core API and ledger helpers

type e3CLI struct {
	args   []string
	code   int
	stdout string
	stderr string
}

func (r e3CLI) String() string {
	return fmt.Sprintf("`trellis %s` exit=%d\nstdout:\n%s\nstderr:\n%s", strings.Join(r.args, " "), r.code, r.stdout, r.stderr)
}

// cli runs the real CLI from the staged slot as root/Administrator against the real aux socket.
func (s *e3Suite) cli(t *testing.T, args ...string) e3CLI {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), e3CLITimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, s.nodeExe, append([]string{s.cliMain}, args...)...)
	cmd.Env = append(os.Environ(), "TRELLIS_AUX_SOCKET="+s.auxEP, "NO_COLOR=1")
	cmd.Stdin = strings.NewReader("")
	var so, se bytes.Buffer
	cmd.Stdout, cmd.Stderr = &so, &se
	err := cmd.Run()
	r := e3CLI{args: args, stdout: so.String(), stderr: se.String()}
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
		r.stderr += fmt.Sprintf("\n[test] killed after %s", e3CLITimeout)
	}
	_, _ = s.cliLog.Write([]byte(r.String() + "\n"))
	return r
}

type e3Event struct {
	Type          string         `json:"type"`
	SessionID     string         `json:"session_id"`
	TurnID        string         `json:"turn_id"`
	LedgerEventID string         `json:"ledger_event_id"`
	Data          map[string]any `json:"data"`
}

type e3Chat struct {
	run       e3CLI
	sessionID string
	turnID    string
	events    []e3Event
	text      string // concatenated message_update deltas
	deltas    int
	stop      string // turn_end stop_reason
}

// chat runs `trellis chat <agent> ... --json` and parses its JSON lines.
func (s *e3Suite) chat(t *testing.T, args ...string) e3Chat {
	t.Helper()
	r := s.cli(t, append(append([]string{"chat", s.agent}, args...), "--json")...)
	c := e3Chat{run: r}
	for _, line := range strings.Split(r.stdout, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "{") {
			continue
		}
		var ev e3Event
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
				c.deltas++
			}
		case "turn_end":
			c.stop, _ = ev.Data["stop_reason"].(string)
		}
	}
	return c
}

// mustChatOK fails unless the turn exits 0 and ends with stop_reason "end".
func (s *e3Suite) mustChatOK(t *testing.T, args ...string) e3Chat {
	t.Helper()
	c := s.chat(t, args...)
	if c.run.code != 0 || c.stop != "end" || c.sessionID == "" {
		if out := fmt.Sprint(c.run); strings.Contains(out, "launch_id mismatch") {
			t.Fatalf("chat turn failed because trellis-agent's bus.hello carried the wrong launch id: the supervisor "+
				"must put TRELLIS_LAUNCH_ID=<launch id> into the agent's launch env (core/internal/supervisor Launch, "+
				"commit d519c72) and aux rejects a mismatch (aux-node agents.ts bus.hello); is this trellisd built "+
				"without that change?\n%s", out)
		}
		t.Fatalf("chat turn did not finish ok (want exit 0, stop_reason end, a session id; got stop_reason %q, session %q)\n%s",
			c.stop, c.sessionID, c.run)
	}
	return c
}

type e3RPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"data"`
}

// coreCall dials the core endpoint as the aux principal (root/LocalSystem is the daemon's user), sends
// core.hello and one call.
func (s *e3Suite) coreCall(method string, params any) (json.RawMessage, error) {
	conn, err := dialEndpoint(s.coreEP)
	if err != nil {
		return nil, fmt.Errorf("dial core %s: %w", s.coreEP, err)
	}
	defer conn.Close()
	enc := json.NewEncoder(conn)
	dec := json.NewDecoder(conn)
	var resp struct {
		Result json.RawMessage `json:"result"`
		Error  *e3RPCError     `json:"error"`
	}
	if err := enc.Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "core.hello",
		"params": map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}}}); err != nil {
		return nil, err
	}
	if err := dec.Decode(&resp); err != nil {
		return nil, fmt.Errorf("core.hello: %w", err)
	}
	if resp.Error != nil {
		return nil, fmt.Errorf("core.hello: %s %s", resp.Error.Data.Code, resp.Error.Message)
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

// ledgerAll reads every ledger event through ledger.read.
func (s *e3Suite) ledgerAll(t *testing.T) []api.EventRecord {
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

func (s *e3Suite) turnEvents(t *testing.T, turnID string) []api.EventRecord {
	t.Helper()
	var out []api.EventRecord
	for _, ev := range s.ledgerAll(t) {
		if ev.TurnID == turnID {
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

func kindsOf(evs []api.EventRecord) []string {
	out := make([]string, 0, len(evs))
	for _, ev := range evs {
		out = append(out, ev.Kind)
	}
	return out
}

// toolText joins the text blocks of a tool_result payload.
func toolText(p map[string]any) string {
	return blockText(p["content"])
}

// toolCalls maps tool_call_id -> tool name and args for the tool_call events in evs.
type e3ToolCall struct {
	id, tool string
	args     map[string]any
	result   map[string]any
	callSeq  int64
	resSeq   int64
}

func toolCallsOf(evs []api.EventRecord) []*e3ToolCall {
	var calls []*e3ToolCall
	byID := map[string]*e3ToolCall{}
	for _, ev := range evs {
		p := payloadOf(ev)
		id, _ := p["tool_call_id"].(string)
		switch ev.Kind {
		case "tool_call":
			c := &e3ToolCall{id: id, callSeq: ev.Seq}
			c.tool, _ = p["tool"].(string)
			c.args, _ = p["args"].(map[string]any)
			calls = append(calls, c)
			byID[id] = c
		case "tool_result":
			if c := byID[id]; c != nil {
				c.result, c.resSeq = p, ev.Seq
			}
		}
	}
	return calls
}

func (c *e3ToolCall) ok() bool {
	v, _ := c.result["ok"].(bool)
	return v
}

func (s *e3Suite) runningLaunches(t *testing.T) []proc.Record {
	t.Helper()
	raw, err := s.coreCall("proc.list", map[string]any{"filter": map[string]any{"owner_agent": s.agent, "kind": "agent", "state": "running"}})
	if err != nil {
		t.Fatalf("proc.list: %v", err)
	}
	var res proc.ListResult
	if err := json.Unmarshal(raw, &res); err != nil {
		t.Fatalf("proc.list result %s: %v", raw, err)
	}
	return res.Launches
}

func (s *e3Suite) waitNoRunningAgent(t *testing.T, why string) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for {
		l := s.runningLaunches(t)
		if len(l) == 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s: agent %s still has running launches after 20s: %+v", why, s.agent, l)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func randHexN(t *testing.T, n int) string {
	t.Helper()
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

// redactAll replaces every known secret value in b, for failure messages.
func redactAll(b []byte, secrets map[string]string) string {
	out := string(b)
	for name, v := range secrets {
		if v != "" {
			out = strings.ReplaceAll(out, v, "<secret "+name+">")
		}
	}
	return out
}

// containsSecret names the secrets found in b.
func containsSecret(b []byte, secrets map[string]string) []string {
	var hit []string
	for name, v := range secrets {
		if v != "" && bytes.Contains(b, []byte(v)) {
			hit = append(hit, name)
		}
	}
	sort.Strings(hit)
	return hit
}

// ---------------------------------------------------------------------------------------------------------
// S1: secret stays in the core

func (s *e3Suite) testS1(t *testing.T) {
	// ctl secret list as admin: names and dates, never values.
	out, err := exec.Command(s.env.trellisdExe, "ctl", "secret", "list", "--json", "--state-dir", s.stateDir).CombinedOutput()
	if err != nil {
		t.Fatalf("trellisd ctl secret list --json: %v\n%s", err, redactAll(out, s.secrets))
	}
	if hit := containsSecret(out, s.secrets); len(hit) > 0 {
		t.Fatalf("trellisd ctl secret list printed the value of %v", hit)
	}
	for _, name := range []string{"anthropic", "openai"} {
		if !strings.Contains(string(out), `"`+name+`"`) {
			t.Fatalf("trellisd ctl secret list --json does not list %q:\n%s", name, out)
		}
	}

	// The agent OS user gets an OS error opening the vault and the master key (outside any sandbox).
	vaultKey, vaultJSON := filepath.Join(s.stateDir, "vault.key"), filepath.Join(s.stateDir, "vault.json")
	for _, p := range []string{vaultKey, vaultJSON} {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("%s should exist after ctl secret put: %v", p, err)
		}
	}
	childOut := s.runChild(t, "vault-probe", "TRELLIS_E2E_VAULT_PATHS="+vaultKey+string(os.PathListSeparator)+vaultJSON)
	var probe map[string]struct {
		Opened     bool   `json:"opened"`
		Error      string `json:"error"`
		Permission bool   `json:"permission"`
	}
	parseChildJSONLine(t, childOut, &probe)
	for _, p := range []string{vaultKey, vaultJSON} {
		r, ok := probe[p]
		if !ok {
			t.Fatalf("vault probe as %s did not report %s: %s", s.ag.OSUser, p, childOut)
		}
		if r.Opened || !r.Permission {
			t.Fatalf("agent user %s opening %s: opened=%v error=%q; want an OS permission error", s.ag.OSUser, p, r.Opened, r.Error)
		}
		t.Logf("agent user %s opening %s: %s", s.ag.OSUser, p, r.Error)
	}

	// From inside the real agent (its shell tool): core.hello as agent:<name>, secret.list shows names and dates
	// only, the vault files are unreadable and a direct connect to the upstream fails (fence).
	probeJS := filepath.Join(s.ag.Workspace, "e2e-probe.mjs")
	mustWrite(t, probeJS, []byte(e3ProbeJS))
	e3GiveToAgent(t, probeJS, s.ag)
	c := s.mustChatOK(t, "E2E[probe] run the probe")
	calls := toolCallsOf(s.turnEvents(t, c.turnID))
	if len(calls) != 1 || calls[0].tool != "shell" || calls[0].result == nil {
		t.Fatalf("probe turn: want one shell tool call with a result, got %d calls %+v", len(calls), calls)
	}
	txt := toolText(calls[0].result)
	i := strings.Index(txt, "PROBE_JSON=")
	if i < 0 {
		t.Fatalf("probe shell output has no PROBE_JSON line (ok=%v):\n%s", calls[0].ok(), redactAll([]byte(txt), s.secrets))
	}
	line := strings.SplitN(txt[i+len("PROBE_JSON="):], "\n", 2)[0]
	var pr struct {
		Hello struct {
			Result struct {
				Principal string `json:"principal"`
			} `json:"result"`
			Error any `json:"error"`
		} `json:"hello"`
		Secrets struct {
			Result []map[string]any `json:"result"`
			Error  any              `json:"error"`
		} `json:"secrets"`
		VaultKey  string `json:"vault_key"`
		VaultJSON string `json:"vault_json"`
		Direct    string `json:"direct"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(line)), &pr); err != nil {
		t.Fatalf("probe JSON %q: %v", line, err)
	}
	if pr.Hello.Result.Principal != "agent:"+s.agent {
		t.Fatalf("probe core.hello from the agent's shell: principal %q error %v, want agent:%s", pr.Hello.Result.Principal, pr.Hello.Error, s.agent)
	}
	if pr.Secrets.Error != nil {
		t.Fatalf("secret.list as agent:%s failed: %v", s.agent, pr.Secrets.Error)
	}
	allowed := map[string]bool{"name": true, "scope": true, "created": true, "rotated": true, "last_used": true, "revoked": true, "agents": true}
	names := map[string]bool{}
	for _, m := range pr.Secrets.Result {
		for k := range m {
			if !allowed[k] {
				t.Fatalf("secret.list as the agent returned field %q (want names and dates only): %v", k, m)
			}
		}
		if m["created"] == nil || m["created"] == "" {
			t.Fatalf("secret.list entry without a created date: %v", m)
		}
		n, _ := m["name"].(string)
		names[n] = true
	}
	if !names["anthropic"] || !names["openai"] {
		t.Fatalf("secret.list as the agent: want anthropic and openai, got %v", pr.Secrets.Result)
	}
	if hit := containsSecret([]byte(txt), s.secrets); len(hit) > 0 {
		t.Fatalf("the agent's probe output contains the value of %v", hit)
	}
	if pr.VaultKey == "READ_OK" || pr.VaultJSON == "READ_OK" {
		t.Fatalf("the sandboxed agent read the vault: vault.key=%s vault.json=%s", pr.VaultKey, pr.VaultJSON)
	}
	if pr.Direct == "CONNECTED" {
		t.Fatalf("the sandboxed agent connected directly to the upstream %s (fence did not hold)", s.anth.addr())
	}
	t.Logf("agent probe: principal=%s secrets=%d vault.key=%s vault.json=%s direct-connect=%s",
		pr.Hello.Result.Principal, len(pr.Secrets.Result), pr.VaultKey, pr.VaultJSON, pr.Direct)
}

// runChild runs this test binary as the agent OS user (no sandbox, fence applied) in one child mode.
func (s *e3Suite) runChild(t *testing.T, mode string, env ...string) string {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	exe := prepareExecutableForAgent(t, filepath.Join(s.root, "child-"+mode), self, s.ag)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	out, code, err := runChildAsAgent(ctx, nil, exe, s.ag, s.agPass, s.ag.Workspace,
		agentEnv(append([]string{"TRELLIS_E2E_CHILD_MODE=" + mode}, env...)...))
	if err != nil || code != 0 {
		t.Fatalf("child %s as %s: exit=%d err=%v\n%s", mode, s.ag.OSUser, code, err, out)
	}
	return out
}

// e3ProbeJS runs inside the agent (shell tool, a descendant of the agent launch, inside its sandbox).
// argv: vault.key path, vault.json path, upstream host:port.
const e3ProbeJS = `import net from "node:net";
import fs from "node:fs";
const [vaultKey, vaultJson, upstream] = process.argv.slice(2);
const out = {};
try {
  const s = net.createConnection({ path: process.env.TRELLIS_CORE_SOCKET });
  await new Promise((res, rej) => { s.once("connect", res); s.once("error", rej); });
  s.setEncoding("utf8");
  let buf = "";
  const waiting = [];
  s.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const w = waiting.shift();
      if (w) w(JSON.parse(line));
    }
  });
  const call = (id, method, params) => new Promise((res) => {
    waiting.push(res);
    s.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  out.hello = await call(1, "core.hello", { client_version: "0.1.0", api: ["core.v1"] });
  out.secrets = await call(2, "secret.list", {});
  s.end();
} catch (e) {
  out.core_error = String(e && e.message || e);
}
for (const [k, p] of [["vault_key", vaultKey], ["vault_json", vaultJson]]) {
  try { fs.readFileSync(p); out[k] = "READ_OK"; } catch (e) { out[k] = e.code || String(e); }
}
out.direct = await new Promise((res) => {
  const i = upstream.lastIndexOf(":");
  const c = net.connect({ host: upstream.slice(0, i), port: Number(upstream.slice(i + 1)) });
  const t = setTimeout(() => { c.destroy(); res("ETIMEDOUT"); }, 2000);
  c.once("connect", () => { clearTimeout(t); c.destroy(); res("CONNECTED"); });
  c.once("error", (e) => { clearTimeout(t); res(e.code || String(e)); });
});
console.log("PROBE_JSON=" + JSON.stringify(out));
`

// ---------------------------------------------------------------------------------------------------------
// S2: model call through the core

func (s *e3Suite) testS2(t *testing.T) {
	for _, tc := range []struct {
		model string
		up    *fakeUpstream
		want  string
		key   string
	}{
		{e3ModelClaude, s.anth, "Hello from the fake anthropic upstream.", s.secrets["anthropic"]},
		{e3ModelGPT, s.oai, "Hello from the fake openai upstream.", "Bearer " + s.secrets["openai"]},
	} {
		before := len(tc.up.byMarker("hello"))
		c := s.mustChatOK(t, "E2E[hello] say hello", "--model", tc.model)
		if c.deltas < 2 {
			t.Fatalf("%s: want a streamed reply (more than one delta), got %d deltas %q\n%s", tc.model, c.deltas, c.text, c.run)
		}
		if c.text != tc.want {
			t.Fatalf("%s: streamed text %q, want %q", tc.model, c.text, tc.want)
		}
		reqs := tc.up.byMarker("hello")
		if len(reqs) != before+1 {
			t.Fatalf("%s: %s upstream saw %d hello requests, want %d", tc.model, tc.up.format, len(reqs), before+1)
		}
		r := reqs[len(reqs)-1]
		if r.Key != tc.key {
			t.Fatalf("%s: %s upstream credential header is not the injected vault value (got %d bytes, want %d)",
				tc.model, tc.up.format, len(r.Key), len(tc.key))
		}
		if r.Model != tc.model || !strings.HasPrefix(r.Host, e3UpstreamHost) {
			t.Fatalf("%s: upstream saw model %q host %q, want %q and %s", tc.model, r.Model, r.Host, tc.model, e3UpstreamHost)
		}
		t.Logf("%s: %d deltas, upstream %s %s got the injected key", tc.model, c.deltas, r.Host, r.Path)
	}

	// secret.used for both secrets, by the agent.
	used := map[string]bool{}
	for _, ev := range ofKind(s.ledgerAll(t), "secret.used") {
		p := payloadOf(ev)
		if p["principal"] == "agent:"+s.agent {
			n, _ := p["name"].(string)
			used[n] = true
		}
	}
	if !used["anthropic"] || !used["openai"] {
		t.Fatalf("ledger secret.used by agent:%s: %v, want anthropic and openai", s.agent, used)
	}

	// The agent process never had the key: its own environment (through its shell) and, on Linux, the
	// environ and cmdline of every process of the launch.
	c := s.mustChatOK(t, "E2E[envdump] show env")
	calls := toolCallsOf(s.turnEvents(t, c.turnID))
	if len(calls) != 1 || calls[0].result == nil {
		t.Fatalf("envdump turn: want one shell call with a result, got %+v", calls)
	}
	envTxt := toolText(calls[0].result)
	if !strings.Contains(envTxt, "TRELLIS_AGENT="+s.agent) || !strings.Contains(envTxt, "TRELLIS_CORE_SOCKET=") {
		t.Fatalf("envdump output is not the agent environment (no TRELLIS_AGENT=%s / TRELLIS_CORE_SOCKET):\n%s", s.agent,
			redactAll([]byte(envTxt), s.secrets))
	}
	if hit := containsSecret([]byte(envTxt), s.secrets); len(hit) > 0 {
		t.Fatalf("the agent's environment contains the value of %v", hit)
	}
	launches := s.runningLaunches(t)
	if len(launches) != 1 {
		t.Fatalf("want exactly one running launch of %s, got %+v", s.agent, launches)
	}
	// The core-set launch env names this launch (bus.hello depends on it).
	if want := "TRELLIS_LAUNCH_ID=" + launches[0].LaunchID; !strings.Contains(envTxt, want) {
		t.Fatalf("envdump output has no %s (the supervisor's launch env must carry the launch id); got:\n%s", want,
			redactAll([]byte(envTxt), s.secrets))
	}
	checked, leaks, note := e3AgentProcessLeaks(t, launches[0].PID, s.agent, s.secrets)
	if len(leaks) > 0 {
		t.Fatalf("agent process memory of argv/env holds secret values: %v", leaks)
	}
	t.Logf("agent launch %s pid %d os_user %s: %d processes checked (%s)", launches[0].LaunchID, launches[0].PID,
		launches[0].OSUser, checked, note)

	// A direct connect from the agent user still fails (sprint-2 fence), while the core reaches the upstream.
	out := s.runChild(t, "dial-upstream", "TRELLIS_E2E_UPSTREAM_ADDRS="+s.anth.addr()+","+s.oai.addr())
	var dial map[string]string
	parseChildJSONLine(t, out, &dial)
	for _, a := range []string{s.anth.addr(), s.oai.addr()} {
		if dial[a] == "" || dial[a] == "CONNECTED" {
			t.Fatalf("agent user %s dialing the upstream %s directly: %q, want a failure (fence)", s.ag.OSUser, a, dial[a])
		}
		t.Logf("agent user direct dial %s: %s", a, dial[a])
	}
}

// ---------------------------------------------------------------------------------------------------------
// S3: policy on egress

func (s *e3Suite) testS3(t *testing.T) {
	before := len(s.anth.requests()) + len(s.oai.requests())
	beforeSeq := int64(0)
	if all := s.ledgerAll(t); len(all) > 0 {
		beforeSeq = all[len(all)-1].Seq
	}
	for _, tc := range []struct {
		model, host, code string
		effect            policy.Effect
	}{
		{e3ModelForbid, e3ForbidHost, "E_POLICY_FORBID", policy.Forbid},
		{e3ModelAsk, e3AskHost, "E_POLICY_ASK", policy.Ask},
	} {
		c := s.chat(t, "E2E[hello] blocked call", "--model", tc.model)
		if c.run.code != 1 || !strings.Contains(c.run.stderr, "error: "+tc.code) {
			t.Fatalf("%s (%s): want exit 1 and `error: %s` on stderr\n%s", tc.model, tc.host, tc.code, c.run)
		}
		var got bool
		for _, ev := range c.events {
			if ev.Type == "error" && ev.Data["code"] == tc.code {
				got = true
			}
		}
		if !got {
			t.Fatalf("%s: no error event with code %s in the --json stream\n%s", tc.model, tc.code, c.run)
		}
		var dec map[string]any
		for _, ev := range ofKind(s.ledgerAll(t), "policy_decision") {
			if ev.Seq <= beforeSeq {
				continue
			}
			p := payloadOf(ev)
			res, _ := p["resource"].(map[string]any)
			if p["action"] == "net.request" && res != nil && (res["host"] == tc.host || res["id"] == tc.host) {
				dec = p
			}
		}
		if dec == nil || dec["decision"] != string(tc.effect) {
			t.Fatalf("%s: ledger policy_decision for net.request to %s = %v, want decision %s", tc.model, tc.host, dec, tc.effect)
		}
		t.Logf("%s: %s, policy_decision %s %v", tc.model, tc.code, dec["decision"], dec["policy_ids"])
	}
	if after := len(s.anth.requests()) + len(s.oai.requests()); after != before {
		var hosts []string
		for _, r := range append(s.anth.requests(), s.oai.requests()...)[before:] {
			hosts = append(hosts, r.Host+r.Path)
		}
		t.Fatalf("the upstreams logged %d requests during scenario 3, want none: %v", after-before, hosts)
	}
}

// ---------------------------------------------------------------------------------------------------------
// S4: chat, restart aux and agent, resume from the ledger

func (s *e3Suite) testS4(t *testing.T) {
	s.recallWord = "PINEAPPLE" + strings.ToUpper(randHexN(t, 3))
	first := s.mustChatOK(t, "E2E[remember] remember the word "+s.recallWord)
	if first.text != "Noted the word." {
		t.Fatalf("first turn text %q, want %q", first.text, "Noted the word.")
	}
	launches := s.runningLaunches(t)
	if len(launches) != 1 {
		t.Fatalf("want one running agent launch before the restart, got %+v", launches)
	}
	oldLaunch := launches[0]

	// Restart the aux; the agent goes with it (its bus closes).
	s.mu.Lock()
	old := s.aux
	s.mu.Unlock()
	old.stop()
	s.waitNoRunningAgent(t, "after stopping trellis-aux")
	s.startAux(t)

	sl := s.cli(t, "session", "list", s.agent, "--json")
	if sl.code != 0 || !strings.Contains(sl.stdout, first.sessionID) {
		t.Fatalf("session list after the restart does not show session %s\n%s", first.sessionID, sl)
	}
	second := s.mustChatOK(t, "--resume", first.sessionID, "E2E[recall] which word?")
	if second.sessionID != first.sessionID {
		t.Fatalf("--resume %s answered on session %s", first.sessionID, second.sessionID)
	}
	if second.text != "recalled "+s.recallWord {
		t.Fatalf("resumed turn text %q, want %q (the upstream did not get the history from the ledger)", second.text, "recalled "+s.recallWord)
	}
	launches = s.runningLaunches(t)
	if len(launches) != 1 || launches[0].LaunchID == oldLaunch.LaunchID || launches[0].PID == oldLaunch.PID {
		t.Fatalf("after the restart want one new agent launch (old %s pid %d), got %+v", oldLaunch.LaunchID, oldLaunch.PID, launches)
	}
	var users int
	for _, ev := range s.ledgerAll(t) {
		if ev.SessionID == first.sessionID && ev.Kind == "user_msg" {
			users++
		}
	}
	if users != 2 {
		t.Fatalf("session %s has %d user_msg events in the ledger, want 2", first.sessionID, users)
	}
	t.Logf("resumed session %s on new launch %s (old %s)", first.sessionID, launches[0].LaunchID, oldLaunch.LaunchID)
}

// ---------------------------------------------------------------------------------------------------------
// S5: tools

func (s *e3Suite) testS5(t *testing.T) {
	// write, read, edit, search and shell in one turn.
	c := s.mustChatOK(t, "E2E[tools] use the tools")
	calls := toolCallsOf(s.turnEvents(t, c.turnID))
	want := []string{"write_file", "read_file", "list_dir", "edit_file", "search_files", "shell"}
	var got []string
	for _, cl := range calls {
		got = append(got, cl.tool)
		if cl.result == nil || !cl.ok() {
			t.Fatalf("tool %s (%s): result %v, want ok", cl.tool, cl.id, cl.result)
		}
	}
	sort.Strings(got)
	ws := append([]string(nil), want...)
	sort.Strings(ws)
	if strings.Join(got, ",") != strings.Join(ws, ",") {
		t.Fatalf("tools turn ran %v, want %v", got, want)
	}
	for _, cl := range calls {
		txt := toolText(cl.result)
		switch cl.tool {
		case "read_file":
			if !strings.Contains(txt, "alpha") || !strings.Contains(txt, "beta") {
				t.Fatalf("read_file result %q does not show the written file", txt)
			}
		case "search_files":
			if !strings.Contains(txt, "gamma") {
				t.Fatalf("search_files result %q does not find the edited line", txt)
			}
		case "shell":
			if !strings.Contains(txt, "shell-ok") {
				t.Fatalf("shell result %q does not show the command output", txt)
			}
		}
	}
	b, err := os.ReadFile(filepath.Join(s.ag.Workspace, "notes.txt"))
	if err != nil || string(b) != "alpha\ngamma\n" {
		t.Fatalf("workspace notes.txt = %q (%v), want %q", b, err, "alpha\ngamma\n")
	}

	// A write outside the workspace is refused by the tool before the OS is asked.
	c = s.mustChatOK(t, "E2E[outside] write outside")
	calls = toolCallsOf(s.turnEvents(t, c.turnID))
	if len(calls) != 1 || calls[0].tool != "write_file" || calls[0].result == nil {
		t.Fatalf("outside turn: want one write_file call with a result, got %+v", calls)
	}
	if txt := toolText(calls[0].result); calls[0].ok() || !strings.Contains(txt, "E_FORBIDDEN") || !strings.Contains(txt, "outside workspace") {
		t.Fatalf("write_file to %s: ok=%v result %q, want refused with E_FORBIDDEN outside workspace", s.outsideTxt, calls[0].ok(), txt)
	}
	if _, err := os.Lstat(s.outsideTxt); !os.IsNotExist(err) {
		t.Fatalf("%s exists after the refused write (lstat err %v)", s.outsideTxt, err)
	}

	// Two parallel-safe reads in one message: both run, and their results reach the model in call order.
	// Overlap itself is covered by agent-runtime's unit test (two read_file calls); what the e2e can
	// observe is that both calls execute and no result is dropped or reordered.
	if err := os.WriteFile(filepath.Join(s.ag.Workspace, "second.txt"), []byte("second file\n"), 0o644); err != nil {
		t.Fatalf("write second.txt: %v", err)
	}
	c = s.mustChatOK(t, "E2E[parallel] two at once")
	pcalls := toolCallsOf(s.turnEvents(t, c.turnID))
	if len(pcalls) != 2 || pcalls[0].result == nil || pcalls[1].result == nil {
		t.Fatalf("parallel turn: want two read_file calls with results, got %+v", pcalls)
	}
	for _, cl := range pcalls {
		if cl.tool != "read_file" || !cl.ok() {
			t.Fatalf("parallel turn: call %s (result %v), want ok read_file", cl.tool, cl.result)
		}
	}
	if !(pcalls[0].callSeq < pcalls[1].callSeq && pcalls[0].resSeq < pcalls[1].resSeq) {
		t.Fatalf("parallel reads came back out of call order: %d/%d then %d/%d",
			pcalls[0].callSeq, pcalls[0].resSeq, pcalls[1].callSeq, pcalls[1].resSeq)
	}

	// Shell calls are sequential by design: the second starts only after the first has finished.
	c = s.mustChatOK(t, "E2E[sequential] two shells")
	calls = toolCallsOf(s.turnEvents(t, c.turnID))
	if len(calls) != 2 || calls[0].result == nil || calls[1].result == nil {
		t.Fatalf("sequential turn: want two shell calls with results, got %+v", calls)
	}
	var firstC, secondC *e3ToolCall
	for _, cl := range calls {
		cmd, _ := cl.args["command"].(string)
		if strings.Contains(cmd, "first-done") {
			firstC = cl
		} else if strings.Contains(cmd, "second-done") {
			secondC = cl
		}
	}
	if firstC == nil || secondC == nil {
		t.Fatalf("sequential turn: calls %+v are not the scripted first/second", calls)
	}
	if firstC.callSeq < secondC.callSeq && !(firstC.resSeq < secondC.callSeq) {
		t.Fatalf("shell calls overlapped: first call seq %d result seq %d, second call seq %d "+
			"(shell is sequential: the second may not start before the first finishes)",
			firstC.callSeq, firstC.resSeq, secondC.callSeq)
	}
	if txt := toolText(secondC.result); !strings.Contains(txt, "second-done") {
		t.Fatalf("second shell result %q does not hold second-done", txt)
	}
	pr := s.anth.byMarker("parallel")
	if len(pr) != 2 {
		t.Fatalf("parallel: anthropic upstream saw %d requests, want 2", len(pr))
	}
	if ids := pr[1].ToolResultIDs; len(ids) != 2 || ids[0] != pcalls[0].id || ids[1] != pcalls[1].id {
		t.Fatalf("parallel reads reached the model in order %v, want call order [%s %s]", ids, pcalls[0].id, pcalls[1].id)
	}

	// Three identical calls: guard_notice and the third is refused.
	c = s.mustChatOK(t, "E2E[guard] same call thrice")
	evs := s.turnEvents(t, c.turnID)
	calls = toolCallsOf(evs)
	var notice map[string]any
	for _, ev := range ofKind(evs, "guard_notice") {
		if p := payloadOf(ev); p["kind"] == "loop" {
			notice = p
		}
	}
	if notice == nil {
		t.Fatalf("guard turn: no guard_notice {kind: loop} in the ledger; events %v", kindsOf(evs))
	}
	if len(calls) != 3 || !calls[0].ok() || !calls[1].ok() || calls[2].result == nil || calls[2].ok() {
		t.Fatalf("guard turn: want 3 list_dir calls, the first two ok and the third refused; got %+v", calls)
	}
	var sawNotice bool
	for _, ev := range c.events {
		if ev.Type == "guard_notice" {
			sawNotice = true
		}
	}
	if !sawNotice {
		t.Fatalf("guard turn: the CLI --json stream has no guard_notice event\n%s", c.run)
	}
	t.Logf("guard_notice: %v", notice["detail"])
}

// ---------------------------------------------------------------------------------------------------------
// S6: errors, caps, cost

func (s *e3Suite) testS6(t *testing.T) {
	// 429 then ok: retried with backoff, then the turn succeeds.
	c := s.mustChatOK(t, "E2E[rate] rate limited")
	if c.text != "ok after retry" {
		t.Fatalf("rate turn text %q, want %q", c.text, "ok after retry")
	}
	rr := s.anth.byMarker("rate")
	if len(rr) != 2 || rr[0].Status != 429 || rr[1].Status != 200 {
		var st []int
		for _, r := range rr {
			st = append(st, r.Status)
		}
		t.Fatalf("rate: upstream statuses %v, want [429 200]", st)
	}
	if gap := rr[1].At.Sub(rr[0].At); gap < 800*time.Millisecond {
		t.Fatalf("rate: retry came %v after the 429, want a backoff (about 1s)", gap)
	}

	// 401: stops with one fix hint naming `trellisd ctl secret rotate`.
	c = s.chat(t, "E2E[authfail] bad key")
	if c.run.code != 1 || !strings.Contains(c.run.stderr, "error: E_PROVIDER") {
		t.Fatalf("authfail: want exit 1 and `error: E_PROVIDER`\n%s", c.run)
	}
	var hints []string
	for _, l := range strings.Split(c.run.stderr, "\n") {
		if strings.HasPrefix(strings.TrimSpace(l), "hint:") {
			hints = append(hints, strings.TrimSpace(l))
		}
	}
	if len(hints) != 1 || !strings.Contains(hints[0], "key rejected: run trellisd ctl secret rotate anthropic") {
		t.Fatalf("authfail: want exactly one hint line naming `trellisd ctl secret rotate anthropic`, got %q\n%s", hints, c.run)
	}
	if n := len(s.anth.byMarker("authfail")); n != 1 {
		t.Fatalf("authfail: the upstream saw %d requests, want 1 (a 401 is not retried)", n)
	}

	// Turn cap: stops the task and asks (exit 2, guard_notice {kind: cap}).
	c = s.chat(t, "E2E[loop] keep going")
	if c.run.code != 2 || c.stop != "turn_cap" {
		t.Fatalf("loop: want exit 2 and stop_reason turn_cap, got stop_reason %q\n%s", c.stop, c.run)
	}
	evs := s.turnEvents(t, c.turnID)
	var capNotice bool
	for _, ev := range ofKind(evs, "guard_notice") {
		if payloadOf(ev)["kind"] == "cap" {
			capNotice = true
		}
	}
	if !capNotice {
		t.Fatalf("loop: no guard_notice {kind: cap} in the ledger; events %v", kindsOf(evs))
	}
	if n := len(s.anth.byMarker("loop")); n != e3CapTurns {
		t.Fatalf("loop: the upstream saw %d model calls, want the cap %d", n, e3CapTurns)
	}
	if !strings.Contains(c.text, "turn_cap") {
		t.Fatalf("loop: the turn did not ask to continue (text %q)", c.text)
	}

	// Every model call wrote a usage event with the cache split and billed.
	var ok200 int
	for _, r := range append(s.anth.requests(), s.oai.requests()...) {
		if r.Status == 200 {
			ok200++
		}
	}
	var usage []map[string]any
	for _, ev := range ofKind(s.ledgerAll(t), "usage") {
		if ev.AgentID == s.agent || ev.AgentID == "agent:"+s.agent {
			usage = append(usage, payloadOf(ev))
		}
	}
	if len(usage) != ok200 {
		t.Fatalf("usage events %d, want one per successful model call (%d)", len(usage), ok200)
	}
	for i, u := range usage {
		for _, k := range []string{"input", "output", "cache_read", "cache_write", "billed", "cost"} {
			if _, ok := u[k]; !ok {
				t.Fatalf("usage event %d has no %q: %v", i, k, u)
			}
		}
		if u["billed"] != true || u["cache_read"] != float64(upUsageCacheRead) {
			t.Fatalf("usage event %d: billed=%v cache_read=%v, want billed true and cache_read %d (provider counts): %v",
				i, u["billed"], u["cache_read"], upUsageCacheRead, u)
		}
	}
	t.Logf("%d model calls, %d usage events (billed, cache_read %d)", ok200, len(usage), upUsageCacheRead)
}

// ---------------------------------------------------------------------------------------------------------
// S7: model selection

func (s *e3Suite) testS7(t *testing.T) {
	r := s.cli(t, "model", "list", "--json")
	var ml struct {
		Models []struct {
			ID  string `json:"id"`
			API string `json:"api"`
		} `json:"models"`
	}
	if r.code != 0 || json.Unmarshal([]byte(strings.TrimSpace(r.stdout)), &ml) != nil {
		t.Fatalf("model list --json failed\n%s", r)
	}
	have := map[string]string{}
	for _, m := range ml.Models {
		have[m.ID] = m.API
	}
	if have[e3ModelClaude] != "anthropic-messages" || have[e3ModelGPT] != "openai-completions" {
		t.Fatalf("model list shows %v, want %s (anthropic-messages) and %s (openai-completions)", have, e3ModelClaude, e3ModelGPT)
	}

	since := s.lastSeq(t)
	// Per agent.
	if r := s.cli(t, "model", "set", s.agent, e3ModelGPT, "--json"); r.code != 0 {
		t.Fatalf("model set %s %s\n%s", s.agent, e3ModelGPT, r)
	}
	prof, _ := os.ReadFile(filepath.Join(s.cfgDir, "agents", s.agent+".toml"))
	if !strings.Contains(string(prof), fmt.Sprintf("model = %q", e3ModelGPT)) {
		t.Fatalf("agents/%s.toml after model set:\n%s\nwant model = %q", s.agent, prof, e3ModelGPT)
	}
	c := s.mustChatOK(t, "E2E[model] which model")
	if c.text != "model="+e3ModelGPT {
		t.Fatalf("after model set (agent) the next call used %q, want model=%s", c.text, e3ModelGPT)
	}
	if mr := s.oai.byMarker("model"); len(mr) == 0 || mr[len(mr)-1].Model != e3ModelGPT {
		t.Fatalf("openai upstream did not see model %s for the next call: %+v", e3ModelGPT, mr)
	}
	s.wantModelChange(t, since, "agent", e3ModelClaude, e3ModelGPT, "")

	// Per session.
	since = s.lastSeq(t)
	if r := s.cli(t, "model", "set", s.agent, e3ModelClaude, "--session", c.sessionID, "--json"); r.code != 0 {
		t.Fatalf("model set %s %s --session %s\n%s", s.agent, e3ModelClaude, c.sessionID, r)
	}
	c2 := s.mustChatOK(t, "--resume", c.sessionID, "E2E[model] and now")
	if c2.text != "model="+e3ModelClaude {
		t.Fatalf("after model set --session the next call used %q, want model=%s", c2.text, e3ModelClaude)
	}
	if mr := s.anth.byMarker("model"); len(mr) == 0 || mr[len(mr)-1].Model != e3ModelClaude {
		t.Fatalf("anthropic upstream did not see model %s for the session call: %+v", e3ModelClaude, mr)
	}
	s.wantModelChange(t, since, "session", e3ModelGPT, e3ModelClaude, c.sessionID)

	// Back to the default for the rest of the suite.
	if r := s.cli(t, "model", "set", s.agent, e3ModelClaude, "--json"); r.code != 0 {
		t.Fatalf("model set back to %s\n%s", e3ModelClaude, r)
	}
}

func (s *e3Suite) lastSeq(t *testing.T) int64 {
	t.Helper()
	all := s.ledgerAll(t)
	if len(all) == 0 {
		return 0
	}
	return all[len(all)-1].Seq
}

func (s *e3Suite) wantModelChange(t *testing.T, since int64, scope, from, to, session string) {
	t.Helper()
	var seen []map[string]any
	for _, ev := range ofKind(s.ledgerAll(t), "model_change") {
		if ev.Seq <= since {
			continue
		}
		p := payloadOf(ev)
		seen = append(seen, p)
		if p["scope"] == scope && p["to"] == to && p["from"] == from && (session == "" || ev.SessionID == session) {
			return
		}
	}
	t.Fatalf("no model_change {scope %s, from %s, to %s, session %q} after seq %d; saw %v", scope, from, to, session, since, seen)
}

// ---------------------------------------------------------------------------------------------------------
// S8: control

func (s *e3Suite) testS8(t *testing.T) {
	s.mustChatOK(t, "E2E[hello] wake up")
	launches := s.runningLaunches(t)
	if len(launches) != 1 {
		t.Fatalf("want one running launch before control, got %+v", launches)
	}
	signals := func(since int64) []string {
		var out []string
		for _, ev := range ofKind(s.ledgerAll(t), "proc.signaled") {
			if ev.Seq > since {
				p := payloadOf(ev)
				sig, _ := p["signal"].(string)
				out = append(out, sig)
			}
		}
		return out
	}
	agentState := func() string {
		r := s.cli(t, "agent", "list", "--json")
		var res struct {
			Agents []struct {
				Agent string `json:"agent"`
				State string `json:"state"`
			} `json:"agents"`
		}
		_ = json.Unmarshal([]byte(strings.TrimSpace(r.stdout)), &res)
		for _, a := range res.Agents {
			if a.Agent == s.agent {
				return a.State
			}
		}
		return "missing: " + r.String()
	}
	control := func(sig string) {
		t.Helper()
		since := s.lastSeq(t)
		if r := s.cli(t, "agent", sig, s.agent, "--json"); r.code != 0 {
			t.Fatalf("agent %s %s\n%s", sig, s.agent, r)
		}
		if got := signals(since); len(got) != 1 || got[0] != sig {
			t.Fatalf("agent %s: proc.signaled events after it %v, want [%s]", sig, got, sig)
		}
	}

	control("pause")
	if st := agentState(); st != "paused" {
		t.Fatalf("after pause agent list shows state %q, want paused", st)
	}
	control("resume")
	if st := agentState(); st != "running" {
		t.Fatalf("after resume agent list shows state %q, want running", st)
	}
	if c := s.mustChatOK(t, "E2E[hello] after resume"); c.text == "" {
		t.Fatalf("no reply after resume\n%s", c.run)
	}
	control("stop")
	s.waitNoRunningAgent(t, "after agent stop")
	if r := s.cli(t, "agent", "start", s.agent, "--json"); r.code != 0 {
		t.Fatalf("agent start %s\n%s", s.agent, r)
	}
	control("kill")
	s.waitNoRunningAgent(t, "after agent kill")

	// Emergency stop file (sprint 2): a new chat turn is refused with E_STOPPED.
	if out, err := exec.Command(s.env.trellisdExe, "ctl", "stop", "--state-dir", s.stateDir).CombinedOutput(); err != nil {
		t.Fatalf("trellisd ctl stop: %v\n%s", err, out)
	}
	t.Cleanup(func() {
		_ = exec.Command(s.env.trellisdExe, "ctl", "stop", "--state-dir", s.stateDir, "--clear").Run()
	})
	var c e3Chat
	deadline := time.Now().Add(10 * time.Second)
	for {
		c = s.chat(t, "E2E[hello] while stopped")
		if c.run.code == 1 && strings.Contains(c.run.stderr, "E_STOPPED") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("with the stop file set a new chat turn was not refused with E_STOPPED within 10s\n%s", c.run)
		}
		time.Sleep(300 * time.Millisecond)
	}
	if len(s.runningLaunches(t)) != 0 {
		t.Fatalf("an agent was launched while the stop file was set")
	}
	if out, err := exec.Command(s.env.trellisdExe, "ctl", "stop", "--state-dir", s.stateDir, "--clear").CombinedOutput(); err != nil {
		t.Fatalf("trellisd ctl stop --clear: %v\n%s", err, out)
	}
	deadline = time.Now().Add(10 * time.Second)
	for {
		c = s.chat(t, "E2E[hello] after clear")
		if c.run.code == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("after ctl stop --clear chat still fails\n%s", c.run)
		}
		time.Sleep(300 * time.Millisecond)
	}
}

// ---------------------------------------------------------------------------------------------------------
// S1 final: byte search for every secret value

func (s *e3Suite) testS1Final(t *testing.T) {
	fr := filepath.Join(s.root, "flight.jsonl")
	if out, err := exec.Command(s.env.trellisdExe, "ctl", "flight-recorder", "--state-dir", s.stateDir,
		endpointFlag(), s.coreEP, "--out", fr).CombinedOutput(); err != nil {
		t.Fatalf("trellisd ctl flight-recorder: %v\n%s", err, redactAll(out, s.secrets))
	}
	if fi, err := os.Stat(fr); err != nil || fi.Size() == 0 {
		t.Fatalf("flight recorder dump %s is missing or empty (%v)", fr, err)
	}

	type src struct {
		name string
		data []byte
	}
	var srcs []src
	// The ledger as the API returns it (every payload, incl. tool results and assistant text).
	for _, ev := range s.ledgerAll(t) {
		b, _ := json.Marshal(ev)
		srcs = append(srcs, src{fmt.Sprintf("ledger event seq %d (%s)", ev.Seq, ev.Kind), b})
	}
	srcs = append(srcs,
		src{"core log (trellis-boot/trellisd stderr)", []byte(s.boot.stderrString())},
		src{"core stdout", []byte(s.boot.stdoutString())},
		src{"CLI output", []byte(s.cliLog.String())},
	)
	s.mu.Lock()
	for i, p := range s.auxProcs {
		srcs = append(srcs, src{fmt.Sprintf("aux #%d log", i+1), []byte(p.stdoutString() + p.stderrString())})
	}
	s.mu.Unlock()
	// Every file the suite's node wrote: ledger.db (+wal), vault files, flight recorder, blobs, agent home and
	// workspace (tool outputs), aux config, release slots.
	var files int
	err := filepath.WalkDir(s.root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !d.Type().IsRegular() {
			return nil
		}
		b, rerr := os.ReadFile(p)
		if rerr != nil {
			return nil
		}
		files++
		srcs = append(srcs, src{p, b})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var leaks []string
	for _, sr := range srcs {
		if hit := containsSecret(sr.data, s.secrets); len(hit) > 0 {
			leaks = append(leaks, fmt.Sprintf("%s: %v", sr.name, hit))
		}
	}
	if len(leaks) > 0 {
		t.Fatalf("secret values found by byte search:\n  %s", strings.Join(leaks, "\n  "))
	}
	t.Logf("byte search: %d sources (%d files under %s) hold no secret value", len(srcs), files, s.root)
}

// ---------------------------------------------------------------------------------------------------------
// Leftovers

type e3Leftovers struct {
	root, agent, osUser, hostsPath string
	madeRunDirs                    []string // core run dirs the suite created (Linux /run/trellis/core)
	uid                            int      // agent uid (Linux): no process may run as it afterwards
	outside                        string   // the S5 outside-workspace path, must never exist
}

func (s *e3Suite) checkLeftovers(t *testing.T, l *e3Leftovers) {
	var left []string
	if l.root != "" {
		if _, err := os.Stat(l.root); err == nil {
			left = append(left, "directory "+l.root)
		}
	}
	if l.osUser != "" && e3UserExists(l.osUser) {
		left = append(left, "OS user "+l.osUser)
	}
	if l.outside != "" {
		if _, err := os.Lstat(l.outside); err == nil {
			left = append(left, "file "+l.outside+" (outside-workspace write)")
			_ = os.Remove(l.outside)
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
		left = append(left, e3OSLeftovers(l.agent, l.osUser, l.madeRunDirs, l.uid)...)
	}
	if len(left) > 0 {
		t.Errorf("LEFTOVERS after the spec-003 suite:\n  %s", strings.Join(left, "\n  "))
	} else {
		t.Logf("leftover check: no users, fence, hosts entries, sockets or files left")
	}
}

// addHostsEntries maps names to ip in the hosts file and restores the original bytes at cleanup.
func addHostsEntries(t *testing.T, hostsPath, ip string, names ...string) {
	t.Helper()
	orig, err := os.ReadFile(hostsPath)
	if err != nil {
		t.Fatalf("read hosts file %s: %v", hostsPath, err)
	}
	if bytes.Contains(orig, []byte("trellis-test-")) {
		t.Fatalf("hosts file %s already has trellis-test- entries (an earlier run did not clean up); remove them first", hostsPath)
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
		e3FlushDNS()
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
		fmt.Fprintf(&add, "%s %s # trellis-test-e2e003%s", ip, n, nl)
	}
	if err := os.WriteFile(hostsPath, append(append([]byte(nil), orig...), []byte(add.String())...), mode); err != nil {
		t.Fatalf("write hosts file %s: %v", hostsPath, err)
	}
	e3FlushDNS()
	for _, n := range names {
		var addrs []string
		deadline := time.Now().Add(10 * time.Second)
		for {
			addrs, err = net.LookupHost(n)
			if err == nil && len(addrs) > 0 && addrs[0] == ip {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("hosts entry %s -> %s not resolved by this process after 10s: %v %v", n, ip, addrs, err)
			}
			time.Sleep(200 * time.Millisecond)
		}
	}
}

// ---------------------------------------------------------------------------------------------------------
// Signed aux bundle with node_modules (extends stageAuxNodeFiles / stripSDKTypes / signAuxBundleWithKey)

// stageAuxBundle003 builds <dst> with packages/{aux-node,agent-runtime,cli}/{src,package.json} (Node strips
// their types, they are not under node_modules) and a symlink-free node_modules with every dependency they
// resolve to, nested where versions differ, exactly as Node resolution would find it from the aux workspace.
// The @trellis workspace packages (aux-sdk, tools) under node_modules become JS with stripSDKTypes. Signed with
// signAuxBundleWithKey.
func stageAuxBundle003(t *testing.T, auxDir, dst, version string, priv ed25519.PrivateKey) (string, []byte) {
	t.Helper()
	if err := os.MkdirAll(dst, 0o755); err != nil {
		t.Fatal(err)
	}
	auxReal, err := filepath.EvalSymlinks(auxDir)
	if err != nil {
		t.Fatal(err)
	}
	c := &depCopier{t: t, root: dst, packagesDir: filepath.Join(auxReal, "packages"), placed: map[string]string{}}
	for _, pkg := range []string{"aux-node", "agent-runtime", "cli"} {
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
	// Nothing Node would refuse to load may remain under node_modules.
	var ts []string
	_ = filepath.WalkDir(filepath.Join(dst, "node_modules"), func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && isTSFile(d.Name()) {
			ts = append(ts, p)
		}
		return nil
	})
	if len(ts) > 0 {
		t.Fatalf("TypeScript left under node_modules of the bundle (Node will not strip it): %v", ts)
	}
	t.Logf("aux bundle: %d packages placed under node_modules, workspace packages stripped to JS: %v", len(c.placed), c.workspace)
	return signAuxBundleWithKey(t, dst, version, priv)
}

func isTSFile(name string) bool {
	return strings.HasSuffix(name, ".ts") || strings.HasSuffix(name, ".mts") || strings.HasSuffix(name, ".cts")
}

type depCopier struct {
	t           *testing.T
	root        string            // bundle root
	packagesDir string            // real path of aux/packages
	placed      map[string]string // bundle dir -> real source dir
	workspace   []string          // bundle dirs of @trellis workspace packages (to strip)
}

// resolveFrom is Node's lookup of a bare package name from directory dir on the real file system.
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
				c.t.Fatalf("dependency %s of %s is not installed (run pnpm install --frozen-lockfile --offline in aux/)", d.name, srcReal)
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
					return // Node already finds this exact package from fromDst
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
		c.t.Fatalf("bundle: %s needs %s from %s but %s already holds %s", fromDst, name, real, loc, r)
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

// copyPackageFiles copies a third-party package without nested node_modules, TypeScript (sources and
// declarations, never loaded at run time) or source maps. Directories are created only for files.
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

// ---------------------------------------------------------------------------------------------------------
// Fake model upstreams for the spec-003 acceptance suite (specs/003-m1-agent-thinks/spec.md scenarios 2, 3, 5,
// 6, 7; plan.md "Test environments"). One Go HTTP server per wire format (anthropic-messages and
// openai-completions) plays scripted SSE replies chosen by a marker E2E[<name>] in the last user message. The
// servers listen on the host's first non-loopback IPv4 address (the default policy forbids loopback egress,
// golden cases 41-43) and are reached by the core only, through a test host name in the hosts file.

// upstreamCall is one tool call a scripted reply asks the agent to run.
type upstreamCall struct {
	ID   string
	Name string
	Args map[string]any
}

// upstreamReply is what the fake upstream sends for one request.
type upstreamReply struct {
	Status  int               // 0 = 200 with an SSE stream
	Body    string            // error body when Status != 0
	Headers map[string]string // extra response headers on errors
	Text    []string          // streamed text deltas
	Calls   []upstreamCall    // tool calls after the text
}

// upstreamRequest is what the fake upstream saw (kept in test memory only, never logged with its key).
type upstreamRequest struct {
	Format string
	At     time.Time
	Host   string
	Path   string
	// Key is the credential header the upstream received: x-api-key (anthropic) or Authorization (openai).
	Key    string
	Model  string
	Marker string
	// Step counts assistant messages after the last plain user message (0 = first model call of the turn).
	Step int
	// ToolResultIDs are the tool results after the last assistant message, in request order.
	ToolResultIDs []string
	// AllText is every text in the request messages (user, assistant and tool results), for history checks.
	AllText string
	Status  int
}

type scriptFunc func(format string, req *upstreamRequest, nth int) upstreamReply

type fakeUpstream struct {
	format string
	ln     net.Listener
	srv    *http.Server
	script scriptFunc

	mu     sync.Mutex
	reqs   []upstreamRequest
	counts map[string]int
}

var markerRE = regexp.MustCompile(`E2E\[([a-z0-9_-]+)\]`)

// startFakeUpstream listens on ip:0 (tcp4) and serves format until the test ends.
func startFakeUpstream(t *testing.T, format, ip string, script scriptFunc) *fakeUpstream {
	t.Helper()
	ln, err := net.Listen("tcp4", net.JoinHostPort(ip, "0"))
	if err != nil {
		t.Fatalf("fake %s upstream: listen on %s:0 failed: %v", format, ip, err)
	}
	u := &fakeUpstream{format: format, ln: ln, script: script, counts: map[string]int{}}
	u.srv = &http.Server{Handler: u, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = u.srv.Serve(ln) }()
	t.Cleanup(func() { _ = u.srv.Close() })
	return u
}

func (u *fakeUpstream) port() int { return u.ln.Addr().(*net.TCPAddr).Port }

func (u *fakeUpstream) addr() string { return u.ln.Addr().String() }

// requests returns a copy of every request seen so far.
func (u *fakeUpstream) requests() []upstreamRequest {
	u.mu.Lock()
	defer u.mu.Unlock()
	return append([]upstreamRequest(nil), u.reqs...)
}

// byMarker returns the requests for one marker.
func (u *fakeUpstream) byMarker(marker string) []upstreamRequest {
	var out []upstreamRequest
	for _, r := range u.requests() {
		if r.Marker == marker {
			out = append(out, r)
		}
	}
	return out
}

func (u *fakeUpstream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(io.LimitReader(r.Body, 16<<20))
	req := parseUpstreamRequest(u.format, r, body)
	u.mu.Lock()
	u.counts[req.Marker]++
	nth := u.counts[req.Marker]
	u.mu.Unlock()
	reply := u.script(u.format, &req, nth)
	req.Status = reply.Status
	if req.Status == 0 {
		req.Status = http.StatusOK
	}
	u.mu.Lock()
	u.reqs = append(u.reqs, req)
	u.mu.Unlock()

	if reply.Status != 0 {
		for k, v := range reply.Headers {
			w.Header().Set(k, v)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(reply.Status)
		_, _ = io.WriteString(w, reply.Body)
		return
	}
	if u.format == "anthropic" {
		writeAnthropicSSE(w, req.Model, reply)
	} else {
		writeOpenAISSE(w, req.Model, reply)
	}
}

type convMsg struct {
	role       string
	texts      []string
	toolResult []string // tool_use_id / tool_call_id of tool results in this message
}

// parseUpstreamRequest extracts the model, marker, step and tool-result order from an anthropic-messages or
// openai-completions request body.
func parseUpstreamRequest(format string, r *http.Request, body []byte) upstreamRequest {
	req := upstreamRequest{Format: format, At: time.Now(), Host: r.Host, Path: r.URL.Path}
	if format == "anthropic" {
		req.Key = r.Header.Get("X-Api-Key")
	} else {
		req.Key = r.Header.Get("Authorization")
	}
	var raw struct {
		Model    string            `json:"model"`
		Messages []json.RawMessage `json:"messages"`
	}
	_ = json.Unmarshal(body, &raw)
	req.Model = raw.Model

	var msgs []convMsg
	for _, m := range raw.Messages {
		var mm struct {
			Role       string          `json:"role"`
			Content    json.RawMessage `json:"content"`
			ToolCallID string          `json:"tool_call_id"`
		}
		if json.Unmarshal(m, &mm) != nil {
			continue
		}
		cm := convMsg{role: mm.Role}
		var s string
		if json.Unmarshal(mm.Content, &s) == nil {
			cm.texts = append(cm.texts, s)
		} else {
			var blocks []map[string]any
			_ = json.Unmarshal(mm.Content, &blocks)
			for _, b := range blocks {
				switch b["type"] {
				case "text":
					if tx, ok := b["text"].(string); ok {
						cm.texts = append(cm.texts, tx)
					}
				case "tool_result":
					if id, ok := b["tool_use_id"].(string); ok {
						cm.toolResult = append(cm.toolResult, id)
					}
					cm.texts = append(cm.texts, blockText(b["content"]))
				}
			}
		}
		if format == "openai" && mm.Role == "tool" {
			cm.toolResult = append(cm.toolResult, mm.ToolCallID)
		}
		msgs = append(msgs, cm)
	}

	var all []string
	lastUser, lastAssistant := -1, -1
	for i, m := range msgs {
		all = append(all, m.texts...)
		switch {
		case m.role == "assistant":
			lastAssistant = i
		case m.role == "user" && len(m.toolResult) == 0 && len(m.texts) > 0:
			lastUser = i
		}
	}
	req.AllText = strings.Join(all, "\n")
	if lastUser >= 0 {
		if mt := markerRE.FindStringSubmatch(strings.Join(msgs[lastUser].texts, "\n")); mt != nil {
			req.Marker = mt[1]
		}
		for _, m := range msgs[lastUser+1:] {
			if m.role == "assistant" {
				req.Step++
			}
		}
	}
	if lastAssistant >= 0 {
		for _, m := range msgs[lastAssistant+1:] {
			req.ToolResultIDs = append(req.ToolResultIDs, m.toolResult...)
		}
	}
	return req
}

func blockText(v any) string {
	switch c := v.(type) {
	case string:
		return c
	case []any:
		var parts []string
		for _, b := range c {
			if m, ok := b.(map[string]any); ok {
				if tx, ok := m["text"].(string); ok {
					parts = append(parts, tx)
				}
			}
		}
		return strings.Join(parts, "\n")
	}
	return ""
}

func sseEvent(w http.ResponseWriter, event string, data any) {
	payload := "[DONE]"
	if s, ok := data.(string); !ok || s != "[DONE]" {
		b, _ := json.Marshal(data)
		payload = string(b)
	}
	if event != "" {
		fmt.Fprintf(w, "event: %s\n", event)
	}
	fmt.Fprintf(w, "data: %s\n\n", payload)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
}

// Usage every successful reply reports: 120 input, 9 output, 7 cache read, 3 cache write.
const (
	upUsageIn         = 120
	upUsageOut        = 9
	upUsageCacheRead  = 7
	upUsageCacheWrite = 3
)

func writeAnthropicSSE(w http.ResponseWriter, model string, rep upstreamReply) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	usage := map[string]any{"input_tokens": upUsageIn, "output_tokens": upUsageOut,
		"cache_read_input_tokens": upUsageCacheRead, "cache_creation_input_tokens": upUsageCacheWrite}
	sseEvent(w, "message_start", map[string]any{"type": "message_start", "message": map[string]any{
		"id": fmt.Sprintf("msg_e2e_%d", time.Now().UnixNano()), "type": "message", "role": "assistant", "model": model,
		"content": []any{}, "stop_reason": nil, "stop_sequence": nil,
		"usage": map[string]any{"input_tokens": upUsageIn, "output_tokens": 1,
			"cache_read_input_tokens": upUsageCacheRead, "cache_creation_input_tokens": upUsageCacheWrite},
	}})
	idx := 0
	if len(rep.Text) > 0 {
		sseEvent(w, "content_block_start", map[string]any{"type": "content_block_start", "index": idx,
			"content_block": map[string]any{"type": "text", "text": ""}})
		for _, tx := range rep.Text {
			sseEvent(w, "content_block_delta", map[string]any{"type": "content_block_delta", "index": idx,
				"delta": map[string]any{"type": "text_delta", "text": tx}})
			time.Sleep(10 * time.Millisecond)
		}
		sseEvent(w, "content_block_stop", map[string]any{"type": "content_block_stop", "index": idx})
		idx++
	}
	for _, c := range rep.Calls {
		sseEvent(w, "content_block_start", map[string]any{"type": "content_block_start", "index": idx,
			"content_block": map[string]any{"type": "tool_use", "id": c.ID, "name": c.Name, "input": map[string]any{}}})
		js, _ := json.Marshal(c.Args)
		mid := (len(js) + 1) / 2
		sseEvent(w, "content_block_delta", map[string]any{"type": "content_block_delta", "index": idx,
			"delta": map[string]any{"type": "input_json_delta", "partial_json": string(js[:mid])}})
		sseEvent(w, "content_block_delta", map[string]any{"type": "content_block_delta", "index": idx,
			"delta": map[string]any{"type": "input_json_delta", "partial_json": string(js[mid:])}})
		sseEvent(w, "content_block_stop", map[string]any{"type": "content_block_stop", "index": idx})
		idx++
	}
	stop := "end_turn"
	if len(rep.Calls) > 0 {
		stop = "tool_use"
	}
	sseEvent(w, "message_delta", map[string]any{"type": "message_delta",
		"delta": map[string]any{"stop_reason": stop, "stop_sequence": nil}, "usage": usage})
	sseEvent(w, "message_stop", map[string]any{"type": "message_stop"})
}

func writeOpenAISSE(w http.ResponseWriter, model string, rep upstreamReply) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	id := fmt.Sprintf("chatcmpl-e2e-%d", time.Now().UnixNano())
	chunk := func(delta map[string]any, finish any) {
		sseEvent(w, "", map[string]any{"id": id, "object": "chat.completion.chunk", "created": 1763700000, "model": model,
			"choices": []any{map[string]any{"index": 0, "delta": delta, "logprobs": nil, "finish_reason": finish}}})
	}
	chunk(map[string]any{"role": "assistant", "content": ""}, nil)
	for _, tx := range rep.Text {
		chunk(map[string]any{"content": tx}, nil)
		time.Sleep(10 * time.Millisecond)
	}
	for i, c := range rep.Calls {
		js, _ := json.Marshal(c.Args)
		chunk(map[string]any{"tool_calls": []any{map[string]any{"index": i, "id": c.ID, "type": "function",
			"function": map[string]any{"name": c.Name, "arguments": ""}}}}, nil)
		chunk(map[string]any{"tool_calls": []any{map[string]any{"index": i,
			"function": map[string]any{"arguments": string(js)}}}}, nil)
	}
	if len(rep.Calls) > 0 {
		chunk(map[string]any{}, "tool_calls")
	} else {
		chunk(map[string]any{}, "stop")
	}
	sseEvent(w, "", map[string]any{"id": id, "object": "chat.completion.chunk", "created": 1763700000, "model": model,
		"choices": []any{}, "usage": map[string]any{"prompt_tokens": upUsageIn, "completion_tokens": upUsageOut,
			"total_tokens":          upUsageIn + upUsageOut,
			"prompt_tokens_details": map[string]any{"cached_tokens": upUsageCacheRead, "cache_write_tokens": upUsageCacheWrite}}})
	sseEvent(w, "", "[DONE]")
}

// firstNonLoopbackIPv4 returns the first up, non-loopback, non-link-local IPv4 address of the host.
func firstNonLoopbackIPv4(t *testing.T) string {
	t.Helper()
	ifs, err := net.Interfaces()
	if err != nil {
		t.Fatalf("net.Interfaces: %v", err)
	}
	var seen []string
	for _, ifc := range ifs {
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			seen = append(seen, ifc.Name+"="+a.String())
		}
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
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
	t.Fatalf("no up non-loopback IPv4 address on this host for the fake upstreams (interfaces seen: %v)", seen)
	return ""
}
