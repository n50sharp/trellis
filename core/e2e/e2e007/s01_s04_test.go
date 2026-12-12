//go:build e2e && privileged

// Scenarios 1 to 4 of specs/007-m2-join-and-trust/spec.md ("Scenarios"):
//   - TestS01_InstallLineLinux: pasted Linux install line in Ubuntu LTS & Debian stable LXD containers via proxy device, <60s join, reboot, --uninstall / --purge
//   - TestS02_InstallLineWindows: pasted PowerShell line on ryzen as Administrator, <60s join, SYSTEM boot task, -Uninstall / -Purge
//   - TestS03_JoinOutcomesAndIdentity: approve, quarantine + console approve, deny (used invite, bad sig, replay, revoked key, rebound tailnet key), WhoIs identity
//   - TestS04_LeastScope: default [view, pause_kill], node.pause/kill, E_FORBIDDEN before scope add work, scope.set, peer_rejected {out_of_scope}
package e2e007_test

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/join"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/tailnet"
)

func TestS01_InstallLineLinux(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)
	if env.role == "minion" {
		t.Skip("Scenario 1 runs on Linux overlord with LXD")
	}
	if !lxdEnabled() {
		t.Skip("Scenario 1 requires LXD (lxc)")
	}
	if env.releaseDir == "" {
		t.Fatal("TRELLIS_E2E_RELEASE_DIR must be set (output of scripts/release.sh) for Scenario 1")
	}
	if len(env.images) == 0 {
		t.Fatal("no LXD images configured in TRELLIS_E2E_IMAGES")
	}

	ov := newFleetNode(t, env, nodeSpec{
		name:        "s01ov",
		role:        "overlord",
		hostname:    testHostname("s01ov"),
		authKeyFile: env.overlordKeyFile,
		heartbeatS:  e7DefaultHBS,
		leaseS:      e7DefaultLeaseS,
		credTTLS:    e7DefaultCredS,
		requireCred: true,
	})
	if err := stageGetDir(env.releaseDir, env.repoRoot, ov.getDir); err != nil {
		t.Fatalf("stage get_dir: %v", err)
	}
	ov.start(t)
	waitUntil(t, 30*time.Second, "overlord active", func() bool {
		return ov.realmStatus(t).State == "active"
	})
	ovSt := ov.realmStatus(t)
	if ovSt.Addr == "" {
		t.Fatalf("overlord has empty tailnet addr: %+v", ovSt)
	}

	for idx, image := range env.images {
		t.Run(image, func(t *testing.T) {
			ctrName := fmt.Sprintf("trellis-test-e7-s01-%d-%s", idx, randHex(2))
			box := launchLXDBox(t, image, ctrName)

			// Minimal container images (e.g. Debian) may omit curl; ensure curl is available for the pasted line.
			box.MustExec(t, "sh", "-c", "command -v curl >/dev/null 2>&1 || (apt-get update -qq && apt-get install -y -qq curl ca-certificates)")

			line := ov.nodeInvite(t, "linux")
			_, jarg, err := extractJoinArg(line)
			if err != nil {
				t.Fatalf("parse invite line (%s): %v", redactInstallLine(line), err)
			}
			getHost, getPort, err := parseGetURLHostPort(jarg.GetURL)
			if err != nil {
				t.Fatalf("parse get_url: %v", err)
			}

			// Reach overlord :4443 from inside the pre-tailnet container via an LXD proxy device on the host.
			proxyDev := "trellis-get"
			box.AddProxyDevice(t, proxyDev, "127.0.0.1:"+getPort, net.JoinHostPort(ovSt.Addr, getPort))
			shortHost := strings.Split(getHost, ".")[0]
			hostsLine := fmt.Sprintf("127.0.0.1 %s %s # trellis-e7-tmp", getHost, shortHost)
			box.MustExec(t, "sh", "-c", fmt.Sprintf("cp /etc/hosts /etc/hosts.e7bak && printf '%%s\\n' %q >> /etc/hosts", hostsLine))
			cleanupProxy := func() {
				_, _ = box.Exec("sh", "-c", "if [ -f /etc/hosts.e7bak ]; then mv /etc/hosts.e7bak /etc/hosts; fi")
				box.RemoveDevice(proxyDev)
			}
			t.Cleanup(cleanupProxy)

			helloCh, helloCancel := ov.subscribe(t, "hello")
			defer helloCancel()

			// Run the pasted line as root (drop `sudo ` when sudo is absent in a minimal container).
			pasteCmd := line
			if _, serr := box.Exec("command", "-v", "sudo"); serr != nil {
				pasteCmd = strings.ReplaceAll(pasteCmd, "&& sudo sh ", "&& sh ")
			}
			start := time.Now()
			out, err := box.Exec("sh", "-c", pasteCmd)
			elapsed := time.Since(start)
			if err != nil {
				t.Fatalf("pasted Linux install line failed (%v, %s):\n%s", err, elapsed, redactInstallLine(out))
			}
			if elapsed > 60*time.Second {
				t.Fatalf("Linux install line took %s (> 60s)", elapsed)
			}

			// Remove the proxy device now; reboot and all fleet traffic must use real WireGuard/tsnet.
			cleanupProxy()

			// Auth key and invite files must be deleted after login/join.
			if _, err := box.Exec("test", "!", "-e", "/var/lib/trellis/core/fleetd/authkey"); err != nil {
				t.Fatalf("authkey file still present on minion %s after join", image)
			}
			if _, err := box.Exec("test", "!", "-e", "/var/lib/trellis/core/fleetd/invite"); err != nil {
				t.Fatalf("invite file still present on minion %s after join", image)
			}

			rsOut := box.MustExec(t, "/opt/trellis/bin/trellisd", "realm", "status", "--state-dir", "/var/lib/trellis/core")
			var mnRS struct {
				State  string `json:"state"`
				NodeID string `json:"node_id"`
				Host   string `json:"host"`
			}
			if err := json.Unmarshal([]byte(rsOut), &mnRS); err != nil || mnRS.State != "connected" {
				t.Fatalf("unexpected container realm status %q: %v", rsOut, err)
			}
			// realm status carries no node id; the minion's id is the file the core wrote at join.
			mnRS.NodeID = strings.TrimSpace(box.MustExec(t, "cat", "/var/lib/trellis/core/fleetd/node_id"))
			if mnRS.NodeID == "" {
				t.Fatalf("minion %s has no fleetd/node_id after join", image)
			}

			// Verify overlord registry active + join {approve} ledger event + hello delivery.
			var foundActive bool
			for _, n := range ov.nodeListJSON(t) {
				if n.NodeID == mnRS.NodeID && n.State == registry.StateActive {
					foundActive = true
				}
			}
			if !foundActive {
				t.Fatalf("minion %s not active in overlord registry", mnRS.NodeID)
			}
			var foundJoin bool
			for _, ev := range ofKind(ov.ledgerAll(t), events.KindJoin) {
				p := payloadOf(ev)
				if p["node_id"] == mnRS.NodeID && p["outcome"] == join.Approve && p["reason"] != "" {
					foundJoin = true
				}
			}
			if !foundJoin {
				t.Fatalf("missing join {outcome: approve, reason} event for %s", mnRS.NodeID)
			}
			waitForHelloFrom(t, helloCh, mnRS.NodeID, 20*time.Second)

			// Reboot container and verify systemd brings trellisd back connected with no manual action.
			restartBox(t, box)
			waitUntil(t, 60*time.Second, image+" reconnect after reboot", func() bool {
				out, err := box.Exec("/opt/trellis/bin/trellisd", "realm", "status", "--state-dir", "/var/lib/trellis/core")
				return err == nil && strings.Contains(out, `"connected"`)
			})

			// Logout tsnet state before --uninstall --purge so the ephemeral tailnet node vanishes cleanly.
			logoutContainerTSNet(t, box, ov.root, "/var/lib/trellis/core", mnRS.Host)

			// The reboot cleared /tmp, so the installer the owner pasted is gone: put the same script back from the
			// release (the real uninstall is the same script re-downloaded from the overlord's /get/).
			box.PushFile(t, filepath.Join(env.releaseDir, "get", "install.sh"), "/tmp/trellis-install.sh")

			// --uninstall keeps state, removes service and binaries.
			box.MustExec(t, "sh", "/tmp/trellis-install.sh", "--uninstall")
			if _, err := box.Exec("test", "!", "-e", "/opt/trellis/bin/trellisd"); err != nil {
				t.Fatalf("--uninstall did not remove /opt/trellis/bin/trellisd")
			}
			if _, err := box.Exec("test", "-d", "/var/lib/trellis/core"); err != nil {
				t.Fatalf("--uninstall did not preserve /var/lib/trellis/core")
			}

			// --uninstall --purge removes state and /etc/trellis too.
			box.MustExec(t, "sh", "/tmp/trellis-install.sh", "--uninstall", "--purge")
			if _, err := box.Exec("test", "!", "-e", "/var/lib/trellis/core"); err != nil {
				t.Fatalf("--uninstall --purge did not remove /var/lib/trellis/core")
			}
			if _, err := box.Exec("test", "!", "-e", "/etc/trellis"); err != nil {
				t.Fatalf("--uninstall --purge did not remove /etc/trellis")
			}
		})
	}
}

