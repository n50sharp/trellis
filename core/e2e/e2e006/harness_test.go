//go:build e2e && privileged

// Privileged end-to-end acceptance suite for spec 006 (M2, the fleet): scenarios 1 to 11.
// Implements specs/006-m2-the-fleet/spec.md ("Scenarios" 1-11, "Design decisions" 1-8),
// docs/spec/03-architecture.md (K12, K13, K14), and docs/spec/05-design.md (sections 2.2, 4).
//
// Topology comes from environment variables:
//   - TRELLIS_E2E_AUTHKEY_FILE           pending tailnet auth key file (minions)
//   - TRELLIS_E2E_OVERLORD_AUTHKEY_FILE  overlord-tagged tailnet auth key file (overlord)
//   - TRELLIS_E2E_ROLE                   "overlord" (default on Linux) or "minion" (Windows/LXD minion)
//   - TRELLIS_E2E_OVERLORD_HOST          target overlord hostname when TRELLIS_E2E_ROLE=minion
//   - TRELLIS_E2E_LXD                    "1" to run LXD minion and LXD overlord power-cut (Linux)
//   - TRELLIS_E2E_COORD_URL              optional coordinator HTTP endpoint for cross-host minion runs
//   - TRELLIS_E2E_COORD_TOKEN_FILE       optional bearer token file for TRELLIS_E2E_COORD_URL
//   - TRELLIS_E2E_PIN_FILE               optional pre-exported pin JSON when running external minion
//
// Every node uses its own state dir and hostname prefix "trellis-test-"; every test stops its
// processes and logs tsnet nodes out so ephemeral nodes vanish from the tailnet.
package e2e006_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"tailscale.com/tsnet"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
)

const (
	e6HostPrefix = "trellis-test-"
)

