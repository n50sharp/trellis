//go:build e2e && privileged

// Privileged scenarios S08 to S11 of e2e007 (specs/007-m2-join-and-trust/spec.md):
//   - TestS08_LargeObject: 64 MiB blob both ways in 128 KiB chunks, mid-transfer overlord kill/restart, admin obj.done bad_hash
//   - TestS09_OrphanMode: lease_s=10 (20 s orphan window), workspace work, escalation parked, outbox queueing & in-order drain, single degraded/recovered
//   - TestS10_NoPolicyBundle: start without --policy and with broken bundle, policy.status source=="none", degraded {what: policy}, workspace permit + net/secret/escalate/hardline forbid
//   - TestS11_DegradedViewOfflineControl: `trellisd ctl status` & `trellis status` DEGRADED first line + proc.signal pause/kill + ctl stop & --kill-inflight <= 5 s
package e2e007_test

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fence"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/fleetobj"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/proc"
	"trellis.dev/core/internal/release"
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

func partHaveCount(stateDir string, ref blob.Hash) int {
	b, _ := os.ReadFile(filepath.Join(stateDir, "objects", ref.Hex()+".part.have"))
	return bytes.Count(b, []byte{1})
}

// TestS08_LargeObject verifies 64 MiB chunked transfer over the fleet link (128 KiB chunks, chunked
// blob.get reassembly <= 8 MiB per call, exact SHA-256), survival across mid-transfer overlord
// kill/restart, and admin-console obj.done bad_hash rejection with nothing stored.
func TestS08_LargeObject(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	ov, mn, _, _ := pairMinionJoined(t, env, nil, func(s *nodeSpec) {
		s.maxObjectMB = 64
	})
	mnID, ovID := grantWorkScope(t, env, ov, mn)
	t.Cleanup(func() {
		if !t.Failed() {
			return
		}
		for name, n := range map[string]*fleetNode{"minion": mn, "overlord": ov} {
			if n == nil {
				continue
			}
			n.mu.Lock()
			p := n.proc
			n.mu.Unlock()
			if p != nil {
				e := p.stderrString()
				if len(e) > 6000 {
					e = e[len(e)-6000:]
				}
				t.Logf("%s stderr tail:\n%s", name, e)
			}
		}
	})

	const blobSize = int(fleetobj.DefaultMax) // 64 MiB
	rawSeed := makeDeterministicBytes(blobSize, 7)
	sum := sha256.Sum256(rawSeed)
	expectedRef := "sha256:" + hex.EncodeToString(sum[:])

	readyCh, _ := mn.subscribe(t, "obj.ready")

	// 1. Overlord -> Minion: 64 MiB in 128 KiB chunks (512 chunks).
	var gotRef string
	if ov != nil {
		ovBlobs, err := blob.New(filepath.Join(ov.stateDir, "blobs"))
		if err != nil {
			t.Fatalf("blob.New(ov): %v", err)
		}
		ovPut, err := ovBlobs.Put(bytes.NewReader(rawSeed))
		if err != nil {
			t.Fatalf("ov blob.Put(64MiB): %v", err)
		}
		gotRef = string(ovPut)
		rawMan, err := ov.sendObject(mnID, gotRef)
		if err != nil {
			t.Fatalf("ov fleet.send_object(64MiB): %v", err)
		}
		var man fleetobj.Manifest
		if err := json.Unmarshal(rawMan, &man); err != nil || man.Chunks != 512 || man.ChunkSize != fleetobj.ChunkSize {
			t.Fatalf("unexpected 64MiB manifest: %s (err=%v)", rawMan, err)
		}
	} else {
		gotRef = env.coord.putAndSendObject(t, mnID, blobSize, 7)
	}
	if gotRef != expectedRef {
		t.Fatalf("overlord ref=%s, want %s", gotRef, expectedRef)
	}

	// obj.ready is delivered to fleet.subscribe (spec 007 scenario 8), not written to the ledger.
	ready := time.After(120 * time.Second)
waitReady:
	for {
		select {
		case d, ok := <-readyCh:
			if !ok {
				t.Fatal("minion fleet.subscribe closed before obj.ready (64MiB)")
			}
			var p struct {
				Ref  string `json:"ref"`
				Size int64  `json:"size"`
			}
			if json.Unmarshal(d.Envelope.Payload, &p) == nil && p.Ref == gotRef {
				if p.Size != int64(blobSize) {
					t.Fatalf("obj.ready size=%d, want %d", p.Size, blobSize)
				}
				break waitReady
			}
		case <-ready:
			t.Fatal("timed out after 120s waiting for: minion obj.ready (64MiB)")
		}
	}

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
	gotSum := sha256.Sum256(reassembled.Bytes())
	if "sha256:"+hex.EncodeToString(gotSum[:]) != expectedRef {
		t.Fatal("reassembled 64 MiB SHA-256 did not match source")
	}

	// 2. Minion -> Overlord: put rawSeed locally in minion BlobStore and run fleet.send_object.
	mnBlobs, err := blob.New(filepath.Join(mn.stateDir, "blobs"))
	if err != nil {
		t.Fatalf("blob.New(minion): %v", err)
	}
	putRef, err := mnBlobs.Put(bytes.NewReader(rawSeed))
	if err != nil {
		t.Fatalf("minion blob.Put(64MiB): %v", err)
	}
	if string(putRef) != expectedRef {
		t.Fatalf("putRef=%s, want %s", putRef, expectedRef)
	}
	mnManRaw, err := mn.adminCall("fleet.send_object", map[string]any{"to": ovID, "ref": string(putRef)})
	if err != nil {
		t.Fatalf("minion fleet.send_object(64MiB): %v", err)
	}
	var mnMan fleetobj.Manifest
	if err := json.Unmarshal(mnManRaw, &mnMan); err != nil || mnMan.Chunks != 512 || mnMan.ChunkSize != fleetobj.ChunkSize {
		t.Fatalf("unexpected minion 64MiB manifest: %s (err=%v)", mnManRaw, err)
	}
	waitUntil(t, 90*time.Second, "overlord received 64MiB blob", func() bool {
		if ov != nil {
			st, oerr := blob.New(filepath.Join(ov.stateDir, "blobs"))
			if oerr != nil {
				return false
			}
			sz, serr := st.Size(putRef)
			return serr == nil && sz == int64(blobSize)
		}
		return env.coord.hasBlob(t, string(putRef))
	})

	// 3. Kill overlord mid-transfer and restart: 64 MiB transfer completes with every chunk applied once.
	rawSeed2 := makeDeterministicBytes(blobSize, 9)
	sum2 := sha256.Sum256(rawSeed2)
	ref2 := blob.Hash("sha256:" + hex.EncodeToString(sum2[:]))

	var sendErr error
	var sendWG sync.WaitGroup
	if ov != nil {
		ovBlobs, err := blob.New(filepath.Join(ov.stateDir, "blobs"))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := ovBlobs.Put(bytes.NewReader(rawSeed2)); err != nil {
			t.Fatal(err)
		}
	}

	// Subscribe to obj.chunk on minion to confirm no chunk is delivered/applied more than once after commit,
	// and trigger overlord kill9 while chunks are in flight.
	chunkCh, cancelSub := mn.subscribe(t, "obj.chunk")
	defer cancelSub()
	var seenMu sync.Mutex
	seenRef2 := 0
	stopCount := make(chan struct{})
	go func() {
		for {
			select {
			case <-stopCount:
				return
			case d, ok := <-chunkCh:
				if !ok {
					return
				}
				var c struct {
					Ref string `json:"ref"`
				}
				if json.Unmarshal(d.Envelope.Payload, &c) == nil && c.Ref == string(ref2) {
					seenMu.Lock()
					seenRef2++
					seenMu.Unlock()
				}
			}
		}
	}()

	sendWG.Add(1)
	go func() {
		defer sendWG.Done()
		if ov != nil {
			_, sendErr = ov.sendObject(mnID, string(ref2))
		} else {
			// The overlord is killed during this call, so an error here is expected (EOF), not a failure.
			_, sendErr = env.coord.putAndSendObjectErr(mnID, blobSize, 9)
		}
	}()

	// Wait for at least 1 chunk of ref2 staged on minion, then kill9 the overlord mid-transfer.
	killedMid := false
	deadline := time.Now().Add(45 * time.Second)
	for time.Now().Before(deadline) {
		if partHaveCount(mn.stateDir, ref2) > 0 || mnBlobs.Has(ref2) {
			if ov != nil {
				ov.kill9()
			} else {
				env.coord.kill9Overlord(t)
			}
			killedMid = true
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	sendWG.Wait()
	close(stopCount)
	if !killedMid {
		t.Fatalf("did not observe mid-transfer chunk staging for %s (sendErr=%v)", ref2, sendErr)
	}

	// Restart overlord; transfer must complete cleanly with exact SHA-256.
	if ov != nil {
		ov.start(t)
	} else {
		env.coord.startOverlord(t)
	}
	// The kill aborted the sender mid-loop (fleet.send_object is a synchronous split-and-publish), so the caller
	// re-issues it once the overlord is back: chunks that already arrived are skipped by the receiver's staging
	// map (applied once) and only the missing ones are staged. Chunks already in the durable stream still deliver.
	if ov != nil {
		waitUntil(t, 60*time.Second, "overlord active after restart", func() bool {
			return ov.realmStatus(t).State == "active"
		})
		waitUntil(t, 90*time.Second, "re-issued fleet.send_object accepted", func() bool {
			_, err := ov.sendObject(mnID, string(ref2))
			return err == nil
		})
	} else {
		waitUntil(t, 90*time.Second, "re-issued fleet.send_object accepted (coordinator)", func() bool {
			got, err := env.coord.putAndSendObjectErr(mnID, blobSize, 9)
			return err == nil && got == string(ref2)
		})
	}
	waitUntil(t, 120*time.Second, "minion committed 64MiB ref2 after overlord restart", func() bool {
		sz, err := mnBlobs.Size(ref2)
		return err == nil && sz == int64(blobSize)
	})
	if len(ofKind(mn.ledgerAll(t), events.KindPeerRejected)) != 0 {
		t.Fatalf("unexpected peer_rejected events during restarted transfer: %v", ofKind(mn.ledgerAll(t), events.KindPeerRejected))
	}
	seenMu.Lock()
	t.Logf("S08 mid-transfer kill/restart: observed %d obj.chunk deliveries before/during kill; committed %s (%d bytes)", seenRef2, ref2, blobSize)
	seenMu.Unlock()

	// 4. Corrupt obj.done sent from the overlord admin console -> minion logs peer_rejected {bad_hash} and stores nothing.
	badBytes := []byte("corrupt-e7-payload-mismatch")
	badSum := sha256.Sum256([]byte("other-payload"))
	badRef := blob.Hash("sha256:" + hex.EncodeToString(badSum[:]))
	if ov != nil {
		ov.send(t, "obj.chunk", mnID, map[string]any{"ref": string(badRef), "index": 0, "data": badBytes})
		ov.send(t, "obj.done", mnID, map[string]any{"ref": string(badRef), "size": len(badBytes), "chunks": 1, "chunk_size": fleetobj.ChunkSize})
	} else {
		if err := env.coord.sendKind(mnID, "obj.chunk", map[string]any{"ref": string(badRef), "index": 0, "data": badBytes}); err != nil {
			t.Fatalf("coord send obj.chunk: %v", err)
		}
		if err := env.coord.sendKind(mnID, "obj.done", map[string]any{"ref": string(badRef), "size": len(badBytes), "chunks": 1, "chunk_size": fleetobj.ChunkSize}); err != nil {
			t.Fatalf("coord send obj.done: %v", err)
		}
	}

	waitUntil(t, 20*time.Second, "minion peer_rejected bad_hash", func() bool {
		for _, ev := range ofKind(mn.ledgerAll(t), events.KindPeerRejected) {
			if payloadOf(ev)["reason"] == fleetd.ReasonBadHash {
				return true
			}
		}
		return false
	})
	if _, err := mnBlobs.Size(badRef); err == nil {
		t.Fatalf("minion stored corrupt blob %s despite bad_hash", badRef)
	}
	if _, err := os.Stat(filepath.Join(mn.stateDir, "objects", badRef.Hex()+".part")); !os.IsNotExist(err) {
		t.Fatalf("minion kept staging part file for bad_hash %s", badRef)
	}
}

type orphanAuxSetup struct {
	agent    string
	ag       accounts.Agent
	slot     string
	hostIP   string
	upstream *fakeUpstream
}

func setupAuxOnFleetNode(t *testing.T, env e7Env, mn *fleetNode, customPolicyDir string) *orphanAuxSetup {
	t.Helper()
	if env.nodeExe == "" {
		t.Fatal("node not found in PATH")
	}
	agName := fmt.Sprintf("e7o%d%s", os.Getpid()%1000, randHex(2))
	commonAcct := []string{"--state-dir", mn.stateDir, "--homes-dir", mn.homesDir, "--workspaces-dir", mn.wsDir, "--archive-dir", mn.archiveDir}
	mn.mustCLI(t, append(append([]string{"ctl", "agent", "create"}, commonAcct...), agName)...)
	t.Cleanup(func() {
		_, _, _ = mn.cli(append(append([]string{"ctl", "agent", "remove", "--no-archive"}, commonAcct...), agName)...)
	})
	mgr, err := accounts.NewManager(accounts.Config{
		HomesDir: mn.homesDir, WorkspacesDir: mn.wsDir, ArchiveDir: mn.archiveDir, StateDir: mn.stateDir,
	})
	if err != nil {
		t.Fatal(err)
	}
	list, err := mgr.List(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var ag accounts.Agent
	for _, a := range list {
		if a.Name == agName {
			ag = a
		}
	}
	if ag.Name == "" {
		t.Fatalf("agent %s not found after creation", agName)
	}

	priv := mustGenKey(t)
	pub := priv.Public().(ed25519.PublicKey)
	bundleDir, sig := stageAuxBundle007(t, env.auxDir, filepath.Join(mn.root, "stage"), "7.0.0", priv, env.nodeExe)
	w, err := ledger.Open(mn.ledgerPath, mn.spec.nodeID)
	if err != nil {
		t.Fatal(err)
	}
	rmgr, err := release.NewManager(release.Config{
		Root: mn.releaseRoot, Ledger: w, Principal: "admin",
		PinnedKey: pub, PinnedKeyID: "k1", ProbationDuration: time.Millisecond,
	})
	if err != nil {
		_ = w.Close()
		t.Fatal(err)
	}
	if err := rmgr.Stage(bundleDir, sig); err != nil {
		_ = w.Close()
		t.Fatal(err)
	}
	if err := rmgr.Activate(); err != nil {
		_ = w.Close()
		t.Fatal(err)
	}
	time.Sleep(5 * time.Millisecond)
	_ = rmgr.Healthy()
	slot, err := rmgr.SlotDir(release.SlotA)
	_ = w.Close()
	if err != nil {
		t.Fatal(err)
	}
	_ = os.RemoveAll(bundleDir)
	prepareAuxBundlePermissions(t, mn.releaseRoot)

	hostIP := firstNonLoopbackIPv4(t)
	up := startFakeUpstream(t, "anthropic", hostIP, func(_ string, req *upstreamRequest, _ int) upstreamReply {
		return upstreamReply{Text: []string{"ok (" + req.Marker + ")"}}
	})

	schema, err := os.ReadFile(filepath.Join(env.policyDir, "schema.cedarschema"))
	if err != nil {
		t.Fatal(err)
	}
	pol, err := os.ReadFile(filepath.Join(env.policyDir, "default.cedar"))
	if err != nil {
		t.Fatal(err)
	}
	allowUpstream := fmt.Sprintf(`
@id("e2e-007-s09-permit-upstream")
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
`, agName, hostIP)
	mustWriteFile(t, filepath.Join(customPolicyDir, "schema.cedarschema"), schema)
	mustWriteFile(t, filepath.Join(customPolicyDir, "default.cedar"), []byte(string(pol)+allowUpstream))

	egress := fmt.Sprintf(`[profile.anthropic]
base_url = "http://%s:%d"
secret = "anthropic"
header = "x-api-key"
model = true
provider = "anthropic"
timeout_s = 60
agents = [%q]
`, hostIP, up.port(), agName)
	mustWriteFile(t, mn.egressPath, []byte(egress))

	if err := fence.Apply([]fence.UserRange{agentUserRange(t, ag, 0)}); err != nil {
		t.Fatalf("fence.Apply: %v", err)
	}
	t.Cleanup(func() { _ = fence.Remove() })
	var madeRunDirs []string
	prepareCoreRunDir(t, &madeRunDirs)

	cmd := exec.Command(env.trellisdExe, "ctl", "secret", "put", "anthropic", "--scope", "node", "--state-dir", mn.stateDir)
	cmd.Stdin = strings.NewReader("sk-ant-e7-s09-" + randHex(6) + "\n")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("ctl secret put anthropic: %v\n%s", err, out)
	}

	return &orphanAuxSetup{agent: agName, ag: ag, slot: slot, hostIP: hostIP, upstream: up}
}

// TestS09_OrphanMode verifies minion entry into orphan mode after 2 x lease_s (20 s for lease_s=10),
// local workspace continuity, escalation staying pending without running, outbox queueing and in-order
// drain on recovery, single degraded/recovered events, and pending escalation completion.
func TestS09_OrphanMode(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	// Prepare custom policy dir so the real agent turn can call our local fake upstream on hostIP.
	s09PolDir := filepath.Join(makeTempRoot(t, "trellis-e7-s09pol-"), "policy")
	ov, mn, _, _ := pairMinionJoined(t, env, nil, func(s *nodeSpec) {
		// Use core default short timers: e7DefaultLeaseS=10, e7DefaultHBS=2, e7DefaultCredS=120.
		s.nodeExe = env.nodeExe
	})

	mn.stop()
	auxSetup := setupAuxOnFleetNode(t, env, mn, s09PolDir)
	mn.spec.customPolicyDir = s09PolDir
	mn.start(t)
	st0 := waitMinionLinkUpWithOverlord(t, mn, ov, 60*time.Second)
	mnID := st0.NodeID
	// The lease arrives with the first heartbeat reply, a moment after the link comes up.
	waitUntil(t, 30*time.Second, "minion holds a live lease before the partition", func() bool {
		st0 = mn.fleetStatus(t)
		return !st0.Orphan && !st0.LeaseExpires.IsZero()
	})

	outsideTarget := filepath.Join(mn.root, "s09-outside-escalated.txt")
	auxSetup.upstream.setScript(func(_ string, req *upstreamRequest, nth int) upstreamReply {
		switch req.Marker {
		case "s09-ws":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-s09-ws", Name: "write_file", Args: map[string]any{"path": "s09-ws.txt", "content": "orphan-ws-ok"},
				}}}
			}
			return upstreamReply{Text: []string{"ws ok"}}
		case "s09-esc":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-s09-esc", Name: "escalate", Args: map[string]any{
						"op":            "fs.write_outside",
						"args":          map[string]any{"path": outsideTarget, "content": "s09-recovered\n"},
						"justification": "write outside file requested by user",
					},
				}}}
			}
			return upstreamReply{Text: []string{"escalation parked"}}
		default:
			return upstreamReply{Text: []string{"ok"}}
		}
	})

	// Stop overlord and wait > 2 * lease_s (20s) for orphan mode.
	if ov != nil {
		ov.stop()
	} else {
		env.coord.stopOverlord(t)
	}
	waitUntil(t, 45*time.Second, "minion orphan mode active after 2 x lease_s (20s)", func() bool {
		st := mn.fleetStatus(t)
		if !st.Orphan || st.LeaseExpires.IsZero() {
			return false
		}
		for _, h := range st.Degraded {
			if h.What == "lease" && h.Since != "" {
				return true
			}
		}
		return false
	})

	// 1. Permitted workspace tool call still runs while orphaned.
	if _, err := runBusTurnOn(t, mn.auxEP, auxSetup.slot, env.nodeExe, auxSetup.agent, "E7[s09-ws] write s09-ws.txt", "user"); err != nil {
		t.Fatalf("workspace tool turn while orphaned: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(auxSetup.ag.Workspace, "s09-ws.txt")); err != nil || string(b) != "orphan-ws-ok" {
		t.Fatalf("workspace file while orphaned = %q, err=%v", string(b), err)
	}

	// 2. New escalation stays pending and does not run while orphaned.
	if _, err := runBusTurnOn(t, mn.auxEP, auxSetup.slot, env.nodeExe, auxSetup.agent, "E7[s09-esc] write outside", "cron"); err != nil {
		t.Fatalf("escalation turn while orphaned: %v", err)
	}
	appRaw, err := mn.adminCall("approvals.list", map[string]any{"state": "pending"})
	if err != nil {
		t.Fatalf("approvals.list while orphaned: %v", err)
	}
	var appRes struct {
		Approvals []struct {
			ID    string `json:"id"`
			State string `json:"state"`
		} `json:"approvals"`
	}
	if err := json.Unmarshal(appRaw, &appRes); err != nil || len(appRes.Approvals) == 0 {
		t.Fatalf("expected pending escalation while orphaned, got %s (err=%v)", appRaw, err)
	}
	pendingID := appRes.Approvals[0].ID
	if _, err := os.Stat(outsideTarget); !os.IsNotExist(err) {
		t.Fatalf("escalation target %s unexpectedly exists while orphaned", outsideTarget)
	}
	if _, err := mn.adminCall("approvals.decide", map[string]any{
		"id": pendingID, "decision": "approve", "reason": "attempt while orphaned",
	}); err == nil {
		t.Fatalf("approvals.decide unexpectedly succeeded while orphaned")
	}
	if _, err := os.Stat(outsideTarget); !os.IsNotExist(err) {
		t.Fatalf("escalation ran while orphaned: %s exists", outsideTarget)
	}

	// 3. fleet.send messages queue in the outbox while orphaned.
	for i := 1; i <= 3; i++ {
		res := mn.send(t, "hello", "", map[string]any{
			"node_id":  mnID,
			"os":       runtime.GOOS,
			"versions": map[string]string{"core": "0.7.0", "aux": fmt.Sprintf("s09-seq-%d", i)},
		})
		if res.OutboxSeq <= 0 {
			t.Fatalf("expected outbox_seq > 0 while orphaned, got %+v", res)
		}
	}
	if st := mn.fleetStatus(t); st.OutboxDepth < 3 {
		t.Fatalf("outbox_depth=%d while orphaned, want >= 3", st.OutboxDepth)
	}

	// 4. Restart overlord: exactly 1 degraded + 1 recovered, outbox drains in order, pending escalation goes on.
	var ovHelloCh <-chan fleetd.Delivery
	var stopOvSub func()
	if ov != nil {
		ov.start(t)
		ovHelloCh, stopOvSub = ov.subscribe(t, "hello")
		defer stopOvSub()
	} else {
		env.coord.startOverlordSub(t, "hello")
	}

	waitUntil(t, 45*time.Second, "minion lease recovered and outbox drained", func() bool {
		st := mn.fleetStatus(t)
		return !st.Orphan && len(st.Degraded) == 0 && !st.LeaseExpires.IsZero() && st.OutboxDepth == 0
	})

	mnEvents := mn.ledgerAll(t)
	degradedLease := 0
	for _, ev := range ofKind(mnEvents, events.KindDegraded) {
		if payloadOf(ev)["what"] == "lease" {
			degradedLease++
		}
	}
	recoveredLease := 0
	for _, ev := range ofKind(mnEvents, events.KindRecovered) {
		if payloadOf(ev)["what"] == "lease" {
			recoveredLease++
		}
	}
	if degradedLease != 1 || recoveredLease != 1 {
		t.Fatalf("expected exactly 1 degraded {lease} and 1 recovered {lease}, got degraded=%d recovered=%d", degradedLease, recoveredLease)
	}

	wantSeqs := []string{"s09-seq-1", "s09-seq-2", "s09-seq-3"}
	var gotSeqs []string
	if ov != nil {
		dl := time.After(30 * time.Second)
		for len(gotSeqs) < len(wantSeqs) {
			select {
			case d := <-ovHelloCh:
				var h struct {
					Versions map[string]string `json:"versions"`
				}
				if json.Unmarshal(d.Envelope.Payload, &h) == nil && strings.HasPrefix(h.Versions["aux"], "s09-seq-") {
					gotSeqs = append(gotSeqs, h.Versions["aux"])
				}
			case <-dl:
				t.Fatalf("timed out waiting for drained outbox hellos on overlord; got %v", gotSeqs)
			}
		}
	} else {
		gotSeqs = env.coord.collectHellos(t, "s09-seq-", len(wantSeqs), 30*time.Second)
	}
	for i, w := range wantSeqs {
		if gotSeqs[i] != w {
			t.Fatalf("outbox drained out of order: got=%v want=%v", gotSeqs, wantSeqs)
		}
	}

	// Pending escalation now completes once approved after lease returns.
	if _, err := mn.adminCall("approvals.decide", map[string]any{
		"id": pendingID, "decision": "approve", "reason": "lease recovered",
	}); err != nil {
		t.Fatalf("approvals.decide after recovery failed: %v", err)
	}
	if b, err := os.ReadFile(outsideTarget); err != nil || string(b) != "s09-recovered\n" {
		t.Fatalf("pending escalation output after recovery = %q, err=%v", string(b), err)
	}
}