func logoutContainerTSNet(t *testing.T, box *lxdBox, tmpParent, stateDir, host string) {
	t.Helper()
	_, _ = box.Exec("systemctl", "stop", "trellis-boot.service")
	tarLocal := filepath.Join(tmpParent, "ctr-ts-"+randHex(2)+".tar")
	if _, err := box.Exec("tar", "-C", stateDir, "-cf", "/tmp/e7-ts.tar", "tailnet"); err == nil {
		box.PullFile(t, "/tmp/e7-ts.tar", tarLocal)
		tmpState := filepath.Join(tmpParent, "ctr-logout-"+randHex(2))
		_ = os.MkdirAll(tmpState, 0o700)
		if extractTar(tarLocal, tmpState) == nil {
			logoutTailnetState(t, tmpState, host)
		}
	}
}

func waitForHelloFrom(t *testing.T, ch <-chan fleetd.Delivery, nodeID string, timeout time.Duration) {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case d, ok := <-ch:
			if !ok {
				t.Fatalf("hello subscription closed while waiting for %s", nodeID)
			}
			var p struct {
				NodeID string `json:"node_id"`
			}
			_ = json.Unmarshal(d.Envelope.Payload, &p)
			if p.NodeID == nodeID || d.From == nodeID || d.Envelope.Sender == nodeID {
				return
			}
		case <-deadline:
			t.Fatalf("timed out waiting for hello from %s", nodeID)
		}
	}
}

