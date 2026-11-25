//go:build e2e && privileged

// T188 (spec 013 scenario 7, PRD E24-S08): the overlord lives on a Windows host, installed with
// `install.ps1 -Overlord` (service TrellisBoot); a Linux minion joins it from the pasted install line.
// scripts/e2e-winov.sh runs this file on the Linux box with TRELLIS_E2E_WINOV=1 and
// TRELLIS_E2E_COORD_URL pointing at a coordinator on the Windows host (TRELLIS_E2E_COORD_ATTACH_ADMIN set), so
// the overlord is driven through the tailnet and the coordinator's admin pipe, nothing in-process.
// The e2e006 S1..S11 checks that do not depend on the overlord OS run against the same coordinator unchanged.
package e2e007_test

import (
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/fleetd"
)

// ---------------------------------------------------------------------------------------------------------
// Coordinator side (runs on the Windows host)

func (cs *coordServer) registerWinOv(mux *http.ServeMux, auth func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("/v1/winov-run", auth(cs.handleWinOvRun))
	mux.HandleFunc("/v1/winov-backup", auth(cs.handleWinOvBackup))
	mux.HandleFunc("/v1/winov-restore", auth(cs.handleWinOvRestore))
	mux.HandleFunc("/v1/winov-escalate", auth(cs.handleWinOvEscalate))
}

func (cs *coordServer) trellisd(args ...string) (string, error) {
	out, err := exec.Command(cs.trellisdExe, args...).CombinedOutput()
	return string(out), err
}

func (cs *coordServer) attachedState() (string, string) {
	return cs.attach.state, filepath.Join(filepath.Dir(cs.attach.state), "e2e-winov")
}

// handleWinOvRun runs one trellisd subcommand on the host (used for `ctl rollback`). With stop_service the
// TrellisBoot service is stopped around the run: `ctl` takes the ledger lock the serving trellisd holds.
func (cs *coordServer) handleWinOvRun(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Args        []string `json:"args"`
		StopService bool     `json:"stop_service"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	if !req.StopService {
		out, err := cs.trellisd(req.Args...)
		writeHTTPJSON(w, map[string]any{"ok": err == nil, "output": out})
		return
	}
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.subCancel != nil {
		cs.subCancel()
		cs.subCancel = nil
	}
	n := cs.attach.node()
	_ = n.svcCtl("Stop")
	out, err := cs.trellisd(req.Args...)
	if serr := n.svcStart(); serr != nil {
		writeHTTPJSON(w, map[string]any{"ok": false, "output": out + " | restart: " + serr.Error()})
		return
	}
	cs.ov = n
	writeHTTPJSON(w, map[string]any{"ok": err == nil, "output": out})
}

// handleWinOvEscalate raises one escalation on the host's broker (fs.write_outside into the e2e work dir) and
// returns its escalation id; the runner then answers it through approvals-list / approvals-decide.
func (cs *coordServer) handleWinOvEscalate(w http.ResponseWriter, _ *http.Request) {
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	_, work := cs.attachedState()
	zero := 0
	raw, err := callJSONRPC(ov.adminEP, true, "escalate", map[string]any{
		"op":            "fs.write_outside",
		"args":          map[string]string{"path": filepath.Join(work, "escalated.txt"), "content": "e2e-winov\n"},
		"justification": "e2e-winov escalation",
		"wait_ms":       zero,
	})
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

// handleWinOvBackup creates the owner key once, then runs `trellisd backup run`; it returns the newest backup dir.
func (cs *coordServer) handleWinOvBackup(w http.ResponseWriter, _ *http.Request) {
	state, work := cs.attachedState()
	key, target := filepath.Join(work, "owner.key"), filepath.Join(work, "backups")
	if err := os.MkdirAll(target, 0o700); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if _, err := os.Stat(key); err != nil {
		if out, err := cs.trellisd("backup", "init-key", "--out", key, "--force"); err != nil {
			http.Error(w, "init-key: "+out, 500)
			return
		}
	}
	if out, err := cs.trellisd("backup", "run", "--state-dir", state, "--target", target); err != nil {
		http.Error(w, "backup run: "+out, 500)
		return
	}
	dir, err := newestSubdir(target)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	writeHTTPJSON(w, map[string]string{"dir": dir})
}

// handleWinOvRestore stops the service, restores with --bump-epoch, starts it again and returns the realm status.
func (cs *coordServer) handleWinOvRestore(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Dir string `json:"dir"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	state, work := cs.attachedState()
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.subCancel != nil {
		cs.subCancel()
		cs.subCancel = nil
	}
	n := cs.attach.node()
	_ = n.svcCtl("Stop")
	out, err := cs.trellisd("restore", req.Dir, "--state-dir", state, "--owner-key", filepath.Join(work, "owner.key"), "--bump-epoch")
	if err != nil {
		http.Error(w, "restore: "+out, 500)
		return
	}
	if err := n.svcStart(); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	cs.ov = n
	st, err := n.realmStatus()
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	writeHTTPJSON(w, st)
}

