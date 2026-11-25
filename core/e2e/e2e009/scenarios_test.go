//go:build e2e && privileged

// Scenarios 1 to 6 of specs/009-missions/spec.md as one mission run: each scenario is a subtest that builds on the
// state the one before left, so the run stops at the first failing scenario. The owner is the host's own tailnet
// identity calling the overlord front door on :4443 (/mission/ and /mission/api/*, design decision 7).
package e2e009_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
)

type missionRec struct {
	MissionID       string            `json:"mission_id"`
	Objective       string            `json:"objective"`
	SuccessCriteria []string          `json:"success_criteria"`
	Scope           string            `json:"scope"`
	Apps            []json.RawMessage `json:"apps"`
	TimeWindow      map[string]string `json:"time_window"`
	Constraints     []string          `json:"constraints"`
	State           string            `json:"state"`
}

type planStep struct {
	StepNo      int             `json:"step_no"`
	Instruction string          `json:"instruction"`
	Assignee    string          `json:"assignee"`
	AppID       string          `json:"app_id"`
	AppOrigin   string          `json:"app_origin"`
	App         json.RawMessage `json:"app"`
	TaskID      string          `json:"task_id"`
}

type kanbanCard struct {
	TaskID      string `json:"task_id"`
	MissionID   string `json:"mission_id"`
	Title       string `json:"title"`
	Minion      string `json:"minion"`
	App         string `json:"app"`
	State       string `json:"state"`
	BlockReason string `json:"block_reason"`
	Progress    string `json:"progress"`
	LastStep    string `json:"last_step"`
	PaneID      string `json:"pane_id"`
	MsgID       string `json:"msg_id"`
}

type kanbanBoard struct {
	Columns map[string][]kanbanCard `json:"columns"`
}

func (b kanbanBoard) find(taskID string) (string, kanbanCard, bool) {
	for col, cards := range b.Columns {
		for _, c := range cards {
			if c.TaskID == taskID {
				return col, c, true
			}
		}
	}
	return "", kanbanCard{}, false
}

type chatMsg struct {
	MsgID   string         `json:"msg_id"`
	From    string         `json:"from"`
	To      string         `json:"to"`
	Type    string         `json:"type"`
	Refs    map[string]any `json:"refs"`
	Text    string         `json:"text"`
	Actions []struct {
		Action string `json:"action"`
		Done   string `json:"done"`
	} `json:"actions"`
}

// ref is a string ref of the message ("" when absent or not a string; diff_summary is an object).
func (m chatMsg) ref(k string) string {
	v, _ := m.Refs[k].(string)
	return v
}

func (m chatMsg) offers(action string) bool {
	for _, a := range m.Actions {
		if a.Action == action && a.Done == "" {
			return true
		}
	}
	return false
}

// run is the state one mission carries across the scenarios.
type run struct {
	rig       *e9Rig
	script    *missionScript
	missionID string
	created   time.Time
	steps     []planStep
	// taskOf maps a step marker to its E31 task id once the mission started.
	taskOf map[string]string
}