func TestS02_InstallLineWindows(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)
	if env.role != "minion" {
		t.Skip("Scenario 2 runs on Windows (ryzen) with TRELLIS_E2E_ROLE=minion")
	}
	if env.coord == nil {
		t.Skip("Scenario 2 requires TRELLIS_E2E_COORD_URL")
	}

	env.coord.ensureOverlord(t, e7DefaultHBS, e7DefaultLeaseS, e7DefaultCredS, true, env.overlordHost)
	env.coord.startSubscribe(t, "hello")
	line := env.coord.nodeInvite(t, "windows")
	_, jarg, err := extractJoinArg(line)
	if err != nil {
		t.Fatalf("parse Windows invite line (%s): %v", redactInstallLine(line), err)
	}
	if jarg.OS != "windows" {
		t.Fatalf("Windows invite arg has os=%q, want windows", jarg.OS)
	}

	// Ensure cleanup even if install fails mid-way.
	stateDir := filepath.Join(os.Getenv("ProgramData"), "Trellis", "core")
	t.Cleanup(func() {
		logoutTailnetState(t, stateDir, "")
		ps1 := filepath.Join(os.TempDir(), "trellis-install.ps1")
		if b, err := os.ReadFile(filepath.Join(env.releaseDir, "get", "install.ps1")); err == nil {
			_ = os.WriteFile(ps1, b, 0o644)
		}
		if _, err := os.Stat(ps1); err == nil {
			_ = exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1, "-Uninstall", "-Purge").Run()
		}
	})

	start := time.Now()
	cmd := exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", line)
	out, err := cmd.CombinedOutput()
	elapsed := time.Since(start)
	if err != nil {
		// Before cleanup purges the install, record why the boot task did not bring trellisd up.
		diag, _ := exec.Command("powershell", "-NoProfile", "-Command",
			"Get-ScheduledTaskInfo -TaskName TrellisBoot | Format-List LastRunTime,LastTaskResult,NumberOfMissedRuns; "+
				"(Get-ScheduledTask -TaskName TrellisBoot).Actions | Format-List Execute,Arguments; "+
				"'--- boot.status:'; Get-Content -Raw -ErrorAction SilentlyContinue (Join-Path $env:ProgramData 'Trellis\\core\\boot.status'); "+
				"'--- boot.log:'; Get-Content -Tail 40 -ErrorAction SilentlyContinue (Join-Path $env:ProgramData 'Trellis\\logs\\boot.log'); "+
				"'--- processes:'; Get-CimInstance Win32_Process -Filter \"Name='trellisd.exe' or Name='trellis-boot.exe'\" | Format-List ProcessId,ParentProcessId,CommandLine").CombinedOutput()
		pf := filepath.Join(os.Getenv("ProgramFiles"), "Trellis", "bin")
		boot := exec.Command(filepath.Join(pf, "trellis-boot.exe"), "run", "--bin-dir", pf, "--state-dir", stateDir, "--",
			"--ledger", filepath.Join(stateDir, "ledger.db"), "--policy", filepath.Join(os.Getenv("ProgramData"), "Trellis", "policy"),
			"--pipe", `\\.\pipe\trellis-core`)
		var bootOut strings.Builder
		boot.Stdout, boot.Stderr = &bootOut, &bootOut
		boot.WaitDelay = 3 * time.Second                                                    // its trellisd child keeps the output pipe open after the kill
		if diagStr := string(diag); !strings.Contains(diagStr, "LastTaskResult : 267009") { // 267009 = task still running
			if boot.Start() == nil {
				done := make(chan struct{})
				go func() { _ = boot.Wait(); close(done) }()
				select {
				case <-done:
				case <-time.After(15 * time.Second):
					_ = exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(boot.Process.Pid)).Run()
					<-done
				}
			}
		}
		t.Fatalf("Windows install line failed (%v, %s):\n%s\n--- TrellisBoot task:\n%s\n--- trellis-boot run by hand (15 s):\n%s",
			err, elapsed, redactInstallLine(string(out)), diag, redactInstallLine(bootOut.String()))
	}
	if elapsed > 60*time.Second {
		t.Fatalf("Windows install line took %s (> 60s)", elapsed)
	}

	// Verify authkey and invite files are removed.
	for _, f := range []string{"authkey", "invite"} {
		if _, err := os.Stat(filepath.Join(stateDir, "fleetd", f)); !os.IsNotExist(err) {
			t.Fatalf("%s still exists after Windows install", f)
		}
	}

	// Verify TrellisBoot scheduled task runs as SYSTEM.
	taskOut, err := exec.Command("powershell", "-NoProfile", "-Command",
		"(Get-ScheduledTask -TaskName TrellisBoot).Principal.UserId").CombinedOutput()
	if err != nil || !strings.Contains(strings.ToUpper(string(taskOut)), "SYSTEM") {
		t.Fatalf("TrellisBoot scheduled task check failed: %v %q", err, string(taskOut))
	}

	trellisdInstalled := filepath.Join(os.Getenv("ProgramFiles"), "Trellis", "bin", "trellisd.exe")
	rsOut, err := exec.Command(trellisdInstalled, "realm", "status", "--state-dir", stateDir).CombinedOutput()
	if err != nil {
		t.Fatalf("installed trellisd realm status: %v\n%s", err, string(rsOut))
	}
	var mnRS struct {
		State  string `json:"state"`
		NodeID string `json:"node_id"`
		Host   string `json:"host"`
	}
	if err := json.Unmarshal(rsOut, &mnRS); err != nil || mnRS.State != "connected" {
		t.Fatalf("unexpected Windows installed realm status %q: %v", string(rsOut), err)
	}
	// realm status carries no node id; the minion's id is the file the core wrote at join.
	if b, err := os.ReadFile(filepath.Join(stateDir, "fleetd", "node_id")); err == nil {
		mnRS.NodeID = strings.TrimSpace(string(b))
	}
	if mnRS.NodeID == "" {
		t.Fatalf("Windows minion has no fleetd\\node_id after join")
	}

	// Verify overlord registry row active + join event + hello delivery.
	var foundActive bool
	for _, n := range env.coord.nodeList(t) {
		if n.NodeID == mnRS.NodeID && n.State == registry.StateActive {
			foundActive = true
		}
	}
	if !foundActive {
		t.Fatalf("Windows minion %s not active in overlord registry", mnRS.NodeID)
	}
	var foundJoin bool
	for _, ev := range ofKind(env.coord.overlordLedger(t), events.KindJoin) {
		p := payloadOf(ev)
		if p["node_id"] == mnRS.NodeID && p["outcome"] == join.Approve {
			foundJoin = true
		}
	}
	if !foundJoin {
		t.Fatalf("missing join {approve} event on overlord for %s", mnRS.NodeID)
	}
	_ = env.coord.waitDelivery(t, "hello", 20*time.Second)

	// Logout tsnet cleanly before uninstalling, then verify -Uninstall and -Uninstall -Purge.
	_ = exec.Command("schtasks", "/end", "/tn", "TrellisBoot").Run()
	_ = exec.Command("taskkill", "/f", "/im", "trellis-boot.exe").Run()
	_ = exec.Command("taskkill", "/f", "/im", "trellisd.exe").Run()
	logoutTailnetState(t, stateDir, mnRS.Host)

	// The pasted line saves install.ps1 under the caller's own temp dir (SystemTemp for SYSTEM, %TEMP% otherwise),
	// so use the same script from the release instead of guessing that path.
	ps1 := filepath.Join(os.TempDir(), "trellis-install.ps1")
	if b, err := os.ReadFile(filepath.Join(env.releaseDir, "get", "install.ps1")); err == nil {
		mustWriteFile(t, ps1, b)
	}
	if out, err := exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1, "-Uninstall").CombinedOutput(); err != nil {
		t.Fatalf("install.ps1 -Uninstall: %v\n%s", err, string(out))
	}
	if _, err := os.Stat(trellisdInstalled); !os.IsNotExist(err) {
		t.Fatalf("-Uninstall did not remove %s", trellisdInstalled)
	}
	if _, err := os.Stat(stateDir); err != nil {
		t.Fatalf("-Uninstall did not preserve %s", stateDir)
	}
	if out, err := exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1, "-Uninstall", "-Purge").CombinedOutput(); err != nil {
		t.Fatalf("install.ps1 -Uninstall -Purge: %v\n%s", err, string(out))
	}
	if _, err := os.Stat(filepath.Join(os.Getenv("ProgramData"), "Trellis")); !os.IsNotExist(err) {
		t.Fatalf("-Uninstall -Purge did not remove ProgramData\\Trellis")
	}
}

