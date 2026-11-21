//go:build e2e && privileged

// Scenarios 4 and 5 of specs/005-m1-agent-works-unattended/spec.md:
//  4. Cron: interval, kill -9 aux no double fire, grace/missed, one-shot, non-UTC tz, per-job model, runs/output, handover.
//  5. Checkpoints: one before first write, invisible to model, roll restores byte-for-byte, git repo unchanged.
package e2e005_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
	_ "time/tzdata"
)

type cronJobJSON struct {
	JobID       string  `json:"job_id"`
	AgentID     string  `json:"agent_id"`
	Spec        string  `json:"spec"`
	TZ          string  `json:"tz"`
	Model       *string `json:"model"`
	Enabled     bool    `json:"enabled"`
	OneShot     bool    `json:"one_shot"`
	NextRunAt   *string `json:"next_run_at"`
	LastRunID   *string `json:"last_run_id"`
	LastOutcome *string `json:"last_outcome"`
}

type cronRunJSON struct {
	RunID     string  `json:"run_id"`
	JobID     string  `json:"job_id"`
	Outcome   string  `json:"outcome"`
	Trigger   string  `json:"trigger"`
	Model     *string `json:"model"`
	OutputRef *string `json:"output_ref"`
	Error     *string `json:"error"`
}

func (s *e5Suite) cronRunsJSON(t *testing.T, jobID string) []cronRunJSON {
	t.Helper()
	r := s.cli(t, "cron", "runs", jobID, "--json")
	if r.code != 0 {
		t.Fatalf("trellis cron runs %s failed:\n%s", jobID, r)
	}
	var res struct {
		Runs []cronRunJSON `json:"runs"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(r.stdout)), &res); err != nil {
		t.Fatalf("parse cron runs json: %v\n%s", err, r)
	}
	return res.Runs
}

func (s *e5Suite) cronShowJSON(t *testing.T, jobID string) cronJobJSON {
	t.Helper()
	r := s.cli(t, "cron", "show", jobID, "--json")
	if r.code != 0 {
		t.Fatalf("trellis cron show %s failed:\n%s", jobID, r)
	}
	var res struct {
		Job cronJobJSON `json:"job"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(r.stdout)), &res); err != nil {
		t.Fatalf("parse cron show json: %v\n%s", err, r)
	}
	return res.Job
}

func (s *e5Suite) waitCronRunOutcome(t *testing.T, jobID, wantOutcome string, timeout time.Duration) cronRunJSON {
	t.Helper()
	run, ok, diag := s.waitCronRunOutcomeE(t, jobID, wantOutcome, timeout)
	if !ok {
		t.Fatal(diag)
	}
	return run
}

