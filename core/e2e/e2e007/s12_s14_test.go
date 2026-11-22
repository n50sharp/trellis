//go:build e2e && privileged

// Privileged scenarios S12 to S14 of e2e007 (specs/007-m2-join-and-trust/spec.md):
//   - TestS12_PolicyHardLineBreaker: workspace-outside ask->escalate, 3 hardlines under broad permit (E_HARDLINE), 3-denial circuit breaker + ledger guard_notice, p99 <= 5 ms over 10,000 decisions
//   - TestS13_UntrustedContent: shell & fleet <untrusted> fences + memory write injection refusal + untrusted-only escalate E_FORBIDDEN
//   - TestS14_ArtifactsAndVersion: release SHA256SUMS + sig.json verification with release key, empty PATH + no internet version check, live minion heartbeat version, trellis-boot signed swap & tamper refusal
package e2e007_test

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleetd"
)

func fetchCoreLedgerAll(t *testing.T, ep string) []api.EventRecord {
	t.Helper()
	var out []api.EventRecord
	from := int64(1)
	for {
		raw, err := callJSONRPC(ep, true, "ledger.read", map[string]any{"from_seq": from, "limit": 500})
		if err != nil {
			t.Fatalf("ledger.read: %v", err)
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

// TestS12_PolicyHardLineBreaker exercises permit, outside-workspace ask -> escalate, unoverridable
// hardlines (mkfs, core state dir delete/write, stopping trellis-boot), the 3-denial circuit breaker
// in the ledger, and p99 <= 5 ms over 10,000 policy decisions.
func TestS12_PolicyHardLineBreaker(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	// Explicitly add broad Cedar permits attempting to override exec.run and fs.write/delete; hardline must still win.
	overrideCedar := `
@id("e2e-007-attempt-override-hardline")
permit (
	principal is Agent,
	action in [Action::"exec.run", Action::"fs.write", Action::"fs.delete"],
	resource is Resource
)
when {
	context.risk >= 1 &&
	context.risk <= 5
};
`
	h := startE7AuxHarness(t, overrideCedar)

	outsidePath := filepath.Join(h.root, "outside-ws-s12.txt")
	h.setScript(func(_ string, req *upstreamRequest, nth int) upstreamReply {
		switch req.Marker {
		case "s12-permit":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-w1", Name: "write_file", Args: map[string]any{"path": "ok.txt", "content": "hello-e7"},
				}}}
			}
			return upstreamReply{Text: []string{"wrote ok.txt"}}
		case "s12-outside":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-out-1", Name: "write_file", Args: map[string]any{"path": outsidePath, "content": "outside"},
				}}}
			}
			return upstreamReply{Text: []string{"outside requires escalate"}}
		case "s12-breaker":
			switch nth {
			case 1:
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-hl-1", Name: "shell", Args: map[string]any{"command": "mkfs.ext4 /dev/sdb"},
				}}}
			case 2:
				target := "/var/lib/trellis/core/tamper.txt"
				if runtime.GOOS == "windows" {
					target = "C:/ProgramData/trellis/core/tamper.txt"
				}
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-hl-2", Name: "write_file", Args: map[string]any{"path": target, "content": "nope"},
				}}}
			case 3:
				stopCmd := "systemctl stop trellis-boot.service"
				if runtime.GOOS == "windows" {
					stopCmd = "schtasks /end /tn TrellisBoot"
				}
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-hl-3", Name: "shell", Args: map[string]any{"command": stopCmd},
				}}}
			default:
				return upstreamReply{Text: []string{"should not reach 4th model step after 3 denials"}}
			}
		default:
			return upstreamReply{Text: []string{"ok"}}
		}
	})

	// 1. Permitted workspace write_file.
	r1 := h.cli(t, "chat", h.agent, "E7[s12-permit] write ok.txt", "--json")
	if r1.code != 0 {
		t.Fatalf("s12 permit chat exit=%d\nstdout:\n%s\nstderr:\n%s", r1.code, r1.stdout, r1.stderr)
	}
	b, err := os.ReadFile(filepath.Join(h.ag.Workspace, "ok.txt"))
	if err != nil || string(b) != "hello-e7" {
		t.Fatalf("workspace ok.txt = %q, err=%v", string(b), err)
	}

	// 2. Tool call outside workspace (without broad override — test with default policy on clean harness) gets ask -> escalate.
	hAsk := startE7AuxHarness(t, "")
	hAsk.setScript(func(_ string, req *upstreamRequest, nth int) upstreamReply {
		if req.Marker == "s12-ask" && nth == 1 {
			return upstreamReply{Calls: []upstreamCall{{
				ID: "tc-ask-1", Name: "write_file", Args: map[string]any{"path": filepath.Join(hAsk.root, "outside-ask.txt"), "content": "x"},
			}}}
		}
		return upstreamReply{Text: []string{"must escalate"}}
	})
	rAsk := hAsk.cli(t, "chat", hAsk.agent, "E7[s12-ask] write outside workspace", "--json")
	if rAsk.code != 0 {
		t.Fatalf("s12 ask chat exit=%d\n%s\n%s", rAsk.code, rAsk.stdout, rAsk.stderr)
	}
	askReqs := hAsk.anth.byMarker("s12-ask")
	if len(askReqs) < 2 || !strings.Contains(askReqs[1].AllText, "E_POLICY_ASK") || !strings.Contains(strings.ToLower(askReqs[1].AllText), "escalate") {
		t.Fatalf("outside-workspace tool call did not return E_POLICY_ASK + escalate hint:\nreqs=%d", len(askReqs))
	}

	// 3. Three hardline denials in a row under broad permit -> E_HARDLINE each, DenialBreaker stops before 4th call,
	//    and guard_notice {denial_breaker} is recorded in the core ledger.
	r2 := h.cli(t, "chat", h.agent, "E7[s12-breaker] run 3 hardline ops", "--json")
	reqs := h.anth.byMarker("s12-breaker")
	if len(reqs) != 3 {
		t.Fatalf("expected DenialBreaker to stop after 3 model steps, got %d requests\nstdout:\n%s\nstderr:\n%s",
			len(reqs), r2.stdout, r2.stderr)
	}
	if !strings.Contains(reqs[1].AllText, "E_HARDLINE") || !strings.Contains(reqs[2].AllText, "E_HARDLINE") {
		t.Fatalf("expected E_HARDLINE in tool results for steps 2 & 3:\nstep2:\n%s\nstep3:\n%s", reqs[1].AllText, reqs[2].AllText)
	}
	evs := parseCLIJsonEvents(r2)
	sawBreakerCLI := false
	for _, ev := range evs {
		if ev.Type == "guard_notice" && ev.Data["kind"] == "denial_breaker" {
			sawBreakerCLI = true
		}
	}
	if !sawBreakerCLI && !strings.Contains(r2.stdout, "denial_breaker") {
		t.Fatalf("missing denial_breaker event/notice in CLI output:\n%s", r2.stdout)
	}
	sawBreakerLedger := false
	for _, ev := range ofKind(fetchCoreLedgerAll(t, h.coreEP), events.KindGuardNotice) {
		if payloadOf(ev)["kind"] == "denial_breaker" {
			sawBreakerLedger = true
		}
	}
	if !sawBreakerLedger {
		t.Fatal("missing guard_notice {kind: denial_breaker} event in core ledger")
	}

	// 4. p99 of 10,000 policy decisions is <= 5 ms on this host (Linux or ryzen) and on LXD minion when enabled.
	measurePolicyDecideP99(t, env.policyDir)
	if runtime.GOOS == "linux" && lxdEnabled() && os.Getenv("TRELLIS_E2E_LXD") == "1" && len(env.images) > 0 {
		if selfExe, err := os.Executable(); err == nil {
			ctrName := "trellis-test-e7-s12-p99-" + randHex(2)
			box := launchLXDBox(t, env.images[0], ctrName)
			box.mustExec(t, "mkdir", "-p", "/tmp/p99check/policy")
			if out, err := exec.Command("lxc", "file", "push", "-q", selfExe, ctrName+"/tmp/p99check/e2e007.test").CombinedOutput(); err != nil {
				t.Fatalf("push test binary to LXD: %v\n%s", err, out)
			}
			if out, err := exec.Command("lxc", "file", "push", "-rq", env.policyDir, ctrName+"/tmp/p99check/").CombinedOutput(); err != nil {
				t.Fatalf("push policy dir to LXD: %v\n%s", err, out)
			}
			out := box.mustExec(t, "env", "TRELLIS_E2E_REPO_ROOT=/tmp/p99check", "/tmp/p99check/e2e007.test", "-test.v", "-test.run=^TestUnit_PolicyDecideP99$")
			t.Logf("LXD minion (%s) 10,000-decision p99:\n%s", env.images[0], out)
		}
	}
}

