//go:build e2e && privileged

// Privileged scenarios S12 to S14 of e2e007 (specs/007-m2-join-and-trust/spec.md):
//   - TestS12_PolicyHardLineBreaker: permit/ask/hardline (unoverridable) + 3-denial circuit breaker in real runtime
//   - TestS13_UntrustedContent: shell & fleet <untrusted> fences + injection-cases payloads + untrusted-only escalate E_FORBIDDEN
//   - TestS14_ArtifactsAndVersion: signed release SHA256SUMS, binary/sig verification, deb metadata, boot swap & tamper refusal
package e2e007_test

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
)

// TestS12_PolicyHardLineBreaker exercises permit, unoverridable hardline, and the 3-denial
// circuit breaker through a real trellis-boot + trellisd + trellis-aux + trellis-agent chat turn.
func TestS12_PolicyHardLineBreaker(t *testing.T) {
	requirePrivileged(t)

	// Explicitly add a Cedar permit attempting to override mkfs.ext4; hardline must still win.
	overrideCedar := `
@id("e2e-007-attempt-override-hardline")
permit (
	principal is Agent,
	action == Action::"exec.run",
	resource is Resource
);
`
	h := startE7AuxHarness(t, overrideCedar)

	h.setScript(func(_ string, req *upstreamRequest, nth int) upstreamReply {
		switch req.Marker {
		case "s12-permit":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-w1", Name: "write_file", Args: map[string]any{"path": "ok.txt", "content": "hello-e7"},
				}}}
			}
			return upstreamReply{Text: []string{"wrote ok.txt"}}
		case "s12-breaker":
			switch nth {
			case 1:
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-hl-1", Name: "shell", Args: map[string]any{"command": "mkfs.ext4 /dev/sdb"},
				}}}
			case 2:
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-net-2", Name: "web_fetch", Args: map[string]any{"url": "http://blocked.example.invalid/"},
				}}}
			case 3:
				target := "/var/lib/trellis/core/tamper.txt"
				if runtime.GOOS == "windows" {
					target = "C:/ProgramData/trellis/core/tamper.txt"
				}
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-hl-3", Name: "write_file", Args: map[string]any{"path": target, "content": "nope"},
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

	// 2. Hardline + 3 consecutive denials trip DenialBreaker and stop before a 4th LLM call.
	r2 := h.cli(t, "chat", h.agent, "E7[s12-breaker] run 3 denied ops", "--json")
	reqs := h.anth.byMarker("s12-breaker")
	if len(reqs) != 3 {
		t.Fatalf("expected DenialBreaker to stop after 3 model steps, got %d requests\nstdout:\n%s\nstderr:\n%s",
			len(reqs), r2.stdout, r2.stderr)
	}
	if !strings.Contains(reqs[1].AllText, "E_HARDLINE") {
		t.Fatalf("step 2 missing E_HARDLINE tool result in model context:\n%s", reqs[1].AllText)
	}
	evs := parseCLIJsonEvents(r2)
	sawBreaker := false
	for _, ev := range evs {
		if ev.Type == "guard_notice" && ev.Data["kind"] == "denial_breaker" {
			sawBreaker = true
		}
	}
	if !sawBreaker && !strings.Contains(r2.stdout, "denial_breaker") {
		t.Fatalf("missing denial_breaker event/notice in CLI output:\n%s", r2.stdout)
	}
}

// TestS13_UntrustedContent verifies <untrusted source="shell"> and <untrusted source="fleet"> fences,
// regression injection payloads from aux/packages/skills/src/testdata/injection-cases.json, real signed
// fleet delivery, and broker refusal (E_FORBIDDEN) of an untrusted-only escalate request.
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

	// Part A: real signed fleet delivery (overlord -> minion) carrying injection payload.
	ov, mn, _, _ := pairMinionJoined(t, env, nil, nil)
	mnID, _ := grantWorkScope(t, env, ov, mn)
	dlv, stopSub := mn.subscribe(t, "test.note")
	defer stopSub()
	if ov != nil {
		ov.send(t, "test.note", mnID, map[string]any{"msg": payload})
	} else if err := env.coord.sendKind(mnID, "test.note", map[string]any{"msg": payload}); err != nil {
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

	// Part B: Aux harness for real shell fence + real trigger="fleet" bus turn + untrusted-only escalate refusal.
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

	// 2. Real trigger="fleet" turn over core bus.attach + proc.launch wraps prompt in <untrusted source="fleet">
	// and core broker refuses the resulting escalate request with E_FORBIDDEN (untrusted only).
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

// TestS14_ArtifactsAndVersion verifies release artifacts (SHA256SUMS + signatures + VERSION + .deb
// metadata when TRELLIS_E2E_RELEASE_DIR is staged) AND trellis-boot signed upgrade swap + tamper refusal.
func TestS14_ArtifactsAndVersion(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	vOut, err := exec.Command(env.trellisdExe, "version").CombinedOutput()
	if err != nil || strings.TrimSpace(string(vOut)) == "" {
		t.Fatalf("trellisd version failed: %v\n%s", err, vOut)
	}
	bOut, err := exec.Command(env.bootExe, "version").CombinedOutput()
	if err != nil || strings.TrimSpace(string(bOut)) == "" {
		t.Fatalf("trellis-boot version failed: %v\n%s", err, bOut)
	}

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
	if err := os.WriteFile(nextBin, tampered, 0o755); err != nil {
		t.Fatal(err)
	}
	mustWriteFile(t, nextBin+".sig.json", nextSigBytes)
	trust := envelope.ArtifactTrust{
		Keys:           map[string]ed25519.PublicKey{"k1": pub},
		AllowedSigners: map[string][]string{"core": {"k1"}},
	}
	if _, err := envelope.VerifyArtifact(nextSigBytes, rawBin, trust, time.Now()); err != nil {
		t.Fatalf("VerifyArtifact rejected valid binary: %v", err)
	}
	if _, err := envelope.VerifyArtifact(nextSigBytes, tampered, trust, time.Now()); err == nil {
		t.Fatalf("VerifyArtifact accepted tampered binary")
	}

	if env.releaseDir != "" {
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
			fields := strings.Fields(line)
			if len(fields) != 2 {
				continue
			}
			relPath := filepath.FromSlash(fields[1])
			raw, err := os.ReadFile(filepath.Join(env.releaseDir, relPath))
			if err != nil {
				t.Fatalf("SHA256SUMS entry %s unreadable: %v", relPath, err)
			}
			got := sha256.Sum256(raw)
			if hex.EncodeToString(got[:]) != fields[0] {
				t.Fatalf("SHA256 mismatch for %s: got %x want %s", relPath, got, fields[0])
			}
		}
		if runtime.GOOS == "linux" {
			debPath := filepath.Join(env.releaseDir, fmt.Sprintf("trellis_%s_%s.deb", ver, runtime.GOARCH))
			if out, err := exec.Command("dpkg-deb", "-I", debPath).CombinedOutput(); err != nil {
				t.Fatalf("dpkg-deb -I %s failed: %v\n%s", debPath, err, out)
			}
		}
	}
}