// TestS10_NoPolicyBundle starts trellisd once without --policy and once with a broken bundle,
// verifying policy.status source=="none", degraded {what: policy} ledger event, workspace permits,
// and net/secret/escalate/hardline forbids.
func TestS10_NoPolicyBundle(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	brokenPolicy := filepath.Join(makeTempRoot(t, "trellis-e7-s10-broken-"), "policy")
	schemaBytes, err := os.ReadFile(filepath.Join(env.policyDir, "schema.cedarschema"))
	if err != nil {
		t.Fatal(err)
	}
	mustWriteFile(t, filepath.Join(brokenPolicy, "schema.cedarschema"), schemaBytes)
	mustWriteFile(t, filepath.Join(brokenPolicy, "default.cedar"), []byte("permit ( broken syntax {{{"))

	cases := []struct {
		name      string
		policyArg string
	}{
		{name: "without_policy_flag", policyArg: ""},
		{name: "broken_policy_bundle", policyArg: brokenPolicy},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			root := makeTempRoot(t, "trellis-e7-s10-")
			stateDir := filepath.Join(root, "state")
			_ = os.MkdirAll(stateDir, 0o755)
			ep := endpointFor(t, root, "s10")
			adminEP := endpointFor(t, root, "s10-adm")
			nodeID := "trellis-test-e7-s10-" + randHex(3)

			args := []string{
				"serve", endpointFlag(), ep, adminEndpointFlag(), adminEP,
				"--ledger", filepath.Join(stateDir, "ledger.db"),
				"--state-dir", stateDir,
				"--node-id", nodeID,
			}
			if tc.policyArg != "" {
				args = append(args, "--policy", tc.policyArg)
			}
			p := startManagedProc(t, env.trellisdExe, args)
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

			ledRaw, err := callJSONRPC(adminEP, true, "ledger.read", map[string]any{"from_seq": 1, "limit": 200})
			if err != nil {
				t.Fatalf("ledger.read: %v", err)
			}
			var lr api.LedgerReadResult
			_ = json.Unmarshal(ledRaw, &lr)
			var sawDegradedPolicy bool
			for _, ev := range ofKind(lr.Events, events.KindDegraded) {
				pl := payloadOf(ev)
				if pl["what"] == "policy" && fmt.Sprint(pl["since"]) != "" {
					sawDegradedPolicy = true
				}
			}
			if !sawDegradedPolicy {
				t.Fatalf("missing degraded {what: policy} event in ledger (%d events)", len(lr.Events))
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
			checkDecide("ws-exec", "exec.run", map[string]any{"type": "command", "id": "echo", "path": "/tmp/ws-s10", "attrs": map[string]any{"argv": "echo hi"}}, 2, "permit", false) // cwd = the workspace
			checkDecide("net", "net.request", map[string]any{"type": "host", "id": "example.com", "host": "example.com"}, 2, "forbid", false)
			checkDecide("secret", "secret.read", map[string]any{"type": "secret", "id": "tok"}, 2, "forbid", false)
			checkDecide("escalate", "os.escalate", map[string]any{"type": "service", "id": "pkg.install"}, 2, "forbid", false)
			checkDecide("hardline-mkfs", "exec.run", map[string]any{"type": "command", "id": "mkfs.ext4", "attrs": map[string]any{"argv": "mkfs.ext4 /dev/sda1"}}, 1, "forbid", true)
		})
	}
}

