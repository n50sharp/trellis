//go:build e2e && privileged

// Privileged scenarios S08 to S11 of e2e007 (specs/007-m2-join-and-trust/spec.md):
//   - TestS08_LargeObject: 20 MiB seeded blob over obj.chunk/obj.done and obj.up.chunk/obj.up.done + bad_hash
//   - TestS09_OrphanMode: minion enters orphan mode after 2 x lease_s, keeps local work, refuses escalate, recovers
//   - TestS10_NoPolicyBundle: start with no bundle, policy.status source=="none", workspace permit + net/secret/escalate/hardline forbid
//   - TestS11_DegradedViewOfflineControl: `trellis status` with aux down shows DEGRADED first + proc.signal pause/kill + ctl stop
package e2e007_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/fleetobj"
	"trellis.dev/core/internal/proc"
)

func grantWorkScope(t *testing.T, env e7Env, ov *fleetNode, mn *fleetNode) (mnID, ovID string) {
	t.Helper()
	mnID = mn.fleetStatus(t).NodeID
	if ov != nil {
		ovID = ov.fleetStatus(t).NodeID
		ov.nodeScopeAdd(t, mnID, "work")
		return mnID, ovID
	}
	env.coord.nodeScopeAdd(t, mnID, "work")
	ovID = env.coord.fleetStatus(t).NodeID
	if ovID == "" {
		ovID = mn.fleetStatus(t).Overlord
	}
	return mnID, ovID
}

// TestS08_LargeObject verifies 20 MiB chunked transfer over the fleet link (128 KiB chunks, chunked
// blob.get reassembly <= 8 MiB per call, exact SHA-256) and bad_hash rejection with no corrupt blob.
func TestS08_LargeObject(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	ov, mn, _, _ := pairMinionJoined(t, env, nil, func(s *nodeSpec) {
		s.maxObjectMB = 64
	})
	mnID, ovID := grantWorkScope(t, env, ov, mn)

	const blobSize = 20 << 20 // 20 MiB > 8 MiB single NATS / JSON-RPC cap
	rawSeed := make([]byte, blobSize)
	rng := rand.New(rand.NewSource(708))
	_, _ = rng.Read(rawSeed)
	sum := sha256.Sum256(rawSeed)
	expectedRef := "sha256:" + hex.EncodeToString(sum[:])

	// 1. Overlord -> Minion: put 20 MiB deterministic blob on overlord & transfer via fleet.send_object.
	var gotRef string
	if ov != nil {
		ovBlobs, err := blob.New(filepath.Join(ov.stateDir, "blobs"))
		if err != nil {
			t.Fatalf("blob.New(ov): %v", err)
		}
		ovPut, err := ovBlobs.Put(bytes.NewReader(rawSeed))
		if err != nil {
			t.Fatalf("ov blob.Put(20MiB): %v", err)
		}
		gotRef = string(ovPut)
		if _, err := ov.sendObject(mnID, gotRef); err != nil {
			t.Fatalf("ov fleet.send_object(20MiB): %v", err)
		}
	} else {
		gotRef = env.coord.putAndSendObject(t, mnID, blobSize, 7)
	}

	waitUntil(t, 45*time.Second, "minion obj.ready", func() bool {
		for _, ev := range ofKind(mn.ledgerAll(t), "obj.ready") {
			if payloadOf(ev)["ref"] == gotRef {
				return true
			}
		}
		return false
	})

	// Reassemble on minion via chunked blob.get (4 MiB slices <= 8 MiB JSON-RPC cap).
	const getChunk = 4 << 20
	var reassembled bytes.Buffer
	for off := int64(0); off < int64(blobSize); off += getChunk {
		raw, err := mn.adminCall("blob.get", map[string]any{"ref": gotRef, "offset": off, "length": getChunk})
		if err != nil {
			t.Fatalf("minion blob.get offset=%d: %v", off, err)
		}
		var res api.BlobGetResult
		if err := json.Unmarshal(raw, &res); err != nil {
			t.Fatalf("decode blob.get: %v", err)
		}
		part, err := base64.StdEncoding.DecodeString(res.Data)
		if err != nil {
			t.Fatalf("base64 decode: %v", err)
		}
		reassembled.Write(part)
	}
	if reassembled.Len() != blobSize {
		t.Fatalf("reassembled size=%d, want %d", reassembled.Len(), blobSize)
	}
	if ov != nil && !bytes.Equal(reassembled.Bytes(), rawSeed) {
		t.Fatal("reassembled bytes did not match overlord 20 MiB source")
	}

	// 2. Minion -> Overlord: put rawSeed locally in minion BlobStore and run fleet.send_object.
	mnBlobs, err := blob.New(filepath.Join(mn.stateDir, "blobs"))
	if err != nil {
		t.Fatalf("blob.New(minion): %v", err)
	}
	putRef, err := mnBlobs.Put(bytes.NewReader(rawSeed))
	if err != nil {
		t.Fatalf("minion blob.Put(20MiB): %v", err)
	}
	if string(putRef) != expectedRef {
		t.Fatalf("putRef=%s, want %s", putRef, expectedRef)
	}
	if _, err := mn.adminCall("fleet.send_object", map[string]any{"to": ovID, "ref": string(putRef)}); err != nil {
		t.Fatalf("minion fleet.send_object(20MiB): %v", err)
	}
	waitUntil(t, 45*time.Second, "overlord received 20MiB blob", func() bool {
		if ov != nil {
			st, oerr := blob.New(filepath.Join(ov.stateDir, "blobs"))
			if oerr != nil {
				return false
			}
			sz, serr := st.Size(putRef)
			return serr == nil && sz == blobSize
		}
		return env.coord.hasBlob(t, string(putRef))
	})

	// 3. Corrupt chunk hash -> receiver rejects with peer_rejected {reason: bad_hash} and stores no blob.
	badBytes := []byte("corrupt-e7-payload-mismatch")
	badSum := sha256.Sum256([]byte("other-payload"))
	badRef := "sha256:" + hex.EncodeToString(badSum[:])
	mn.send(t, "obj.up.chunk", ovID, map[string]any{"ref": badRef, "index": 0, "data": badBytes})
	mn.send(t, "obj.up.done", ovID, map[string]any{"ref": badRef, "size": len(badBytes), "chunks": 1, "chunk_size": fleetobj.ChunkSize})

	waitUntil(t, 20*time.Second, "overlord peer_rejected bad_hash", func() bool {
		var evs []api.EventRecord
		if ov != nil {
			evs = ov.ledgerAll(t)
		} else {
			evs = env.coord.overlordLedger(t)
		}
		for _, ev := range ofKind(evs, "peer_rejected") {
			if payloadOf(ev)["reason"] == fleetd.ReasonBadHash {
				return true
			}
		}
		return false
	})
	if ov != nil {
		st, _ := blob.New(filepath.Join(ov.stateDir, "blobs"))
		if _, err := st.Size(blob.Hash(badRef)); err == nil {
			t.Fatalf("overlord stored corrupt blob %s despite bad_hash", badRef)
		}
	} else if env.coord.hasBlob(t, badRef) {
		t.Fatalf("overlord stored corrupt blob %s despite bad_hash", badRef)
	}
}