func TestE2E009MissionCore(t *testing.T) {
	rig := setupE9Rig(t)
	ms := &missionScript{
		spec: rig.mission, origin: rig.env.appOrigin, hold4: newGate(), hold5: newGate(),
		nodeIDs: func() []string { return []string{rig.mns[0].nodeID, rig.mns[1].nodeID} },
	}
	ms.trust = newTrustScript()
	ms.tail = newTailScript(loadRulesDraft(t).FetchURL)
	rig.upstream.setScript(ms.reply)
	t.Cleanup(func() { ms.hold4.open(); ms.hold5.open(); ms.trust.openAll(); ms.tail.openAll() })
	r := &run{rig: rig, script: ms, taskOf: map[string]string{}}

	for _, sc := range []struct {
		name string
		fn   func(*testing.T)
	}{
		{"S1_CreateAndPlan", r.s1CreateAndPlan},
		{"S2_AssignAndReachMinions", r.s2AssignAndReach},
		{"S3_ExecuteThroughApp", r.s3Execute},
		{"S4_KanbanSidePanelsCanvas", r.s4KanbanPanelsCanvas},
		{"S5_ChatAlertsApprovals", r.s5ChatAlerts},
		{"S6_CapabilityGapChange", r.s6CapabilityGap},
	} {
		if !t.Run(sc.name, sc.fn) {
			r.dumpEvidence(t)
			t.Fatalf("%s failed; later scenarios depend on it", sc.name)
		}
	}
	// Spec 012 scenario 7: the trust modes on a second mission (trust_modes_test.go), after S6.
	t.Run("TrustModes", func(t *testing.T) { r.trustModes(t, ms.trust) })
	// Spec 013 scenario 8: the fleet tail (fleet_tail_test.go), after the trust modes.
	t.Run("FleetTail", func(t *testing.T) { r.fleetTail(t, ms.tail) })
	// Spec 015 scenarios 1 to 6 and 8: the UI flow (ui_flow_test.go), after the fleet tail.
	t.Run("UIFlow", func(t *testing.T) { r.uiFlow(t) })
}

// --- read side helpers --------------------------------------------------------------------------------------

func (r *run) mission(t *testing.T) missionRec {
	t.Helper()
	var out struct {
		Missions []missionRec `json:"missions"`
	}
	r.rig.ownerOK(t, "GET", "/mission/api/missions", nil, &out)
	for _, m := range out.Missions {
		if m.MissionID == r.missionID {
			return m
		}
	}
	t.Fatalf("mission %s not listed on /mission/api/missions", r.missionID)
	return missionRec{}
}

func (r *run) board(t *testing.T) kanbanBoard {
	t.Helper()
	var b kanbanBoard
	r.rig.ownerOK(t, "GET", "/mission/api/"+url.PathEscape(r.missionID)+"/kanban", nil, &b)
	return b
}

func (r *run) minionBoard(t *testing.T, i int) kanbanBoard {
	t.Helper()
	var b kanbanBoard
	r.rig.ownerOK(t, "GET", "/mission/api/kanban?minion="+url.QueryEscape("minion:"+r.rig.mns[i].nodeID), nil, &b)
	return b
}

func (r *run) chat(t *testing.T) []chatMsg {
	t.Helper()
	var msgs []chatMsg
	code, b := r.rig.ownerJSON(t, "GET", "/mission/api/"+url.PathEscape(r.missionID)+"/chat", nil)
	if code != 200 {
		t.Fatalf("GET chat: status %d: %s", code, string(b))
	}
	if err := json.Unmarshal(b, &msgs); err != nil {
		var wrapped struct {
			Messages []chatMsg `json:"messages"`
		}
		if err2 := json.Unmarshal(b, &wrapped); err2 != nil {
			t.Fatalf("decode chat: %v (%s)", err, string(b))
		}
		msgs = wrapped.Messages
	}
	return msgs
}

// missionEvents returns the events of kind on box whose payload names this mission.
func (r *run) missionEvents(t *testing.T, box *lxdBox, kind string) []api.EventRecord {
	t.Helper()
	var out []api.EventRecord
	evs := r.rig.boxLedgerAll(t, box)
	if box == r.rig.ov { // minion events replicated to the overlord are imported events, read on request only
		evs = append(evs, r.rig.boxLedgerImported(t, box)...)
	}
	for _, ev := range ofKind(evs, kind) {
		if stringVal(payloadOf(ev)["mission_id"]) == r.missionID {
			out = append(out, ev)
		}
	}
	return out
}

func (r *run) watchedTask() string { return r.taskOf[markerOf(r.rig.mission.Steps[0].Instruction)] }
func (r *run) checkTask() string   { return r.taskOf[markerOf(r.rig.mission.Steps[1].Instruction)] }
func (r *run) gapTask() string     { return r.taskOf[markerOf(r.rig.mission.Gap.Instruction)] }

// --- Scenario 1 ---------------------------------------------------------------------------------------------

