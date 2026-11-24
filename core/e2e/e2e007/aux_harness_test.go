//go:build e2e && privileged

// Privileged aux + agent harness for Scenarios S11, S12, and S13 of e2e007.
// Stages a signed aux bundle (packages: aux-node, agent-runtime, cli, scheduler, checkpoints), creates
// a real OS agent user with firewall fence, launches trellis-boot + trellisd serve + trellis-aux, and
// provides real CLI / bus.attach helpers without external network access.
package e2e007_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fence"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/proc"
	"trellis.dev/core/internal/release"
)

const (
	e7ModelPrimary  = "e7-claude"
	e7ModelFallback = "e7-gpt"
	e7CLITimeout    = 150 * time.Second
)

type e7AuxHarness struct {
	env e7Env

	root        string
	stateDir    string
	bootBin     string
	bootState   string
	ledgerPath  string
	policyDir   string
	egressPath  string
	coreCfgPath string
	releaseRoot string
	homesDir    string
	wsDir       string
	archiveDir  string
	cfgDir      string
	auxStateDir string
	sandboxToml string

	nodeExe string
	slot    string
	cliMain string
	auxMain string

	coreEP string
	auxEP  string
	hostIP string

	agent  string
	ag     accounts.Agent
	secret string

	anth *fakeUpstream
	oai  *fakeUpstream

	boot *managedProc
	aux  *managedProc

	mu     sync.Mutex
	script scriptFunc
}