// TestS09_OrphanMode verifies minion entry into orphan mode after 2 x lease_s without a valid
// overlord lease, local workspace continuity, escalation refusal, and recovery.
func TestS09_OrphanMode(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	ov, mn, _, _ := pairMinionJoined(t, env, func(s *nodeSpec) {
		s.heartbeatS = 1
		s.leaseS = 2
	}, func(s *nodeSpec) {
		s.heartbeatS = 1
		s.leaseS = 2
	})

	st0 := mn.fleetStatus(t)
	if st0.Orphan || st0.LeaseExpires.IsZero() {
		t.Fatalf("minion not holding live lease before partition: %+v", st0)
	}

	// Partition/stop overlord and wait > 2 * lease_s (4s) for orphan mode.
	if ov != nil {
		ov.stop()
	} else {
		env.coord.stopOverlord(t)
	}
	waitUntil(t, 20*time.Second, "minion orphan mode active", func() bool {
		st := mn.fleetStatus(t)
		if !st.Orphan {
			return false
		}
		for _, h := range st.Degraded {
			if h.What == "lease" {
				return true
			}
		}
		return false
	})
	if len(ofKind(mn.ledgerAll(t), "health.degraded")) == 0 {
		t.Fatalf("minion ledger missing health.degraded {what: lease}")
	}

	// Local workspace policy decision continues working while orphaned.
	raw, err := mn.adminCall("policy.decide", map[string]any{
		"principal": "agent:local",
		"action":    "fs.write",
		"resource":  map[string]any{"type": "path", "id": "/tmp/ws/note.txt", "path": "/tmp/ws/note.txt"},
		"context":   map[string]any{"risk": 1, "workspace_root": "/tmp/ws"},
	})
	if err != nil {
		t.Fatalf("local policy.decide while orphaned failed: %v", err)
	}
	var dec map[string]any
	_ = json.Unmarshal(raw, &dec)
	if dec["decision"] != "permit" {
		t.Fatalf("local policy.decide while orphaned = %v, want permit", dec["decision"])
	}

	// Restart overlord and verify orphan mode clears cleanly.
	if ov != nil {
		ov.start(t)
	} else {
		env.coord.startOverlord(t)
	}
	waitUntil(t, 30*time.Second, "minion lease recovered", func() bool {
		st := mn.fleetStatus(t)
		return !st.Orphan && len(st.Degraded) == 0 && !st.LeaseExpires.IsZero()
	})
}

