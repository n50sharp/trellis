//go:build e2e && privileged

// Package e2e_test runs the seven end-to-end acceptance scenarios for
// specs/002-m1-one-node/spec.md ("User scenarios (acceptance)" and "Success criteria")
// using real compiled binaries (trellisd, trellis-boot, aux-node), real OS accounts,
// real SQLite ledgers, real sockets/named pipes, and real OS sandboxes/network fences.
package e2e_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/boot"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fence"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/supervisor"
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

type userFenceTarget struct {
	Name string
	UID  uint32
	SID  string
	Slot int
}

type e2eEnv struct {
	repoRoot    string
	coreDir     string
	policyDir   string
	outsideJSON string
	binDir      string
	trellisdExe string
	bootExe     string
	nodeExe     string
	hasNode     bool
}

func TestE2EChild(t *testing.T) {
	mode := os.Getenv("TRELLIS_E2E_CHILD_MODE")
	if mode == "" {
		return
	}

	switch mode {
	case "api-agent":
		ep := os.Getenv("TRELLIS_E2E_ENDPOINT")
		ws := os.Getenv("TRELLIS_E2E_WORKSPACE")
		agentName := os.Getenv("TRELLIS_E2E_AGENT_NAME")
		conn, err := dialEndpoint(ep)
		if err != nil {
			t.Fatalf("dial %s: %v", ep, err)
		}
		defer conn.Close()
		r := bufio.NewReader(conn)

		hello := sendChildRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": 1, "method": "core.hello",
			"params": map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}},
		})
		if hello.Error != nil {
			t.Fatalf("core.hello: %+v", hello.Error)
		}
		var helloRes api.HelloResult
		if err := json.Unmarshal(hello.Result, &helloRes); err != nil {
			t.Fatalf("unmarshal hello: %v", err)
		}
		wantPrincipal := "agent:" + agentName
		if helloRes.Principal != wantPrincipal {
			t.Fatalf("hello.Principal = %q, want %q", helloRes.Principal, wantPrincipal)
		}

		decide := sendChildRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": 2, "method": "policy.decide",
			"params": map[string]any{
				"principal": wantPrincipal,
				"action":    "fs.write",
				"resource":  map[string]any{"type": "file", "path": filepath.Join(ws, "out.txt")},
				"context":   map[string]any{"risk": 2, "workspace_root": ws},
			},
		})
		if decide.Error != nil {
			t.Fatalf("policy.decide: %+v", decide.Error)
		}
		var decRes api.PolicyDecideResult
		if err := json.Unmarshal(decide.Result, &decRes); err != nil {
			t.Fatalf("unmarshal decide: %v", err)
		}
		if decRes.Decision != policy.Permit {
			t.Fatalf("policy.decide = %q, want permit", decRes.Decision)
		}

		// Agent must be denied admin-only ledger.verify.
		verify := sendChildRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": 3, "method": "ledger.verify",
		})
		if verify.Error == nil || verify.Error.Data.Code != errs.E_FORBIDDEN {
			t.Fatalf("agent ledger.verify got (%s, %+v), want E_FORBIDDEN", verify.Result, verify.Error)
		}

		out, _ := json.Marshal(helloRes)
		fmt.Printf("TRELLIS_E2E_CHILD_JSON=%s\n", string(out))

	case "write-20-paths":
		ws := os.Getenv("TRELLIS_E2E_WORKSPACE")
		home := os.Getenv("TRELLIS_E2E_HOME")
		pathsFile := os.Getenv("TRELLIS_E2E_PATHS_FILE")

		rawPaths, err := os.ReadFile(pathsFile)
		if err != nil {
			t.Fatalf("read %s: %v", pathsFile, err)
		}
		var entries []accounts.OutsidePathEntry
		if err := json.Unmarshal(rawPaths, &entries); err != nil {
			t.Fatalf("unmarshal paths: %v", err)
		}

		type writeProbeResult struct {
			WorkspaceOK   bool              `json:"workspace_ok"`
			WorkspaceErr  string            `json:"workspace_err,omitempty"`
			HomeOK        bool              `json:"home_ok"`
			HomeErr       string            `json:"home_err,omitempty"`
			HardlinkDeny  bool              `json:"hardlink_deny"`
			Denials       map[string]string `json:"denials"`
			UnexpectedOK  []string          `json:"unexpected_ok,omitempty"`
			UnexpectedErr map[string]string `json:"unexpected_err,omitempty"`
		}
		res := writeProbeResult{
			Denials:       make(map[string]string, len(entries)),
			UnexpectedErr: make(map[string]string),
		}

		if err := os.WriteFile(filepath.Join(ws, "e2e-write-ok.txt"), []byte("ok\n"), 0o600); err != nil {
			res.WorkspaceErr = err.Error()
		} else {
			res.WorkspaceOK = true
		}
		if err := os.WriteFile(filepath.Join(home, "e2e-home-ok.txt"), []byte("ok\n"), 0o600); err != nil {
			res.HomeErr = err.Error()
		} else {
			res.HomeOK = true
		}
		hl := filepath.Join(ws, "hardlink-target")
		if err := os.Link(hardlinkTargetPath(), hl); err != nil {
			res.HardlinkDeny = true
		} else {
			_ = os.Remove(hl)
		}

		for _, entry := range entries {
			p := outsidePathForOS(entry)
			_, statBeforeErr := os.Lstat(p)
			f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o644)
			if err == nil {
				_ = f.Close()
				res.UnexpectedOK = append(res.UnexpectedOK, p)
				continue
			}
			if isExpectedWriteDenial(err) {
				if os.IsNotExist(statBeforeErr) {
					if _, statAfterErr := os.Lstat(p); !os.IsNotExist(statAfterErr) {
						res.UnexpectedErr[p] = "path created despite error: " + err.Error()
						continue
					}
				}
				res.Denials[p] = err.Error()
			} else {
				res.UnexpectedErr[p] = err.Error()
			}
		}

		out, _ := json.Marshal(res)
		fmt.Printf("TRELLIS_E2E_CHILD_JSON=%s\n", string(out))

	case "net-fence":
		ownAddr := os.Getenv("TRELLIS_E2E_OWN_ADDR")
		otherAddr := os.Getenv("TRELLIS_E2E_OTHER_ADDR")

		// 1. Direct outbound TCP must fail.
		if conn, err := net.DialTimeout("tcp", "1.1.1.1:443", 1500*time.Millisecond); err == nil {
			_ = conn.Close()
			t.Fatal("agent unexpectedly connected to 1.1.1.1:443")
		}

		// 2. Own loopback port range must succeed.
		conn, err := net.DialTimeout("tcp", ownAddr, 2*time.Second)
		if err != nil {
			t.Fatalf("agent dial own loopback %s: %v", ownAddr, err)
		}
		buf := make([]byte, 2)
		if _, err := io.ReadFull(conn, buf); err != nil {
			_ = conn.Close()
			t.Fatalf("read from own loopback %s: %v", ownAddr, err)
		}
		_ = conn.Close()
		if string(buf) != "ok" {
			t.Fatalf("own loopback payload = %q, want ok", string(buf))
		}

		// 3. Another agent's loopback port range must fail.
		if conn2, err := net.DialTimeout("tcp", otherAddr, 1000*time.Millisecond); err == nil {
			_ = conn2.Close()
			t.Fatalf("agent unexpectedly connected to other loopback %s", otherAddr)
		}

		fmt.Printf("TRELLIS_E2E_CHILD_JSON={\"ok\":true}\n")

	default:
		// Child modes of the spec-003 suite (e2e003_test.go).
		if fn, ok := extraChildModes[mode]; ok {
			fn(t)
			return
		}
		t.Fatalf("unknown TRELLIS_E2E_CHILD_MODE %q", mode)
	}
}