func startE7AuxHarness(t *testing.T, extraCedar string) *e7AuxHarness {
	t.Helper()
	env := resolveE7Env(t)
	nodeExe, err := exec.LookPath("node")
	if err != nil {
		t.Fatalf("node not found in PATH: %v", err)
	}
	root := makeTempRoot(t, "trellis-e7-aux-")
	agent := fmt.Sprintf("e7%03d%s", os.Getpid()%1000, randHex(2)) // "trellis-a-" + name must fit the 20-char Windows user limit

	h := &e7AuxHarness{
		env:         env,
		root:        root,
		stateDir:    filepath.Join(root, "core-state"),
		bootBin:     filepath.Join(root, "boot-bin"),
		bootState:   filepath.Join(root, "boot-state"),
		ledgerPath:  filepath.Join(root, "core-state", "ledger.db"),
		policyDir:   filepath.Join(root, "policy"),
		egressPath:  filepath.Join(root, "egress.toml"),
		coreCfgPath: filepath.Join(root, "core.toml"),
		releaseRoot: filepath.Join(root, "releases"),
		homesDir:    filepath.Join(root, "homes"),
		wsDir:       filepath.Join(root, "workspaces"),
		archiveDir:  filepath.Join(root, "archive"),
		cfgDir:      filepath.Join(root, "aux-cfg"),
		auxStateDir: filepath.Join(root, "aux-state"),
		sandboxToml: filepath.Join(root, "sandbox.toml"),
		nodeExe:     nodeExe,
		agent:       agent,
		secret:      "sk-ant-e7-" + randHex(8),
	}
	for _, d := range []string{
		h.stateDir, h.bootBin, h.bootState, h.policyDir, h.releaseRoot,
		h.homesDir, h.wsDir, h.archiveDir, filepath.Join(h.cfgDir, "agents"), h.auxStateDir,
	} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	// Create real OS agent user with unique UID/SID and remove cleanly after test.
	commonAcct := []string{"--state-dir", h.stateDir, "--homes-dir", h.homesDir, "--workspaces-dir", h.wsDir, "--archive-dir", h.archiveDir}
	createArgs := append(append([]string{"ctl", "agent", "create"}, commonAcct...), h.agent)
	if out, err := exec.Command(env.trellisdExe, createArgs...).CombinedOutput(); err != nil {
		t.Fatalf("ctl agent create %s: %v\n%s", h.agent, err, out)
	}
	t.Cleanup(func() {
		rmArgs := append(append([]string{"ctl", "agent", "remove", "--no-archive"}, commonAcct...), h.agent)
		_ = exec.Command(env.trellisdExe, rmArgs...).Run()
	})
	mgr, err := accounts.NewManager(accounts.Config{
		HomesDir: h.homesDir, WorkspacesDir: h.wsDir, ArchiveDir: h.archiveDir, StateDir: h.stateDir,
	})
	if err != nil {
		t.Fatalf("accounts.NewManager: %v", err)
	}
	list, err := mgr.List(context.Background())
	if err != nil {
		t.Fatalf("accounts List: %v", err)
	}
	for _, a := range list {
		if a.Name == h.agent {
			h.ag = a
		}
	}
	if h.ag.Name == "" {
		t.Fatalf("agent %s missing after ctl agent create", h.agent)
	}

	// Stage signed aux bundle in slot A.
	priv := mustGenKey(t)
	pub := priv.Public().(ed25519.PublicKey)
	bundleDir, sig := stageAuxBundle007(t, env.auxDir, filepath.Join(root, "stage"), "7.0.0", priv, nodeExe)
	w, err := ledger.Open(h.ledgerPath, "n-e2e-007-aux")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	rmgr, err := release.NewManager(release.Config{
		Root: h.releaseRoot, Ledger: w, Principal: "admin",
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
	if h.slot, err = rmgr.SlotDir(release.SlotA); err != nil {
		_ = w.Close()
		t.Fatal(err)
	}
	_ = w.Close()
	_ = os.RemoveAll(bundleDir)
	prepareAuxBundlePermissions(t, h.releaseRoot)

	h.cliMain = filepath.Join(h.slot, "packages", "cli", "src", "main.ts")
	h.auxMain = filepath.Join(h.slot, "packages", "aux-node", "src", "main.ts")

	// Start fake upstreams on non-loopback host IPv4 so core egress DefaultClient can dial directly.
	h.hostIP = firstNonLoopbackIPv4(t)
	h.script = func(_ string, r *upstreamRequest, _ int) upstreamReply {
		return upstreamReply{Text: []string{"ok (" + r.Marker + ")"}}
	}
	dispatch := func(format string, r *upstreamRequest, nth int) upstreamReply {
		h.mu.Lock()
		fn := h.script
		h.mu.Unlock()
		return fn(format, r, nth)
	}
	h.anth = startFakeUpstream(t, "anthropic", h.hostIP, dispatch)
	h.oai = startFakeUpstream(t, "openai", h.hostIP, dispatch)

	h.writeConfigs(t, extraCedar)

	tgt := agentUserRange(t, h.ag, 0)
	if err := fence.Apply([]fence.UserRange{tgt}); err != nil {
		t.Fatalf("fence.Apply: %v", err)
	}
	t.Cleanup(func() { _ = fence.Remove() })
	var madeRunDirs []string
	prepareCoreRunDir(t, &madeRunDirs)

	e7CopyFile(t, env.trellisdExe, filepath.Join(h.bootBin, "trellisd"+exeSuffix()), 0o755)
	h.coreEP = endpointFor(t, root, "e7-core")
	h.auxEP = endpointFor(t, root, "e7-aux")
	mustWriteFile(t, h.sandboxToml, []byte("schema_version = 1\n\n[linux]\nmode = \"auto\"\n"))

	h.startCore(t)
	t.Cleanup(func() { h.killRunningAgents(t) })

	for _, name := range []string{"anthropic", "openai"} {
		cmd := exec.Command(env.trellisdExe, "ctl", "secret", "put", name, "--scope", "node", "--state-dir", h.stateDir)
		cmd.Stdin = strings.NewReader(h.secret + "\n")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("ctl secret put %s: %v\n%s", name, err, out)
		}
	}

	h.startAux(t)
	return h
}

func (h *e7AuxHarness) setScript(fn scriptFunc) {
	h.mu.Lock()
	h.script = fn
	h.mu.Unlock()
}

func (h *e7AuxHarness) writeConfigs(t *testing.T, extraCedar string) {
	t.Helper()
	schema, err := os.ReadFile(filepath.Join(h.env.policyDir, "schema.cedarschema"))
	if err != nil {
		t.Fatal(err)
	}
	pol, err := os.ReadFile(filepath.Join(h.env.policyDir, "default.cedar"))
	if err != nil {
		t.Fatal(err)
	}
	allowUpstream := fmt.Sprintf(`
@id("e2e-007-permit-test-upstream")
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
`, h.agent, h.hostIP)
	mustWriteFile(t, filepath.Join(h.policyDir, "schema.cedarschema"), schema)
	mustWriteFile(t, filepath.Join(h.policyDir, "default.cedar"), []byte(string(pol)+allowUpstream+extraCedar))

	egress := fmt.Sprintf(`[profile.anthropic]
base_url = "http://%[1]s:%[2]d"
secret = "anthropic"
header = "x-api-key"
model = true
provider = "anthropic"
timeout_s = 60
agents = ["%[4]s"]

[profile.openai]
base_url = "http://%[1]s:%[3]d"
secret = "openai"
header = "Authorization"
scheme = "Bearer"
model = true
provider = "openai"
timeout_s = 60
agents = ["%[4]s"]
`, h.hostIP, h.anth.port(), h.oai.port(), h.agent)
	mustWriteFile(t, h.egressPath, []byte(egress))
	mustWriteFile(t, h.coreCfgPath, []byte("[budget]\ntimezone = \"UTC\"\nagent_daily_usd = 10.0\nnode_monthly_usd = 100.0\n"))

	models := fmt.Sprintf(`[model.%q]
provider = "anthropic"
api = "anthropic-messages"
egress_profile = "anthropic"
context_window = 200000
max_output = 4096
cost_input = 3.0
cost_output = 15.0
capabilities = ["text", "tools"]

[model.%q]
provider = "openai"
api = "openai-completions"
egress_profile = "openai"
context_window = 200000
max_output = 4096
cost_input = 3.0
cost_output = 15.0
capabilities = ["text", "tools"]
`, e7ModelPrimary, e7ModelFallback)
	mustWriteFile(t, filepath.Join(h.cfgDir, "models.toml"), []byte(models))

	profile := fmt.Sprintf(`persona = "You are the trellis spec-007 end-to-end test agent."
role = "tester"
model = %q
fallback = [%q]
toolsets = ["files", "terminal", "web", "memory", "history", "escalation"]

[caps]
turns = 12
tool_calls = 40
input_tokens = 5000000
wall_s = 120
`, e7ModelPrimary, e7ModelFallback)
	mustWriteFile(t, filepath.Join(h.cfgDir, "agents", h.agent+".toml"), []byte(profile))
	mustWriteFile(t, filepath.Join(h.cfgDir, "context.toml"), []byte("schema_version = 1\n[handover]\ndaily = \"03:00\"\n"))
}

func (h *e7AuxHarness) startCore(t *testing.T) {
	t.Helper()
	p := startManagedProc(t, h.env.bootExe, []string{
		"run", "--bin-dir", h.bootBin, "--state-dir", h.bootState, "--",
		"--ledger", h.ledgerPath, endpointFlag(), h.coreEP, "--policy", h.policyDir,
		"--state-dir", h.stateDir, "--node-id", "n-e2e-007-aux",
		"--egress", h.egressPath, "--core-config", h.coreCfgPath,
		"--node", h.nodeExe, "--release-root", h.releaseRoot,
		"--homes-dir", h.homesDir, "--workspaces-dir", h.wsDir,
		"--sandbox-config", h.sandboxToml,
	})
	h.boot = p
	t.Cleanup(func() {
		if t.Failed() {
			t.Logf("e7Aux core stdout:\n%s\nstderr:\n%s", p.stdoutString(), p.stderrString())
		}
	})
	waitUntil(t, 45*time.Second, "e7Aux core ready", func() bool {
		if _, err := os.Stat(filepath.Join(h.bootState, "boot.status")); err != nil {
			return false
		}
		_, err := h.coreCall("core.hello", map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}})
		return err == nil
	})
}

