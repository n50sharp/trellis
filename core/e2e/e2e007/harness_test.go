//go:build e2e && privileged

// Privileged end-to-end acceptance suite for spec 007 (M2, join and trust): scenarios 1 to 14.
// Implements specs/007-m2-join-and-trust/spec.md ("Scenarios" 1-14, "Design decisions" 1-17),
// docs/spec/03-architecture.md (K4, K6, K12, K13, 8.6), and docs/spec/05-design.md (sections 2.2, 4, 7.1).
//
// Topology comes from environment variables:
//   - TRELLIS_E2E_AUTHKEY_FILE           pending tailnet auth key file (minions)
//   - TRELLIS_E2E_OVERLORD_AUTHKEY_FILE  overlord-tagged tailnet auth key file (overlord)
//   - TRELLIS_E2E_ROLE                   "overlord" (default on Linux) or "minion" (Windows/LXD minion)
//   - TRELLIS_E2E_OVERLORD_HOST          target overlord hostname when TRELLIS_E2E_ROLE=minion
//   - TRELLIS_E2E_RELEASE_DIR            output of scripts/release.sh, staged into the overlord get_dir
//   - TRELLIS_E2E_IMAGES                 comma-separated LXD images (default: Ubuntu LTS and Debian stable)
//   - TRELLIS_E2E_LXD                    "1" to run LXD container checks on Linux
//   - TRELLIS_E2E_COORD_URL              optional coordinator HTTP endpoint for cross-host minion runs
//   - TRELLIS_E2E_COORD_TOKEN_FILE       optional bearer token file for TRELLIS_E2E_COORD_URL
//   - TRELLIS_E2E_PIN_FILE               optional pre-exported pin JSON when running external minion
//   - TRELLIS_RELEASE_KEY_FILE           optional development release signing key for S14 verification
//
// Every node uses its own state dir and hostname prefix "trellis-test-"; every test cleans up
// processes, containers, uninstalls scripts, and logs tsnet nodes out so ephemeral nodes vanish.
package e2e007_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"tailscale.com/tsnet"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
)

const (
	e7HostPrefix    = "trellis-test-"
	e7DefaultLeaseS = 10
	e7DefaultHBS    = 2
	e7DefaultCredS  = 120
)