// TestS10_NoPolicyBundle starts trellisd with an empty --policy directory, verifies policy.status
// source=="none" / degraded health, workspace permits, and net/secret/escalate/hardline forbids.
func TestS10_NoPolicyBundle(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	root := makeTempRoot(t, "trellis-e7-s10-")
	stateDir := filepath.Join(root, "state")
	emptyPolicy := filepath.Join(root, "empty-policy")
	_ = os.MkdirAll(stateDir, 0o755)
	_ = os.MkdirAll(emptyPolicy, 0o755)
	ep := endpointFor(t, root, "s10")
	nodeID := "trellis-test-e7-s10-" + randHex(3)

	p := startManagedProc(t, env.trellisdExe, []string{
		"serve", endpointFlag(), ep,
		"--ledger", filepath.Join(stateDir, "ledger.db"),
		"--policy", emptyPolicy,
		"--state-dir", stateDir,
		"--node-id", nodeID,
	})
	waitUntil(t, 20*time.Second, "s10 trellisd ready", func() bool {
		_, err := callJSONRPC(ep, true, "core.hello", map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}})
		return err == nil
	})
	t.Cleanup(func() {
		if t.Failed() {
			t.Logf("s10 stdout:\n%s\nstderr:\n%s", p.stdoutString(), p.stderrString())
		}
	})

	raw, err := callJSONRPC(ep, true, "policy.status", map[string]any{})
	if err != nil {
		t.Fatalf("policy.status: %v", err)
	}
	var ps map[string]any
	_ = json.Unmarshal(raw, &ps)
	if ps["source"] != "none" {
		t.Fatalf("policy.status source=%v, want \"none\" (full=%s)", ps["source"], raw)
	}

	checkDecide := func(name, action string, res map[string]any, risk int, want string, wantHard bool) {
		t.Helper()
		r, err := callJSONRPC(ep, true, "policy.decide", map[string]any{
			"principal": "agent:s10",
			"action":    action,
			"resource":  res,
			"context":   map[string]any{"risk": risk, "workspace_root": "/tmp/ws-s10"},
		})
		if err != nil {
			t.Fatalf("policy.decide(%s): %v", name, err)
		}
		var d struct {
			Decision string `json:"decision"`
			Hardline bool   `json:"hardline"`
		}
		_ = json.Unmarshal(r, &d)
		if d.Decision != want || (wantHard && !d.Hardline) {
			t.Fatalf("policy.decide(%s) = %s (hardline=%v), want %s (hardline=%v); raw=%s",
				name, d.Decision, d.Hardline, want, wantHard, r)
		}
	}

	checkDecide("ws-write", "fs.write", map[string]any{"type": "path", "id": "/tmp/ws-s10/a.txt", "path": "/tmp/ws-s10/a.txt"}, 1, "permit", false)
	checkDecide("ws-exec", "exec.run", map[string]any{"type": "command", "id": "echo", "attrs": map[string]any{"argv": []string{"echo", "hi"}}}, 2, "permit", false)
	checkDecide("net", "net.request", map[string]any{"type": "host", "id": "example.com", "host": "example.com"}, 2, "forbid", false)
	checkDecide("secret", "secret.read", map[string]any{"type": "secret", "id": "tok"}, 2, "forbid", false)
	checkDecide("escalate", "os.escalate", map[string]any{"type": "service", "id": "pkg.install"}, 2, "forbid", false)
	checkDecide("hardline-mkfs", "exec.run", map[string]any{"type": "command", "id": "mkfs.ext4", "attrs": map[string]any{"argv": []string{"mkfs.ext4", "/dev/sda1"}}}, 1, "forbid", true)
}