func (h *e7AuxHarness) startAux(t *testing.T) {
	t.Helper()
	cmd := exec.Command(h.nodeExe, h.auxMain,
		"--socket", h.coreEP,
		"--aux-socket", h.auxEP,
		"--aux-config", h.cfgDir,
		"--aux-state", h.auxStateDir,
		"--interval-ms", "1000",
	)
	p := startManagedCommand(t, cmd)
	h.aux = p
	t.Cleanup(func() {
		if t.Failed() {
			t.Logf("e7Aux aux stdout:\n%s\nstderr:\n%s", p.stdoutString(), p.stderrString())
		}
	})
	waitUntil(t, 30*time.Second, "trellis-aux READY", func() bool {
		if !strings.Contains(p.stdoutString(), "READY") {
			return false
		}
		r := h.cli(t, "agent", "list", "--json")
		return r.code == 0
	})
}

func (h *e7AuxHarness) stopAux() {
	if h.aux != nil {
		h.aux.stop()
		h.aux = nil
	}
}

func (h *e7AuxHarness) killRunningAgents(t *testing.T) {
	t.Helper()
	raw, err := h.coreCall("proc.list", map[string]any{"filter": map[string]any{"kind": "agent", "state": "running"}})
	if err != nil {
		return
	}
	var res proc.ListResult
	if json.Unmarshal(raw, &res) == nil {
		for _, l := range res.Launches {
			_, _ = h.coreCall("proc.signal", map[string]any{"launch_id": l.LaunchID, "signal": "kill"})
		}
	}
}