// waitCronRunOutcomeE is waitCronRunOutcome without failing: on timeout it returns ok=false and a diagnostic
// naming the observed runs, the job state and the cron ledger events of the job.
func (s *e5Suite) waitCronRunOutcomeE(t *testing.T, jobID, wantOutcome string, timeout time.Duration) (cronRunJSON, bool, string) {
	t.Helper()
	var last []cronRunJSON
	deadline := time.Now().Add(timeout)
	for {
		last = s.cronRunsJSON(t, jobID)
		for _, run := range last {
			if run.Outcome == wantOutcome {
				return run, true, ""
			}
		}
		if time.Now().After(deadline) {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	// Diagnostics: what was observed instead (job state, runs, cron ledger events for the job).
	show := s.cli(t, "cron", "show", jobID, "--json")
	var cronEvs []string
	for _, ev := range s.ledgerAll(t) {
		if ev.Kind != "cron_job" && ev.Kind != "cron_run" {
			continue
		}
		if p := payloadOf(ev); p["job_id"] == jobID {
			cronEvs = append(cronEvs, fmt.Sprintf("seq=%d %s %s", ev.Seq, ev.Kind, mustJSON(p)))
		}
	}
	return cronRunJSON{}, false, fmt.Sprintf("timed out after %s waiting for cron %s run outcome=%s\nobserved runs: %s\ncron show: %s\nledger: %s",
		timeout, jobID, wantOutcome, mustJSON(last), show, strings.Join(cronEvs, "\n  "))
}

// ---------------------------------------------------------------------------------------------------------
// Scenario 4: Cron

func (s *e5Suite) testScenario4(t *testing.T) {
	if r := s.cli(t, "agent", "start", s.agent, "--json"); r.code != 0 {
		t.Fatalf("agent start failed:\n%s", r)
	}

	var (
		killOnce    sync.Once
		killEntered = make(chan struct{})
		killRelease = make(chan struct{})
	)
	s.anth.setScript(func(format string, r *upstreamRequest, nth int) upstreamReply {
		switch r.Marker {
		case "cron_iv":
			return upstreamReply{Text: []string{"cron interval output"}}
		case "cron_kill":
			if nth == 1 {
				killOnce.Do(func() { close(killEntered) })
				select {
				case <-killRelease:
				case <-time.After(5 * time.Second):
				}
				return upstreamReply{Text: []string{"should have been killed"}}
			}
			return upstreamReply{Text: []string{"cron after restart"}}
		case "cron_grace":
			return upstreamReply{Text: []string{"catchup ok"}}
		case "cron_once":
			return upstreamReply{Text: []string{"oneshot ok"}}
		case "cron_tz":
			return upstreamReply{Text: []string{"ny local ok"}}
		case "cron_ho_seed":
			return upstreamReply{Text: []string{"seeded for handover"}}
		}
		return s.defaultScript(format, r, nth)
	})
	s.oai.setScript(func(format string, r *upstreamRequest, nth int) upstreamReply {
		if r.Marker == "cron_model" {
			return upstreamReply{Text: []string{"job model output"}}
		}
		return s.defaultScript(format, r, nth)
	})

	// 4a. Interval job fires and output is retrievable via CLI.
	if r := s.cli(t, "cron", "add", "iv-job", "--every", "2s", "--agent", s.agent, "--prompt", "E2E[cron_iv] interval ping", "--json"); r.code != 0 {
		t.Fatalf("cron add iv-job failed:\n%s", r)
	}
	ivRun := s.waitCronRunOutcome(t, "iv-job", "ok", 20*time.Second)
	outR := s.cli(t, "cron", "output", ivRun.RunID)
	if outR.code != 0 || !strings.Contains(outR.stdout, "cron interval output") {
		t.Fatalf("cron output %s = %q (code %d)", ivRun.RunID, outR.stdout, outR.code)
	}
	_ = s.cli(t, "cron", "delete", "iv-job", "--json")

	// 4b. kill -9 aux halfway through dispatch -> no double fire after restart (at most once).
	if _, err := s.auxCall("cron.create", map[string]any{
		"name": "kill-job", "spec": "every 6s", "agent_id": s.agent, "prompt": "E2E[cron_kill] halfway", "grace_s": 600,
	}); err != nil {
		t.Fatalf("cron.create kill-job: %v", err)
	}
	select {
	case <-killEntered:
	case <-time.After(20 * time.Second):
		t.Fatalf("kill-job never entered upstream dispatch within 20s")
	}
	s.kill9Aux(t)
	close(killRelease)
	s.startAux(t)
	if r := s.cli(t, "agent", "start", s.agent, "--json"); r.code != 0 {
		t.Fatalf("agent start after kill9Aux failed:\n%s", r)
	}
	time.Sleep(1500 * time.Millisecond)
	killRuns := s.cronRunsJSON(t, "kill-job")
	if len(killRuns) != 1 {
		t.Fatalf("kill-job fired %d times across crash/restart, want 1 (at most once): %+v", len(killRuns), killRuns)
	}
	_ = s.cli(t, "cron", "delete", "kill-job", "--json")

	// 4c. Missed run inside grace runs once at start; outside grace recorded as missed.
	s.stopAux(t)
	now := time.Now().UTC()
	graceInDue := now.Add(-30 * time.Second).Format(time.RFC3339)
	graceOutDue := now.Add(-120 * time.Second).Format(time.RFC3339)
	if _, err := s.coreCall("ledger.append", map[string]any{
		"events": []map[string]any{
			{
				"kind": "cron_job", "agent_id": s.agent, "sensitivity": "internal",
				"payload": map[string]any{
					"job_id": "grace-in", "agent_id": s.agent, "spec": "every 1h", "tz": "UTC",
					"prompt": "E2E[cron_grace] inside", "next_run_at": graceInDue,
					"grace_s": 600, "catch_up": true, "enabled": true, "overlap": "skip", "one_shot": false, "outcome": "scheduled",
				},
			},
			{
				"kind": "cron_job", "agent_id": s.agent, "sensitivity": "internal",
				"payload": map[string]any{
					"job_id": "grace-out", "agent_id": s.agent, "spec": "0 0 1 1 *", "tz": "UTC",
					"prompt": "E2E[cron_missed] outside", "next_run_at": graceOutDue,
					"grace_s": 30, "catch_up": true, "enabled": true, "overlap": "skip", "one_shot": false, "outcome": "scheduled",
				},
			},
		},
	}); err != nil {
		t.Fatalf("seed grace-in/grace-out cron_job events: %v", err)
	}
	s.startAux(t)
	if r := s.cli(t, "agent", "start", s.agent, "--json"); r.code != 0 {
		t.Logf("agent start after grace restart: %s", r)
	}
	// Non-fatal so the remaining cron checks (4d..4h) still run and report.
	if inRun, ok, diag := s.waitCronRunOutcomeE(t, "grace-in", "ok", 15*time.Second); !ok {
		t.Errorf("4c grace-in: expected one catch-up run with outcome=ok at aux start; %s", diag)
	} else if inRun.Trigger != "catchup" {
		t.Errorf("grace-in trigger = %q, want catchup", inRun.Trigger)
	}
	if _, ok, diag := s.waitCronRunOutcomeE(t, "grace-out", "missed", 15*time.Second); !ok {
		t.Errorf("4c grace-out: expected a run recorded as missed; %s", diag)
	}
	_ = s.cli(t, "cron", "delete", "grace-in", "--json")
	_ = s.cli(t, "cron", "delete", "grace-out", "--json")

	// 4d. One-shot job fires once and closes.
	atOnce := time.Now().UTC().Add(2 * time.Second).Format(time.RFC3339)
	if r := s.cli(t, "cron", "add", "once-job", "--at", atOnce, "--agent", s.agent, "--prompt", "E2E[cron_once] once", "--json"); r.code != 0 {
		t.Fatalf("cron add once-job failed:\n%s", r)
	}
	s.waitCronRunOutcome(t, "once-job", "ok", 15*time.Second)
	onceJob := s.cronShowJSON(t, "once-job")
	if onceJob.Enabled || !onceJob.OneShot || onceJob.NextRunAt != nil {
		t.Fatalf("once-job did not close cleanly: %+v", onceJob)
	}
	_ = s.cli(t, "cron", "delete", "once-job", "--json")

	// 4e. Non-UTC time zone fires at local time.
	nyLoc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatalf("LoadLocation America/New_York: %v", err)
	}
	localTarget := time.Now().In(nyLoc).Add(2 * time.Second)
	localSpec := localTarget.Format("2006-01-02T15:04:05")
	if r := s.cli(t, "cron", "add", "tz-job", "--at", localSpec, "--tz", "America/New_York", "--agent", s.agent, "--prompt", "E2E[cron_tz] ny local", "--json"); r.code != 0 {
		t.Fatalf("cron add tz-job failed:\n%s", r)
	}
	tzJob := s.cronShowJSON(t, "tz-job")
	if tzJob.TZ != "America/New_York" || tzJob.NextRunAt == nil {
		t.Fatalf("tz-job unexpected: %+v", tzJob)
	}
	s.waitCronRunOutcome(t, "tz-job", "ok", 15*time.Second)
	_ = s.cli(t, "cron", "delete", "tz-job", "--json")

	// Also verify cron expression in Asia/Tokyo (09:00 JST == 00:00Z).
	if r := s.cli(t, "cron", "add", "tokyo-cron", "--cron", "0 9 * * *", "--tz", "Asia/Tokyo", "--agent", s.agent, "--prompt", "tokyo", "--json"); r.code != 0 {
		t.Fatalf("cron add tokyo-cron failed:\n%s", r)
	}
	tkJob := s.cronShowJSON(t, "tokyo-cron")
	if tkJob.NextRunAt == nil || !strings.Contains(*tkJob.NextRunAt, "T00:00:00") {
		t.Fatalf("tokyo-cron next_run_at = %v, want 00:00:00Z (09:00 Asia/Tokyo)", tkJob.NextRunAt)
	}
	_ = s.cli(t, "cron", "delete", "tokyo-cron", "--json")

	// 4f. Per-job model (model_change scope job) and `trellis cron runs` output.
	sinceModel := s.lastSeq(t)
	if r := s.cli(t, "cron", "add", "model-job", "--every", "2s", "--model", e5ModelJob, "--agent", s.agent, "--prompt", "E2E[cron_model] check job model", "--json"); r.code != 0 {
		t.Fatalf("cron add model-job failed:\n%s", r)
	}
	mRun := s.waitCronRunOutcome(t, "model-job", "ok", 15*time.Second)
	if mRun.Model == nil || *mRun.Model != e5ModelJob {
		t.Fatalf("model-job run model = %v, want %s", mRun.Model, e5ModelJob)
	}
	oaiReqs := s.oai.byMarker("cron_model")
	if len(oaiReqs) == 0 || oaiReqs[len(oaiReqs)-1].Model != e5ModelJob {
		t.Fatalf("openai upstream did not see per-job model %s: %+v", e5ModelJob, oaiReqs)
	}
	var sawJobMC bool
	for _, ev := range ofKind(s.ledgerAfter(t, sinceModel), "model_change") {
		p := payloadOf(ev)
		if p["scope"] == "job" && p["to"] == e5ModelJob {
			sawJobMC = true
		}
	}
	if !sawJobMC {
		t.Fatalf("missing ledger model_change with scope=job to=%s", e5ModelJob)
	}
	runsTxt := s.cli(t, "cron", "runs", "model-job")
	if runsTxt.code != 0 || !strings.Contains(runsTxt.stdout, mRun.RunID) || !strings.Contains(runsTxt.stdout, e5ModelJob) {
		t.Fatalf("trellis cron runs text unexpected:\n%s", runsTxt)
	}
	_ = s.cli(t, "cron", "delete", "model-job", "--json")

	// 4g. Handover capsules produced by the same scheduler.
	seedChat := s.mustChatOK(t, "E2E[cron_ho_seed] seed session")
	if _, err := s.coreCall("ledger.append", map[string]any{
		"events": []map[string]any{{
			"kind": "capsule_created", "agent_id": s.agent, "session_id": seedChat.sessionID, "sensitivity": "internal",
			"payload": map[string]any{
				"capsule_id": "cap_e5_seed_" + randHex4(t), "level": "session",
				"covers": []string{seedChat.turnID, seedChat.turnID}, "model": e5ModelPrimary, "prompt_version": "1",
				"fields": map[string]any{
					"goal": "Run handover test", "constraints": []string{}, "decisions": "none",
					"identifiers": []string{}, "open_items": "none", "next_actions": "none",
					"text": "## Goal\nRun handover test.\n## Next actions\n- Continue",
				},
			},
		}},
	}); err != nil {
		t.Fatalf("seed capsule_created for handover: %v", err)
	}
	hoSeq := s.lastSeq(t)
	s.stopAux(t)
	s.auxEnv = []string{"TRELLIS_AUX_HANDOVER_EVERY_S=2"}
	s.startAux(t)
	if r := s.cli(t, "agent", "start", s.agent, "--json"); r.code != 0 {
		t.Fatalf("agent start for handover failed:\n%s", r)
	}
	s.waitCronRunOutcome(t, "system:handover:day", "ok", 20*time.Second)
	s.waitCronRunOutcome(t, "system:handover:week", "ok", 20*time.Second)
	waitUntil(t, 15*time.Second, "day+week handover capsules in ledger", func() bool {
		var hasDay, hasWeek bool
		for _, ev := range ofKind(s.ledgerAfter(t, hoSeq), "capsule_created") {
			lvl, _ := payloadOf(ev)["level"].(string)
			if lvl == "day" {
				hasDay = true
			} else if lvl == "week" {
				hasWeek = true
			}
		}
		return hasDay && hasWeek
	})
	listRes := s.cli(t, "cron", "list", "--json")
	if listRes.code != 0 || !strings.Contains(listRes.stdout, "system:handover:day") || !strings.Contains(listRes.stdout, "system:handover:week") {
		t.Fatalf("cron list missing handover jobs:\n%s", listRes)
	}
	s.stopAux(t)
	s.auxEnv = nil
	s.startAux(t)
}

// ---------------------------------------------------------------------------------------------------------
// Scenario 5: Checkpoints

type cpListItem struct {
	ID        string `json:"id"`
	TurnID    string `json:"turn_id"`
	FileCount int    `json:"fileCount"`
	Bytes     int64  `json:"bytes"`
}

func snapshotDirHashes(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, _ := filepath.Rel(dir, p)
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			out["dir:"+rel] = "dir"
			return nil
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(b)
		out["file:"+rel] = hex.EncodeToString(sum[:])
		return nil
	})
	if err != nil {
		t.Fatalf("snapshotDirHashes(%s): %v", dir, err)
	}
	return out
}