func (r *run) s1CreateAndPlan(t *testing.T) {
	spec := r.rig.mission
	var created struct {
		Mission missionRec `json:"mission"`
	}
	r.created = time.Now()
	r.rig.ownerOK(t, "POST", "/mission/api/missions", spec.createBody(r.rig.env.appOrigin, r.rig.env.appCmd), &created)
	r.missionID = created.Mission.MissionID
	if r.missionID == "" {
		t.Fatal("POST /mission/api/missions returned no mission_id")
	}

	// Within 20 s: mission_created and mission_planned (>= 2 tasks, each naming an app) on the overlord ledger.
	waitUntil(t, 20*time.Second, "mission_created + mission_planned on the overlord", func() bool {
		return len(r.missionEvents(t, r.rig.ov, "mission_created")) == 1 && len(r.missionEvents(t, r.rig.ov, "mission_planned")) >= 1
	})
	var plan struct {
		Mission missionRec `json:"mission"`
		Plan    *struct {
			Revision int        `json:"revision"`
			Steps    []planStep `json:"steps"`
		} `json:"plan"`
	}
	r.rig.ownerOK(t, "GET", "/mission/api/"+url.PathEscape(r.missionID)+"/plan", nil, &plan)
	if plan.Plan == nil || len(plan.Plan.Steps) < 2 {
		t.Fatalf("plan has fewer than two steps: %+v", plan.Plan)
	}
	for _, st := range plan.Plan.Steps {
		if st.AppOrigin != r.rig.env.appOrigin && st.AppID == "" && len(st.App) == 0 {
			t.Fatalf("step %d names no app record: %+v", st.StepNo, st)
		}
		if !strings.HasPrefix(st.Assignee, "minion:") && !strings.HasPrefix(st.Assignee, "capability:") {
			t.Fatalf("step %d assignee %q is not minion:<id> or capability:<c>", st.StepNo, st.Assignee)
		}
	}
	r.steps = plan.Plan.Steps

	// The owner sees the goal fields as reviewable fields.
	m := r.mission(t)
	if m.Objective != spec.Objective || strings.Join(m.SuccessCriteria, "|") != strings.Join(spec.SuccessCriteria, "|") ||
		m.Scope != spec.Scope || strings.Join(m.Constraints, "|") != strings.Join(spec.Constraints, "|") ||
		len(m.Apps) == 0 || (len(spec.TimeWindow) > 0 && len(m.TimeWindow) == 0) {
		t.Fatalf("mission fields not kept as typed:\n got %+v\nwant objective=%q criteria=%v scope=%q constraints=%v",
			m, spec.Objective, spec.SuccessCriteria, spec.Scope, spec.Constraints)
	}
	if !strings.Contains(string(m.Apps[0]), r.rig.env.appOrigin) {
		t.Fatalf("mission apps %s do not carry the env origin", string(m.Apps[0]))
	}
	if m.State != "planned" {
		t.Fatalf("mission state %q, want planned", m.State)
	}
	t.Logf("S1: mission %s planned into %d steps in %s", r.missionID, len(r.steps), time.Since(r.created).Round(time.Millisecond))
}

// --- Scenario 2 ---------------------------------------------------------------------------------------------