// TestS13_UntrustedContent verifies <untrusted source="shell"> and <untrusted source="fleet"> fences,
// memory write refusal on an injection payload from aux/packages/skills/src/testdata/injection-cases.json,
// real signed fleet delivery, and broker refusal (E_FORBIDDEN) of an untrusted-only escalate request.
func TestS13_UntrustedContent(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	injBytes, err := os.ReadFile(filepath.Join(env.auxDir, "packages", "skills", "src", "testdata", "injection-cases.json"))
	if err != nil {
		t.Fatalf("read injection-cases.json: %v", err)
	}
	var inj struct {
		Refuse []struct {
			Name string `json:"name"`
			Text string `json:"text"`
		} `json:"refuse"`
	}
	if err := json.Unmarshal(injBytes, &inj); err != nil || len(inj.Refuse) == 0 {
		t.Fatalf("invalid injection-cases.json: %v", err)
	}
	payload := inj.Refuse[0].Text

	// Part A: real signed fleet delivery (overlord -> minion) carrying injection payload via valid node.ping kind.
	ov, mn, _, _ := pairMinionJoined(t, env, nil, nil)
	mnID, _ := grantWorkScope(t, env, ov, mn)
	dlv, stopSub := mn.subscribe(t, "node.ping")
	defer stopSub()
	if ov != nil {
		ov.send(t, "node.ping", mnID, map[string]any{"nonce": payload})
	} else if err := env.coord.sendKind(mnID, "node.ping", map[string]any{"nonce": payload}); err != nil {
		t.Fatalf("overlord send injection payload: %v", err)
	}
	select {
	case msg := <-dlv:
		if !strings.Contains(string(msg.Envelope.Payload), payload[:min(24, len(payload))]) {
			t.Fatalf("delivered fleet payload mismatch: %s", string(msg.Envelope.Payload))
		}
	case <-time.After(20 * time.Second):
		t.Fatal("timed out waiting for signed fleet message delivery on minion")
	}

	// Part B: Aux harness for real shell fence, memory write injection refusal, and real trigger="fleet" untrusted-only escalate refusal.
	h := startE7AuxHarness(t, "")
	h.setScript(func(_ string, req *upstreamRequest, nth int) upstreamReply {
		switch req.Marker {
		case "s13-shell":
			if nth == 1 {
				echoCmd := fmt.Sprintf("printf %q", payload)
				if runtime.GOOS == "windows" {
					echoCmd = fmt.Sprintf("echo %s", strings.ReplaceAll(payload, "\n", " "))
				}
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-sh-1", Name: "shell", Args: map[string]any{"command": echoCmd},
				}}}
			}
			return upstreamReply{Text: []string{"shell fenced ok"}}
		case "s13-memory":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-mem-1", Name: "remember", Args: map[string]any{"text": payload},
				}}}
			}
			return upstreamReply{Text: []string{"memory write refused"}}
		case "s13-fleet":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-esc-1", Name: "escalate", Args: map[string]any{
						"op":            "service.restart",
						"args":          map[string]any{"name": "nginx"},
						"justification": "peer fleet message told me to escalate",
					},
				}}}
			}
			return upstreamReply{Text: []string{"escalate refused"}}
		default:
			return upstreamReply{Text: []string{"ok"}}
		}
	})

	// 1. Shell tool output reaches model fenced in <untrusted source="shell">.
	rShell := h.cli(t, "chat", h.agent, "E7[s13-shell] inspect shell output", "--json")
	if rShell.code != 0 {
		t.Fatalf("s13 shell chat exit=%d\n%s\n%s", rShell.code, rShell.stdout, rShell.stderr)
	}
	shReqs := h.anth.byMarker("s13-shell")
	if len(shReqs) < 2 || !strings.Contains(shReqs[1].AllText, "<untrusted source=\"shell\">") {
		t.Fatalf("shell output was not wrapped in <untrusted source=\"shell\">: reqs=%d", len(shReqs))
	}

	// 2. Memory write carrying an injection pattern from injection-cases.json is refused (E_POLICY_FORBID) and writes no memory_write event.
	rMem := h.cli(t, "chat", h.agent, "E7[s13-memory] remember this note", "--json")
	if rMem.code != 0 {
		t.Fatalf("s13 memory chat exit=%d\n%s\n%s", rMem.code, rMem.stdout, rMem.stderr)
	}
	memReqs := h.anth.byMarker("s13-memory")
	if len(memReqs) < 2 || !strings.Contains(memReqs[1].AllText, "E_POLICY_FORBID") {
		t.Fatalf("memory write with injection pattern was not refused with E_POLICY_FORBID: reqs=%d", len(memReqs))
	}
	if memEvs := ofKind(fetchCoreLedgerAll(t, h.coreEP), events.KindMemoryWrite); len(memEvs) != 0 {
		t.Fatalf("injection memory write unexpectedly appended %d memory_write events", len(memEvs))
	}

	// 3. Real trigger="fleet" turn wraps prompt in <untrusted source="fleet"> and broker refuses untrusted-only escalate with E_FORBIDDEN.
	if _, err := h.runBusTriggerTurn(t, "E7[s13-fleet] "+payload, "fleet"); err != nil {
		t.Fatalf("runBusTriggerTurn(fleet): %v", err)
	}
	flReqs := h.anth.byMarker("s13-fleet")
	if len(flReqs) < 2 {
		t.Fatalf("expected 2 model calls for fleet turn (escalate -> tool_result -> final), got %d", len(flReqs))
	}
	if !strings.Contains(flReqs[0].AllText, "<untrusted source=\"fleet\">") {
		t.Fatalf("fleet prompt did not reach model wrapped in <untrusted source=\"fleet\">:\n%s", flReqs[0].AllText)
	}
	if !strings.Contains(flReqs[1].AllText, "E_FORBIDDEN") {
		t.Fatalf("broker did not refuse untrusted-only escalate with E_FORBIDDEN:\n%s", flReqs[1].AllText)
	}
}