func newestSubdir(dir string) (string, error) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return "", err
	}
	var best string
	var bestT time.Time
	for _, e := range ents {
		if fi, err := e.Info(); err == nil && e.IsDir() && fi.ModTime().After(bestT) {
			best, bestT = filepath.Join(dir, e.Name()), fi.ModTime()
		}
	}
	if best == "" {
		return "", os.ErrNotExist
	}
	return best, nil
}

// ---------------------------------------------------------------------------------------------------------
// Runner side (runs on the Linux box)

func (c *coordClient) winovRun(t *testing.T, args ...string) string {
	t.Helper()
	return c.winovRunOpt(t, false, args...)
}

func (c *coordClient) winovRunOpt(t *testing.T, stopService bool, args ...string) string {
	t.Helper()
	var out struct {
		OK     bool   `json:"ok"`
		Output string `json:"output"`
	}
	c.call(t, "/v1/winov-run", map[string]any{"args": args, "stop_service": stopService}, &out)
	if !out.OK {
		t.Fatalf("trellisd %s on the Windows host failed: %s", strings.Join(args, " "), out.Output)
	}
	return out.Output
}

func TestWinOv_Lane(t *testing.T) {
	requirePrivileged(t)
	if os.Getenv("TRELLIS_E2E_WINOV") != "1" {
		t.Skip("set TRELLIS_E2E_WINOV=1 (scripts/e2e-winov.sh) with a coordinator on the Windows overlord host")
	}
	env := resolveE7Env(t)
	if env.coord == nil {
		t.Fatal("TRELLIS_E2E_WINOV=1 requires TRELLIS_E2E_COORD_URL")
	}
	coord := env.coord

	var ovInfo fleetd.RealmStatus
	t.Run("overlord_installed", func(t *testing.T) {
		ovInfo = coord.ensureOverlord(t, e7DefaultHBS, e7DefaultLeaseS, e7DefaultCredS, false, "")
		if ovInfo.Role != "overlord" || ovInfo.Epoch < 1 {
			t.Fatalf("installed overlord status = %+v, want role overlord and epoch >= 1", ovInfo)
		}
	})
	if t.Failed() {
		t.FailNow()
	}

	coord.startSubscribe(t, "hello")
	var mn *fleetNode
	t.Run("linux_minion_joins", func(t *testing.T) {
		line := coord.nodeInvite(t, "linux")
		_, jarg, err := extractJoinArg(line)
		if err != nil {
			t.Fatalf("parse invite line (%s): %v", redactInstallLine(line), err)
		}
		mn = newFleetNode(t, env, nodeSpec{name: "mn", role: "minion", hostname: testHostname("mn")})
		authBytes, err := os.ReadFile(env.minionAuthFile)
		if err != nil {
			t.Fatal(err)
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
			"realm_id": jarg.RealmID, "realm_pub": jarg.RealmPub, "epoch": jarg.Epoch,
			"overlord_node_key": jarg.OverlordNodeKey, "overlord_host": jarg.OverlordHost,
		})
		mustWriteFile(t, pinPath, pinJSON)
		mn.pinRealm(t, pinPath, false)
		mn.start(t)
		t.Cleanup(func() { mn.stopAndLogout(t) })
		waitUntil(t, 60*time.Second, "minion registered on the Windows overlord", func() bool {
			for _, n := range coord.nodeList(t) {
				if n.Host == mn.spec.hostname {
					if n.State != "approved" && n.State != "active" {
						coord.nodeApprove(t, n.NodeID)
					}
					return true
				}
			}
			return false
		})
		waitMinionLinkUp(t, mn, 60*time.Second)
	})
	if t.Failed() {
		t.FailNow()
	}

	nodeID := func() string {
		for _, n := range coord.nodeList(t) {
			if n.Host == mn.spec.hostname {
				return n.NodeID
			}
		}
		t.Fatal("minion not in the overlord's node list")
		return ""
	}

	t.Run("task_to_minion", func(t *testing.T) {
		ch, cancel := mn.subscribe(t, "task.assign")
		defer cancel()
		if err := coord.sendKind(nodeID(), "task.assign", map[string]any{"id": "winov-task-1", "text": "example.test task"}); err != nil {
			t.Fatalf("send task: %v", err)
		}
		select {
		case d := <-ch:
			t.Logf("minion received a task delivery: %+v", d)
		case <-time.After(30 * time.Second):
			t.Fatal("minion did not receive the task from the Windows overlord")
		}
	})

	t.Run("escalation_answered", func(t *testing.T) {
		var esc map[string]any
		coord.call(t, "/v1/winov-escalate", nil, &esc)
		if len(coord.approvalsList(t, "pending")) == 0 {
			t.Fatalf("escalation raised on the Windows overlord (%v) but no approval is pending", esc)
		}
		decided := false
		for _, a := range coord.approvalsList(t, "pending") {
			if id, _ := a["id"].(string); id != "" {
				if err := coord.approvalsDecide(id, "approve", "e2e-winov"); err != nil {
					t.Fatalf("decide %s: %v", id, err)
				}
				decided = true
				break
			}
		}
		if !decided {
			t.Fatal("pending approvals had no id")
		}
	})

	t.Run("aux_rollback", func(t *testing.T) {
		// ctl opens the ledger itself, so the service is stopped for the run and started again.
		out := coord.winovRunOpt(t, true, "ctl", "rollback")
		t.Logf("ctl rollback: %s", strings.TrimSpace(out))
		waitUntil(t, 60*time.Second, "overlord back after rollback", func() bool {
			return coord.ensureOverlord(t, e7DefaultHBS, e7DefaultLeaseS, e7DefaultCredS, false, "").Role == "overlord"
		})
	})

	t.Run("backup_restore_bump_epoch", func(t *testing.T) {
		var bk struct {
			Dir string `json:"dir"`
		}
		coord.call(t, "/v1/winov-backup", nil, &bk)
		if bk.Dir == "" {
			t.Fatal("backup run returned no backup dir")
		}
		before := coord.ensureOverlord(t, e7DefaultHBS, e7DefaultLeaseS, e7DefaultCredS, false, "").Epoch
		var after fleetd.RealmStatus
		coord.call(t, "/v1/winov-restore", map[string]string{"dir": bk.Dir}, &after)
		if after.Epoch <= before {
			t.Fatalf("restore with --bump-epoch: epoch %d -> %d, want a higher epoch", before, after.Epoch)
		}
		waitUntil(t, 120*time.Second, "minion on the new epoch", func() bool {
			return mn.realmStatus(t).Epoch >= after.Epoch
		})
		waitMinionLinkUp(t, mn, 60*time.Second)
	})
}