func (r *run) s2AssignAndReach(t *testing.T) {
	var started struct {
		State   string   `json:"state"`
		TaskIDs []string `json:"task_ids"`
	}
	r.rig.ownerOK(t, "POST", "/mission/api/"+url.PathEscape(r.missionID)+"/start", map[string]any{}, &started)
	if len(started.TaskIDs) != len(r.steps) {
		t.Fatalf("start made %d tasks for %d steps", len(started.TaskIDs), len(r.steps))
	}
	for i, st := range r.steps {
		r.taskOf[markerOf(st.Instruction)] = started.TaskIDs[i]
	}

	// Each task is an E31 queue task first (todo/ready on the overlord), then reaches its minion with mission_id.
	assigned := r.missionEvents(t, r.rig.ov, "task_assigned")
	if len(assigned) == 0 {
		waitUntil(t, 20*time.Second, "task_assigned on the overlord", func() bool {
			assigned = r.missionEvents(t, r.rig.ov, "task_assigned")
			return len(assigned) >= len(r.steps)
		})
	}
	for i, m := range r.rig.mns {
		want := 0
		for _, st := range r.steps {
			if st.Assignee == "minion:"+m.nodeID {
				want++
			}
		}
		waitUntil(t, 30*time.Second, fmt.Sprintf("minion %d claims its %d mission task(s)", i, want), func() bool {
			return len(r.missionEvents(t, m.box, "task_claimed")) >= want
		})
	}
	waitUntil(t, 30*time.Second, "watched task running on minion 0", func() bool {
		col, _, ok := r.board(t).find(r.watchedTask())
		return ok && col == "in_progress"
	})
	waitUntil(t, 30*time.Second, "mission state running", func() bool { return r.mission(t).State == "running" })
	if len(r.missionEvents(t, r.rig.ov, "mission_state_change")) == 0 {
		t.Fatal("no mission_state_change on the overlord ledger")
	}
}

// --- Scenario 3 ---------------------------------------------------------------------------------------------

func (r *run) s3Execute(t *testing.T) {
	// The check step runs to the end on minion 1: progress, a pane_action under the mission, a result.
	mn1 := r.rig.mns[1].box
	waitUntil(t, 90*time.Second, "check task done", func() bool {
		col, _, ok := r.board(t).find(r.checkTask())
		return ok && col == "done"
	})
	if len(r.missionEvents(t, mn1, "task_progress")) == 0 && len(r.missionEvents(t, r.rig.ov, "task_progress")) == 0 {
		t.Fatal("no task_progress under the mission")
	}
	if len(r.missionEvents(t, mn1, "task_result")) == 0 && len(r.missionEvents(t, r.rig.ov, "task_result")) == 0 {
		t.Fatal("no task_result under the mission")
	}
	acts := r.missionEvents(t, mn1, "pane_action")
	if len(acts) == 0 {
		t.Fatal("no pane_action carrying mission_id on minion 1 (design decision 9)")
	}
	if stringVal(payloadOf(acts[0])["task_id"]) == "" {
		t.Fatalf("pane_action under the mission has no task_id: %s", string(acts[0].Payload))
	}

	// The gap step ends blocked, reason capability_gap, with the need in plain words. spec 011 scenario 6: the
	// overlord's gap handler then raises mission_capability_gap and re-blocks the waiting task needs_change, so by the
	// time this looks the card may already read needs_change; the capability_gap block is on the gap minion's ledger.
	gapBox := r.rig.mns[r.rig.mission.Gap.Minion].box
	need := r.rig.mission.Gap.Need
	gapBlocked := func() bool {
		for _, ev := range append(r.missionEvents(t, gapBox, "task_blocked"), r.missionEvents(t, r.rig.ov, "task_blocked")...) {
			p := payloadOf(ev)
			if stringVal(p["task_id"]) == r.gapTask() && stringVal(p["block_reason"]) == "capability_gap" && strings.Contains(string(ev.Payload), need) {
				return true
			}
		}
		return false
	}
	waitUntil(t, 60*time.Second, "gap task blocked capability_gap", func() bool {
		col, c, ok := r.board(t).find(r.gapTask())
		if !ok || col != "needs_you" {
			return false
		}
		return c.BlockReason == "capability_gap" || (c.BlockReason == "needs_change" && gapBlocked())
	})
	if !gapBlocked() {
		t.Fatalf("no task_blocked capability_gap for the gap task carries the need %q", need)
	}
}

// --- Scenario 4 ---------------------------------------------------------------------------------------------