func seedGitTree(t *testing.T, ws string, agOSAccountsFn func(string)) string {
	t.Helper()
	gitDir := filepath.Join(ws, ".git")
	if gitExe, err := exec.LookPath("git"); err == nil {
		cmd := exec.Command(gitExe, "init", "-q")
		cmd.Dir = ws
		if out, err := cmd.CombinedOutput(); err == nil {
			agOSAccountsFn(gitDir)
			return gitDir
		} else {
			t.Logf("git init fallback (%v: %s)", err, string(out))
		}
	}
	// Minimal deterministic .git layout if git binary is absent inside LXD/Windows.
	for _, d := range []string{"objects/info", "refs/heads"} {
		if err := os.MkdirAll(filepath.Join(gitDir, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	mustWrite(t, filepath.Join(gitDir, "HEAD"), []byte("ref: refs/heads/main\n"))
	mustWrite(t, filepath.Join(gitDir, "config"), []byte("[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n"))
	agOSAccountsFn(gitDir)
	return gitDir
}

func (s *e5Suite) testScenario5(t *testing.T) {
	gitDir := seedGitTree(t, s.ag.Workspace, func(p string) { giveToAgent(t, p, s.ag) })
	gitBefore := snapshotDirHashes(t, gitDir)

	f1 := filepath.Join(s.ag.Workspace, "cp-one.bin")
	f2 := filepath.Join(s.ag.Workspace, "cp-two.txt")
	f3 := filepath.Join(s.ag.Workspace, "cp-three-new.txt")
	orig1 := []byte{0x00, 0x01, 0x02, 'a', 'b', 'c', '\n'}
	orig2 := []byte("alpha\nbeta\ngamma\n")
	mustWrite(t, f1, orig1)
	mustWrite(t, f2, orig2)
	giveToAgent(t, f1, s.ag)
	giveToAgent(t, f2, s.ag)
	_ = os.Remove(f3)

	s.anth.setScript(func(format string, r *upstreamRequest, nth int) upstreamReply {
		if r.Marker == "cp_write3" {
			switch r.Step {
			case 0:
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc_cp1", Name: "write_file", Args: map[string]any{"path": "cp-one.bin", "content": "overwritten-one\n"},
				}}}
			case 1:
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc_cp2", Name: "edit_file", Args: map[string]any{"path": "cp-two.txt", "old_string": "beta", "new_string": "BETA_MOD"},
				}}}
			case 2:
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc_cp3", Name: "write_file", Args: map[string]any{"path": "cp-three-new.txt", "content": "brand-new\n"},
				}}}
			default:
				return upstreamReply{Text: []string{"three files updated"}}
			}
		}
		return s.defaultScript(format, r, nth)
	})

	baseSeq := s.lastSeq(t)
	c := s.mustChatOK(t, "E2E[cp_write3] write three files")
	if c.text != "three files updated" {
		t.Fatalf("Scenario 5 chat text = %q", c.text)
	}

	// Verify model never saw any checkpoint tool, ID, or listing.
	cpReqs := s.anth.byMarker("cp_write3")
	if len(cpReqs) != 4 {
		t.Fatalf("expected 4 model requests in cp_write3, got %d", len(cpReqs))
	}
	for i, req := range cpReqs {
		if strings.Contains(strings.ToLower(req.RawBody), "checkpoint") {
			t.Fatalf("upstream request %d leaked checkpoint to model", i)
		}
	}

	// Exactly one checkpoint created for the turn, before the first write tool_result.
	evs := s.ledgerAfter(t, baseSeq)
	var cpCreated []map[string]any
	var cpCreateSeq, firstWriteResSeq int64
	for _, ev := range evs {
		if ev.TurnID != c.turnID {
			continue
		}
		if ev.Kind == "checkpoint" {
			p := payloadOf(ev)
			if p["op"] == "created" {
				cpCreated = append(cpCreated, p)
				if cpCreateSeq == 0 {
					cpCreateSeq = ev.Seq
				}
			}
		}
		if ev.Kind == "tool_result" && firstWriteResSeq == 0 {
			firstWriteResSeq = ev.Seq
		}
	}
	if len(cpCreated) != 1 {
		t.Fatalf("expected 1 checkpoint created event for turn %s, got %d", c.turnID, len(cpCreated))
	}
	cpID, _ := cpCreated[0]["checkpoint_id"].(string)
	if cpID == "" || cpCreateSeq == 0 || cpCreateSeq >= firstWriteResSeq {
		t.Fatalf("checkpoint order invalid: id=%s cpSeq=%d firstWriteResSeq=%d", cpID, cpCreateSeq, firstWriteResSeq)
	}

	// Verify git repo untouched after taking checkpoint.
	gitMid := snapshotDirHashes(t, gitDir)
	if fmt.Sprint(gitMid) != fmt.Sprint(gitBefore) {
		t.Fatalf(".git changed after taking checkpoint:\nbefore=%v\nafter=%v", gitBefore, gitMid)
	}

	// Stop agent and roll back via CLI `trellis checkpoints roll`.
	if r := s.cli(t, "agent", "stop", s.agent, "--json"); r.code != 0 {
		t.Fatalf("agent stop failed:\n%s", r)
	}
	listR := s.cli(t, "checkpoints", "list", s.agent, "--json")
	if listR.code != 0 {
		t.Fatalf("checkpoints list failed:\n%s", listR)
	}
	var cpList struct {
		Checkpoints []cpListItem `json:"checkpoints"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(listR.stdout)), &cpList); err != nil || len(cpList.Checkpoints) == 0 {
		t.Fatalf("parse checkpoints list: %v\n%s", err, listR)
	}
	if cpList.Checkpoints[0].ID != cpID {
		t.Fatalf("latest checkpoint = %s, want %s", cpList.Checkpoints[0].ID, cpID)
	}

	rollR := s.cli(t, "checkpoints", "roll", s.agent, cpID, "--yes", "--json")
	if rollR.code != 0 {
		t.Fatalf("checkpoints roll failed:\n%s", rollR)
	}

	got1, err := os.ReadFile(f1)
	if err != nil || string(got1) != string(orig1) {
		t.Fatalf("cp-one.bin after roll = %x (%v), want %x", got1, err, orig1)
	}
	got2, err := os.ReadFile(f2)
	if err != nil || string(got2) != string(orig2) {
		t.Fatalf("cp-two.txt after roll = %q (%v), want %q", got2, err, orig2)
	}
	if _, err := os.Lstat(f3); !os.IsNotExist(err) {
		t.Fatalf("cp-three-new.txt still exists after rollback")
	}

	// Verify git repo unchanged after rollback.
	gitAfter := snapshotDirHashes(t, gitDir)
	if fmt.Sprint(gitAfter) != fmt.Sprint(gitBefore) {
		t.Fatalf(".git changed after rollback:\nbefore=%v\nafter=%v", gitBefore, gitAfter)
	}

	// Verify checkpoint restored event in ledger.
	var sawRestored bool
	for _, ev := range ofKind(s.ledgerAfter(t, baseSeq), "checkpoint") {
		p := payloadOf(ev)
		if p["checkpoint_id"] == cpID && p["op"] == "restored" {
			sawRestored = true
		}
	}
	if !sawRestored {
		t.Fatalf("missing checkpoint restored ledger event for %s", cpID)
	}
	keys := make([]string, 0, len(gitAfter))
	for k := range gitAfter {
		keys = append(keys, k)
	}
	sort.Strings(keys)
}