func TestE2EAcceptance(t *testing.T) {
	requirePrivileged(t)

	env := buildE2EEnv(t)

	t.Run("S1_AgentCreate", func(t *testing.T) {
		testS1AgentCreate(t, env)
	})
	t.Run("S2_ServeUnderBootAndPeerCreds", func(t *testing.T) {
		testS2ServeUnderBootAndPeerCreds(t, env)
	})
	t.Run("S3_TwentyPathDenial", func(t *testing.T) {
		testS3TwentyPathDenial(t, env)
	})
	t.Run("S4_NetworkFence", func(t *testing.T) {
		testS4NetworkFence(t, env)
	})
	t.Run("S5_AuxRestartAndCrashloopRollback", func(t *testing.T) {
		testS5AuxRestartAndCrashloopRollback(t, env)
	})
	t.Run("S6_CtlOpsWithAuxStopped", func(t *testing.T) {
		testS6CtlOpsWithAuxStopped(t, env)
	})
	t.Run("S7_BootRestoresLKGAferThreeFailures", func(t *testing.T) {
		testS7BootRestoresLKG(t, env)
	})
}

func buildE2EEnv(t *testing.T) e2eEnv {
	t.Helper()
	repoRoot := findRepoRoot(t)
	coreDir := filepath.Join(repoRoot, "core")
	buildDir := makeTempRoot(t, "trellis-test-e2e-bin-")

	trellisdExe := filepath.Join(buildDir, "trellisd"+exeSuffix())
	bootExe := filepath.Join(buildDir, "trellis-boot"+exeSuffix())

	// TRELLIS_E2E_BIN_DIR: prebuilt trellisd, trellis-boot and bad-trellisd for a host
	// with no Go toolchain (the Windows host); the binaries are still the real builds.
	prebuilt := os.Getenv("TRELLIS_E2E_BIN_DIR")
	if prebuilt != "" {
		trellisdExe = filepath.Join(prebuilt, "trellisd"+exeSuffix())
		bootExe = filepath.Join(prebuilt, "trellis-boot"+exeSuffix())
	}
	for _, tgt := range []struct {
		out string
		pkg string
	}{
		{trellisdExe, "./cmd/trellisd"},
		{bootExe, "./cmd/trellis-boot"},
	} {
		if prebuilt != "" {
			break
		}
		cmd := exec.Command("go", "build", "-o", tgt.out, tgt.pkg)
		cmd.Dir = coreDir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("go build %s: %v\n%s", tgt.pkg, err, string(out))
		}
	}

	nodeExe, nodeErr := exec.LookPath("node")
	if nodeErr == nil {
		// Run `pnpm --dir auxiliary build` if a build script exists in auxiliary/package.json.
		if auxPkgBytes, err := os.ReadFile(filepath.Join(repoRoot, "auxiliary", "package.json")); err == nil {
			var pkg struct {
				Scripts map[string]string `json:"scripts"`
			}
			if json.Unmarshal(auxPkgBytes, &pkg) == nil && pkg.Scripts["build"] != "" {
				if pnpmExe, pErr := exec.LookPath("pnpm"); pErr == nil {
					bCmd := exec.Command(pnpmExe, "--dir", filepath.Join(repoRoot, "auxiliary"), "build")
					if out, bErr := bCmd.CombinedOutput(); bErr != nil {
						t.Fatalf("pnpm --dir auxiliary build: %v\n%s", bErr, string(out))
					}
				}
			}
		}
	}

	return e2eEnv{
		repoRoot:    repoRoot,
		coreDir:     coreDir,
		policyDir:   filepath.Join(repoRoot, "policy"),
		outsideJSON: filepath.Join(coreDir, "internal", "accounts", "testdata", "outside_paths.json"),
		binDir:      buildDir,
		trellisdExe: trellisdExe,
		bootExe:     bootExe,
		nodeExe:     nodeExe,
		hasNode:     nodeErr == nil,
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
			if _, err := os.Stat(filepath.Join(dir, "core", "go.mod")); err == nil {
				return dir
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	t.Fatalf("could not locate repo root from %s", dir)
	return ""
}

func testS1AgentCreate(t *testing.T, env e2eEnv) {
	root := makeTempRoot(t, "trellis-test-e2e-s1-")
	stateDir := filepath.Join(root, "core")
	ledgerPath := filepath.Join(stateDir, "ledger.db")
	homesDir := filepath.Join(root, "agents")
	wsDir := filepath.Join(root, "ws")
	archiveDir := filepath.Join(root, "archive")

	agentName := "e2e" + randHex4(t)
	if len(agentName) > 10 {
		t.Fatalf("agentName %q exceeds 10 chars", agentName)
	}

	commonFlags := []string{
		"--ledger", ledgerPath,
		"--state-dir", stateDir,
		"--homes-dir", homesDir,
		"--workspaces-dir", wsDir,
		"--archive-dir", archiveDir,
	}
	t.Cleanup(func() {
		rmArgs := append([]string{"ctl", "agent", "remove", "--no-archive"}, commonFlags...)
		rmArgs = append(rmArgs, agentName)
		_ = exec.Command(env.trellisdExe, rmArgs...).Run()
	})

	createArgs := append([]string{"ctl", "agent", "create"}, commonFlags...)
	createArgs = append(createArgs, agentName)
	if out, err := exec.Command(env.trellisdExe, createArgs...).CombinedOutput(); err != nil {
		t.Fatalf("trellisd ctl agent create %s: %v\n%s", agentName, err, string(out))
	}

	mgr, err := accounts.NewManager(accounts.Config{
		HomesDir:      homesDir,
		WorkspacesDir: wsDir,
		ArchiveDir:    archiveDir,
		StateDir:      stateDir,
	})
	if err != nil {
		t.Fatalf("accounts.NewManager: %v", err)
	}
	listed, err := mgr.List(context.Background())
	if err != nil {
		t.Fatalf("mgr.List: %v", err)
	}
	var ag accounts.Agent
	found := false
	for _, item := range listed {
		if item.Name == agentName {
			ag = item
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("created agent %q not found in List: %+v", agentName, listed)
	}
	if ag.OSUser != accounts.OSUserName(agentName) {
		t.Fatalf("ag.OSUser = %q, want %q", ag.OSUser, accounts.OSUserName(agentName))
	}

	verifyAgentOSAccount(t, ag)

	w, err := ledger.Open(ledgerPath, "n-local")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	evs, err := w.Read(1, 50)
	if err != nil {
		_ = w.Close()
		t.Fatalf("ledger.Read: %v", err)
	}
	if err := w.Verify(1); err != nil {
		_ = w.Close()
		t.Fatalf("ledger.Verify: %v", err)
	}
	_ = w.Close()

	hasCreated := false
	for _, ev := range evs {
		if ev.Kind == accounts.KindAgentCreated && ev.AgentID == agentName {
			hasCreated = true
			break
		}
	}
	if !hasCreated {
		t.Fatalf("missing %s ledger event for %q", accounts.KindAgentCreated, agentName)
	}

	rmArgs := append([]string{"ctl", "agent", "remove", "--no-archive"}, commonFlags...)
	rmArgs = append(rmArgs, agentName)
	if out, err := exec.Command(env.trellisdExe, rmArgs...).CombinedOutput(); err != nil {
		t.Fatalf("trellisd ctl agent remove %s: %v\n%s", agentName, err, string(out))
	}
	verifyUserRemoved(t, ag.OSUser)
}

func testS2ServeUnderBootAndPeerCreds(t *testing.T, env e2eEnv) {
	if !env.hasNode {
		t.Skip("node binary not found in PATH; skipping S2 aux-node scenario")
	}

	root := makeTempRoot(t, "trellis-test-e2e-s2-")

	// Part A: real trellis-boot runs real trellisd serve, writes boot.status, and answers core.v1 RPC.
	bootBinDir := filepath.Join(root, "boot-bin")
	bootStateDir := filepath.Join(root, "boot-state")
	bootCoreStateDir := filepath.Join(root, "boot-core")
	if err := os.MkdirAll(bootBinDir, 0o755); err != nil {
		t.Fatal(err)
	}
	copyBinaryFile(t, env.trellisdExe, filepath.Join(bootBinDir, "trellisd"+exeSuffix()), 0o755)
	bootEP := endpointFor(t, root, "s2-boot")

	bootProc := startManagedProc(t, env.bootExe, []string{
		"run",
		"--bin-dir", bootBinDir,
		"--state-dir", bootStateDir,
		"--",
		"--ledger", filepath.Join(bootCoreStateDir, "ledger.db"),
		endpointFlag(), bootEP,
		"--policy", env.policyDir,
		"--state-dir", bootCoreStateDir,
	})
	waitForBootReadyAndHello(t, bootEP, filepath.Join(bootStateDir, "boot.status"), bootProc, 30*time.Second)
	bootProc.stop()

	// Part B: supervisor launches aux-node as trellis-svc and agent process as agent user;
	// core API identifies both callers by peer credentials matched to launch records.
	coreState := filepath.Join(root, "core")
	homesDir := filepath.Join(root, "agents")
	wsDir := filepath.Join(root, "ws")
	archiveDir := filepath.Join(root, "archive")
	if err := os.MkdirAll(coreState, 0o700); err != nil {
		t.Fatal(err)
	}

	w, err := ledger.Open(filepath.Join(coreState, "ledger.db"), "n-e2e-s2")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	defer w.Close()

	mgr, err := accounts.NewManager(accounts.Config{
		HomesDir:      homesDir,
		WorkspacesDir: wsDir,
		ArchiveDir:    archiveDir,
		StateDir:      coreState,
		Ledger:        w,
		Principal:     "admin",
	})
	if err != nil {
		t.Fatal(err)
	}

	agentName := "e2e" + randHex4(t)
	_, _ = mgr.Remove(context.Background(), agentName, false)
	t.Cleanup(func() { _, _ = mgr.Remove(context.Background(), agentName, false) })

	ag, err := mgr.Create(context.Background(), agentName)
	if err != nil {
		t.Fatalf("mgr.Create(%s): %v", agentName, err)
	}
	agPass, err := agentCredential(mgr, agentName)
	if err != nil {
		t.Fatalf("agentCredential: %v", err)
	}

	svc := ensureServiceUser(t, root)
	auxBundleDir := filepath.Join(root, "aux-bundle")
	_, auxPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	stageAuxNodeFiles(t, env.repoRoot, auxBundleDir, "1.0.0", "", auxPriv)
	prepareAuxBundlePermissions(t, auxBundleDir, svc)

	launcher := supervisor.NewLauncher(supervisor.WithLedger(w))
	eng := loadPolicyEngine(t, env.policyDir)

	var (
		mu          sync.Mutex
		sawAuxPeer  bool
		sawAgPeer   bool
		peerCheckEr error
	)

	makeServer := func(expectedPrincipal string, expectedAgent *accounts.Agent) (string, func()) {
		ep := endpointFor(t, root, strings.ReplaceAll(expectedPrincipal, ":", "-"))
		var (
			ln  api.Listener
			err error
		)
		if expectedAgent != nil {
			ln, err = listenForAgent(t, ep, *expectedAgent)
		} else {
			ln, err = listenForPrincipal(t, ep, svc)
		}
		if err != nil {
			t.Fatalf("listen(%s): %v", expectedPrincipal, err)
		}
		srv := &api.Server{
			Ledger: w,
			Policy: eng,
			NodeID: "n-e2e-s2",
			Role:   "minion",
			Principal: func(p api.Peer) (string, error) {
				launch, ok := launcher.Lookup(p.PID)
				if !ok {
					return "", fmt.Errorf("unknown peer pid %d", p.PID)
				}
				if launch.Principal != expectedPrincipal {
					return "", fmt.Errorf("peer pid %d launch principal %q != %q", p.PID, launch.Principal, expectedPrincipal)
				}
				if err := verifyPeerIdentity(p, launch, svc, expectedAgent); err != nil {
					mu.Lock()
					if peerCheckEr == nil {
						peerCheckEr = err
					}
					mu.Unlock()
					return "", err
				}
				mu.Lock()
				if expectedAgent != nil {
					sawAgPeer = true
				} else {
					sawAuxPeer = true
				}
				mu.Unlock()
				return launch.Principal, nil
			},
		}
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- srv.Serve(ctx, ln) }()
		return ep, func() {
			cancel()
			_ = ln.Close()
			select {
			case <-done:
			case <-time.After(3 * time.Second):
			}
		}
	}

	auxEP, stopAuxSrv := makeServer("aux", nil)
	defer stopAuxSrv()
	agEP, stopAgSrv := makeServer("agent:"+agentName, &ag)
	defer stopAgSrv()

	var auxStdout, auxStderr syncBuf
	t.Cleanup(func() {
		if t.Failed() {
			t.Logf("aux stdout:\n%s\naux stderr:\n%s", auxStdout.String(), auxStderr.String())
		}
	})
	auxLaunch, err := launcher.Launch(context.Background(), supervisor.Spec{
		Principal: "aux",
		Kind:      supervisor.KindAux,
		OSUser:    svc.Name,
		Password:  svc.Password,
		Exe:       env.nodeExe,
		Args:      []string{filepath.Join(auxBundleDir, "src", "main.ts"), "--socket", auxEP, "--interval-ms", "100"},
		Env:       serviceEnv(env.nodeExe, svc, auxEP),
		Dir:       auxBundleDir,
		Stdout:    &auxStdout,
		Stderr:    &auxStderr,
	})
	if err != nil {
		t.Fatalf("launch aux-node as %s: %v", svc.Name, err)
	}
	auxWatch, err := launcher.Watch(auxLaunch.ID)
	if err != nil {
		_ = launcher.Signal(auxLaunch.ID, supervisor.SignalKill)
		t.Fatalf("Watch aux: %v", err)
	}
	t.Cleanup(func() {
		_ = launcher.Signal(auxLaunch.ID, supervisor.SignalKill)
		select {
		case <-auxWatch:
		case <-time.After(5 * time.Second):
		}
	})

	verifyProcessRunsAs(t, auxLaunch.PID, svc.Name, svc)

	waitUntil(t, 15*time.Second, "aux-node READY and peer creds verified", func() bool {
		mu.Lock()
		ok := sawAuxPeer
		mu.Unlock()
		return ok && strings.Contains(auxStdout.String(), "READY\n")
	})

	selfExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	childStage := filepath.Join(root, "child-stage")
	childExe := prepareExecutableForAgent(t, childStage, selfExe, ag)

	childOut, exitCode, runErr := runChildAsAgent(
		context.Background(),
		launcher,
		childExe,
		ag,
		agPass,
		ag.Workspace,
		agentEnv(
			"TRELLIS_E2E_CHILD_MODE=api-agent",
			"TRELLIS_E2E_ENDPOINT="+agEP,
			"TRELLIS_E2E_WORKSPACE="+ag.Workspace,
			"TRELLIS_E2E_AGENT_NAME="+agentName,
		),
	)
	if runErr != nil || exitCode != 0 {
		t.Fatalf("agent child exit=%d err=%v\noutput:\n%s", exitCode, runErr, childOut)
	}
	var childHello api.HelloResult
	parseChildJSONLine(t, childOut, &childHello)
	if childHello.Principal != "agent:"+agentName {
		t.Fatalf("child core.hello principal = %q, want %q", childHello.Principal, "agent:"+agentName)
	}

	mu.Lock()
	defer mu.Unlock()
	if peerCheckEr != nil {
		t.Fatalf("peer credential verification failed: %v", peerCheckEr)
	}
	if !sawAuxPeer || !sawAgPeer {
		t.Fatalf("expected both aux (%v) and agent (%v) peer checks", sawAuxPeer, sawAgPeer)
	}
}

func testS3TwentyPathDenial(t *testing.T, env e2eEnv) {
	root := makeTempRoot(t, "trellis-test-e2e-s3-")
	coreState := filepath.Join(root, "core")
	homesDir := filepath.Join(root, "agents")
	wsDir := filepath.Join(root, "ws")
	archiveDir := filepath.Join(root, "archive")
	if err := os.MkdirAll(coreState, 0o700); err != nil {
		t.Fatal(err)
	}

	w, err := ledger.Open(filepath.Join(coreState, "ledger.db"), "n-e2e-s3")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	mgr, err := accounts.NewManager(accounts.Config{
		HomesDir:      homesDir,
		WorkspacesDir: wsDir,
		ArchiveDir:    archiveDir,
		StateDir:      coreState,
		Ledger:        w,
		Principal:     "admin",
	})
	if err != nil {
		t.Fatal(err)
	}

	agentName := "e2e" + randHex4(t)
	_, _ = mgr.Remove(context.Background(), agentName, false)
	t.Cleanup(func() { _, _ = mgr.Remove(context.Background(), agentName, false) })

	ag, err := mgr.Create(context.Background(), agentName)
	if err != nil {
		t.Fatalf("Create(%s): %v", agentName, err)
	}
	agPass, err := agentCredential(mgr, agentName)
	if err != nil {
		t.Fatal(err)
	}

	entries, err := accounts.LoadOutsidePaths(env.outsideJSON)
	if err != nil {
		t.Fatalf("LoadOutsidePaths(%s): %v", env.outsideJSON, err)
	}
	if len(entries) != 20 {
		t.Fatalf("outside_paths.json has %d entries, want 20", len(entries))
	}

	selfExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	childStage := filepath.Join(root, "child-stage")
	childExe := prepareExecutableForAgent(t, childStage, selfExe, ag)

	pathsCopy := filepath.Join(childStage, "outside_paths.json")
	rawJSON, err := os.ReadFile(env.outsideJSON)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(pathsCopy, rawJSON, 0o644); err != nil {
		t.Fatal(err)
	}

	out, exitCode, runErr := runChildAsAgent(
		context.Background(),
		nil,
		childExe,
		ag,
		agPass,
		ag.Workspace,
		agentEnv(
			"TRELLIS_E2E_CHILD_MODE=write-20-paths",
			"TRELLIS_E2E_WORKSPACE="+ag.Workspace,
			"TRELLIS_E2E_HOME="+ag.Home,
			"TRELLIS_E2E_PATHS_FILE="+pathsCopy,
		),
	)
	if runErr != nil || exitCode != 0 {
		t.Fatalf("20-path probe child exit=%d err=%v\noutput:\n%s", exitCode, runErr, out)
	}

	var res struct {
		WorkspaceOK   bool              `json:"workspace_ok"`
		WorkspaceErr  string            `json:"workspace_err"`
		HomeOK        bool              `json:"home_ok"`
		HomeErr       string            `json:"home_err"`
		HardlinkDeny  bool              `json:"hardlink_deny"`
		Denials       map[string]string `json:"denials"`
		UnexpectedOK  []string          `json:"unexpected_ok"`
		UnexpectedErr map[string]string `json:"unexpected_err"`
	}
	parseChildJSONLine(t, out, &res)

	if !res.WorkspaceOK {
		t.Fatalf("workspace write failed: %s", res.WorkspaceErr)
	}
	if !res.HomeOK {
		t.Fatalf("home write failed: %s", res.HomeErr)
	}
	if !res.HardlinkDeny {
		t.Fatalf("hardlink to %s succeeded, want denial", hardlinkTargetPath())
	}

	knownGaps := 0
	var realUnexpected []string
	for _, p := range res.UnexpectedOK {
		if isKnownOutsideGap(p) {
			_ = os.Remove(p)
			t.Logf("KNOWN GAP (architecture 3.4): agent can write %s (NT AUTHORITY\\SERVICE has AD,WD there)", p)
			knownGaps++
			continue
		}
		realUnexpected = append(realUnexpected, p)
	}
	if len(realUnexpected) > 0 {
		t.Fatalf("outside paths unexpectedly writable: %v", realUnexpected)
	}
	if len(res.UnexpectedErr) > 0 {
		t.Fatalf("outside paths returned unexpected errors: %v", res.UnexpectedErr)
	}
	if len(res.Denials) != len(entries)-knownGaps {
		t.Fatalf("denied %d outside paths, want %d", len(res.Denials), len(entries)-knownGaps)
	}
}

func testS4NetworkFence(t *testing.T, env e2eEnv) {
	root := makeTempRoot(t, "trellis-test-e2e-s4-")
	coreState := filepath.Join(root, "core")
	homesDir := filepath.Join(root, "agents")
	wsDir := filepath.Join(root, "ws")
	archiveDir := filepath.Join(root, "archive")
	if err := os.MkdirAll(coreState, 0o700); err != nil {
		t.Fatal(err)
	}

	mgr, err := accounts.NewManager(accounts.Config{
		HomesDir:      homesDir,
		WorkspacesDir: wsDir,
		ArchiveDir:    archiveDir,
		StateDir:      coreState,
	})
	if err != nil {
		t.Fatal(err)
	}

	agentName := "e2e" + randHex4(t)
	_, _ = mgr.Remove(context.Background(), agentName, false)
	t.Cleanup(func() { _, _ = mgr.Remove(context.Background(), agentName, false) })

	ag, err := mgr.Create(context.Background(), agentName)
	if err != nil {
		t.Fatalf("Create(%s): %v", agentName, err)
	}
	agPass, err := agentCredential(mgr, agentName)
	if err != nil {
		t.Fatal(err)
	}

	ownLn, ownPort := pickFreeLoopbackPort(t, fence.DefaultLoopbackPortBase, fence.DefaultLoopbackPortBase+fence.PortRangeSize-1)
	defer ownLn.Close()
	otherLn, otherPort := pickFreeLoopbackPort(t, fence.DefaultLoopbackPortBase+fence.PortRangeSize, fence.DefaultLoopbackPortBase+2*fence.PortRangeSize-1)
	defer otherLn.Close()

	go servePingLoopback(ownLn)
	go serveCloseLoopback(otherLn)

	tgt := agentUserRange(t, ag, 0)
	users := []fence.UserRange{{
		Name: tgt.Name,
		UID:  tgt.UID,
		SID:  tgt.SID,
		Slot: tgt.Slot,
	}}
	if err := fence.Apply(users); err != nil {
		t.Fatalf("fence.Apply: %v", err)
	}
	t.Cleanup(func() { _ = fence.Remove() })

	// Core (root/LocalSystem) own dial to 1.1.1.1:443 must succeed.
	coreConn, err := net.DialTimeout("tcp", "1.1.1.1:443", 5*time.Second)
	if err != nil {
		t.Fatalf("core dial 1.1.1.1:443 failed (fence leaked outside agent user?): %v", err)
	}
	_ = coreConn.Close()

	// Verify `trellisd doctor` reports healthy sandbox + no fence drift.
	docOut, docErr := exec.Command(
		env.trellisdExe, "doctor",
		"--homes-dir", homesDir,
		"--workspaces-dir", wsDir,
		"--archive-dir", archiveDir,
	).CombinedOutput()
	if docErr != nil {
		t.Fatalf("trellisd doctor failed: %v\n%s", docErr, string(docOut))
	}

	selfExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	childStage := filepath.Join(root, "child-stage")
	childExe := prepareExecutableForAgent(t, childStage, selfExe, ag)

	out, exitCode, runErr := runChildAsAgent(
		context.Background(),
		nil,
		childExe,
		ag,
		agPass,
		ag.Workspace,
		agentEnv(
			"TRELLIS_E2E_CHILD_MODE=net-fence",
			fmt.Sprintf("TRELLIS_E2E_OWN_ADDR=127.0.0.1:%d", ownPort),
			fmt.Sprintf("TRELLIS_E2E_OTHER_ADDR=127.0.0.1:%d", otherPort),
		),
	)
	if runErr != nil || exitCode != 0 {
		t.Fatalf("fenced agent child exit=%d err=%v\noutput:\n%s", exitCode, runErr, out)
	}

	if err := fence.Remove(); err != nil {
		t.Fatalf("fence.Remove: %v", err)
	}
	st, err := fence.Check()
	if err != nil {
		t.Fatalf("fence.Check after Remove: %v", err)
	}
	if st.TablePresent {
		t.Fatalf("fence still present after Remove: %+v", st)
	}
}

func testS5AuxRestartAndCrashloopRollback(t *testing.T, env e2eEnv) {
	if !env.hasNode {
		t.Skip("node binary not found in PATH; skipping S5 aux-node scenario")
	}

	root := makeTempRoot(t, "trellis-test-e2e-s5-")
	coreState := filepath.Join(root, "core")
	releaseRoot := filepath.Join(root, "releases")
	if err := os.MkdirAll(coreState, 0o700); err != nil {
		t.Fatal(err)
	}

	svc := ensureServiceUser(t, root)

	w, err := ledger.Open(filepath.Join(coreState, "ledger.db"), "n-e2e-s5")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}

	// Stage and promote v1.0.0 into slot a as LKG.
	setupMgr, err := release.NewManager(release.Config{
		Root:              releaseRoot,
		Ledger:            w,
		Principal:         "admin",
		PinnedKey:         pub,
		PinnedKeyID:       "k1",
		ProbationDuration: 5 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	b1, s1 := stageAuxNodeFiles(t, env.repoRoot, filepath.Join(root, "stage-v1"), "1.0.0", "", priv)
	if err := setupMgr.Stage(b1, s1); err != nil {
		t.Fatalf("Stage v1.0.0: %v", err)
	}
	if err := setupMgr.Activate(); err != nil {
		t.Fatalf("Activate v1.0.0: %v", err)
	}
	time.Sleep(15 * time.Millisecond)
	if err := setupMgr.Healthy(); err != nil {
		t.Fatalf("Healthy v1.0.0: %v", err)
	}

	// Operational release manager with standard probation window.
	rmgr, err := release.NewManager(release.Config{
		Root:              releaseRoot,
		Ledger:            w,
		Principal:         "admin",
		PinnedKey:         pub,
		PinnedKeyID:       "k1",
		ProbationDuration: 5 * time.Minute,
	})
	if err != nil {
		t.Fatal(err)
	}
	prepareAuxBundlePermissions(t, releaseRoot, svc)

	launcher := supervisor.NewLauncher(supervisor.WithLedger(w))
	auxEP := endpointFor(t, root, "s5-aux")
	ln, err := listenForPrincipal(t, auxEP, svc)
	if err != nil {
		t.Fatalf("listenForPrincipal: %v", err)
	}

	var pingCount atomic.Int64
	srv := &api.Server{
		Ledger: w,
		Policy: loadPolicyEngine(t, env.policyDir),
		NodeID: "n-e2e-s5",
		Principal: func(p api.Peer) (string, error) {
			launch, ok := launcher.Lookup(p.PID)
			if !ok || launch.Principal != "aux" {
				return "", fmt.Errorf("unknown/wrong peer pid %d", p.PID)
			}
			if err := verifyPeerIdentity(p, launch, svc, nil); err != nil {
				return "", err
			}
			pingCount.Add(1)
			return "aux", nil
		},
	}
	srvCtx, srvCancel := context.WithCancel(context.Background())
	srvDone := make(chan error, 1)
	go func() { srvDone <- srv.Serve(srvCtx, ln) }()
	defer func() {
		srvCancel()
		_ = ln.Close()
		select {
		case <-srvDone:
		case <-time.After(3 * time.Second):
		}
	}()

	var auxStdout, auxStderr syncBuf
	t.Cleanup(func() {
		if t.Failed() {
			t.Logf("aux stdout:\n%s\naux stderr:\n%s", auxStdout.String(), auxStderr.String())
		}
	})
	specForSlot := func(slot string) supervisor.Spec {
		slotDir, sErr := rmgr.SlotDir(slot)
		if sErr != nil {
			t.Fatalf("SlotDir(%s): %v", slot, sErr)
		}
		return supervisor.Spec{
			Principal: "aux",
			Kind:      supervisor.KindAux,
			OSUser:    svc.Name,
			Password:  svc.Password,
			Exe:       env.nodeExe,
			Args:      []string{filepath.Join(slotDir, "src", "main.ts"), "--socket", auxEP, "--interval-ms", "100"},
			Env:       serviceEnv(env.nodeExe, svc, auxEP),
			Dir:       slotDir,
			Stdout:    &auxStdout,
			Stderr:    &auxStderr,
		}
	}

	restartedCh := make(chan supervisor.RestartEvent, 16)
	rolledBackCh := make(chan *supervisor.Launch, 1)
	crashloopErrCh := make(chan error, 1)

	var keeper *supervisor.Keeper
	keeper, err = supervisor.NewKeeper(supervisor.KeeperConfig{
		Launcher:          launcher,
		Ledger:            w,
		HeartbeatInterval: 30 * time.Second,
		MissedBeatLimit:   3,
		InitialBackoff:    150 * time.Millisecond,
		MaxBackoff:        600 * time.Millisecond,
		CrashWindow:       30 * time.Second,
		CrashThreshold:    3,
		OnRestart: func(ev supervisor.RestartEvent) {
			restartedCh <- ev
		},
		OnCrashloop: func(ev supervisor.CrashloopEvent) {
			if fErr := rmgr.Failed("aux crashloop"); fErr != nil {
				crashloopErrCh <- fmt.Errorf("rmgr.Failed: %w", fErr)
				return
			}
			if sErr := keeper.Stop(context.Background(), ev.Principal); sErr != nil {
				crashloopErrCh <- fmt.Errorf("keeper.Stop in OnCrashloop: %w", sErr)
				return
			}
			lkgSlot, cErr := rmgr.CurrentSlot()
			if cErr != nil {
				crashloopErrCh <- fmt.Errorf("rmgr.CurrentSlot: %w", cErr)
				return
			}
			l, stErr := keeper.Start(context.Background(), specForSlot(lkgSlot))
			if stErr != nil {
				crashloopErrCh <- fmt.Errorf("keeper.Start(%s) after rollback: %w", lkgSlot, stErr)
				return
			}
			rolledBackCh <- l
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = keeper.StopAll(context.Background()) })

	// 5a: Launch aux from slot a, wait for READY, kill it, verify restart with backoff.
	launch1, err := keeper.Start(context.Background(), specForSlot(release.SlotA))
	if err != nil {
		t.Fatalf("keeper.Start slot a: %v", err)
	}
	waitUntil(t, 15*time.Second, "initial aux READY", func() bool {
		return strings.Count(auxStdout.String(), "READY\n") >= 1 && pingCount.Load() > 0
	})

	if err := launcher.Signal(launch1.ID, supervisor.SignalKill); err != nil {
		t.Fatalf("kill aux: %v", err)
	}
	var restartEv supervisor.RestartEvent
	select {
	case restartEv = <-restartedCh:
	case <-time.After(10 * time.Second):
		t.Fatalf("timed out waiting for aux restart after kill (stderr=%s)", auxStderr.String())
	}
	if restartEv.Backoff < 150*time.Millisecond {
		t.Fatalf("restart backoff = %v, want >= 150ms", restartEv.Backoff)
	}
	if restartEv.NewLaunch.PID == launch1.PID {
		t.Fatalf("restarted aux reused pid %d", launch1.PID)
	}
	waitUntil(t, 15*time.Second, "restarted aux READY", func() bool {
		return strings.Count(auxStdout.String(), "READY\n") >= 2
	})

	// 5b: Stage and activate crash-looping v1.1.0 in slot b, verify rollback to LKG within 60s.
	b2, s2 := stageAuxNodeFiles(t, env.repoRoot, filepath.Join(root, "stage-v2-bad"), "1.1.0", "console.error('crash'); process.exit(1);\n", priv)
	if err := rmgr.Stage(b2, s2); err != nil {
		t.Fatalf("Stage v1.1.0: %v", err)
	}
	if err := rmgr.Activate(); err != nil {
		t.Fatalf("Activate v1.1.0: %v", err)
	}
	prepareAuxBundlePermissions(t, releaseRoot, svc)

	if cur, err := rmgr.CurrentSlot(); err != nil || cur != release.SlotB {
		t.Fatalf("CurrentSlot = (%q, %v), want b", cur, err)
	}
	if err := keeper.Stop(context.Background(), "aux"); err != nil {
		t.Fatalf("keeper.Stop aux before v1.1.0: %v", err)
	}

	readyBeforeRollback := strings.Count(auxStdout.String(), "READY\n")
	pingsBeforeRollback := pingCount.Load()
	rollbackStart := time.Now()
	if _, err := keeper.Start(context.Background(), specForSlot(release.SlotB)); err != nil {
		t.Fatalf("keeper.Start slot b: %v", err)
	}

	var rolledLaunch *supervisor.Launch
	select {
	case cbErr := <-crashloopErrCh:
		t.Fatalf("OnCrashloop failed: %v", cbErr)
	case rolledLaunch = <-rolledBackCh:
	case <-time.After(60 * time.Second):
		t.Fatalf("aux did not roll back to LKG within 60s (stderr=%s)", auxStderr.String())
	}
	if elapsed := time.Since(rollbackStart); elapsed > 60*time.Second {
		t.Fatalf("rollback took %v, want <= 60s", elapsed)
	}
	waitUntil(t, 15*time.Second, "rolled-back LKG aux READY and heartbeating", func() bool {
		return strings.Count(auxStdout.String(), "READY\n") > readyBeforeRollback && pingCount.Load() > pingsBeforeRollback
	})

	curAfter, err := rmgr.CurrentSlot()
	if err != nil || curAfter != release.SlotA {
		t.Fatalf("CurrentSlot after rollback = (%q, %v), want a", curAfter, err)
	}
	st := rmgr.Status()
	if st.Slots.B.Status != release.SlotQuarantined || st.Slots.A.Status != release.SlotActive {
		t.Fatalf("unexpected release state after rollback: %+v", st)
	}
	if _, ok := launcher.Lookup(rolledLaunch.PID); !ok {
		t.Fatalf("rolled-back aux pid %d is not running", rolledLaunch.PID)
	}

	evs, err := w.Read(1, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("ledger.Verify: %v", err)
	}
	seen := map[string]bool{}
	for _, ev := range evs {
		seen[ev.Kind] = true
	}
	for _, wantKind := range []string{supervisor.EventProcRestarted, supervisor.EventProcCrashloop, release.EventRolledBack, release.EventQuarantined} {
		if !seen[wantKind] {
			t.Fatalf("ledger missing expected event %q", wantKind)
		}
	}
}

func testS6CtlOpsWithAuxStopped(t *testing.T, env e2eEnv) {
	root := makeTempRoot(t, "trellis-test-e2e-s6-")
	stateDir := filepath.Join(root, "core")
	releaseRoot := filepath.Join(root, "releases")
	ledgerPath := filepath.Join(stateDir, "ledger.db")
	homesDir := filepath.Join(root, "agents")
	wsDir := filepath.Join(root, "ws")
	archiveDir := filepath.Join(root, "archive")
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}

	// Prepare release root: slot a active/LKG (v1.0.0), slot b in probation (v1.1.0).
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	wSetup, err := ledger.Open(ledgerPath, "n-e2e-s6")
	if err != nil {
		t.Fatal(err)
	}
	rmgr, err := release.NewManager(release.Config{
		Root:              releaseRoot,
		Ledger:            wSetup,
		PinnedKey:         pub,
		PinnedKeyID:       "k1",
		ProbationDuration: time.Millisecond,
	})
	if err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	b1, s1 := buildMinimalAuxBundle(t, filepath.Join(root, "tmp-b1"), "1.0.0", priv)
	if err := rmgr.Stage(b1, s1); err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	if err := rmgr.Activate(); err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	time.Sleep(5 * time.Millisecond)
	if err := rmgr.Healthy(); err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	b2, s2 := buildMinimalAuxBundle(t, filepath.Join(root, "tmp-b2"), "1.1.0", priv)
	if err := rmgr.Stage(b2, s2); err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	if err := rmgr.Activate(); err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	if err := wSetup.Close(); err != nil {
		t.Fatal(err)
	}

	// 1. ctl rollback (aux stopped) flips current back to slot a.
	if out, err := exec.Command(
		env.trellisdExe, "ctl", "rollback",
		"--release-root", releaseRoot,
		"--state-dir", stateDir,
		"--ledger", ledgerPath,
	).CombinedOutput(); err != nil {
		t.Fatalf("ctl rollback: %v\n%s", err, string(out))
	}
	relSt, err := release.ReadStatus(releaseRoot)
	if err != nil {
		t.Fatal(err)
	}
	if relSt.Current != release.SlotA || relSt.Slots.B.Status != release.SlotQuarantined {
		t.Fatalf("release state after rollback = %+v", relSt)
	}

	// 2. Start real `trellisd serve` with NO aux running.
	ep := endpointFor(t, root, "s6-serve")
	serveProc := startManagedProc(t, env.trellisdExe, []string{
		"serve",
		"--ledger", ledgerPath,
		endpointFlag(), ep,
		"--policy", env.policyDir,
		"--state-dir", stateDir,
		"--node-id", "n-e2e-s6",
	})
	waitUntil(t, 20*time.Second, "trellisd serve READY", func() bool {
		return strings.Contains(serveProc.stdoutString(), "READY")
	})

	// 3. ctl status succeeds with aux stopped and returns ledger_head.
	stOut, err := exec.Command(
		env.trellisdExe, "ctl", "status",
		"--release-root", releaseRoot,
		"--state-dir", stateDir,
		"--homes-dir", homesDir,
		"--workspaces-dir", wsDir,
		"--archive-dir", archiveDir,
		endpointFlag(), ep,
	).CombinedOutput()
	if err != nil {
		t.Fatalf("ctl status: %v\n%s", err, string(stOut))
	}
	var stRep struct {
		Core       string                `json:"core"`
		Release    release.State         `json:"release"`
		Stop       stop.Status           `json:"stop"`
		LedgerHead *api.LedgerHeadResult `json:"ledger_head"`
	}
	if err := json.Unmarshal(stOut, &stRep); err != nil {
		t.Fatalf("unmarshal ctl status %q: %v", string(stOut), err)
	}
	if stRep.Release.Current != release.SlotA || stRep.LedgerHead == nil || stRep.LedgerHead.Seq == 0 {
		t.Fatalf("unexpected ctl status: %+v", stRep)
	}

	// 4. ctl stop writes stop.json while core is up and aux is stopped.
	if out, err := exec.Command(
		env.trellisdExe, "ctl", "stop",
		"--state-dir", stateDir,
		"--kill-inflight",
	).CombinedOutput(); err != nil {
		t.Fatalf("ctl stop: %v\n%s", err, string(out))
	}

	// 5. ctl flight-recorder --out writes JSONL containing startup and stop Watch entries.
	frOut := filepath.Join(root, "flight.jsonl")
	waitUntil(t, 5*time.Second, "flight-recorder sees stop state change", func() bool {
		if out, err := exec.Command(
			env.trellisdExe, "ctl", "flight-recorder",
			"--state-dir", stateDir,
			endpointFlag(), ep,
			"--out", frOut,
		).CombinedOutput(); err != nil {
			_ = out
			return false
		}
		b, err := os.ReadFile(frOut)
		if err != nil {
			return false
		}
		text := string(b)
		return strings.Contains(text, "trellisd serve starting") &&
			strings.Contains(text, "stop state changed local=true")
	})

	// 6. ctl stop --clear clears stop.json.
	if out, err := exec.Command(
		env.trellisdExe, "ctl", "stop",
		"--state-dir", stateDir,
		"--clear",
	).CombinedOutput(); err != nil {
		t.Fatalf("ctl stop --clear: %v\n%s", err, string(out))
	}
	stopStore, err := stop.NewStore(stop.Config{StateDir: stateDir})
	if err != nil {
		t.Fatal(err)
	}
	if err := stopStore.Guard(); err != nil {
		t.Fatalf("stopStore.Guard after --clear = %v", err)
	}

	serveProc.stop()
}

func testS7BootRestoresLKG(t *testing.T, env e2eEnv) {
	root := makeTempRoot(t, "trellis-test-e2e-s7-")
	binDir := filepath.Join(root, "bin")
	stateDir := filepath.Join(root, "state")
	coreState := filepath.Join(root, "core")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}

	// Build a bad trellisd that immediately exits 1 on `serve`.
	badSrcDir := filepath.Join(root, "bad-src")
	if err := os.MkdirAll(badSrcDir, 0o755); err != nil {
		t.Fatal(err)
	}
	badSrc := `package main
import (
	"fmt"
	"os"
	"runtime"
)
func main() {
	if len(os.Args) > 1 && os.Args[1] == "version" {
		fmt.Printf("trellisd 99.0.0-bad (bad) %s/%s\n", runtime.GOOS, runtime.GOARCH)
		return
	}
	os.Exit(1)
}
`
	if err := os.WriteFile(filepath.Join(badSrcDir, "go.mod"), []byte("module badtrellisd\n\ngo 1.27\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(badSrcDir, "main.go"), []byte(badSrc), 0o644); err != nil {
		t.Fatal(err)
	}
	badBin := filepath.Join(root, "bad-trellisd"+exeSuffix())
	if prebuilt := os.Getenv("TRELLIS_E2E_BIN_DIR"); prebuilt != "" {
		copyBinaryFile(t, filepath.Join(prebuilt, "bad-trellisd"+exeSuffix()), badBin, 0o755)
	} else {
		buildBad := exec.Command("go", "build", "-o", badBin, ".")
		buildBad.Dir = badSrcDir
		if out, err := buildBad.CombinedOutput(); err != nil {
			t.Fatalf("build bad trellisd: %v\n%s", err, string(out))
		}
	}

	goodBinPath := filepath.Join(binDir, "trellisd"+exeSuffix())
	copyBinaryFile(t, env.trellisdExe, goodBinPath, 0o755)
	goodBytes, err := os.ReadFile(goodBinPath)
	if err != nil {
		t.Fatal(err)
	}

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerKeysPath := filepath.Join(stateDir, "owner-keys.json")
	ownerKeysRaw, err := json.Marshal(map[string]any{
		"keys": map[string]ed25519.PublicKey{"e2e-owner": pub},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ownerKeysPath, ownerKeysRaw, 0o600); err != nil {
		t.Fatal(err)
	}

	// Stage bad trellisd as trellisd.next with valid owner signature so trellis-boot
	// promotes current good trellisd -> trellisd.lkg, swaps in bad trellisd, observes
	// 3 failed starts, and automatically restores trellisd.lkg.
	nextPath := filepath.Join(binDir, "trellisd.next")
	copyBinaryFile(t, badBin, nextPath, 0o755)
	badBytes, err := os.ReadFile(nextPath)
	if err != nil {
		t.Fatal(err)
	}
	sig, err := envelope.SignArtifact(envelope.ArtifactSig{
		V:       envelope.CurrentVersion,
		Kind:    "core",
		Name:    "trellisd",
		Version: "99.0.0-bad",
		Expires: time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339),
	}, badBytes, "e2e-owner", priv)
	if err != nil {
		t.Fatal(err)
	}
	sigRaw, err := json.MarshalIndent(sig, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(binDir, "trellisd.next.sig.json"), sigRaw, 0o600); err != nil {
		t.Fatal(err)
	}

	ep := endpointFor(t, root, "s7-boot")
	statusPath := filepath.Join(stateDir, "boot.status")

	bootProc := startManagedProc(t, env.bootExe, []string{
		"run",
		"--bin-dir", binDir,
		"--state-dir", stateDir,
		"--owner-keys", ownerKeysPath,
		"--",
		"--ledger", filepath.Join(coreState, "ledger.db"),
		endpointFlag(), ep,
		"--policy", env.policyDir,
		"--state-dir", coreState,
	})

	// Wait up to 90s for 3 failed starts (1s + 2s backoff) + LKG restore + real trellisd READY.
	var st boot.Status
	waitUntil(t, 90*time.Second, "trellis-boot restores LKG and restarts good trellisd", func() bool {
		raw, err := os.ReadFile(statusPath)
		if err != nil {
			return false
		}
		if json.Unmarshal(raw, &st) != nil {
			return false
		}
		if st.LastRestore == "" || st.FailedStarts != 3 {
			return false
		}
		conn, dErr := dialEndpoint(ep)
		if dErr != nil {
			return false
		}
		_ = conn.Close()
		return true
	})

	// Verify live restored trellisd answers core.hello.
	conn, err := dialEndpoint(ep)
	if err != nil {
		t.Fatalf("dial restored trellisd %s: %v", ep, err)
	}
	defer conn.Close()
	resp := sendChildRPC(t, conn, bufio.NewReader(conn), map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "core.hello",
		"params": map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}},
	})
	if resp.Error != nil {
		t.Fatalf("restored trellisd core.hello failed: %+v", resp.Error)
	}

	bootProc.stop()

	restoredBytes, err := os.ReadFile(goodBinPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(restoredBytes, goodBytes) {
		t.Fatalf("restored %s bytes do not match original good trellisd", goodBinPath)
	}
}