func (h *e7AuxHarness) coreCall(method string, params any) (json.RawMessage, error) {
	return callJSONRPC(h.coreEP, true, method, params)
}

type e7CLIResult struct {
	args           []string
	code           int
	stdout, stderr string
}

func (h *e7AuxHarness) cli(t *testing.T, args ...string) e7CLIResult {
	t.Helper()
	return runAuxCLI(t, h.nodeExe, h.cliMain, h.coreEP, h.auxEP, args...)
}

func runAuxCLI(t *testing.T, nodeExe, cliMain, coreAdminEP, auxEP string, args ...string) e7CLIResult {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), e7CLITimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, nodeExe, append([]string{cliMain}, args...)...)
	env := append(os.Environ(), "NO_COLOR=1")
	if coreAdminEP != "" {
		env = append(env, "TRELLIS_ADMIN_SOCKET="+coreAdminEP)
	}
	if auxEP != "" {
		env = append(env, "TRELLIS_AUX_SOCKET="+auxEP)
	}
	cmd.Env = env
	cmd.Stdin = strings.NewReader("")
	var so, se bytes.Buffer
	cmd.Stdout, cmd.Stderr = &so, &se
	err := cmd.Run()
	r := e7CLIResult{args: args, stdout: so.String(), stderr: se.String()}
	var ee *exec.ExitError
	switch {
	case err == nil:
	case errors.As(err, &ee):
		r.code = ee.ExitCode()
	default:
		r.code = -1
		r.stderr += "\n[test] run error: " + err.Error()
	}
	return r
}

type e7Event struct {
	Type   string         `json:"type"`
	Data   map[string]any `json:"data"`
	TurnID string         `json:"turn_id"`
}

func parseCLIJsonEvents(r e7CLIResult) []e7Event {
	var out []e7Event
	for _, line := range strings.Split(r.stdout, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "{") {
			continue
		}
		var ev e7Event
		if json.Unmarshal([]byte(line), &ev) == nil && ev.Type != "" {
			out = append(out, ev)
		}
	}
	return out
}

// runBusTriggerTurn launches the staged unmodified trellis-agent via proc.launch, completes bus.attach +
// bus.hello over coreEP, and drives one real turn.run with trigger="fleet" (or any trigger).
func (h *e7AuxHarness) runBusTriggerTurn(t *testing.T, markerText, trigger string) (map[string]any, error) {
	t.Helper()
	h.stopAux()
	h.killRunningAgents(t)
	return runBusTurnOn(t, h.coreEP, h.slot, h.nodeExe, h.agent, markerText, trigger)
}