func TestMain(m *testing.M) {
	if os.Getenv("TRELLIS_E2E_COORDINATOR") == "1" {
		if err := runCoordinatorMain(); err != nil {
			fmt.Fprintf(os.Stderr, "e2e006 coordinator: %v\n", err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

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

type e6Env struct {
	repoRoot        string
	policyDir       string
	trellisdExe     string
	role            string // "overlord" or "minion"
	minionAuthFile  string
	overlordKeyFile string
	memberKeyFile   string
	overlordHost    string
	pinFile         string
	coord           *coordClient
}

func resolveE6Env(t *testing.T) e6Env {
	t.Helper()
	repoRoot := findRepoRoot(t)
	archDir := "amd64"
	if runtime.GOARCH == "arm64" {
		archDir = "arm64"
	}
	platDir := runtime.GOOS + "-" + archDir

	var trellisdExe string
	var candidates []string
	if v := strings.TrimSpace(os.Getenv("TRELLIS_E2E_BIN_DIR")); v != "" {
		candidates = append(candidates, v)
	}
	candidates = append(candidates, filepath.Join(repoRoot, "bin", platDir))
	for _, dir := range candidates {
		td := filepath.Join(dir, "trellisd"+exeSuffix())
		if _, err := os.Stat(td); err == nil {
			trellisdExe = td
			break
		}
	}
	if trellisdExe == "" {
		coreDir := filepath.Join(repoRoot, "core")
		if _, err := os.Stat(filepath.Join(coreDir, "go.mod")); err != nil {
			t.Fatalf("trellisd not found in %v and core/go.mod missing", candidates)
		}
		buildDir := makeTempRoot(t, "trellis-test-e6-bin-")
		trellisdExe = filepath.Join(buildDir, "trellisd"+exeSuffix())
		cmd := exec.Command("go", "build", "-o", trellisdExe, "./cmd/trellisd")
		cmd.Dir = coreDir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("go build ./cmd/trellisd: %v\n%s", err, string(out))
		}
	}

	role := strings.ToLower(strings.TrimSpace(os.Getenv("TRELLIS_E2E_ROLE")))
	if role == "" {
		if runtime.GOOS == "windows" {
			role = "minion"
		} else {
			role = "overlord"
		}
	}
	if role != "overlord" && role != "minion" {
		t.Fatalf("TRELLIS_E2E_ROLE=%q must be overlord or minion", role)
	}

	minionKey := strings.TrimSpace(os.Getenv("TRELLIS_E2E_AUTHKEY_FILE"))
	overlordKey := strings.TrimSpace(os.Getenv("TRELLIS_E2E_OVERLORD_AUTHKEY_FILE"))
	memberKey := strings.TrimSpace(os.Getenv("TRELLIS_E2E_MEMBER_AUTHKEY_FILE"))
	if minionKey == "" {
		t.Fatalf("TRELLIS_E2E_AUTHKEY_FILE must be set to a readable tailnet auth key file path")
	}
	requireNonEmptyFile(t, "TRELLIS_E2E_AUTHKEY_FILE", minionKey)
	if role == "overlord" {
		if overlordKey == "" {
			t.Fatalf("TRELLIS_E2E_OVERLORD_AUTHKEY_FILE must be set when TRELLIS_E2E_ROLE=overlord")
		}
		requireNonEmptyFile(t, "TRELLIS_E2E_OVERLORD_AUTHKEY_FILE", overlordKey)
	} else if overlordKey != "" {
		requireNonEmptyFile(t, "TRELLIS_E2E_OVERLORD_AUTHKEY_FILE", overlordKey)
	}
	if memberKey != "" {
		requireNonEmptyFile(t, "TRELLIS_E2E_MEMBER_AUTHKEY_FILE", memberKey)
	}

	var cc *coordClient
	if u := strings.TrimSpace(os.Getenv("TRELLIS_E2E_COORD_URL")); u != "" {
		var tok string
		if tf := strings.TrimSpace(os.Getenv("TRELLIS_E2E_COORD_TOKEN_FILE")); tf != "" {
			b, err := os.ReadFile(tf)
			if err != nil {
				t.Fatalf("read TRELLIS_E2E_COORD_TOKEN_FILE %q: %v", tf, err)
			}
			tok = strings.TrimSpace(string(b))
		}
		cc = newCoordClient(u, tok)
	}

	return e6Env{
		repoRoot:        repoRoot,
		policyDir:       filepath.Join(repoRoot, "policy"),
		trellisdExe:     trellisdExe,
		role:            role,
		minionAuthFile:  minionKey,
		overlordKeyFile: overlordKey,
		memberKeyFile:   memberKey,
		overlordHost:    strings.TrimSpace(os.Getenv("TRELLIS_E2E_OVERLORD_HOST")),
		pinFile:         strings.TrimSpace(os.Getenv("TRELLIS_E2E_PIN_FILE")),
		coord:           cc,
	}
}

func requireNonEmptyFile(t *testing.T, name, path string) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s (%s): %v", name, path, err)
	}
	if len(strings.TrimSpace(string(b))) == 0 {
		t.Fatalf("%s (%s) is empty", name, path)
	}
}

func findRepoRoot(t *testing.T) string {
	t.Helper()
	if r := strings.TrimSpace(os.Getenv("TRELLIS_E2E_REPO_ROOT")); r != "" {
		return r
	}
	dir, err := os.Getwd()
	if err != nil {
		t.Fatalf("Getwd: %v", err)
	}
	for i := 0; i < 8; i++ {
		if _, err := os.Stat(filepath.Join(dir, "policy", "default.cedar")); err == nil {
			if _, err := os.Stat(filepath.Join(dir, "schema", "v1", "core-api.json")); err == nil {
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

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func testHostname(tag string) string {
	return e6HostPrefix + tag + "-" + randHex(3)
}

// ---------------------------------------------------------------------------------------------------------
// Managed trellisd fleet node

type nodeSpec struct {
	name        string
	role        string // "overlord" | "minion"
	hostname    string // passed to [fleet].hostname (must start with trellis-test-)
	authKeyFile string
	heartbeatS  int
	forceRealm  bool
	nodeID      string
}

type fleetNode struct {
	t           *testing.T
	env         e6Env
	spec        nodeSpec
	root        string
	stateDir    string
	ledgerPath  string
	coreConfig  string
	egressPath  string
	sandboxToml string
	homesDir    string
	wsDir       string
	archiveDir  string
	releaseRoot string
	auxEP       string
	adminEP     string

	mu   sync.Mutex
	proc *managedProc
}

func newFleetNode(t *testing.T, env e6Env, spec nodeSpec) *fleetNode {
	t.Helper()
	if !strings.HasPrefix(spec.hostname, e6HostPrefix) {
		spec.hostname = e6HostPrefix + spec.hostname
	}
	if spec.heartbeatS <= 0 {
		spec.heartbeatS = 15
	}
	if spec.nodeID == "" {
		spec.nodeID = "n-" + spec.hostname
	}
	root := makeTempRoot(t, "trellis-test-e6-"+spec.name+"-")
	n := &fleetNode{
		t:           t,
		env:         env,
		spec:        spec,
		root:        root,
		stateDir:    filepath.Join(root, "state"),
		ledgerPath:  filepath.Join(root, "state", "ledger.db"),
		coreConfig:  filepath.Join(root, "core.toml"),
		egressPath:  filepath.Join(root, "egress.toml"),
		sandboxToml: filepath.Join(root, "sandbox.toml"),
		homesDir:    filepath.Join(root, "homes"),
		wsDir:       filepath.Join(root, "ws"),
		archiveDir:  filepath.Join(root, "archive"),
		releaseRoot: filepath.Join(root, "rel"),
		auxEP:       endpointFor(t, root, spec.name+"-aux"),
		adminEP:     endpointFor(t, root, spec.name+"-admin"),
	}
	for _, d := range []string{n.stateDir, n.homesDir, n.wsDir, n.archiveDir, n.releaseRoot} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	mustWriteFile(t, n.sandboxToml, []byte("schema_version = 1\n\n[linux]\nmode = \"auto\"\n"))
	n.writeCoreConfig(t)
	t.Cleanup(func() {
		n.stop()
		logoutTailnetState(t, n.stateDir, spec.hostname)
	})
	return n
}

func (n *fleetNode) writeCoreConfig(t *testing.T) {
	t.Helper()
	var b strings.Builder
	b.WriteString("[fleet]\n")
	b.WriteString("enabled = true\n")
	fmt.Fprintf(&b, "heartbeat_s = %d\n", n.spec.heartbeatS)
	fmt.Fprintf(&b, "hostname = %q\n", n.spec.hostname)
	if n.spec.authKeyFile != "" {
		fmt.Fprintf(&b, "authkey_file = %q\n", n.spec.authKeyFile)
	}
	mustWriteFile(t, n.coreConfig, []byte(b.String()))
}

func (n *fleetNode) start(t *testing.T) {
	t.Helper()
	if err := n.startErr(t); err != nil {
		t.Fatalf("start %s (%s): %v", n.spec.name, n.spec.role, err)
	}
}

func (n *fleetNode) startErr(t *testing.T) error {
	t.Helper()
	n.mu.Lock()
	if n.proc != nil {
		n.mu.Unlock()
		return fmt.Errorf("%s already running", n.spec.name)
	}
	n.mu.Unlock()

	args := []string{
		"serve",
		"--ledger", n.ledgerPath,
		endpointFlag(), n.auxEP,
		adminEndpointFlag(), n.adminEP,
		"--policy", n.env.policyDir,
		"--state-dir", n.stateDir,
		"--node-id", n.spec.nodeID,
		"--role", n.spec.role,
		"--core-config", n.coreConfig,
		"--egress", n.egressPath,
		"--sandbox-config", n.sandboxToml,
		"--homes-dir", n.homesDir,
		"--workspaces-dir", n.wsDir,
		"--release-root", n.releaseRoot,
	}
	if n.spec.forceRealm {
		args = append(args, "--force-realm")
	}
	p := startManagedProc(t, n.env.trellisdExe, args)
	n.mu.Lock()
	n.proc = p
	n.mu.Unlock()

	deadline := time.Now().Add(90 * time.Second)
	for {
		if _, err := callJSONRPC(n.adminEP, true, "core.hello", map[string]any{
			"client_version": "0.1.0", "api": []string{"core.v1"},
		}); err == nil && strings.Contains(p.stdoutString(), "READY") {
			return nil
		}
		if err, exited := p.waitExit(0); exited {
			n.mu.Lock()
			n.proc = nil
			n.mu.Unlock()
			return fmt.Errorf("trellisd serve exited (%v)\nstdout:\n%s\nstderr:\n%s", err, p.stdoutString(), p.stderrString())
		}
		if time.Now().After(deadline) {
			p.stop()
			n.mu.Lock()
			n.proc = nil
			n.mu.Unlock()
			return fmt.Errorf("timed out waiting for READY on %s\nstdout:\n%s\nstderr:\n%s", n.spec.name, p.stdoutString(), p.stderrString())
		}
		time.Sleep(150 * time.Millisecond)
	}
}

func (n *fleetNode) stop() {
	n.mu.Lock()
	p := n.proc
	n.proc = nil
	n.mu.Unlock()
	if p != nil {
		p.stop()
	}
}

func (n *fleetNode) stopAndLogout(t *testing.T) {
	n.stop()
	logoutTailnetState(t, n.stateDir, n.spec.hostname)
}

func (n *fleetNode) kill9() {
	n.mu.Lock()
	p := n.proc
	n.proc = nil
	n.mu.Unlock()
	if p != nil {
		p.kill9()
	}
}

func (n *fleetNode) commonCLIArgs(withAdminEP bool) []string {
	args := []string{
		"--state-dir", n.stateDir,
		"--ledger", n.ledgerPath,
		"--node-id", n.spec.nodeID,
	}
	if withAdminEP {
		args = append(args, adminEndpointFlag(), n.adminEP)
	}
	return args
}

func (n *fleetNode) cli(args ...string) (int, string, string) {
	cmd := exec.Command(n.env.trellisdExe, args...)
	var so, se bytes.Buffer
	cmd.Stdout, cmd.Stderr = &so, &se
	err := cmd.Run()
	code := 0
	var ee *exec.ExitError
	if err != nil {
		if errors.As(err, &ee) {
			code = ee.ExitCode()
		} else {
			code = -1
			se.WriteString("\n" + err.Error())
		}
	}
	return code, so.String(), se.String()
}

func (n *fleetNode) mustCLI(t *testing.T, args ...string) string {
	t.Helper()
	code, out, errOut := n.cli(args...)
	if code != 0 {
		t.Fatalf("trellisd %v exit=%d\nstdout:\n%s\nstderr:\n%s", args, code, out, errOut)
	}
	return out
}

func (n *fleetNode) roleSet(t *testing.T, role, reason string) {
	t.Helper()
	args := append([]string{"role", "set", role, "--reason", reason}, n.commonCLIArgs(false)...)
	n.mustCLI(t, args...)
}

func (n *fleetNode) exportPin(t *testing.T, file string) {
	t.Helper()
	args := append([]string{"realm", "export-pin", file}, n.commonCLIArgs(true)...)
	n.mustCLI(t, args...)
}

func (n *fleetNode) pinRealm(t *testing.T, file string, force bool) {
	t.Helper()
	args := []string{"realm", "pin", file}
	if force {
		args = append(args, "--force")
	}
	args = append(args, n.commonCLIArgs(false)...)
	n.mustCLI(t, args...)
}

func (n *fleetNode) promote(t *testing.T) fleetd.RealmStatus {
	t.Helper()
	args := append([]string{"realm", "promote"}, n.commonCLIArgs(true)...)
	out := n.mustCLI(t, args...)
	var st fleetd.RealmStatus
	if err := json.Unmarshal([]byte(out), &st); err != nil {
		t.Fatalf("decode realm promote %q: %v", out, err)
	}
	return st
}

func (n *fleetNode) cliRealmStatus(t *testing.T) fleetd.RealmStatus {
	t.Helper()
	args := append([]string{"realm", "status"}, n.commonCLIArgs(true)...)
	out := n.mustCLI(t, args...)
	var st fleetd.RealmStatus
	if err := json.Unmarshal([]byte(out), &st); err != nil {
		t.Fatalf("decode realm status %q: %v", out, err)
	}
	return st
}

func (n *fleetNode) nodePubkey(t *testing.T) string {
	t.Helper()
	args := append([]string{"node", "pubkey"}, n.commonCLIArgs(false)...)
	return strings.TrimSpace(n.mustCLI(t, args...))
}

func (n *fleetNode) nodeAdd(t *testing.T, tailnetKey, pubHex, host, osName string) string {
	t.Helper()
	args := []string{"node", "add", tailnetKey, pubHex}
	if host != "" {
		args = append(args, "--host", host)
	}
	if osName != "" {
		args = append(args, "--os", osName)
	}
	args = append(args, n.commonCLIArgs(false)...)
	out := n.mustCLI(t, args...)
	var rec struct {
		NodeID string `json:"node_id"`
	}
	if err := json.Unmarshal([]byte(out), &rec); err != nil || rec.NodeID == "" {
		t.Fatalf("node add decode %q: %v", out, err)
	}
	return rec.NodeID
}

func (n *fleetNode) nodeList(t *testing.T) string {
	t.Helper()
	args := append([]string{"node", "list"}, n.commonCLIArgs(false)...)
	return n.mustCLI(t, args...)
}

func (n *fleetNode) nodeRevoke(t *testing.T, nodeID string) {
	t.Helper()
	args := append([]string{"node", "revoke", nodeID}, n.commonCLIArgs(false)...)
	n.mustCLI(t, args...)
}

func (n *fleetNode) adminCall(method string, params any) (json.RawMessage, error) {
	return callJSONRPC(n.adminEP, true, method, params)
}

func (n *fleetNode) auxCall(method string, params any) (json.RawMessage, error) {
	return callJSONRPC(n.auxEP, true, method, params)
}

func (n *fleetNode) fleetStatus(t *testing.T) fleetd.Status {
	t.Helper()
	raw, err := n.adminCall("fleet.status", nil)
	if err != nil {
		t.Fatalf("%s fleet.status: %v", n.spec.name, err)
	}
	var st fleetd.Status
	if err := json.Unmarshal(raw, &st); err != nil {
		t.Fatalf("decode fleet.status: %v", err)
	}
	return st
}

func (n *fleetNode) realmStatus(t *testing.T) fleetd.RealmStatus {
	t.Helper()
	raw, err := n.adminCall("realm.status", nil)
	if err != nil {
		t.Fatalf("%s realm.status: %v", n.spec.name, err)
	}
	var st fleetd.RealmStatus
	if err := json.Unmarshal(raw, &st); err != nil {
		t.Fatalf("decode realm.status: %v", err)
	}
	return st
}

func (n *fleetNode) send(t *testing.T, kind, to string, payload any) fleetd.SendResult {
	t.Helper()
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := n.adminCall("fleet.send", map[string]any{
		"kind":    kind,
		"to":      to,
		"payload": json.RawMessage(rawPayload),
	})
	if err != nil {
		t.Fatalf("%s fleet.send(%s -> %s): %v", n.spec.name, kind, to, err)
	}
	var res fleetd.SendResult
	if err := json.Unmarshal(raw, &res); err != nil {
		t.Fatalf("decode fleet.send: %v", err)
	}
	return res
}

func (n *fleetNode) request(t *testing.T, kind, to string, payload any, timeoutMS int) (fleetd.RequestResult, error) {
	t.Helper()
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := n.adminCall("fleet.request", map[string]any{
		"kind":       kind,
		"to":         to,
		"payload":    json.RawMessage(rawPayload),
		"timeout_ms": timeoutMS,
	})
	if err != nil {
		return fleetd.RequestResult{}, err
	}
	var res fleetd.RequestResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return fleetd.RequestResult{}, err
	}
	return res, nil
}

func (n *fleetNode) subscribe(t *testing.T, kinds ...string) (<-chan fleetd.Delivery, func()) {
	t.Helper()
	ch, cancel, err := subscribeStream(n.adminEP, kinds)
	if err != nil {
		t.Fatalf("%s fleet.subscribe(%v): %v", n.spec.name, kinds, err)
	}
	t.Cleanup(cancel)
	return ch, cancel
}

func (n *fleetNode) ledgerAll(t *testing.T) []api.EventRecord {
	t.Helper()
	var out []api.EventRecord
	from := int64(1)
	for {
		raw, err := n.adminCall("ledger.read", map[string]any{"from_seq": from, "limit": 500})
		if err != nil {
			t.Fatalf("%s ledger.read: %v", n.spec.name, err)
		}
		var res api.LedgerReadResult
		if err := json.Unmarshal(raw, &res); err != nil {
			t.Fatalf("decode ledger.read: %v", err)
		}
		out = append(out, res.Events...)
		if len(res.Events) < 500 {
			return out
		}
		from = res.Events[len(res.Events)-1].Seq + 1
	}
}

// ---------------------------------------------------------------------------------------------------------
// JSON-RPC helpers

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"data"`
}

func callJSONRPC(ep string, sendHello bool, method string, params any) (json.RawMessage, error) {
	conn, err := dialEndpoint(ep)
	if err != nil {
		return nil, fmt.Errorf("dial %s: %w", ep, err)
	}
	defer conn.Close()
	enc := json.NewEncoder(conn)
	dec := json.NewDecoder(conn)
	var resp struct {
		Result json.RawMessage `json:"result"`
		Error  *rpcError       `json:"error"`
	}
	id := 1
	if sendHello && method != "core.hello" {
		if err := enc.Encode(map[string]any{
			"jsonrpc": "2.0", "id": id, "method": "core.hello",
			"params": map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}},
		}); err != nil {
			return nil, err
		}
		if err := dec.Decode(&resp); err != nil {
			return nil, fmt.Errorf("core.hello: %w", err)
		}
		if resp.Error != nil {
			return nil, fmt.Errorf("core.hello: %s %s", resp.Error.Data.Code, resp.Error.Message)
		}
		id++
	}
	resp.Result, resp.Error = nil, nil
	if err := enc.Encode(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params}); err != nil {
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

func subscribeStream(ep string, kinds []string) (<-chan fleetd.Delivery, func(), error) {
	conn, err := dialEndpoint(ep)
	if err != nil {
		return nil, nil, fmt.Errorf("dial %s: %w", ep, err)
	}
	enc := json.NewEncoder(conn)
	r := bufio.NewReader(conn)

	readLine := func(v any) error {
		line, err := r.ReadBytes('\n')
		if err != nil {
			return err
		}
		return json.Unmarshal(line, v)
	}

	var resp struct {
		Result json.RawMessage `json:"result"`
		Error  *rpcError       `json:"error"`
	}
	if err := enc.Encode(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "core.hello",
		"params": map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}},
	}); err != nil {
		_ = conn.Close()
		return nil, nil, err
	}
	if err := readLine(&resp); err != nil {
		_ = conn.Close()
		return nil, nil, err
	}
	if resp.Error != nil {
		_ = conn.Close()
		return nil, nil, fmt.Errorf("core.hello: %s %s", resp.Error.Data.Code, resp.Error.Message)
	}

	resp.Result, resp.Error = nil, nil
	if err := enc.Encode(map[string]any{
		"jsonrpc": "2.0", "id": 2, "method": "fleet.subscribe",
		"params": map[string]any{"kinds": kinds},
	}); err != nil {
		_ = conn.Close()
		return nil, nil, err
	}
	if err := readLine(&resp); err != nil {
		_ = conn.Close()
		return nil, nil, err
	}
	if resp.Error != nil {
		_ = conn.Close()
		return nil, nil, fmt.Errorf("fleet.subscribe: %s %s", resp.Error.Data.Code, resp.Error.Message)
	}

	ch := make(chan fleetd.Delivery, 256)
	var once sync.Once
	cancel := func() {
		once.Do(func() { _ = conn.Close() })
	}
	go func() {
		defer close(ch)
		for {
			line, err := r.ReadBytes('\n')
			if err != nil {
				return
			}
			line = bytes.TrimSpace(line)
			if len(line) == 0 {
				continue
			}
			var d fleetd.Delivery
			if json.Unmarshal(line, &d) == nil {
				ch <- d
			}
		}
	}()
	return ch, cancel, nil
}

// ---------------------------------------------------------------------------------------------------------
// Tailnet node helpers & cleanup (logout ephemeral nodes so they vanish)

func logoutTailnetState(t *testing.T, stateDir, hostname string) {
	if t != nil {
		t.Helper()
	}
	tsDir := filepath.Join(stateDir, "tailnet")
	if _, err := os.Stat(filepath.Join(tsDir, "tailscaled.state")); err != nil {
		return
	}
	srv := &tsnet.Server{
		Dir:      tsDir,
		Hostname: hostname,
		Logf:     func(string, ...any) {},
		UserLogf: func(string, ...any) {},
	}
	defer func() { _ = srv.Close() }()
	if err := srv.Start(); err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	lc, err := srv.LocalClient()
	if err != nil {
		return
	}
	st, err := lc.StatusWithoutPeers(ctx)
	if err != nil || st.BackendState != "Running" {
		return
	}
	_ = lc.Logout(ctx)
}

func startRawTSNet(t *testing.T, stateDir, hostname, authKeyFile string) *tailnet.TSNetNode {
	t.Helper()
	n, err := tailnet.NewTSNet(tailnet.Config{
		StateDir:  stateDir,
		Hostname:  hostname,
		AuthKey:   authKeyFile,
		Ephemeral: true,
	})
	if err != nil {
		t.Fatalf("tailnet.NewTSNet(%s): %v", hostname, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	if err := n.Start(ctx); err != nil {
		_ = n.Close()
		t.Fatalf("TSNetNode.Start(%s): %v", hostname, err)
	}
	t.Cleanup(func() {
		_ = n.Close()
		logoutTailnetState(t, stateDir, hostname)
	})
	return n
}

// ---------------------------------------------------------------------------------------------------------
// Fleet setup & wait helpers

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
		time.Sleep(200 * time.Millisecond)
	}
}

func waitMinionLinkUp(t *testing.T, mn *fleetNode, timeout time.Duration) fleetd.Status {
	t.Helper()
	return waitMinionLinkUpWithOverlord(t, mn, nil, timeout)
}

func waitMinionLinkUpWithOverlord(t *testing.T, mn, ov *fleetNode, timeout time.Duration) fleetd.Status {
	t.Helper()
	var st fleetd.Status
	deadline := time.Now().Add(timeout)
	for {
		if raw, err := mn.adminCall("fleet.status", nil); err == nil {
			if json.Unmarshal(raw, &st) == nil && st.Link == "up" && st.NodeID != "" {
				return st
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out after %s waiting for: %s link up\n%s", timeout, mn.spec.name, formatLinkUpDiagnostics(mn, ov))
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func fetchNodeDiag(n *fleetNode) (st *fleetd.Status, stErr error, evs []api.EventRecord, ledErr error) {
	if raw, err := n.adminCall("fleet.status", nil); err != nil {
		stErr = err
	} else {
		var parsed fleetd.Status
		if uerr := json.Unmarshal(raw, &parsed); uerr != nil {
			stErr = uerr
		} else {
			st = &parsed
		}
	}
	from := int64(1)
	for {
		raw, err := n.adminCall("ledger.read", map[string]any{"from_seq": from, "limit": 500})
		if err != nil {
			ledErr = err
			break
		}
		var res api.LedgerReadResult
		if err := json.Unmarshal(raw, &res); err != nil {
			ledErr = err
			break
		}
		evs = append(evs, res.Events...)
		if len(res.Events) < 500 {
			break
		}
		from = res.Events[len(res.Events)-1].Seq + 1
	}
	return st, stErr, evs, ledErr
}

func formatLinkUpDiagnostics(nodes ...*fleetNode) string {
	var b strings.Builder
	for _, n := range nodes {
		if n == nil {
			continue
		}
		st, stErr, evs, ledErr := fetchNodeDiag(n)
		b.WriteString(summarizeNodeDiag(n.spec.name, st, stErr, evs, ledErr))
	}
	return b.String()
}

func summarizeNodeDiag(name string, st *fleetd.Status, stErr error, evs []api.EventRecord, ledErr error) string {
	var b strings.Builder
	fmt.Fprintf(&b, "--- diagnostics[%s] ---\n", name)
	if stErr != nil {
		fmt.Fprintf(&b, "fleet.status error: %v\n", stErr)
	} else if st != nil {
		raw, _ := json.Marshal(st)
		fmt.Fprintf(&b, "fleet.status: %s\n", string(raw))
		if len(st.Rejected) > 0 {
			fmt.Fprintf(&b, "reject_counters: %v\n", st.Rejected)
		}
	}
	if ledErr != nil {
		fmt.Fprintf(&b, "ledger.read error: %v\n", ledErr)
		return b.String()
	}
	var rejects []string
	for _, ev := range evs {
		if ev.Kind == events.KindPeerRejected || ev.Kind == events.KindRealmConflict {
			rejects = append(rejects, fmt.Sprintf("seq=%d %s %s", ev.Seq, ev.Kind, string(ev.Payload)))
		}
	}
	if len(rejects) > 0 {
		fmt.Fprintf(&b, "reject_events (%d):\n", len(rejects))
		for _, r := range rejects {
			fmt.Fprintf(&b, "  %s\n", r)
		}
	} else {
		fmt.Fprintf(&b, "reject_events: none\n")
	}
	start := 0
	if len(evs) > 15 {
		start = len(evs) - 15
	}
	fmt.Fprintf(&b, "ledger_tail (last %d of %d):\n", len(evs)-start, len(evs))
	for _, ev := range evs[start:] {
		fmt.Fprintf(&b, "  seq=%d kind=%s payload=%s\n", ev.Seq, ev.Kind, string(ev.Payload))
	}
	return b.String()
}

func waitMinionNodeKey(t *testing.T, mn *fleetNode, timeout time.Duration) (nodeKey, nodePub string) {
	t.Helper()
	waitUntil(t, timeout, mn.spec.name+" tailnet node key", func() bool {
		raw, err := mn.adminCall("fleet.status", nil)
		if err != nil {
			return false
		}
		var st fleetd.Status
		if json.Unmarshal(raw, &st) != nil {
			return false
		}
		if st.NodeKey != "" && st.NodePub != "" {
			nodeKey, nodePub = st.NodeKey, st.NodePub
			return true
		}
		return false
	})
	return nodeKey, nodePub
}

func pairFleet(t *testing.T, env e6Env, heartbeatS int) (ov, mn *fleetNode) {
	t.Helper()
	ov = newFleetNode(t, env, nodeSpec{
		name:        "ov",
		role:        "overlord",
		hostname:    testHostname("ov"),
		authKeyFile: env.overlordKeyFile,
		heartbeatS:  heartbeatS,
	})
	ov.start(t)
	waitUntil(t, 30*time.Second, "overlord active", func() bool {
		return ov.realmStatus(t).State == "active"
	})

	pinPath := filepath.Join(ov.root, "realm-pin.json")
	ov.exportPin(t, pinPath)

	mn = newFleetNode(t, env, nodeSpec{
		name:        "mn",
		role:        "minion",
		hostname:    testHostname("mn"),
		authKeyFile: env.minionAuthFile,
		heartbeatS:  heartbeatS,
	})
	mn.pinRealm(t, pinPath, false)
	mn.start(t)
	nk, pub := waitMinionNodeKey(t, mn, 60*time.Second)
	ov.nodeAdd(t, nk, pub, mn.spec.hostname, runtime.GOOS)
	waitMinionLinkUp(t, mn, 45*time.Second)
	return ov, mn
}

// pairMinionWithExternalOverlord pairs a local minion (Windows or Linux) against either a
// coordinated Linux overlord (TRELLIS_E2E_COORD_URL) or a pre-pinned static overlord.
func pairMinionWithExternalOverlord(t *testing.T, env e6Env, heartbeatS int) (mn *fleetNode, ovRealmID, ovNodeKey string) {
	t.Helper()
	if env.coord == nil {
		if env.pinFile == "" {
			if env.overlordHost != "" {
				t.Skipf("requires TRELLIS_E2E_PIN_FILE (exported from overlord %q) or TRELLIS_E2E_COORD_URL when TRELLIS_E2E_ROLE=minion", env.overlordHost)
			}
			t.Skip("requires TRELLIS_E2E_COORD_URL or TRELLIS_E2E_PIN_FILE when TRELLIS_E2E_ROLE=minion")
		}
		if env.overlordHost != "" {
			pinRaw, err := os.ReadFile(env.pinFile)
			if err != nil {
				t.Fatalf("read TRELLIS_E2E_PIN_FILE %q: %v", env.pinFile, err)
			}
			var pin realm.Pin
			if err := json.Unmarshal(pinRaw, &pin); err != nil {
				t.Fatalf("decode TRELLIS_E2E_PIN_FILE %q: %v", env.pinFile, err)
			}
			if pin.OverlordHost != "" && !overlordHostMatches(pin.OverlordHost, env.overlordHost) {
				t.Fatalf("pin overlord_host %q does not match TRELLIS_E2E_OVERLORD_HOST %q", pin.OverlordHost, env.overlordHost)
			}
		}
		mn = newFleetNode(t, env, nodeSpec{
			name:        "mn",
			role:        "minion",
			hostname:    testHostname("winmn"),
			authKeyFile: env.minionAuthFile,
			heartbeatS:  heartbeatS,
		})
		mn.pinRealm(t, env.pinFile, false)
		mn.start(t)
		st := waitMinionLinkUp(t, mn, 60*time.Second)
		if env.overlordHost != "" {
			verifyMinionOverlordHost(t, mn, env.overlordHost)
		}
		return mn, st.RealmID, st.Overlord
	}

	ovInfo := env.coord.ensureOverlord(t, heartbeatS, env.overlordHost)
	pinBytes := env.coord.exportPin(t)
	mn = newFleetNode(t, env, nodeSpec{
		name:        "mn",
		role:        "minion",
		hostname:    testHostname("winmn"),
		authKeyFile: env.minionAuthFile,
		heartbeatS:  heartbeatS,
	})
	pinPath := filepath.Join(mn.root, "realm-pin.json")
	mustWriteFile(t, pinPath, pinBytes)
	mn.pinRealm(t, pinPath, false)
	mn.start(t)
	nk, pub := waitMinionNodeKey(t, mn, 60*time.Second)
	env.coord.registerMinion(t, nk, pub, mn.spec.hostname, runtime.GOOS)
	waitMinionLinkUp(t, mn, 45*time.Second)
	if env.overlordHost != "" {
		verifyMinionOverlordHost(t, mn, env.overlordHost)
	}
	return mn, ovInfo.RealmID, ovInfo.NodeKey
}

func overlordHostMatches(got, want string) bool {
	g := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(got)), ".")
	w := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(want)), ".")
	if g == "" || w == "" {
		return false
	}
	candidates := []string{
		w,
		fleetd.Hostname(realm.RoleOverlord, w),
	}
	trimmed := strings.TrimPrefix(w, "trellis-overlord-")
	if trimmed != w {
		candidates = append(candidates, fleetd.Hostname(realm.RoleOverlord, trimmed))
	}
	if !strings.HasPrefix(trimmed, e6HostPrefix) {
		candidates = append(candidates, fleetd.Hostname(realm.RoleOverlord, e6HostPrefix+trimmed))
	}
	for _, cand := range candidates {
		if g == cand || strings.HasPrefix(g, cand+".") {
			return true
		}
	}
	return false
}

func verifyMinionOverlordHost(t *testing.T, mn *fleetNode, wantHost string) {
	t.Helper()
	var gotHost string
	if cache, err := tailnet.NewOverlordCache(mn.stateDir); err == nil {
		if cached, ok, err := cache.Load(); err == nil && ok {
			gotHost = cached.Host
		}
	}
	if gotHost == "" {
		if ps, err := realm.OpenPinStore(mn.stateDir); err == nil {
			gotHost = ps.Pin().OverlordHost
		}
	}
	if !overlordHostMatches(gotHost, wantHost) {
		t.Fatalf("connected overlord host %q does not match TRELLIS_E2E_OVERLORD_HOST %q", gotHost, wantHost)
	}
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

func mustWriteFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

type dialFunc = func(context.Context, string, string) (net.Conn, error)

type portScanResult struct {
	Open              []int  `json:"open"`
	Refused           int    `json:"refused"`
	Timeouts          int    `json:"timeouts"`
	OtherErr          int    `json:"other_err"`
	Scanned           int    `json:"scanned"`
	PositiveControlOK bool   `json:"positive_control_ok"`
	ScannerMode       string `json:"scanner_mode,omitempty"`
}

func isTimeoutErr(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, os.ErrDeadlineExceeded) {
		return true
	}
	var ne net.Error
	return errors.As(err, &ne) && ne.Timeout()
}

func isConnRefusedErr(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, syscall.ECONNREFUSED) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "connection refused") || strings.Contains(msg, "actively refused")
}

// verifyScannerReachability proves dialer can reach the tailnet without ACL drops before
// scanning ports 1..65535 on mnIP:
//   - If ovIP is non-empty, ovIP:4222 must accept TCP (positive open control).
//   - Control ports on mnIP must actively refuse connections (not time out / ACL-drop).
func verifyScannerReachability(ctx context.Context, dialer dialFunc, ovIP, mnIP string, timeout time.Duration) error {
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	if ovIP != "" {
		dctx, cancel := context.WithTimeout(ctx, timeout)
		conn, err := dialer(dctx, "tcp", net.JoinHostPort(ovIP, fleetd.PortNATS))
		cancel()
		if err != nil {
			return fmt.Errorf("positive control dial to overlord %s:%s failed: %w", ovIP, fleetd.PortNATS, err)
		}
		_ = conn.Close()
	}
	for _, port := range []int{22, 443, 4222, 4443} {
		dctx, cancel := context.WithTimeout(ctx, timeout)
		conn, err := dialer(dctx, "tcp", net.JoinHostPort(mnIP, strconv.Itoa(port)))
		cancel()
		if err == nil {
			_ = conn.Close()
			return fmt.Errorf("minion %s unexpectedly accepted TCP connection on port %d", mnIP, port)
		}
		if !isConnRefusedErr(err) {
			return fmt.Errorf("control dial to minion %s:%d did not observe connection refused (got %v; likely ACL-dropped or unreachable)", mnIP, port, err)
		}
	}
	return nil
}

func resolvePeerIP(ctx context.Context, node *tailnet.TSNetNode, nodeKey string) (string, error) {
	peers, err := node.Peers(ctx)
	if err != nil {
		return "", err
	}
	for _, p := range peers {
		if p.NodeKey == nodeKey {
			if a, ok := p.Addr(); ok {
				return a.String(), nil
			}
		}
	}
	return "", fmt.Errorf("peer %s not found on tailnet", nodeKey)
}

func assertPortScanNonVacuous(t *testing.T, target string, res portScanResult) {
	t.Helper()
	if !res.PositiveControlOK {
		t.Fatalf("port scan of %s lacked positive reachability control (%+v)", target, res)
	}
	if res.Scanned != 65535 {
		t.Fatalf("port scan of %s incomplete: scanned %d/65535 ports (%+v)", target, res.Scanned, res)
	}
	if len(res.Open) > 0 {
		t.Fatalf("minion %s listens on open TCP ports %v, expected none", target, res.Open)
	}
	if res.Refused == 0 || res.Refused <= res.Timeouts {
		t.Fatalf("port scan of %s was vacuous or ACL-blocked (refused=%d timeouts=%d other=%d mode=%s)",
			target, res.Refused, res.Timeouts, res.OtherErr, res.ScannerMode)
	}
}

func scanMinionFromTailnet(ctx context.Context, memberKeyFile, overlordKeyFile, ovNodeKey, mnNodeKey string) (portScanResult, error) {
	var (
		memberNode *tailnet.TSNetNode
		ovIP       string
		mnIP       string
	)
	if memberKeyFile != "" {
		dir, err := os.MkdirTemp("", "trellis-test-e6-mscan-")
		if err != nil {
			return portScanResult{}, err
		}
		defer os.RemoveAll(dir)
		host := testHostname("mscan")
		node, err := tailnet.NewTSNet(tailnet.Config{StateDir: dir, Hostname: host, AuthKey: memberKeyFile, Ephemeral: true})
		if err != nil {
			return portScanResult{}, err
		}
		defer func() {
			_ = node.Close()
			logoutTailnetState(nil, dir, host)
		}()
		if err := node.Start(ctx); err != nil {
			return portScanResult{}, err
		}
		memberNode = node
		mnIP, err = resolvePeerIP(ctx, memberNode, mnNodeKey)
		if err != nil {
			return portScanResult{}, err
		}
		if ovNodeKey != "" {
			ovIP, _ = resolvePeerIP(ctx, memberNode, ovNodeKey)
		}
		if err := verifyScannerReachability(ctx, memberNode.Dial, ovIP, mnIP, 3*time.Second); err != nil {
			return portScanResult{}, err
		}
		res := scanTCPPorts(ctx, memberNode.Dial, mnIP, 512, 250*time.Millisecond)
		res.PositiveControlOK = true
		res.ScannerMode = "member-tsnet"
		return res, nil
	}

	if overlordKeyFile == "" {
		return portScanResult{}, errors.New("TRELLIS_E2E_OVERLORD_AUTHKEY_FILE or TRELLIS_E2E_MEMBER_AUTHKEY_FILE is required to resolve minion tailnet IP")
	}
	dir, err := os.MkdirTemp("", "trellis-test-e6-scan-")
	if err != nil {
		return portScanResult{}, err
	}
	defer os.RemoveAll(dir)
	host := testHostname("scan")
	ovScanner, err := tailnet.NewTSNet(tailnet.Config{StateDir: dir, Hostname: host, AuthKey: overlordKeyFile, Ephemeral: true})
	if err != nil {
		return portScanResult{}, err
	}
	defer func() {
		_ = ovScanner.Close()
		logoutTailnetState(nil, dir, host)
	}()
	if err := ovScanner.Start(ctx); err != nil {
		return portScanResult{}, err
	}
	mnIP, err = resolvePeerIP(ctx, ovScanner, mnNodeKey)
	if err != nil {
		return portScanResult{}, err
	}
	if ovNodeKey != "" {
		ovIP, _ = resolvePeerIP(ctx, ovScanner, ovNodeKey)
	}

	// Prefer the host OS dialer when running on a tailnet autogroup:member host, because
	// tailnet-policy.hujson grants autogroup:member -> * while blocking tag:trellis-overlord -> tag:trellis-minion.
	hostDial := (&net.Dialer{}).DialContext
	if hostErr := verifyScannerReachability(ctx, hostDial, ovIP, mnIP, 3*time.Second); hostErr == nil {
		res := scanTCPPorts(ctx, hostDial, mnIP, 512, 250*time.Millisecond)
		res.PositiveControlOK = true
		res.ScannerMode = "host-member"
		return res, nil
	} else if ovErr := verifyScannerReachability(ctx, ovScanner.Dial, ovIP, mnIP, 3*time.Second); ovErr == nil {
		res := scanTCPPorts(ctx, ovScanner.Dial, mnIP, 512, 250*time.Millisecond)
		res.PositiveControlOK = true
		res.ScannerMode = "overlord-tsnet"
		return res, nil
	} else {
		return portScanResult{}, fmt.Errorf("cannot reach minion %s without ACL drop (host dial: %v; overlord dial: %v); run on a tailnet autogroup:member host or set TRELLIS_E2E_MEMBER_AUTHKEY_FILE", mnIP, hostErr, ovErr)
	}
}

// scanTCPPorts scans TCP ports 1..65535 on targetIP via dialer and classifies outcomes.
func scanTCPPorts(ctx context.Context, dialer dialFunc, targetIP string, workers int, perPortTimeout time.Duration) portScanResult {
	if workers <= 0 {
		workers = 512
	}
	ports := make(chan int, 1024)
	var (
		mu       sync.Mutex
		res      portScanResult
		wg       sync.WaitGroup
		timedOut []int
	)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for port := range ports {
				if ctx.Err() != nil {
					return
				}
				dctx, cancel := context.WithTimeout(ctx, perPortTimeout)
				conn, err := dialer(dctx, "tcp", net.JoinHostPort(targetIP, strconv.Itoa(port)))
				cancel()
				mu.Lock()
				res.Scanned++
				switch {
				case err == nil:
					_ = conn.Close()
					res.Open = append(res.Open, port)
				case isConnRefusedErr(err):
					res.Refused++
				case isTimeoutErr(err):
					res.Timeouts++
					timedOut = append(timedOut, port)
				default:
					res.OtherErr++
				}
				mu.Unlock()
			}
		}()
	}
dispatch:
	for p := 1; p <= 65535; p++ {
		if ctx.Err() != nil {
			break dispatch
		}
		select {
		case <-ctx.Done():
			break dispatch
		case ports <- p:
		}
	}
	close(ports)
	wg.Wait()
	return retryTimedOut(ctx, dialer, targetIP, res, timedOut)
}

// retryTimedOut re-dials every port that timed out in the fast pass, with fewer workers and a
// longer timeout. A remote minion (Windows over the tailnet) answers a burst of 512 parallel
// SYNs with refusals more slowly than the 250 ms fast-pass timeout, so a timeout there is not
// yet proof of a policy drop. A port only stays "timeout" when it also times out here.
func retryTimedOut(ctx context.Context, dialer dialFunc, targetIP string, res portScanResult, timedOut []int) portScanResult {
	if len(timedOut) == 0 || ctx.Err() != nil {
		return res
	}
	work := make(chan int, len(timedOut))
	for _, p := range timedOut {
		work <- p
	}
	close(work)
	var (
		mu sync.Mutex
		wg sync.WaitGroup
	)
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for port := range work {
				if ctx.Err() != nil {
					return
				}
				dctx, cancel := context.WithTimeout(ctx, 3*time.Second)
				conn, err := dialer(dctx, "tcp", net.JoinHostPort(targetIP, strconv.Itoa(port)))
				cancel()
				mu.Lock()
				switch {
				case err == nil:
					_ = conn.Close()
					res.Timeouts--
					res.Open = append(res.Open, port)
				case isConnRefusedErr(err):
					res.Timeouts--
					res.Refused++
				case isTimeoutErr(err):
					// still a timeout: keep it counted as one
				default:
					res.Timeouts--
					res.OtherErr++
				}
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	return res
}