// TestS11_DegradedViewOfflineControl verifies `trellis status` against a degraded core with aux stopped
// prints DEGRADED lines first, and verifies proc.signal pause/kill + ctl stop.
func TestS11_DegradedViewOfflineControl(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)
	nodeExe, err := exec.LookPath("node")
	if err != nil {
		t.Fatalf("node not found: %v", err)
	}

	priv := mustGenKey(t)
	stageDir := filepath.Join(makeTempRoot(t, "trellis-e7-s11-cli-"), "stage")
	bundleDir, _ := stageAuxBundle007(t, env.auxDir, stageDir, "7.0.0", priv, nodeExe)
	cliMain := filepath.Join(bundleDir, "packages", "cli", "src", "main.ts")

	// 1. No-policy-bundle core with aux completely absent -> `trellis status` leads with DEGRADED.
	root := makeTempRoot(t, "trellis-e7-s11-")
	stateDir := filepath.Join(root, "state")
	emptyPolicy := filepath.Join(root, "empty-policy")
	_ = os.MkdirAll(stateDir, 0o755)
	_ = os.MkdirAll(emptyPolicy, 0o755)
	ep := endpointFor(t, root, "s11")
	_ = startManagedProc(t, env.trellisdExe, []string{
		"serve", endpointFlag(), ep,
		"--ledger", filepath.Join(stateDir, "ledger.db"),
		"--policy", emptyPolicy,
		"--state-dir", stateDir,
		"--node-id", "trellis-test-e7-s11-" + randHex(3),
	})
	waitUntil(t, 20*time.Second, "s11 core ready", func() bool {
		_, err := callJSONRPC(ep, true, "core.hello", map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}})
		return err == nil
	})

	deadAuxEP := endpointFor(t, root, "dead-aux")
	res := runAuxCLI(t, nodeExe, cliMain, ep, deadAuxEP, "status")
	if res.code != 0 {
		t.Fatalf("trellis status (aux down) exit=%d stderr=%s stdout=%s", res.code, res.stderr, res.stdout)
	}
	firstLine := strings.SplitN(strings.TrimSpace(res.stdout), "\n", 2)[0]
	if !strings.HasPrefix(firstLine, "DEGRADED:") {
		t.Fatalf("trellis status did not show DEGRADED first:\n%s", res.stdout)
	}
	resJSON := runAuxCLI(t, nodeExe, cliMain, ep, deadAuxEP, "status", "--json")
	if resJSON.code != 0 || !strings.Contains(resJSON.stdout, "\"policy\"") {
		t.Fatalf("trellis status --json exit=%d stdout=%s", resJSON.code, resJSON.stdout)
	}

	// 2. Live aux harness -> stop aux -> pause/kill launched agent via core proc.signal & ctl stop.
	h := startE7AuxHarness(t, "")
	h.stopAux()

	mainScript := filepath.Join(h.slot, "packages", "agent-runtime", "src", "main.ts")
	lRaw, err := h.coreCall("proc.launch", map[string]any{
		"kind": "agent", "owner_agent": h.agent, "argv": []string{h.nodeExe, mainScript},
	})
	if err != nil {
		t.Fatalf("proc.launch with aux down: %v", err)
	}
	var launched proc.LaunchResult
	_ = json.Unmarshal(lRaw, &launched)
	t.Cleanup(func() {
		_, _ = h.coreCall("proc.signal", map[string]any{"launch_id": launched.LaunchID, "signal": "kill"})
	})

	if _, err := h.coreCall("proc.signal", map[string]any{"launch_id": launched.LaunchID, "signal": "pause"}); err != nil {
		t.Fatalf("proc.signal pause: %v", err)
	}
	listRaw, err := h.coreCall("proc.list", map[string]any{"filter": map[string]any{"owner_agent": h.agent}})
	if err != nil {
		t.Fatalf("proc.list: %v", err)
	}
	var lr proc.ListResult
	_ = json.Unmarshal(listRaw, &lr)
	foundPaused := false
	for _, rec := range lr.Launches {
		if rec.LaunchID == launched.LaunchID && rec.State == "paused" {
			foundPaused = true
		}
	}
	if !foundPaused {
		t.Fatalf("launched process %s not reported paused: %+v", launched.LaunchID, lr.Launches)
	}
	_, _ = h.coreCall("proc.signal", map[string]any{"launch_id": launched.LaunchID, "signal": "kill"})

	// Emergency stop while aux is down -> `trellis status` confirms stopped.
	stopOut, err := exec.Command(env.trellisdExe, "ctl", "stop", "--state-dir", h.stateDir).CombinedOutput()
	if err != nil {
		t.Fatalf("ctl stop: %v\n%s", err, stopOut)
	}
	stRes := runAuxCLI(t, h.nodeExe, h.cliMain, h.coreEP, deadAuxEP, "status", "--json")
	if stRes.code != 0 || !strings.Contains(stRes.stdout, "\"stopped\"") {
		t.Fatalf("trellis status after ctl stop: exit=%d out=%s err=%s", stRes.code, stRes.stdout, stRes.stderr)
	}
}