func (r *run) s4KanbanPanelsCanvas(t *testing.T) {
	// The watched task is held on its hold-4 tool call: In progress with its last progress line.
	var card kanbanCard
	defer func() {
		if t.Failed() {
			t.Logf("S4 watched card at failure: %+v", card) // diagnostic only
		}
	}()
	waitUntil(t, 30*time.Second, "watched card in progress with a progress line and a pane", func() bool {
		col, c, ok := r.board(t).find(r.watchedTask())
		card = c
		return ok && col == "in_progress" && c.Progress != "" && c.PaneID != ""
	})
	if want := "minion:" + r.rig.mns[0].nodeID; card.Minion != want && card.Minion != r.rig.mns[0].nodeID {
		t.Fatalf("watched card minion %q, want %s", card.Minion, want)
	}

	// Overlord side panel: the current (not Done) tasks; minion side panel: only that minion's tasks.
	for i, m := range r.rig.mns {
		b := r.minionBoard(t, i)
		for _, cards := range b.Columns {
			for _, c := range cards {
				if c.Minion != "minion:"+m.nodeID && c.Minion != m.nodeID {
					t.Fatalf("minion %d side panel shows task %s of %s", i, c.TaskID, c.Minion)
				}
			}
		}
	}
	if _, _, ok := r.minionBoard(t, 0).find(r.watchedTask()); !ok {
		t.Fatal("minion 0 side panel does not list its watched task")
	}
	if _, _, ok := r.minionBoard(t, 1).find(r.watchedTask()); ok {
		t.Fatal("minion 1 side panel lists minion 0's task")
	}
	for _, path := range []string{"/mission/", "/mission/?minion=" + url.QueryEscape("minion:"+r.rig.mns[0].nodeID)} {
		if code, _ := r.rig.ownerJSON(t, "GET", path, nil); code != 200 {
			t.Fatalf("GET %s: status %d", path, code)
		}
	}

	// One click on the card opens the working app live: the card's pane streams frames through the front door.
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	resp, sr := r.rig.openCanvasStream(t, ctx, r.rig.mns[0].nodeID, card.PaneID)
	if _, err := sr.next(); err != nil {
		t.Fatalf("no frame from the watched pane: %v", err)
	}
	_ = resp.Body.Close()
	if len(r.missionEvents(t, r.rig.mns[0].box, "pane_action")) == 0 {
		t.Fatal("no pane_action under the mission on minion 0")
	}

	// Minions open no inbound port: every TCP listener on a minion is loopback.
	for i, m := range r.rig.mns {
		out := m.box.mustExec(t, "ss", "-ltnH")
		for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
			f := strings.Fields(line)
			if len(f) < 4 {
				continue
			}
			addr := f[3]
			if !(strings.HasPrefix(addr, "127.") || strings.HasPrefix(addr, "[::1]") || strings.HasPrefix(addr, "::1")) {
				t.Fatalf("minion %d listens on %s (minions open no inbound port)", i, addr)
			}
		}
	}
	r.script.hold4.open()
}

// --- Scenario 5 ---------------------------------------------------------------------------------------------