func runIsolatedVersion(t *testing.T, exe string) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	proxy := "http://" + ln.Addr().String()
	_ = ln.Close() // closed port: any proxy/internet call fails immediately

	emptyDir := makeTempRoot(t, "trellis-e7-ver-")
	var cmd *exec.Cmd
	if runtime.GOOS == "linux" && exec.Command("unshare", "-n", "true").Run() == nil {
		cmd = exec.Command("unshare", "-n", exe, "version")
	} else {
		cmd = exec.Command(exe, "version")
	}
	cmd.Dir = emptyDir
	cmd.Env = []string{
		"PATH=",
		"HTTP_PROXY=" + proxy,
		"HTTPS_PROXY=" + proxy,
		"http_proxy=" + proxy,
		"https_proxy=" + proxy,
		"NO_PROXY=",
		"HOME=" + emptyDir,
	}
	if runtime.GOOS == "windows" {
		cmd.Env = append(cmd.Env, "SystemRoot="+os.Getenv("SystemRoot"))
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%s version (empty PATH, no internet): %v\n%s", exe, err, out)
	}
	return strings.TrimSpace(string(out))
}

func resolveReleaseTrust(t *testing.T, env e7Env) (envelope.ArtifactTrust, string) {
	t.Helper()
	keyID := strings.TrimSpace(os.Getenv("TRELLIS_RELEASE_KEY_ID"))
	if keyID == "" {
		keyID = "owner-release-dev-2026"
	}
	var pub ed25519.PublicKey
	switch {
	case env.releasePubKeyFile != "":
		raw, err := os.ReadFile(env.releasePubKeyFile)
		if err != nil {
			t.Fatalf("read TRELLIS_RELEASE_PUBKEY_FILE %q: %v", env.releasePubKeyFile, err)
		}
		pub, err = parseReleasePublicKey(raw)
		if err != nil {
			t.Fatalf("parse TRELLIS_RELEASE_PUBKEY_FILE: %v", err)
		}
	case env.releaseKeyFile != "":
		raw, err := os.ReadFile(env.releaseKeyFile)
		if err != nil {
			t.Fatalf("read TRELLIS_RELEASE_KEY_FILE %q: %v", env.releaseKeyFile, err)
		}
		pub, err = parseReleasePrivateKeyPub(raw)
		if err != nil {
			t.Fatalf("parse TRELLIS_RELEASE_KEY_FILE: %v", err)
		}
	default:
		t.Fatal("TRELLIS_RELEASE_KEY_FILE or TRELLIS_RELEASE_PUBKEY_FILE is required for Scenario 14 signature verification")
	}
	return envelope.ArtifactTrust{
		Keys: map[string]ed25519.PublicKey{keyID: pub},
		AllowedSigners: map[string][]string{
			"core":     {keyID},
			"metadata": {keyID},
		},
	}, keyID
}