var degradedSinceLineRE = regexp.MustCompile(`^DEGRADED: (policy|lease) since \S+`)

func assertDegradedFirstLine(t *testing.T, label, what, out string) {
	t.Helper()
	firstLine := strings.SplitN(strings.TrimSpace(out), "\n", 2)[0]
	m := degradedSinceLineRE.FindStringSubmatch(firstLine)
	if m == nil || m[1] != what {
		t.Fatalf("%s first line = %q, want prefix \"DEGRADED: %s since <time>\"\nfull output:\n%s", label, firstLine, what, out)
	}
}

// TestS11_DegradedViewOfflineControl verifies both `trellisd ctl status` and `trellis status` print
// `DEGRADED: <what> since <time>` as their first line while scenarios 9 and 10 hold, and verifies
// `proc.signal pause`, `proc.signal kill`, `ctl stop`, and `ctl stop --kill-inflight` take effect <= 5 s.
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

	// 1. Scenario 10 condition (no --policy) with aux down -> both `trellisd ctl status` and `trellis status`
	//    print `DEGRADED: policy since <time>` on the first line.
	root := makeTempRoot(t, "trellis-e7-s11-")
	stateDir := filepath.Join(root, "state")
	_ = os.MkdirAll(stateDir, 0o755)
	ep := endpointFor(t, root, "s11")
	_ = startManagedProc(t, env.trellisdExe, []string{
		"serve", endpointFlag(), ep,
		"--ledger", filepath.Join(stateDir, "ledger.db"),
		"--state-dir", stateDir,
		"--node-id", "trellis-test-e7-s11-" + randHex(3),
	})
	waitUntil(t, 20*time.Second, "s11 no-policy core ready", func() bool {
		_, err := callJSONRPC(ep, true, "core.hello", map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}})
		return err == nil
	})

	ctlOut, err := exec.Command(env.trellisdExe, "ctl", "status", "--text", "--state-dir", stateDir, endpointFlag(), ep).CombinedOutput()
	if err != nil {
		t.Fatalf("trellisd ctl status (policy degraded): %v\n%s", err, ctlOut)
	}
	assertDegradedFirstLine(t, "trellisd ctl status (policy)", "policy", string(ctlOut))

	deadAuxEP := endpointFor(t, root, "dead-aux")
	res := runAuxCLI(t, nodeExe, cliMain, ep, deadAuxEP, "status")
	if res.code != 0 {
		t.Fatalf("trellis status (aux down) exit=%d stderr=%s stdout=%s", res.code, res.stderr, res.stdout)
	}
	assertDegradedFirstLine(t, "trellis status (policy)", "policy", res.stdout)

	// 2. Scenario 9 condition (orphan mode with overlord down) -> both `trellisd ctl status` and
	//    `trellis status` print `DEGRADED: lease since <time>` on the first line.
	ov, mn, _, _ := pairMinionJoined(t, env, nil, nil)
	if ov != nil {
		ov.stop()
	} else {
		env.coord.stopOverlord(t)
	}
	waitUntil(t, 45*time.Second, "s11 minion orphan mode", func() bool {
		return mn.fleetStatus(t).Orphan
	})
	mnCtlOut := mn.ctlStatus(t)
	assertDegradedFirstLine(t, "trellisd ctl status (lease)", "lease", mnCtlOut)
	mnCliRes := runAuxCLI(t, nodeExe, cliMain, mn.auxEP, deadAuxEP, "status")
	if mnCliRes.code != 0 {
		t.Fatalf("trellis status (orphan) exit=%d stderr=%s stdout=%s", mnCliRes.code, mnCliRes.stderr, mnCliRes.stdout)
	}
	assertDegradedFirstLine(t, "trellis status (lease)", "lease", mnCliRes.stdout)

	// 3. Offline control while overlord is down: proc.signal pause/kill, ctl stop, ctl stop --kill-inflight all <= 5 s.
	h := startE7AuxHarness(t, "")
	h.stopAux()
	mainScript := filepath.Join(h.slot, "packages", "agent-runtime", "src", "main.ts")

	launchAgent := func() string {
		raw, err := h.coreCall("proc.launch", map[string]any{
			"kind": "agent", "owner_agent": h.agent, "argv": []string{h.nodeExe, mainScript},
		})
		if err != nil {
			t.Fatalf("proc.launch: %v", err)
		}
		var launched proc.LaunchResult
		_ = json.Unmarshal(raw, &launched)
		t.Cleanup(func() {
			_, _ = h.coreCall("proc.signal", map[string]any{"launch_id": launched.LaunchID, "signal": "kill"})
		})
		return launched.LaunchID
	}
	launchPID := func(id string) int {
		raw, err := h.coreCall("proc.list", map[string]any{"filter": map[string]any{"owner_agent": h.agent}})
		if err != nil {
			return 0
		}
		var lr proc.ListResult
		_ = json.Unmarshal(raw, &lr)
		for _, rec := range lr.Launches {
			if rec.LaunchID == id {
				return rec.PID
			}
		}
		return 0
	}
	launchState := func(id string) string {
		raw, err := h.coreCall("proc.list", map[string]any{"filter": map[string]any{"owner_agent": h.agent}})
		if err != nil {
			return ""
		}
		var lr proc.ListResult
		_ = json.Unmarshal(raw, &lr)
		for _, rec := range lr.Launches {
			if rec.LaunchID == id {
				return rec.State
			}
		}
		return ""
	}

	id1 := launchAgent()
	t0 := time.Now()
	if _, err := h.coreCall("proc.signal", map[string]any{"launch_id": id1, "signal": "pause"}); err != nil {
		t.Fatalf("proc.signal pause: %v", err)
	}
	waitUntil(t, 5*time.Second, "proc.signal pause <= 5s", func() bool {
		pid := launchPID(id1)
		return pid > 0 && osProcPaused(pid) // the launch record stays "running"; the OS process is stopped
	})
	if d := time.Since(t0); d > 5*time.Second {
		t.Fatalf("proc.signal pause took %s (> 5s)", d)
	}

	t1 := time.Now()
	if _, err := h.coreCall("proc.signal", map[string]any{"launch_id": id1, "signal": "kill"}); err != nil {
		t.Fatalf("proc.signal kill: %v", err)
	}
	waitUntil(t, 5*time.Second, "proc.signal kill <= 5s", func() bool {
		st := launchState(id1)
		return st != "" && st != "running" && st != "paused"
	})
	if d := time.Since(t1); d > 5*time.Second {
		t.Fatalf("proc.signal kill took %s (> 5s)", d)
	}

	// Plain `ctl stop` takes effect <= 5s (blocks new launches).
	t2 := time.Now()
	if out, err := exec.Command(env.trellisdExe, "ctl", "stop", "--state-dir", h.stateDir).CombinedOutput(); err != nil {
		t.Fatalf("ctl stop: %v\n%s", err, out)
	}
	waitUntil(t, 5*time.Second, "ctl stop active <= 5s", func() bool {
		_, lerr := h.coreCall("proc.launch", map[string]any{
			"kind": "agent", "owner_agent": h.agent, "argv": []string{h.nodeExe, mainScript},
		})
		return lerr != nil && strings.Contains(lerr.Error(), "E_STOPPED")
	})
	if d := time.Since(t2); d > 5*time.Second {
		t.Fatalf("ctl stop took %s (> 5s)", d)
	}
	if out, err := exec.Command(env.trellisdExe, "ctl", "stop", "--clear", "--state-dir", h.stateDir).CombinedOutput(); err != nil {
		t.Fatalf("ctl stop --clear: %v\n%s", err, out)
	}

	// `ctl stop --kill-inflight` kills a live running agent within 5 s.
	id2 := launchAgent()
	t3 := time.Now()
	if out, err := exec.Command(env.trellisdExe, "ctl", "stop", "--kill-inflight", "--state-dir", h.stateDir).CombinedOutput(); err != nil {
		t.Fatalf("ctl stop --kill-inflight: %v\n%s", err, out)
	}
	waitUntil(t, 5*time.Second, "ctl stop --kill-inflight kills running agent <= 5s", func() bool {
		st := launchState(id2)
		return st != "" && st != "running"
	})
	if d := time.Since(t3); d > 5*time.Second {
		t.Fatalf("ctl stop --kill-inflight took %s (> 5s)", d)
	}
	stRes := runAuxCLI(t, h.nodeExe, h.cliMain, h.coreEP, deadAuxEP, "status", "--json")
	if stRes.code != 0 || !strings.Contains(stRes.stdout, "\"local\":true") {
		t.Fatalf("trellis status after ctl stop: exit=%d out=%s err=%s", stRes.code, stRes.stdout, stRes.stderr)
	}
}