func (r *run) s5ChatAlerts(t *testing.T) {
	// The finding matches the mission's interest: one alert in the chat (deduped), card in Needs you, a
	// notifications row, evidence linked by sha256: ref.
	var alert chatMsg
	waitUntil(t, 60*time.Second, "finding alert in the mission chat", func() bool {
		n := 0
		for _, m := range r.chat(t) {
			if m.Type == "alert" && m.ref("finding_id") != "" && m.ref("task_id") == r.watchedTask() {
				alert = m
				n++
			}
		}
		if n > 1 {
			t.Fatalf("finding alert not deduped: %d alerts", n)
		}
		return n == 1
	})
	findings := r.missionEvents(t, r.rig.mns[0].box, "mission_finding")
	if len(findings) == 0 {
		findings = r.missionEvents(t, r.rig.ov, "mission_finding")
	}
	if len(findings) == 0 {
		t.Fatal("no mission_finding under the mission")
	}
	refs, _ := payloadOf(findings[0])["evidence_refs"].([]any)
	if len(refs) == 0 || !strings.HasPrefix(stringVal(refs[0]), "sha256:") {
		t.Fatalf("finding evidence_refs %v, want sha256: refs", refs)
	}
	waitUntil(t, 10*time.Second, "watched card in Needs you", func() bool {
		col, _, ok := r.board(t).find(r.watchedTask())
		return ok && col == "needs_you"
	})
	notified := false
	for _, ev := range r.rig.boxLedgerAll(t, r.rig.ov) {
		if strings.Contains(ev.Kind, "notification") && strings.Contains(string(ev.Payload), r.missionID) {
			notified = true
		}
	}
	if !notified {
		t.Fatal("no E29 notification row event for the mission alert")
	}
	for _, m := range r.chat(t) {
		if m.Type == "approval" && (!m.offers("approve") || !m.offers("deny")) {
			t.Fatalf("approval message %s lacks Approve/Deny: %+v", m.MsgID, m.Actions)
		}
	}

	// Ask for detail from the alert's buttons: a follow-up task to the same minion, audited as the owner.
	if !alert.offers("ask") {
		t.Fatalf("alert %s offers no ask action: %+v", alert.MsgID, alert.Actions)
	}
	before := len(r.minionBoardTasks(t, 0))
	r.rig.ownerOK(t, "POST", fmt.Sprintf("/mission/api/%s/chat/%s/ask", url.PathEscape(r.missionID), url.PathEscape(alert.MsgID)),
		map[string]any{"note": r.rig.mission.AskNote}, nil)
	waitUntil(t, 20*time.Second, "ask creates a follow-up task for minion 0", func() bool {
		return len(r.minionBoardTasks(t, 0)) > before
	})

	// A typed message to the minion reaches its running task as an E28 steer.
	r.rig.ownerOK(t, "POST", "/mission/api/"+url.PathEscape(r.missionID)+"/chat",
		map[string]any{"text": r.rig.mission.SteerText, "to": "minion:" + r.rig.mns[0].nodeID}, nil)
	waitUntil(t, 20*time.Second, "steer event on minion 0", func() bool {
		for _, ev := range ofKind(r.rig.boxLedgerAll(t, r.rig.mns[0].box), "steer") {
			if strings.Contains(string(ev.Payload), r.rig.mission.SteerText) {
				return true
			}
		}
		return false
	})
	r.script.hold5.open()
	waitUntil(t, 60*time.Second, "steer text reaches the running turn", r.script.sawSteer)

	// Every owner action is audited as human:<login>.
	login := "human:" + r.rig.env.ownerLogin
	audited := 0
	for _, ev := range r.rig.boxLedgerAll(t, r.rig.ov) {
		if strings.Contains(string(ev.Payload), r.missionID) && strings.Contains(string(ev.Payload), login) {
			audited++
		}
	}
	if audited < 2 {
		t.Fatalf("owner actions audited %d times as %s, want >= 2 (ask, chat)", audited, login)
	}
}

func (r *run) minionBoardTasks(t *testing.T, i int) []string {
	t.Helper()
	var ids []string
	for _, cards := range r.minionBoard(t, i).Columns {
		for _, c := range cards {
			ids = append(ids, c.TaskID)
		}
	}
	return ids
}

// --- Scenario 6 ---------------------------------------------------------------------------------------------