func TestMain(m *testing.M) {
	if os.Getenv("TRELLIS_E2E_COORDINATOR") == "1" {
		if err := runCoordinatorMain(); err != nil {
			fmt.Fprintf(os.Stderr, "e2e007 coordinator: %v\n", err)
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

type e7Env struct {
	repoRoot          string
	policyDir         string
	auxDir            string
	trellisdExe       string
	bootExe           string
	nodeExe           string
	role              string // "overlord" or "minion"
	minionAuthFile    string
	overlordKeyFile   string
	overlordHost      string
	releaseDir        string
	releaseKeyFile    string
	releasePubKeyFile string
	images            []string
	pinFile           string
	coord             *coordClient
}

func resolveE7Env(t *testing.T) e7Env {
	t.Helper()
	repoRoot := findRepoRoot(t)
	archDir := "amd64"
	if runtime.GOARCH == "arm64" {
		archDir = "arm64"
	}
	platDir := runtime.GOOS + "-" + archDir

	var trellisdExe, bootExe string
	var candidates []string
	if v := strings.TrimSpace(os.Getenv("TRELLIS_E2E_BIN_DIR")); v != "" {
		candidates = append(candidates, v)
	}
	candidates = append(candidates, filepath.Join(repoRoot, "bin", platDir))
	for _, dir := range candidates {
		td := filepath.Join(dir, "trellisd"+exeSuffix())
		bt := filepath.Join(dir, "trellis-boot"+exeSuffix())
		if _, err := os.Stat(td); err == nil {
			trellisdExe = td
			if _, berr := os.Stat(bt); berr == nil {
				bootExe = bt
			}
			break
		}
	}
	if trellisdExe == "" {
		coreDir := filepath.Join(repoRoot, "core")
		if _, err := os.Stat(filepath.Join(coreDir, "go.mod")); err != nil {
			t.Fatalf("trellisd not found in %v and core/go.mod missing", candidates)
		}
		buildDir := makeTempRoot(t, "trellis-test-e7-bin-")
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
	if bootExe == "" {
		for _, dir := range candidates {
			bt := filepath.Join(dir, "trellis-boot"+exeSuffix())
			if _, err := os.Stat(bt); err == nil {
				bootExe = bt
				break
			}
		}
	}

	nodeExe, _ := exec.LookPath("node")
	if nodeExe != "" {
		if resolved, err := filepath.EvalSymlinks(nodeExe); err == nil {
			nodeExe = resolved
		}
	}

	auxDir := strings.TrimSpace(os.Getenv("TRELLIS_E2E_AUX_DIR"))
	if auxDir == "" {
		auxDir = filepath.Join(repoRoot, "aux")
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

	return e7Env{
		repoRoot:          repoRoot,
		policyDir:         filepath.Join(repoRoot, "policy"),
		auxDir:            auxDir,
		trellisdExe:       trellisdExe,
		bootExe:           bootExe,
		nodeExe:           nodeExe,
		role:              role,
		minionAuthFile:    minionKey,
		overlordKeyFile:   overlordKey,
		overlordHost:      strings.TrimSpace(os.Getenv("TRELLIS_E2E_OVERLORD_HOST")),
		releaseDir:        strings.TrimSpace(os.Getenv("TRELLIS_E2E_RELEASE_DIR")),
		releaseKeyFile:    strings.TrimSpace(os.Getenv("TRELLIS_RELEASE_KEY_FILE")),
		releasePubKeyFile: strings.TrimSpace(os.Getenv("TRELLIS_RELEASE_PUBKEY_FILE")),
		images:            resolveLXDImages(),
		pinFile:           strings.TrimSpace(os.Getenv("TRELLIS_E2E_PIN_FILE")),
		coord:             cc,
	}
}

func resolveLXDImages() []string {
	if raw := strings.TrimSpace(os.Getenv("TRELLIS_E2E_IMAGES")); raw != "" {
		var out []string
		for _, p := range strings.Split(raw, ",") {
			if s := strings.TrimSpace(p); s != "" {
				out = append(out, s)
			}
		}
		if len(out) > 0 {
			return out
		}
	}
	return defaultLXDImages()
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
	return e7HostPrefix + tag + "-" + randHex(3)
}

// ---------------------------------------------------------------------------------------------------------
// Release /get staging helpers

// stageGetDir copies the release output directory and packaging/get installers into dstDir
// so the overlord's :4443/get/ serves install.sh, install.ps1, SHA256SUMS, .deb packages,
// windows-amd64 binaries, and policy/.
func stageGetDir(releaseDir, repoRoot, dstDir string) error {
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		return err
	}
	if releaseDir != "" {
		if err := copyTree(releaseDir, dstDir); err != nil {
			return fmt.Errorf("copy release dir %s: %w", releaseDir, err)
		}
		getSub := filepath.Join(releaseDir, "get")
		if info, err := os.Stat(getSub); err == nil && info.IsDir() {
			if err := copyTree(getSub, dstDir); err != nil {
				return fmt.Errorf("copy release get/ %s: %w", getSub, err)
			}
		}
	}
	if repoRoot != "" {
		pkgGet := filepath.Join(repoRoot, "packaging", "get")
		for _, name := range []string{"install.sh", "install.ps1"} {
			dst := filepath.Join(dstDir, name)
			if _, err := os.Stat(dst); errors.Is(err, os.ErrNotExist) {
				if b, err := os.ReadFile(filepath.Join(pkgGet, name)); err == nil {
					if err := os.WriteFile(dst, b, 0o644); err != nil {
						return err
					}
				}
			}
		}
	}
	return nil
}

func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		if rel == "." {
			return nil
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		mode := info.Mode().Perm()
		if mode == 0 {
			mode = 0o644
		}
		return os.WriteFile(target, b, mode)
	})
}

// ---------------------------------------------------------------------------------------------------------
// Install line and join argument parsing (never logs authkey or invite)

type parsedJoinArg struct {
	V               int    `json:"v"`
	GetURL          string `json:"get_url"`
	OverlordHost    string `json:"overlord_host"`
	OverlordNodeKey string `json:"overlord_node_key"`
	RealmID         string `json:"realm_id"`
	RealmPub        string `json:"realm_pub"`
	Epoch           int64  `json:"epoch"`
	SumsSHA256      string `json:"sums_sha256"`
	Invite          string `json:"invite"`
	AuthKey         string `json:"authkey"`
	OS              string `json:"os"`
}

var joinArgTokenRE = regexp.MustCompile(`t7\.[A-Za-z0-9_-]+`)

func extractJoinArg(line string) (string, parsedJoinArg, error) {
	m := joinArgTokenRE.FindString(line)
	if m == "" {
		return "", parsedJoinArg{}, fmt.Errorf("no t7.<base64url> join argument found in invite line")
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(m, "t7."))
	if err != nil {
		return "", parsedJoinArg{}, fmt.Errorf("decode join arg: %w", err)
	}
	var j parsedJoinArg
	if err := json.Unmarshal(raw, &j); err != nil {
		return "", parsedJoinArg{}, fmt.Errorf("unmarshal join arg: %w", err)
	}
	return m, j, nil
}

func redactInstallLine(line string) string {
	return joinArgTokenRE.ReplaceAllString(line, "t7.<REDACTED>")
}

func parseGetURLHostPort(getURL string) (host, port string, err error) {
	u, err := url.Parse(strings.TrimSpace(getURL))
	if err != nil {
		return "", "", err
	}
	host = u.Hostname()
	port = u.Port()
	if port == "" {
		if u.Scheme == "https" {
			port = "443"
		} else {
			port = fleetd.PortFrontDoor
		}
	}
	if host == "" {
		return "", "", fmt.Errorf("empty host in get_url %q", getURL)
	}
	return host, port, nil
}

// ---------------------------------------------------------------------------------------------------------
// Managed trellisd fleet node

type nodeSpec struct {
	name            string
	role            string // "overlord" | "minion"
	hostname        string // passed to [fleet].hostname (must start with trellis-test-)
	authKeyFile     string
	heartbeatS      int
	leaseS          int
	credTTLS        int
	keyRotateDays   int
	maxObjectMB     int
	requireCred     bool
	getDir          string
	forceRealm      bool
	nodeID          string
	noPolicy        bool
	customPolicyDir string
	fleetDisabled   bool
	nodeExe         string
}

type fleetNode struct {
	t           *testing.T
	env         e7Env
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
	getDir      string
	auxEP       string
	adminEP     string

	mu   sync.Mutex
	proc *managedProc
}

func newFleetNode(t *testing.T, env e7Env, spec nodeSpec) *fleetNode {
	t.Helper()
	if !strings.HasPrefix(spec.hostname, e7HostPrefix) {
		spec.hostname = e7HostPrefix + spec.hostname
	}
	if spec.heartbeatS <= 0 {
		spec.heartbeatS = e7DefaultHBS
	}
	if spec.leaseS <= 0 {
		spec.leaseS = e7DefaultLeaseS
	}
	if spec.credTTLS <= 0 {
		spec.credTTLS = e7DefaultCredS
	}
	if spec.keyRotateDays <= 0 {
		spec.keyRotateDays = 90
	}
	if spec.maxObjectMB <= 0 {
		spec.maxObjectMB = 64
	}
	if spec.nodeID == "" {
		spec.nodeID = "n-" + spec.hostname
	}
	root := makeTempRoot(t, "trellis-test-e7-"+spec.name+"-")
	getDir := spec.getDir
	if getDir == "" {
		getDir = filepath.Join(root, "get")
	}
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
		getDir:      getDir,
		auxEP:       endpointFor(t, root, spec.name+"-aux"),
		adminEP:     endpointFor(t, root, spec.name+"-admin"),
	}
	for _, d := range []string{n.stateDir, n.homesDir, n.wsDir, n.archiveDir, n.releaseRoot, n.getDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	// Agent OS users must traverse the homes and workspaces roots (accounts refuses a 0700 parent), so these two
	// stay world-traversable; state stays 0700.
	for _, d := range []string{n.homesDir, n.wsDir} {
		if err := os.Chmod(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	// A minion needs its tailnet auth key where the core reads it (<state>/fleetd/authkey) unless the caller
	// already placed one (the join scenarios stage their own copy plus the invite).
	if spec.role == "minion" && n.spec.authKeyFile == "" && env.minionAuthFile != "" {
		fleetdDir := filepath.Join(n.stateDir, "fleetd")
		if err := os.MkdirAll(fleetdDir, 0o700); err != nil {
			t.Fatal(err)
		}
		raw, err := os.ReadFile(env.minionAuthFile)
		if err != nil {
			t.Fatalf("read minion authkey file: %v", err)
		}
		dst := filepath.Join(fleetdDir, "authkey")
		mustWriteFile(t, dst, raw)
		n.spec.authKeyFile = dst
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
	if n.spec.fleetDisabled {
		b.WriteString("enabled = false\n")
		mustWriteFile(t, n.coreConfig, []byte(b.String()))
		return
	}
	b.WriteString("enabled = true\n")
	fmt.Fprintf(&b, "heartbeat_s = %d\n", n.spec.heartbeatS)
	fmt.Fprintf(&b, "lease_s = %d\n", n.spec.leaseS)
	fmt.Fprintf(&b, "cred_ttl_s = %d\n", n.spec.credTTLS)
	fmt.Fprintf(&b, "key_rotate_days = %d\n", n.spec.keyRotateDays)
	fmt.Fprintf(&b, "max_object_mb = %d\n", n.spec.maxObjectMB)
	fmt.Fprintf(&b, "require_cred = %t\n", n.spec.requireCred)
	fmt.Fprintf(&b, "hostname = %q\n", n.spec.hostname)
	if n.spec.authKeyFile != "" {
		fmt.Fprintf(&b, "authkey_file = %q\n", n.spec.authKeyFile)
	}
	if n.spec.role == "overlord" && n.getDir != "" {
		fmt.Fprintf(&b, "get_dir = %q\n", n.getDir)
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
	if !n.spec.noPolicy {
		pdir := n.env.policyDir
		if n.spec.customPolicyDir != "" {
			pdir = n.spec.customPolicyDir
		}
		args = append(args, "--policy", pdir)
	}
	if n.spec.nodeExe != "" {
		args = append(args, "--node", n.spec.nodeExe)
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
	// `trellisd node invite` serves the install line from <release root>/get when get_dir is unset, so the CLI
	// needs the same release root the node was started with.
	if n.releaseRoot != "" {
		args = append(args, "--release-root", n.releaseRoot)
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

func (n *fleetNode) nodeInvite(t *testing.T, osName string) string {
	t.Helper()
	args := append([]string{"node", "invite", "--os", osName}, n.commonCLIArgs(true)...)
	// The install line embeds the pending tailnet auth key (spec 007 decision 4/5), read by path.
	if n.env.minionAuthFile != "" {
		args = append(args, "--authkey-file", n.env.minionAuthFile)
	}
	return strings.TrimSpace(n.mustCLI(t, args...))
}

func (n *fleetNode) nodeApprove(t *testing.T, nodeID string) {
	t.Helper()
	args := append([]string{"node", "approve", nodeID}, n.commonCLIArgs(true)...)
	n.mustCLI(t, args...)
}

func (n *fleetNode) nodeRevoke(t *testing.T, nodeID string) {
	t.Helper()
	args := append([]string{"node", "revoke", nodeID}, n.commonCLIArgs(true)...)
	n.mustCLI(t, args...)
}

func (n *fleetNode) nodeScopeAdd(t *testing.T, nodeID, scope string) {
	t.Helper()
	args := append([]string{"node", "scope", nodeID, "add", scope}, n.commonCLIArgs(true)...)
	n.mustCLI(t, args...)
}

func (n *fleetNode) nodeRotateKey(t *testing.T) {
	t.Helper()
	args := append([]string{"node", "rotate-key"}, n.commonCLIArgs(true)...)
	n.mustCLI(t, args...)
}

func (n *fleetNode) nodeList(t *testing.T) string {
	t.Helper()
	args := append([]string{"node", "list"}, n.commonCLIArgs(true)...)
	return n.mustCLI(t, args...)
}

func (n *fleetNode) nodeListJSON(t *testing.T) []registry.Node {
	t.Helper()
	args := append([]string{"node", "list", "--json"}, n.commonCLIArgs(true)...)
	out := n.mustCLI(t, args...)
	var nodes []registry.Node
	if err := json.Unmarshal([]byte(out), &nodes); err != nil {
		var wrap struct {
			Nodes []registry.Node `json:"nodes"`
		}
		if werr := json.Unmarshal([]byte(out), &wrap); werr != nil {
			t.Fatalf("decode node list --json %q: %v", out, err)
		}
		return wrap.Nodes
	}
	return nodes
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

func (n *fleetNode) ctlStatus(t *testing.T) string {
	t.Helper()
	args := []string{
		"ctl", "status", "--text",
		"--state-dir", n.stateDir,
		"--release-root", n.releaseRoot,
		"--homes-dir", n.homesDir,
		"--workspaces-dir", n.wsDir,
		"--archive-dir", n.archiveDir,
		endpointFlag(), n.auxEP,
	}
	return n.mustCLI(t, args...)
}

func (n *fleetNode) ctlStop(t *testing.T, killInflight, clear bool) string {
	t.Helper()
	args := []string{"ctl", "stop", "--state-dir", n.stateDir}
	if killInflight {
		args = append(args, "--kill-inflight")
	}
	if clear {
		args = append(args, "--clear")
	}
	return n.mustCLI(t, args...)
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

func (n *fleetNode) rpcNodeList(t *testing.T) []registry.Node {
	t.Helper()
	raw, err := n.adminCall("node.list", map[string]any{})
	if err != nil {
		t.Fatalf("%s node.list: %v", n.spec.name, err)
	}
	var wrap struct {
		Nodes []registry.Node `json:"nodes"`
	}
	if err := json.Unmarshal(raw, &wrap); err == nil && wrap.Nodes != nil {
		return wrap.Nodes
	}
	var nodes []registry.Node
	if err := json.Unmarshal(raw, &nodes); err != nil {
		t.Fatalf("decode node.list %s: %v", string(raw), err)
	}
	return nodes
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

func (n *fleetNode) sendObject(to, ref string) (json.RawMessage, error) {
	return n.adminCall("fleet.send_object", map[string]any{
		"to":  to,
		"ref": ref,
	})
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

// joinViaInvite pairs a fresh minion using the spec 007 join protocol (realm pin + invite + authkey).
func joinViaInvite(t *testing.T, env e7Env, ov *fleetNode, mnSpec nodeSpec) *fleetNode {
	t.Helper()
	line := ov.nodeInvite(t, runtime.GOOS)
	_, jarg, err := extractJoinArg(line)
	if err != nil {
		t.Fatalf("parse invite line: %v", err)
	}
	if mnSpec.name == "" {
		mnSpec.name = "mn"
	}
	mnSpec.role = "minion"
	if mnSpec.hostname == "" {
		mnSpec.hostname = testHostname("mn")
	}
	mn := newFleetNode(t, env, mnSpec)
	// Copy authkey into state/fleetd/authkey so core deletes it after login.
	authBytes, err := os.ReadFile(env.minionAuthFile)
	if err != nil {
		t.Fatalf("read minion authkey file: %v", err)
	}
	fleetdDir := filepath.Join(mn.stateDir, "fleetd")
	if err := os.MkdirAll(fleetdDir, 0o700); err != nil {
		t.Fatal(err)
	}
	authCopy := filepath.Join(fleetdDir, "authkey")
	mustWriteFile(t, authCopy, authBytes)
	mn.spec.authKeyFile = authCopy
	mn.writeCoreConfig(t)
	if jarg.Invite != "" {
		mustWriteFile(t, filepath.Join(fleetdDir, "invite"), []byte(jarg.Invite+"\n"))
	}
	pinPath := filepath.Join(fleetdDir, "pin.json")
	pinJSON, _ := json.Marshal(map[string]any{
		"realm_id":          jarg.RealmID,
		"realm_pub":         jarg.RealmPub,
		"epoch":             jarg.Epoch,
		"overlord_node_key": jarg.OverlordNodeKey,
		"overlord_host":     jarg.OverlordHost,
	})
	mustWriteFile(t, pinPath, pinJSON)
	mn.pinRealm(t, pinPath, false)
	mn.start(t)
	waitMinionLinkUpWithOverlord(t, mn, ov, 60*time.Second)
	return mn
}

// pairMinionJoined starts an overlord (or uses coordinator on Windows) and joins a minion via invite.
func pairMinionJoined(t *testing.T, env e7Env, ovMod, mnMod func(*nodeSpec)) (ov, mn *fleetNode, ovRealmID, ovNodeKey string) {
	t.Helper()
	if env.role == "minion" {
		if env.coord == nil {
			t.Skip("requires TRELLIS_E2E_COORD_URL or TRELLIS_E2E_ROLE=overlord")
		}
		sp := nodeSpec{
			name:        "mn",
			role:        "minion",
			hostname:    testHostname("winmn"),
			heartbeatS:  e7DefaultHBS,
			leaseS:      e7DefaultLeaseS,
			credTTLS:    e7DefaultCredS,
			requireCred: true,
		}
		if mnMod != nil {
			mnMod(&sp)
		}
		ovInfo := env.coord.ensureOverlord(t, sp.heartbeatS, sp.leaseS, sp.credTTLS, sp.requireCred, env.overlordHost)
		line := env.coord.nodeInvite(t, "windows")
		_, jarg, err := extractJoinArg(line)
		if err != nil {
			t.Fatalf("parse coordinator invite: %v", err)
		}
		mn = newFleetNode(t, env, sp)
		authBytes, err := os.ReadFile(env.minionAuthFile)
		if err != nil {
			t.Fatalf("read minion authkey file: %v", err)
		}
		fleetdDir := filepath.Join(mn.stateDir, "fleetd")
		if err := os.MkdirAll(fleetdDir, 0o700); err != nil {
			t.Fatal(err)
		}
		authCopy := filepath.Join(fleetdDir, "authkey")
		mustWriteFile(t, authCopy, authBytes)
		mn.spec.authKeyFile = authCopy
		mn.writeCoreConfig(t)
		if jarg.Invite != "" {
			mustWriteFile(t, filepath.Join(fleetdDir, "invite"), []byte(jarg.Invite+"\n"))
		}
		pinPath := filepath.Join(fleetdDir, "pin.json")
		pinJSON, _ := json.Marshal(map[string]any{
			"realm_id":          jarg.RealmID,
			"realm_pub":         jarg.RealmPub,
			"epoch":             jarg.Epoch,
			"overlord_node_key": jarg.OverlordNodeKey,
			"overlord_host":     jarg.OverlordHost,
		})
		mustWriteFile(t, pinPath, pinJSON)
		mn.pinRealm(t, pinPath, false)
		mn.start(t)
		waitMinionLinkUp(t, mn, 60*time.Second)
		return nil, mn, ovInfo.RealmID, ovInfo.NodeKey
	}

	ovSpec := nodeSpec{
		name:        "ov",
		role:        "overlord",
		hostname:    testHostname("ov"),
		authKeyFile: env.overlordKeyFile,
		heartbeatS:  e7DefaultHBS,
		leaseS:      e7DefaultLeaseS,
		credTTLS:    e7DefaultCredS,
		requireCred: true,
	}
	if ovMod != nil {
		ovMod(&ovSpec)
	}
	ov = newFleetNode(t, env, ovSpec)
	if env.releaseDir != "" {
		if err := stageGetDir(env.releaseDir, env.repoRoot, ov.getDir); err != nil {
			t.Fatalf("stage get_dir: %v", err)
		}
	}
	ov.start(t)
	waitUntil(t, 30*time.Second, "overlord active", func() bool {
		return ov.realmStatus(t).State == "active"
	})

	mnSpec := nodeSpec{
		name:        "mn",
		role:        "minion",
		hostname:    testHostname("mn"),
		heartbeatS:  ovSpec.heartbeatS,
		leaseS:      ovSpec.leaseS,
		credTTLS:    ovSpec.credTTLS,
		requireCred: ovSpec.requireCred,
	}
	if mnMod != nil {
		mnMod(&mnSpec)
	}
	mn = joinViaInvite(t, env, ov, mnSpec)
	ovSt := ov.realmStatus(t)
	return ov, mn, ovSt.RealmID, ovSt.NodeKey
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

func mustGenKey(t *testing.T) ed25519.PrivateKey {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return priv
}

func containsAllStrings(s string, subs ...string) bool {
	for _, sub := range subs {
		if !strings.Contains(s, sub) {
			return false
		}
	}
	return true
}

func measurePolicyDecideP99(t *testing.T, policyDir string) time.Duration {
	t.Helper()
	b, err := policy.LoadBundleFromDir(policyDir)
	if err != nil {
		t.Fatalf("LoadBundleFromDir(%s): %v", policyDir, err)
	}
	eng, err := policy.NewEngine(b)
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	var reqs []policy.Request
	files, _ := filepath.Glob(filepath.Join(policyDir, "golden", "*.json"))
	for _, f := range files {
		raw, rerr := os.ReadFile(f)
		if rerr != nil {
			continue
		}
		var tc struct {
			Bundle  string         `json:"bundle"`
			Request policy.Request `json:"request"`
		}
		if json.Unmarshal(raw, &tc) == nil && tc.Bundle == "" && tc.Request.Action != "" {
			reqs = append(reqs, tc.Request)
		}
	}
	if len(reqs) == 0 {
		reqs = []policy.Request{
			{Principal: "agent:coder", Action: "fs.write", Resource: policy.Resource{Type: "path", ID: "/ws/a.txt", Path: "/ws/a.txt"}, Context: policy.Context{Risk: 1, WorkspaceRoot: "/ws"}},
			{Principal: "agent:coder", Action: "fs.write", Resource: policy.Resource{Type: "path", ID: "/etc/passwd", Path: "/etc/passwd"}, Context: policy.Context{Risk: 2, WorkspaceRoot: "/ws"}},
			{Principal: "agent:coder", Action: "exec.run", Resource: policy.Resource{Type: "command", ID: "mkfs.ext4", Attrs: map[string]string{"argv": "mkfs.ext4 /dev/sdb"}}, Context: policy.Context{Risk: 1, WorkspaceRoot: "/ws"}},
			{Principal: "agent:coder", Action: "net.request", Resource: policy.Resource{Type: "host", ID: "127.0.0.1", Host: "127.0.0.1"}, Context: policy.Context{Risk: 2, WorkspaceRoot: "/ws"}},
		}
	}
	const n = 10000
	lat := make([]time.Duration, n)
	for i := range n {
		start := time.Now()
		_ = eng.Decide(reqs[i%len(reqs)])
		lat[i] = time.Since(start)
	}
	slices.Sort(lat)
	p50, p99, maxLat := lat[n/2], lat[n*99/100], lat[n-1]
	t.Logf("policy.Decide(%s) over %d requests (n=%d): p50=%v p99=%v max=%v", runtime.GOOS+"/"+runtime.GOARCH, len(reqs), n, p50, p99, maxLat)
	if p99 > 5*time.Millisecond {
		t.Fatalf("policy.Decide p99 = %v > 5ms (p50=%v max=%v)", p99, p50, maxLat)
	}
	return p99
}

func parseReleasePublicKey(raw []byte) (ed25519.PublicKey, error) {
	txt := strings.TrimSpace(string(raw))
	if txt == "" {
		return nil, errors.New("empty key")
	}
	if strings.Contains(txt, "-----BEGIN") {
		block, _ := pem.Decode([]byte(txt))
		if block == nil {
			return nil, errors.New("invalid PEM key")
		}
		if k, err := x509.ParsePKIXPublicKey(block.Bytes); err == nil {
			if pk, ok := k.(ed25519.PublicKey); ok {
				return pk, nil
			}
		}
		return parseReleasePrivateKeyPub(raw)
	}
	if b, err := hex.DecodeString(txt); err == nil && len(b) == ed25519.PublicKeySize {
		return ed25519.PublicKey(b), nil
	}
	if b, err := base64.StdEncoding.DecodeString(txt); err == nil && len(b) == ed25519.PublicKeySize {
		return ed25519.PublicKey(b), nil
	}
	return nil, errors.New("unrecognized Ed25519 public key format")
}

func parseReleasePrivateKeyPub(raw []byte) (ed25519.PublicKey, error) {
	txt := strings.TrimSpace(string(raw))
	if txt == "" {
		return nil, errors.New("empty key")
	}
	if strings.Contains(txt, "-----BEGIN") {
		block, _ := pem.Decode([]byte(txt))
		if block == nil {
			return nil, errors.New("invalid PEM key")
		}
		k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
		if err != nil {
			return nil, err
		}
		ek, ok := k.(ed25519.PrivateKey)
		if !ok {
			return nil, errors.New("PEM key is not Ed25519")
		}
		return ek.Public().(ed25519.PublicKey), nil
	}
	if b, err := hex.DecodeString(txt); err == nil {
		switch len(b) {
		case ed25519.SeedSize:
			return ed25519.NewKeyFromSeed(b).Public().(ed25519.PublicKey), nil
		case ed25519.PrivateKeySize:
			return ed25519.PrivateKey(b).Public().(ed25519.PublicKey), nil
		}
	}
	if b, err := base64.StdEncoding.DecodeString(txt); err == nil {
		switch len(b) {
		case ed25519.SeedSize:
			return ed25519.NewKeyFromSeed(b).Public().(ed25519.PublicKey), nil
		case ed25519.PrivateKeySize:
			return ed25519.PrivateKey(b).Public().(ed25519.PublicKey), nil
		}
	}
	return nil, errors.New("unrecognized Ed25519 private key format")
}