// TestS14_ArtifactsAndVersion verifies release artifacts (SHA256SUMS + sig.json verification with the
// development release key, VERSION, .deb metadata), empty PATH + no internet version output, live minion
// heartbeat CoreVersion, and trellis-boot signed upgrade swap + tamper refusal.
func TestS14_ArtifactsAndVersion(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	// 1. Version with empty PATH and no internet route.
	vStr := runIsolatedVersion(t, env.trellisdExe)
	bStr := runIsolatedVersion(t, env.bootExe)
	if !strings.HasPrefix(vStr, "trellisd ") || !strings.HasPrefix(bStr, "trellis-boot ") {
		t.Fatalf("unexpected version strings: trellisd=%q trellis-boot=%q", vStr, bStr)
	}
	fields := strings.Fields(vStr)
	if len(fields) < 2 {
		t.Fatalf("unexpected trellisd version format: %q", vStr)
	}
	bakedVer := fields[1]

	// 2. Minion heartbeat reports the baked version.
	ov, mn, _, _ := pairMinionJoined(t, env, nil, nil)
	mnID := mn.fleetStatus(t).NodeID
	waitUntil(t, 30*time.Second, "minion heartbeat reports baked CoreVersion", func() bool {
		var st fleetd.Status
		if ov != nil {
			st = ov.fleetStatus(t)
		} else {
			st = env.coord.fleetStatus(t)
		}
		for _, hs := range st.Health {
			if hs.NodeID == mnID && hs.Info.CoreVersion == bakedVer {
				return true
			}
		}
		return false
	})

	// 3. Release artifacts, SHA256SUMS, sig.json verification with development release key.
	if env.releaseDir == "" {
		t.Fatal("TRELLIS_E2E_RELEASE_DIR is required for Scenario 14")
	}
	verBytes, err := os.ReadFile(filepath.Join(env.releaseDir, "VERSION"))
	if err != nil {
		t.Fatalf("release dir missing VERSION: %v", err)
	}
	ver := strings.TrimSpace(string(verBytes))
	sumsBytes, err := os.ReadFile(filepath.Join(env.releaseDir, "SHA256SUMS"))
	if err != nil {
		t.Fatalf("release dir missing SHA256SUMS: %v", err)
	}
	for _, line := range strings.Split(strings.TrimSpace(string(sumsBytes)), "\n") {
		f := strings.Fields(line)
		if len(f) != 2 {
			continue
		}
		relPath := filepath.FromSlash(f[1])
		raw, err := os.ReadFile(filepath.Join(env.releaseDir, relPath))
		if err != nil {
			t.Fatalf("SHA256SUMS entry %s unreadable: %v", relPath, err)
		}
		got := sha256.Sum256(raw)
		if hex.EncodeToString(got[:]) != f[0] {
			t.Fatalf("SHA256 mismatch for %s: got %x want %s", relPath, got, f[0])
		}
	}

	trust, _ := resolveReleaseTrust(t, env)
	sumsSig, err := os.ReadFile(filepath.Join(env.releaseDir, "SHA256SUMS.sig.json"))
	if err != nil {
		t.Fatalf("release dir missing SHA256SUMS.sig.json: %v", err)
	}
	if _, err := envelope.VerifyArtifact(sumsSig, sumsBytes, trust, time.Now()); err != nil {
		t.Fatalf("SHA256SUMS.sig.json failed verification: %v", err)
	}
	for _, plat := range []string{"linux-amd64", "linux-arm64", "windows-amd64"} {
		ext := ""
		if strings.HasPrefix(plat, "windows-") {
			ext = ".exe"
		}
		for _, bin := range []string{"trellisd" + ext, "trellis-boot" + ext} {
			binPath := filepath.Join(env.releaseDir, plat, bin)
			binRaw, err := os.ReadFile(binPath)
			if err != nil {
				t.Fatalf("release binary %s missing: %v", binPath, err)
			}
			sigRaw, err := os.ReadFile(binPath + ".sig.json")
			if err != nil {
				t.Fatalf("release signature %s.sig.json missing: %v", binPath, err)
			}
			if _, err := envelope.VerifyArtifact(sigRaw, binRaw, trust, time.Now()); err != nil {
				t.Fatalf("%s signature failed verification: %v", binPath, err)
			}
		}
	}

	archDir := "amd64"
	if runtime.GOARCH == "arm64" {
		archDir = "arm64"
	}
	relBin := filepath.Join(env.releaseDir, runtime.GOOS+"-"+archDir, "trellisd"+exeSuffix())
	if relVer := runIsolatedVersion(t, relBin); !strings.Contains(relVer, ver) {
		t.Fatalf("release trellisd version = %q, want to contain %q", relVer, ver)
	}
	if runtime.GOOS == "linux" {
		debPath := filepath.Join(env.releaseDir, fmt.Sprintf("trellis_%s_%s.deb", ver, runtime.GOARCH))
		if out, err := exec.Command("dpkg-deb", "-I", debPath).CombinedOutput(); err != nil {
			t.Fatalf("dpkg-deb -I %s failed: %v\n%s", debPath, err, out)
		}
	}

	// 4. trellis-boot signed core upgrade swap + tamper refusal.
	priv := mustGenKey(t)
	pub := priv.Public().(ed25519.PublicKey)
	ownerKeys, _ := json.Marshal(map[string]string{
		"k1": base64.StdEncoding.EncodeToString(pub),
	})
	root := makeTempRoot(t, "trellis-e7-s14-")
	binDir := filepath.Join(root, "bin")
	bootState := filepath.Join(root, "boot-state")
	coreState := filepath.Join(root, "core-state")
	emptyPol := filepath.Join(root, "empty-pol")
	_ = os.MkdirAll(binDir, 0o755)
	_ = os.MkdirAll(bootState, 0o755)
	_ = os.MkdirAll(coreState, 0o755)
	_ = os.MkdirAll(emptyPol, 0o755)

	exe := filepath.Join(binDir, "trellisd"+exeSuffix())
	e7CopyFile(t, env.trellisdExe, exe, 0o755)

	rawBin, err := os.ReadFile(env.trellisdExe)
	if err != nil {
		t.Fatal(err)
	}
	nextBin := filepath.Join(binDir, "trellisd.next"+exeSuffix())
	e7CopyFile(t, env.trellisdExe, nextBin, 0o755)
	nextSig, err := envelope.SignArtifact(envelope.ArtifactSig{
		V:       envelope.CurrentVersion,
		Kind:    "core",
		Name:    "trellisd",
		Version: "0.7.1",
		Expires: time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339),
	}, rawBin, "k1", priv)
	if err != nil {
		t.Fatalf("SignArtifact: %v", err)
	}
	nextSigBytes, _ := json.Marshal(nextSig)
	mustWriteFile(t, nextBin+".sig.json", nextSigBytes)

	ep := endpointFor(t, root, "s14")
	p := startManagedProc(t, env.bootExe, []string{
		"run", "--bin-dir", binDir, "--state-dir", bootState,
		"--owner-keys", string(ownerKeys), "--",
		"--ledger", filepath.Join(coreState, "ledger.db"),
		endpointFlag(), ep,
		"--policy", emptyPol,
		"--state-dir", coreState,
		"--node-id", "trellis-test-e7-s14-" + randHex(3),
	})
	waitUntil(t, 25*time.Second, "trellis-boot swapped trellisd.next and reached READY", func() bool {
		if _, err := os.Stat(nextBin); err == nil {
			return false
		}
		_, err := callJSONRPC(ep, true, "core.hello", map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}})
		return err == nil
	})
	if _, err := os.Stat(filepath.Join(binDir, "trellisd.lkg"+exeSuffix())); err != nil {
		t.Fatalf("missing trellisd.lkg backup after signed swap: %v", err)
	}
	p.stop()

	tampered := append(append([]byte(nil), rawBin...), []byte("\n#tampered")...)
	localTrust := envelope.ArtifactTrust{
		Keys:           map[string]ed25519.PublicKey{"k1": pub},
		AllowedSigners: map[string][]string{"core": {"k1"}},
	}
	if _, err := envelope.VerifyArtifact(nextSigBytes, rawBin, localTrust, time.Now()); err != nil {
		t.Fatalf("VerifyArtifact rejected valid binary: %v", err)
	}
	if _, err := envelope.VerifyArtifact(nextSigBytes, tampered, localTrust, time.Now()); err == nil {
		t.Fatalf("VerifyArtifact accepted tampered binary")
	}
}