func (r *run) s6CapabilityGap(t *testing.T) {
	// The blocked gap task is an alert in the chat with the need in plain words.
	need := r.rig.mission.Gap.Need
	waitUntil(t, 20*time.Second, "capability_gap alert in the chat", func() bool {
		for _, m := range r.chat(t) {
			if m.Type == "alert" && m.ref("task_id") == r.gapTask() && strings.Contains(m.Text, "capability_gap") {
				return true
			}
		}
		return false
	})
	if !changeHalfOn() {
		t.Skipf("change half of scenario 6 is off (TRELLIS_E2E_CHANGE_HALF=0); the gap (%q) is blocked and alerted", need)
	}

	// One approve message: "To do this I need to add X; approve?" with tier, diff summary and gate result.
	var proposal chatMsg
	waitUntil(t, 120*time.Second, "change proposal approve message", func() bool {
		for _, m := range r.chat(t) {
			if m.Type == "approval" && m.ref("task_id") == r.gapTask() && m.offers("approve") {
				proposal = m
				return true
			}
		}
		return false
	})
	for _, want := range []string{"approve", "tier", "gate"} {
		if !strings.Contains(strings.ToLower(proposal.Text), want) {
			t.Fatalf("proposal message lacks %q: %q", want, proposal.Text)
		}
	}
	r.rig.ownerOK(t, "POST", fmt.Sprintf("/mission/api/%s/chat/%s/approve", url.PathEscape(r.missionID), url.PathEscape(proposal.MsgID)),
		map[string]any{}, nil)
	waitUntil(t, 120*time.Second, "mission_change recorded", func() bool {
		return len(r.missionEvents(t, r.rig.ov, "mission_change")) > 0
	})
	// The driver skill reaches the minion that reruns the step (adopted by pull, or pushed by the rollout).
	waitSkillOn(t, r.rig.mns[r.rig.mission.Gap.Minion].box, r.driverSkillName(), 180*time.Second)
	// The blocked task is re-issued and the mission continues.
	waitUntil(t, 120*time.Second, "re-issued gap step done", func() bool {
		b := r.board(t)
		for _, c := range b.Columns["done"] {
			if c.TaskID != r.gapTask() && strings.Contains(c.Title, markerOf(r.rig.mission.Gap.Instruction)) {
				return true
			}
		}
		return false
	})
	// Spec 011 sc. 6 says "running or done"; with every step done the state machine (aux mission/src/store/states.ts)
	// goes running -> judging, the only way to done (the goal judgement is scenario 7), so judging is the mission
	// continuing too. blocked (the needs_change task never lifted) is the failure this guards.
	waitUntil(t, 20*time.Second, "mission running, judging or done after the change", func() bool {
		st := r.mission(t).State
		return st == "running" || st == "judging" || st == "done"
	})
}

// dumpEvidence logs, after a failed scenario, each node's aux.log tail, its ledger kind counts and the overlord
// board, so a failure carries its evidence (the containers are deleted at the end of the run).
func (r *run) dumpEvidence(t *testing.T) {
	t.Helper()
	boxes := []*lxdBox{r.rig.ov}
	for _, m := range r.rig.mns {
		boxes = append(boxes, m.box)
	}
	for _, b := range boxes {
		tail, _ := b.exec("sh", "-c", "tail -n 60 "+e9AuxLog+" 2>&1; journalctl -u trellis-aux --no-pager -n 40 -o cat 2>&1")
		t.Logf("=== %s aux.log tail ===\n%s", b.name, tail)
		counts := map[string]int{}
		for from := int64(1); ; {
			raw, err := callBoxRPC(b, e9CoreAdminEP, true, "ledger.read", map[string]any{"from_seq": from, "limit": 500})
			if err != nil {
				t.Logf("%s ledger.read: %v", b.name, err)
				break
			}
			var res api.LedgerReadResult
			if json.Unmarshal(raw, &res) != nil {
				break
			}
			for _, ev := range res.Events {
				counts[ev.Kind]++
			}
			if len(res.Events) < 500 {
				break
			}
			from = res.Events[len(res.Events)-1].Seq + 1
		}
		t.Logf("=== %s ledger kinds === %v", b.name, counts)
		if b == r.rig.ov {
			imp := map[string]int{}
			for _, ev := range r.rig.boxLedgerImported(t, b) {
				imp[ev.NodeID+" "+ev.Kind]++
			}
			t.Logf("=== %s imported kinds === %v", b.name, imp)
		}
		for _, ev := range r.missionEvents(t, b, "pane_observed") {
			t.Logf("=== %s pane_observed === %s", b.name, truncate(string(ev.Payload), 300))
		}
	}
	if code, body := r.rig.ownerJSON(t, "GET", "/mission/api/"+url.PathEscape(r.missionID)+"/kanban", nil); code == 200 {
		t.Logf("=== overlord board === %s", truncate(string(body), 4000))
	}
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "..."
}