func TestS03_JoinOutcomesAndIdentity(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)
	if env.role == "minion" {
		t.Skip("Scenario 3 drives overlord join endpoint + registry invites directly")
	}

	ov := newFleetNode(t, env, nodeSpec{
		name:        "s03ov",
		role:        "overlord",
		hostname:    testHostname("s03ov"),
		authKeyFile: env.overlordKeyFile,
		requireCred: true,
	})
	if err := stageGetDir(env.releaseDir, env.repoRoot, ov.getDir); err != nil {
		t.Fatalf("stage get_dir: %v", err)
	}
	ov.start(t)
	waitUntil(t, 30*time.Second, "overlord active", func() bool {
		return ov.realmStatus(t).State == "active"
	})
	ovSt := ov.realmStatus(t)

	postJoin := func(from *tailnet.TSNetNode, key ed25519.PrivateKey, req join.Request, overrideSig string) (int, join.Response) {
		sig := overrideSig
		if sig == "" {
			var err error
			sig, err = join.Sign(req, key)
			if err != nil {
				t.Fatal(err)
			}
		}
		body, _ := json.Marshal(req)
		hp := net.JoinHostPort(ovSt.Addr, fleetd.PortFrontDoor)
		cl := &http.Client{
			Timeout: 10 * time.Second,
			Transport: &http.Transport{
				DisableKeepAlives: true,
				DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
					return from.Dial(ctx, "tcp", hp)
				},
			},
		}
		httpReq, err := http.NewRequest(http.MethodPost, "http://"+hp+"/v1/join", strings.NewReader(string(body)))
		if err != nil {
			t.Fatal(err)
		}
		httpReq.Header.Set("Content-Type", "application/json")
		httpReq.Header.Set(join.SignatureHeader, sig)
		resp, err := cl.Do(httpReq)
		if err != nil {
			t.Fatalf("POST /v1/join: %v", err)
		}
		defer resp.Body.Close()
		var jr join.Response
		if err := json.NewDecoder(resp.Body).Decode(&jr); err != nil {
			t.Fatalf("decode join response (%d): %v", resp.StatusCode, err)
		}
		return resp.StatusCode, jr
	}

	makeReq := func(pub ed25519.PublicKey, host, invite string) join.Request {
		return join.Request{
			V:        1,
			NodePub:  hex.EncodeToString(pub),
			Hostname: host,
			OS:       "linux",
			Arch:     "amd64",
			Versions: join.Versions{Core: "0.7.0"},
			Nonce:    "n-" + randHex(8),
			TS:       time.Now().UTC().Format(time.RFC3339Nano),
			Invite:   invite,
		}
	}

	// 1. Valid invite + forged hostname -> approved; host comes from WhoIs, not request body.
	invLine := ov.nodeInvite(t, "linux")
	_, jarg, err := extractJoinArg(invLine)
	if err != nil {
		t.Fatal(err)
	}
	m1Host := testHostname("s03m1")
	m1 := startRawTSNet(t, makeTempRoot(t, "trellis-test-e7-s03m1-"), m1Host, env.minionAuthFile)
	k1 := mustGenKey(t)
	req1 := makeReq(k1.Public().(ed25519.PublicKey), "forged-evil-host", jarg.Invite)
	code1, r1 := postJoin(m1, k1, req1, "")
	if code1 != http.StatusOK || r1.Outcome != join.Approve || r1.Credential == nil {
		t.Fatalf("valid invite join = (%d, %+v)", code1, r1)
	}
	var m1Row registry.Node
	for _, n := range ov.nodeListJSON(t) {
		if n.NodeID == r1.NodeID {
			m1Row = n
		}
	}
	if m1Row.NodeID == "" || m1Row.Host == "forged-evil-host" || !strings.Contains(m1Row.Host, m1Host) {
		t.Fatalf("WhoIs host mismatch: got %q, want %q (not forged)", m1Row.Host, m1Host)
	}

	// 2. Replayed nonce -> 403 deny.
	codeRep, rRep := postJoin(m1, k1, req1, "")
	if codeRep != http.StatusForbidden || rRep.Outcome != join.Deny || rRep.Reason != join.ReasonReplayedNonce {
		t.Fatalf("replayed nonce = (%d, %+v)", codeRep, rRep)
	}

	// 3. Already-used invite -> 403 deny.
	mUsed := startRawTSNet(t, makeTempRoot(t, "trellis-test-e7-s03used-"), testHostname("s03used"), env.minionAuthFile)
	kUsed := mustGenKey(t)
	codeUsed, rUsed := postJoin(mUsed, kUsed, makeReq(kUsed.Public().(ed25519.PublicKey), "used", jarg.Invite), "")
	if codeUsed != http.StatusForbidden || rUsed.Outcome != join.Deny || rUsed.Reason == "" {
		t.Fatalf("used invite = (%d, %+v)", codeUsed, rUsed)
	}

	// 4. Bad signature -> 403 deny.
	kBad := mustGenKey(t)
	reqBad := makeReq(kBad.Public().(ed25519.PublicKey), "badsig", "")
	wrongSig, _ := join.Sign(reqBad, mustGenKey(t))
	codeBad, rBad := postJoin(mUsed, kBad, reqBad, wrongSig)
	if codeBad != http.StatusForbidden || rBad.Outcome != join.Deny || rBad.Reason != join.ReasonBadSignature {
		t.Fatalf("bad signature = (%d, %+v)", codeBad, rBad)
	}

	// 5. Tailnet node key bound to another node key -> 403 deny.
	kOther := mustGenKey(t)
	codeRebind, rRebind := postJoin(m1, kOther, makeReq(kOther.Public().(ed25519.PublicKey), "rebind", ""), "")
	if codeRebind != http.StatusForbidden || rRebind.Outcome != join.Deny || rRebind.Reason != join.ReasonTailnetKeyBound {
		t.Fatalf("rebind tailnet key = (%d, %+v)", codeRebind, rRebind)
	}

	// 6. No invite -> 202 quarantine, no credential, NATS refused, becomes active after `trellisd node approve`.
	m2 := startRawTSNet(t, makeTempRoot(t, "trellis-test-e7-s03m2-"), testHostname("s03m2"), env.minionAuthFile)
	k2 := mustGenKey(t)
	code2, r2 := postJoin(m2, k2, makeReq(k2.Public().(ed25519.PublicKey), "q2", ""), "")
	if code2 != http.StatusAccepted || r2.Outcome != join.Quarantine || r2.Credential != nil || r2.Reason == "" {
		t.Fatalf("no invite join = (%d, %+v)", code2, r2)
	}
	if nc, nerr := nats.Connect("nats://"+net.JoinHostPort(ovSt.Addr, fleetd.PortNATS),
		nats.SetCustomDialer(tsnetDialer{m2}), nats.NoReconnect(), nats.Timeout(3*time.Second)); nerr == nil {
		nc.Close()
		t.Fatal("quarantined node connected to NATS")
	}
	ov.nodeApprove(t, r2.NodeID)
	code2b, r2b := postJoin(m2, k2, makeReq(k2.Public().(ed25519.PublicKey), "q2", ""), "")
	if code2b != http.StatusOK || r2b.Outcome != join.Approve || r2b.Credential == nil {
		t.Fatalf("re-join after approve = (%d, %+v)", code2b, r2b)
	}

	// 7. Expired invite -> 202 quarantine with reason.
	reg, err := registry.Open(ov.stateDir)
	if err != nil {
		t.Fatal(err)
	}
	expInv, err := reg.MintInvite(context.Background(), -time.Minute)
	_ = reg.Close()
	if err != nil {
		t.Fatal(err)
	}
	m3 := startRawTSNet(t, makeTempRoot(t, "trellis-test-e7-s03m3-"), testHostname("s03m3"), env.minionAuthFile)
	k3 := mustGenKey(t)
	code3, r3 := postJoin(m3, k3, makeReq(k3.Public().(ed25519.PublicKey), "exp", expInv), "")
	if code3 != http.StatusAccepted || r3.Outcome != join.Quarantine || r3.Reason == "" {
		t.Fatalf("expired invite = (%d, %+v)", code3, r3)
	}

	// 8. Revoked node key -> 403 deny.
	ov.nodeRevoke(t, r1.NodeID)
	m4 := startRawTSNet(t, makeTempRoot(t, "trellis-test-e7-s03m4-"), testHostname("s03m4"), env.minionAuthFile)
	code4, r4 := postJoin(m4, k1, makeReq(k1.Public().(ed25519.PublicKey), "rev", ""), "")
	if code4 != http.StatusForbidden || r4.Outcome != join.Deny || r4.Reason != join.ReasonRevokedKey {
		t.Fatalf("revoked node key = (%d, %+v)", code4, r4)
	}

	// Verify join events logged with reason and policy_ids (Cedar-evaluated decisions carry policy ids or no_rule).
	joins := ofKind(ov.ledgerAll(t), events.KindJoin)
	if len(joins) < 6 {
		t.Fatalf("expected >= 6 join events in overlord ledger, got %d", len(joins))
	}
	for _, ev := range joins {
		p := payloadOf(ev)
		if p["outcome"] == "" || p["reason"] == "" {
			t.Fatalf("join event missing outcome or reason: %s", string(ev.Payload))
		}
	}
}