func runBusTurnOn(t *testing.T, coreEP, slotDir, nodeExe, agent, markerText, trigger string) (map[string]any, error) {
	t.Helper()
	mainScript := filepath.Join(slotDir, "packages", "agent-runtime", "src", "main.ts")
	raw, err := callJSONRPC(coreEP, true, "proc.launch", map[string]any{
		"kind":        "agent",
		"owner_agent": agent,
		"argv":        []string{nodeExe, mainScript},
	})
	if err != nil {
		return nil, fmt.Errorf("proc.launch: %w", err)
	}
	var launched proc.LaunchResult
	if err := json.Unmarshal(raw, &launched); err != nil {
		return nil, err
	}
	t.Cleanup(func() {
		_, _ = callJSONRPC(coreEP, true, "proc.signal", map[string]any{"launch_id": launched.LaunchID, "signal": "kill"})
	})

	conn, err := dialEndpoint(coreEP)
	if err != nil {
		return nil, fmt.Errorf("dial %s: %w", coreEP, err)
	}
	defer conn.Close()

	br := bufio.NewReader(conn)
	send := func(v any) error {
		b, _ := json.Marshal(v)
		_, werr := conn.Write(append(b, '\n'))
		return werr
	}
	readLine := func() (map[string]any, error) {
		line, rerr := br.ReadBytes('\n')
		if rerr != nil {
			return nil, rerr
		}
		var m map[string]any
		if uerr := json.Unmarshal(line, &m); uerr != nil {
			return nil, uerr
		}
		return m, nil
	}

	if err := send(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "core.hello", "params": map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}}}); err != nil {
		return nil, err
	}
	if _, err := readLine(); err != nil {
		return nil, fmt.Errorf("core.hello resp: %w", err)
	}
	if err := send(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "bus.attach", "params": map[string]any{"agent": agent, "launch_id": launched.LaunchID}}); err != nil {
		return nil, err
	}
	resp, err := readLine()
	if err != nil {
		return nil, fmt.Errorf("bus.attach resp: %w", err)
	}
	if resp["error"] != nil {
		return nil, fmt.Errorf("bus.attach error: %v", resp["error"])
	}

	catalog := []map[string]any{{
		"id": e7ModelPrimary, "provider": "anthropic", "api": "anthropic-messages",
		"egress_profile": "anthropic", "context_window": 200000, "max_output": 4096,
		"cost": map[string]any{"input": 3.0, "output": 15.0}, "capabilities": []string{"tools"},
	}}
	profile := map[string]any{
		"persona":  "You are the trellis spec-007 test agent.",
		"role":     "tester",
		"model":    e7ModelPrimary,
		"toolsets": []string{"files", "terminal", "escalation"},
		"caps":     map[string]any{"turns": 8, "tool_calls": 20, "input_tokens": 500000, "wall_s": 60},
	}

	turnSent := false
	turnReqID := 100
	deadline := time.Now().Add(45 * time.Second)
	for time.Now().Before(deadline) {
		msg, err := readLine()
		if err != nil {
			return nil, fmt.Errorf("bus read: %w", err)
		}
		method, _ := msg["method"].(string)
		switch method {
		case "bus.hello":
			_ = send(map[string]any{"jsonrpc": "2.0", "id": msg["id"], "result": map[string]any{"profile": profile, "catalog": catalog}})
			if !turnSent {
				turnSent = true
				_ = send(map[string]any{
					"jsonrpc": "2.0",
					"id":      turnReqID,
					"method":  "turn.run",
					"params": map[string]any{
						"session_id": "s-e7-fleet-" + randHex(4),
						"turn_id":    "t-e7-fleet-" + randHex(4),
						"text":       markerText,
						"trigger":    trigger,
					},
				})
			}
		case "turn.events", "session.events", "checkpoints.snap":
			if msg["id"] != nil {
				_ = send(map[string]any{"jsonrpc": "2.0", "id": msg["id"], "result": map[string]any{"ok": true}})
			}
		default:
			if msg["id"] != nil && method == "" {
				if idNum, ok := msg["id"].(float64); ok && int(idNum) == turnReqID {
					if msg["error"] != nil {
						return nil, fmt.Errorf("turn.run error: %v", msg["error"])
					}
					res, _ := msg["result"].(map[string]any)
					return res, nil
				}
			} else if msg["id"] != nil {
				_ = send(map[string]any{"jsonrpc": "2.0", "id": msg["id"], "result": map[string]any{}})
			}
		}
	}
	return nil, errors.New("timed out waiting for turn.run over bus")
}