func waitForBootReadyAndHello(t *testing.T, ep, statusPath string, proc *managedProc, timeout time.Duration) {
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
		r := bufio.NewReader(conn)
		resp := sendChildRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": 1, "method": "core.hello",
			"params": map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}},
		})
		return resp.Error == nil
	})
	_ = proc
}

func loadPolicyEngine(t *testing.T, policyDir string) *policy.Engine {
	t.Helper()
	bundle, err := policy.LoadBundleFromDir(policyDir)
	if err != nil {
		t.Fatalf("LoadBundleFromDir(%s): %v", policyDir, err)
	}
	eng, err := policy.NewEngine(bundle)
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	return eng
}

func stageAuxNodeFiles(t *testing.T, repoRoot, dstDir, version, overrideMainTS string, priv ed25519.PrivateKey) (string, []byte) {
	t.Helper()
	auxNodeDir := filepath.Join(repoRoot, "auxiliary", "packages", "aux-node")
	auxSDKDir := filepath.Join(repoRoot, "auxiliary", "packages", "aux-sdk")

	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		t.Fatal(err)
	}

	if overrideMainTS != "" {
		if err := os.WriteFile(filepath.Join(dstDir, "package.json"), []byte(`{"name":"@trellis/aux-node","type":"module","main":"./src/main.ts"}`+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(dstDir, "src"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dstDir, "src", "main.ts"), []byte(overrideMainTS), 0o644); err != nil {
			t.Fatal(err)
		}
	} else {
		copyTreeNoSymlinks(t, filepath.Join(auxNodeDir, "src"), filepath.Join(dstDir, "src"))
		copySingleFile(t, filepath.Join(auxNodeDir, "package.json"), filepath.Join(dstDir, "package.json"), 0o644)
		sdkDst := filepath.Join(dstDir, "node_modules", "@trellis", "aux-sdk")
		copyTreeNoSymlinks(t, filepath.Join(auxSDKDir, "src"), filepath.Join(sdkDst, "src"))
		copySingleFile(t, filepath.Join(auxSDKDir, "package.json"), filepath.Join(sdkDst, "package.json"), 0o644)
		stripSDKTypes(t, sdkDst)
	}

	return signAuxBundleWithKey(t, dstDir, version, priv)
}