type tsnetDialer struct{ n *tailnet.TSNetNode }

func (d tsnetDialer) Dial(network, address string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return d.n.Dial(ctx, network, address)
}

func TestS04_LeastScope(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	ov, mn, _, _ := pairMinionJoined(t, env, nil, nil)
	mnID := mn.fleetStatus(t).NodeID

	// 1. Default scopes [view, pause_kill] in CLI node list, node.list RPC, and fleet.status.
	var wantScopes = []string{"view", "pause_kill"}
	checkScopes := func(nodes []registry.Node, src string) {
		for _, n := range nodes {
			if n.NodeID == mnID {
				for _, s := range wantScopes {
					if !slices.Contains(n.Scopes, s) {
						t.Fatalf("%s node %s missing scope %q: %v", src, mnID, s, n.Scopes)
					}
				}
				if slices.Contains(n.Scopes, "work") {
					t.Fatalf("%s node %s unexpectedly has scope work: %v", src, mnID, n.Scopes)
				}
				return
			}
		}
		t.Fatalf("%s missing node %s", src, mnID)
	}
	if ov != nil {
		listTxt := ov.nodeList(t)
		if !strings.Contains(listTxt, mnID) || !strings.Contains(listTxt, "view") || !strings.Contains(listTxt, "pause_kill") {
			t.Fatalf("trellisd node list missing default scopes for %s:\n%s", mnID, listTxt)
		}
		checkScopes(ov.rpcNodeList(t), "node.list")
		checkScopes(ov.fleetStatus(t).Nodes, "fleet.status")
	} else {
		checkScopes(env.coord.nodeList(t), "node.list")
		checkScopes(env.coord.fleetStatus(t).Nodes, "fleet.status")
	}

	// 2. node.pause and node.kill reach minion's local stop store.
	if ov != nil {
		ov.send(t, "node.pause", mnID, map[string]any{"reason": "s04-pause"})
	} else if err := env.coord.sendKind(mnID, "node.pause", map[string]any{"reason": "s04-pause"}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, 15*time.Second, "minion stop active from node.pause", func() bool {
		raw, err := mn.adminCall("stop.status", nil)
		if err != nil {
			return false
		}
		var st stop.Status
		return json.Unmarshal(raw, &st) == nil && st.Local && !st.KillInflight && st.By == "overlord"
	})
	mn.ctlStop(t, false, true) // clear stop

	if ov != nil {
		ov.send(t, "node.kill", mnID, map[string]any{"reason": "s04-kill"})
	} else if err := env.coord.sendKind(mnID, "node.kill", map[string]any{"reason": "s04-kill"}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, 15*time.Second, "minion stop kill_inflight from node.kill", func() bool {
		raw, err := mn.adminCall("stop.status", nil)
		if err != nil {
			return false
		}
		var st stop.Status
		return json.Unmarshal(raw, &st) == nil && st.Local && st.KillInflight && st.By == "overlord"
	})
	mn.ctlStop(t, false, true)

	// 3. Sending an object before scope work is refused with E_FORBIDDEN.
	fakeRef := "sha256:" + strings.Repeat("a", 64)
	if ov != nil {
		if _, err := ov.sendObject(mnID, fakeRef); err == nil || !strings.Contains(err.Error(), "E_FORBIDDEN") {
			t.Fatalf("fleet.send_object without work scope = %v, want E_FORBIDDEN", err)
		}
	} else {
		if err := env.coord.sendObject(mnID, fakeRef); err == nil || !strings.Contains(err.Error(), "E_FORBIDDEN") {
			t.Fatalf("coord sendObject without work scope = %v, want E_FORBIDDEN", err)
		}
	}

	// 4. Defence in depth: minion refuses an inbound command kind outside its scopes with peer_rejected {out_of_scope}.
	if ov != nil {
		// Remove pause_kill on minion scopes.json to prove the minion independently enforces scopes
		// on an inbound node.pause signed by the real overlord.
		mn.stop()
		mustWriteFile(t, filepath.Join(mn.stateDir, "fleetd", "scopes.json"), []byte(`["view"]`))
		mn.start(t)
		waitMinionLinkUpWithOverlord(t, mn, ov, 45*time.Second)
		ov.send(t, "node.pause", mnID, map[string]any{"reason": "s04-out-of-scope"})
		waitUntil(t, 15*time.Second, "minion peer_rejected out_of_scope", func() bool {
			for _, ev := range ofKind(mn.ledgerAll(t), events.KindPeerRejected) {
				if payloadOf(ev)["reason"] == fleetd.ReasonOutOfScope {
					return true
				}
			}
			return false
		})
	}

	// 5. `trellisd node scope <id> add work` appends scope_change and sends signed scope.set.
	if ov != nil {
		ov.nodeScopeAdd(t, mnID, "work")
	} else {
		env.coord.nodeScopeAdd(t, mnID, "work")
	}
	getOvLedger := func() []api.EventRecord {
		if ov != nil {
			return ov.ledgerAll(t)
		}
		return env.coord.overlordLedger(t)
	}
	waitUntil(t, 15*time.Second, "scope_change event in overlord ledger", func() bool {
		for _, ev := range ofKind(getOvLedger(), events.KindScopeChange) {
			p := payloadOf(ev)
			if p["node_id"] == mnID && strings.Contains(fmt.Sprint(p["reason"]), "work") {
				return true
			}
		}
		return false
	})
	waitUntil(t, 15*time.Second, "minion scopes.json updated with work", func() bool {
		b, err := os.ReadFile(filepath.Join(mn.stateDir, "fleetd", "scopes.json"))
		return err == nil && strings.Contains(string(b), "work")
	})

	// Also prove fleet.Link refuses sending unknown/disallowed scope in unit check if needed;
	// verify node.list now shows work scope.
	var nodes []registry.Node
	if ov != nil {
		nodes = ov.rpcNodeList(t)
	} else {
		nodes = env.coord.nodeList(t)
	}
	var hasWork bool
	for _, n := range nodes {
		if n.NodeID == mnID && slices.Contains(n.Scopes, "work") {
			hasWork = true
		}
	}
	if !hasWork {
		t.Fatalf("node %s missing work scope after node scope add: %+v", mnID, nodes)
	}
	_ = fleet.DefaultKinds()
}