// stageAuxBundle007 stages aux-node, agent-runtime, cli, scheduler, checkpoints with TypeScript stripped
// in workspace dependencies and signs the bundle for release.NewManager.
func stageAuxBundle007(t *testing.T, auxDir, dst, version string, priv ed25519.PrivateKey, nodeExe string) (string, []byte) {
	t.Helper()
	if err := os.MkdirAll(dst, 0o755); err != nil {
		t.Fatal(err)
	}
	auxReal, err := filepath.EvalSymlinks(auxDir)
	if err != nil {
		t.Fatal(err)
	}
	c := &e7DepCopier{t: t, root: dst, packagesDir: filepath.Join(auxReal, "packages"), placed: map[string]string{}, nodeExe: nodeExe}
	for _, pkg := range []string{"aux-node", "agent-runtime", "cli", "scheduler", "checkpoints", "aux-sdk", "fleet", "mission"} {
		src := filepath.Join(auxReal, "packages", pkg)
		dstPkg := filepath.Join(dst, "packages", pkg)
		e7CopyTree(t, filepath.Join(src, "src"), filepath.Join(dstPkg, "src"))
		e7CopyFile(t, filepath.Join(src, "package.json"), filepath.Join(dstPkg, "package.json"), 0o644)
		c.placeDeps(src, dstPkg)
	}
	sort.Strings(c.workspace)
	for _, d := range c.workspace {
		stripSDKTypes(t, d, nodeExe)
	}

	var files []release.ManifestFile
	err = filepath.WalkDir(dst, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() || filepath.Base(p) == release.ManifestFileName {
			return nil
		}
		rel, _ := filepath.Rel(dst, p)
		b, rerr := os.ReadFile(p)
		if rerr != nil {
			return rerr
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
	mBytes, _ := json.MarshalIndent(release.Manifest{V: 1, Kind: release.BundleKindAux, Version: version, Files: files}, "", "  ")
	mustWriteFile(t, filepath.Join(dst, release.ManifestFileName), mBytes)
	sig, err := envelope.SignArtifact(envelope.ArtifactSig{
		V: envelope.CurrentVersion, Kind: release.BundleKindAux, Name: "trellis-aux",
		Version: version, Expires: time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339),
	}, mBytes, "k1", priv)
	if err != nil {
		t.Fatal(err)
	}
	sigBytes, _ := json.Marshal(sig)
	return dst, sigBytes
}

type e7DepCopier struct {
	t           *testing.T
	root        string
	packagesDir string
	nodeExe     string
	placed      map[string]string
	workspace   []string
}

func resolveNodeModuleFrom(dir, name string) (string, bool) {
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

func (c *e7DepCopier) placeDeps(srcReal, dstPkg string) {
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
		real, ok := resolveNodeModuleFrom(srcReal, d.name)
		if !ok {
			if d.required {
				c.t.Fatalf("dependency %s of %s not installed (run pnpm install)", d.name, srcReal)
			}
			continue
		}
		c.place(d.name, real, dstPkg)
	}
}

func (c *e7DepCopier) place(name, real, fromDst string) {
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
	c.placed[loc] = real
	if rel, err := filepath.Rel(c.packagesDir, real); err == nil && !strings.HasPrefix(rel, "..") {
		e7CopyTree(c.t, filepath.Join(real, "src"), filepath.Join(loc, "src"))
		e7CopyFile(c.t, filepath.Join(real, "package.json"), filepath.Join(loc, "package.json"), 0o644)
		c.workspace = append(c.workspace, loc)
	} else {
		_ = filepath.WalkDir(real, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				if p != real && (d.Name() == "node_modules" || d.Name() == ".bin") {
					return filepath.SkipDir
				}
				return nil
			}
			if strings.HasSuffix(d.Name(), ".ts") || strings.HasSuffix(d.Name(), ".mts") || strings.HasSuffix(d.Name(), ".map") {
				return nil
			}
			if fi, serr := os.Stat(p); serr != nil || !fi.Mode().IsRegular() {
				return nil
			}
			rel, _ := filepath.Rel(real, p)
			e7CopyFile(c.t, p, filepath.Join(loc, rel), 0o644)
			return nil
		})
	}
	c.placeDeps(real, loc)
}

func e7CopyTree(t *testing.T, src, dst string) {
	t.Helper()
	err := filepath.WalkDir(src, func(p string, d fs.DirEntry, werr error) error {
		if werr != nil {
			return werr
		}
		rel, _ := filepath.Rel(src, p)
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		fi, serr := os.Stat(p)
		if serr != nil || !fi.Mode().IsRegular() {
			return nil
		}
		e7CopyFile(t, p, target, 0o644)
		return nil
	})
	if err != nil {
		t.Fatalf("copy tree %s -> %s: %v", src, dst, err)
	}
}

func e7CopyFile(t *testing.T, src, dst string, mode fs.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		t.Fatal(err)
	}
	in, err := os.Open(src)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
}

func stripSDKTypes(t *testing.T, sdkDir, nodeExe string) {
	t.Helper()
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
	if out, err := exec.Command(nodeExe, "-e", script, sdkDir).CombinedOutput(); err != nil {
		t.Fatalf("stripSDKTypes: %v\n%s", err, out)
	}
}