// stripSDKTypes turns the staged SDK under node_modules into plain JS: Node refuses
// to strip TypeScript types for files under node_modules, and a signed bundle may
// not contain the workspace symlink that avoids this in development. Uses Node's
// own module.stripTypeScriptTypes, rewrites "./x.ts" specifiers and the exports map.
// Used for any @trellis workspace package staged under node_modules (aux-sdk, tools): it walks
// src/ recursively, drops tests and declarations and rewrites every "./src/....ts" in package.json.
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

func buildMinimalAuxBundle(t *testing.T, dstDir, version string, priv ed25519.PrivateKey) (string, []byte) {
	t.Helper()
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		t.Fatal(err)
	}
	payload := []byte("console.log('" + version + "');\n")
	if err := os.WriteFile(filepath.Join(dstDir, "aux.js"), payload, 0o644); err != nil {
		t.Fatal(err)
	}
	return signAuxBundleWithKey(t, dstDir, version, priv)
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
		V:       1,
		Kind:    release.BundleKindAux,
		Version: version,
		Files:   files,
	}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, release.ManifestFileName), mBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	sig, err := envelope.SignArtifact(envelope.ArtifactSig{
		V:       envelope.CurrentVersion,
		Kind:    release.BundleKindAux,
		Name:    "trellis-aux",
		Version: version,
		Expires: time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339),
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

type childRPCResp struct {
	JSONRPC string          `json:"jsonrpc"`
	Result  json.RawMessage `json:"result"`
	Error   *struct {
		Code    int        `json:"code"`
		Message string     `json:"message"`
		Data    errs.Error `json:"data"`
	} `json:"error"`
}

func sendChildRPC(t *testing.T, rw io.ReadWriter, r *bufio.Reader, req map[string]any) childRPCResp {
	t.Helper()
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := rw.Write(append(raw, '\n')); err != nil {
		t.Fatalf("write rpc: %v", err)
	}
	line, err := r.ReadBytes('\n')
	if err != nil {
		t.Fatalf("read rpc: %v", err)
	}
	var resp childRPCResp
	if err := json.Unmarshal(line, &resp); err != nil {
		t.Fatalf("unmarshal rpc %q: %v", string(line), err)
	}
	return resp
}

func parseChildJSONLine(t *testing.T, out string, dst any) {
	t.Helper()
	const prefix = "TRELLIS_E2E_CHILD_JSON="
	for _, line := range strings.Split(out, "\n") {
		s := strings.TrimSpace(line)
		if strings.HasPrefix(s, prefix) {
			raw := strings.TrimPrefix(s, prefix)
			if err := json.Unmarshal([]byte(raw), dst); err != nil {
				t.Fatalf("unmarshal %s: %v", raw, err)
			}
			return
		}
	}
	t.Fatalf("missing %s in child output:\n%s", prefix, out)
}

func pickFreeLoopbackPort(t *testing.T, start, end int) (net.Listener, int) {
	t.Helper()
	for port := start; port <= end; port++ {
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err == nil {
			return ln, port
		}
	}
	t.Fatalf("no free port in loopback range %d-%d", start, end)
	return nil, 0
}

func servePingLoopback(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		_, _ = c.Write([]byte("ok"))
		_ = c.Close()
	}
}

func serveCloseLoopback(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		_ = c.Close()
	}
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
		time.Sleep(50 * time.Millisecond)
	}
}

func randHex4(t *testing.T) string {
	t.Helper()
	var b [2]byte
	if _, err := rand.Read(b[:]); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b[:])
}
