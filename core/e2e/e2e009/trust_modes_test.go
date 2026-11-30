//go:build e2e && privileged

// Trust modes on the live rig (specs/012-trust-modes/spec.md scenario 7's automated companion, tasks.md T167), as Cheng
// defined the three modes (R73, 30 Nov): approval is per RUN, never per act. One subtest per mode and the audit view, run
// after S6 of TestE2E009MissionCore. Each mode gets its own mission, created and planned, then the owner CHOOSES the mode
// on the overlord, then Start (so the mode is chosen before any task row exists: it reaches the minions on the task
// body). M1 Apprentice: every task waits for the owner's approval ON ITS minion's page before it acts, and the overlord
// chat says it is waiting; M2 Operator: no approval on a minion, the agents just carry the commands out; M3 Supervisor:
// fully automatic after Start (no run approval, no order card), with the owner's take-over of a pane still honoured;
// M4 reads the audit. The app stays the env origin.
package e2e009_test

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// trustModesOn is true unless TRELLIS_E2E_TRUST_MODES=0.
func trustModesOn() bool { return strings.TrimSpace(os.Getenv("TRELLIS_E2E_TRUST_MODES")) != "0" }

func sopLabel() string { return strings.TrimSpace(os.Getenv("TRELLIS_E2E_SOP_LABEL")) }

// --- scripted model for the trust mission ------------------------------------------------------------------------

var trustMarkers = []string{"m1", "m2a", "m2b", "m3"}
var trustGates = []string{"m1", "m2", "m3", "m3b"}

type trustScript struct {
	gates map[string]*gate
	mu    sync.Mutex
}

func newTrustScript() *trustScript {
	ts := &trustScript{gates: map[string]*gate{}}
	for _, g := range trustGates {
		ts.gates[g] = newGate()
	}
	return ts
}

func (ts *trustScript) openAll() {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	for _, g := range ts.gates {
		g.open()
	}
}

// gate is the named gate; rearm replaces it with a closed one (M3 holds its m3 step again after M1 and M2 ran it through).
func (ts *trustScript) gate(name string) *gate {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	return ts.gates[name]
}

func (ts *trustScript) rearm(name string) {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	ts.gates[name] = newGate()
}

func (ts *trustScript) handles(marker string) bool {
	for _, m := range trustMarkers {
		if m == marker {
			return true
		}
	}
	return false
}

// elemRE matches one snapshot element line: [ref] role "label".
var elemRE = regexp.MustCompile(`(?m)^\s*\[([^\]\s]+)\]\s+(button|link|menuitem|tab)\s+"((?:[^"\\]|\\.)*)"`)

type elem struct{ ref, role, label string }

// elements are the clickable lines of the latest tool result that has any (the last pane_snapshot).
func elements(req *upstreamRequest) []elem {
	for i := len(req.ToolResults) - 1; i >= 0; i-- {
		ms := elemRE.FindAllStringSubmatch(req.ToolResults[i], -1)
		if len(ms) == 0 {
			continue
		}
		out := make([]elem, 0, len(ms))
		for _, m := range ms {
			out = append(out, elem{ref: m[1], role: m[2], label: m[3]})
		}
		return out
	}
	return nil
}

// pickElem returns the first button (else the first element) that pass accepts.
func pickElem(req *upstreamRequest, pass func(elem) bool) (elem, bool) {
	var first *elem
	for _, e := range elements(req) {
		e := e
		if !pass(e) {
			continue
		}
		if e.role == "button" {
			return e, true
		}
		if first == nil {
			first = &e
		}
	}
	if first != nil {
		return *first, true
	}
	return elem{}, false
}

func clickCall(id, paneID string, e elem, intent string) upstreamReply {
	return upstreamReply{Calls: []upstreamCall{{ID: id, Name: "pane_act", Args: map[string]any{
		"pane_id": paneID, "kind": "click", "ref": e.ref, "intent": intent,
	}}}}
}

func (ts *trustScript) reply(req *upstreamRequest, nth int) upstreamReply {
	paneID := extractPaneID(req.AllText)
	snap := upstreamReply{Calls: []upstreamCall{{ID: fmt.Sprintf("tc-snap-%d", nth), Name: "pane_snapshot", Args: map[string]any{"pane_id": paneID}}}}
	list := upstreamReply{Calls: []upstreamCall{{ID: "tc-list", Name: "pane_list", Args: map[string]any{}}}}
	anyElem := func(elem) bool { return true }
	label := sopLabel()
	isLabel := func(e elem) bool { return label != "" && strings.EqualFold(e.label, label) }
	notLabel := func(e elem) bool { return !isLabel(e) }
	click := func(pass func(elem) bool, what string) upstreamReply {
		e, ok := pickElem(req, pass)
		if !ok { // nothing to click: a key press is still an act of another kind
			return upstreamReply{Calls: []upstreamCall{{ID: fmt.Sprintf("tc-key-%d", nth), Name: "pane_act", Args: map[string]any{"pane_id": paneID, "kind": "key", "key": "Escape", "intent": what}}}}
		}
		return clickCall(fmt.Sprintf("tc-click-%d", nth), paneID, e, what)
	}
	shot := func(n int) upstreamReply {
		return upstreamReply{Calls: []upstreamCall{{ID: fmt.Sprintf("tc-shot-%d", n), Name: "pane_act", Args: map[string]any{"pane_id": paneID, "kind": "screenshot", "intent": "Look at the app"}}}}
	}
	done := upstreamReply{Text: []string{"done: tried the step under the trust mode"}}
	switch req.Marker {
	case "m1":
		switch nth {
		case 1:
			ts.gate("m1").wait()
			return list
		case 2:
			return snap
		case 3, 5: // screenshots are the observations the audit shows
			return shot(nth)
		case 4:
			return click(anyElem, "Try the first control")
		}
		return done
	case "m2a", "m2b":
		switch nth {
		case 1:
			ts.gate("m2").wait()
			return list
		case 2:
			return snap
		case 3:
			return click(anyElem, "Try the first control")
		}
		return done
	case "m3":
		switch nth {
		case 1:
			ts.gate("m3").wait()
			return list
		case 2:
			return snap
		case 3:
			return click(isLabel, "Click the SOP-covered control")
		case 4:
			return click(notLabel, "Click a control the SOP does not cover")
		case 5:
			ts.gate("m3b").wait()
			return click(isLabel, "Click again while the owner holds the pane")
		}
		return done
	}
	return done
}

// --- helpers ----------------------------------------------------------------------------------------------------

type orderRow struct {
	RequestID string `json:"request_id"`
	Node      string `json:"node"`
	State     string `json:"state"`
}

type orderMsg struct {
	MsgID string     `json:"msg_id"`
	Rows  []orderRow `json:"rows"`
}

// orderCards are the order:<mission_id>:<n> messages of the mission chat.
func (r *run) orderCards(t *testing.T) []orderMsg {
	t.Helper()
	code, b := r.rig.ownerJSON(t, "GET", "/mission/api/"+url.PathEscape(r.missionID)+"/chat", nil)
	if code != 200 {
		t.Fatalf("GET chat: status %d: %s", code, string(b))
	}
	var msgs []orderMsg
	if json.Unmarshal(b, &msgs) != nil {
		var w struct {
			Messages []orderMsg `json:"messages"`
		}
		if err := json.Unmarshal(b, &w); err != nil {
			t.Fatalf("decode chat: %v", err)
		}
		msgs = w.Messages
	}
	var out []orderMsg
	for _, m := range msgs {
		if strings.HasPrefix(m.MsgID, "order:") {
			out = append(out, m)
		}
	}
	return out
}

// pendingRows are the pending rows of every order card.
func (r *run) pendingRows(t *testing.T) []orderRow {
	var out []orderRow
	for _, c := range r.orderCards(t) {
		for _, row := range c.Rows {
			if row.State == "pending" {
				out = append(out, row)
			}
		}
	}
	return out
}

// confirmRow is what the card does per row: POST /canvas/approvals/<request_id> {decision, node}.
func (r *run) confirmRow(t *testing.T, row orderRow) {
	t.Helper()
	r.rig.ownerOK(t, "POST", "/canvas/approvals/"+url.PathEscape(row.RequestID), map[string]any{"decision": "approve", "node": row.Node}, nil)
}

// actsOf are the pane_action payloads of one task on a box.
func (r *run) actsOf(t *testing.T, box *lxdBox, task string) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, ev := range r.missionEvents(t, box, "pane_action") {
		if p := payloadOf(ev); stringVal(p["task_id"]) == task {
			out = append(out, p)
		}
	}
	return out
}

func hasAct(acts []map[string]any, rule, result string) bool {
	for _, p := range acts {
		if stringVal(p["mode_rule"]) == rule && (result == "" || stringVal(p["result"]) == result) {
			return true
		}
	}
	return false
}

type modeSet struct {
	OK      bool   `json:"ok"`
	EventID string `json:"event_id"`
	From    string `json:"from"`
	To      string `json:"to"`
}

// setMode is the owner's one click on the mode control; it then waits for the mission_mode_set and the push.
func (r *run) setMode(t *testing.T, body map[string]any, to string) modeSet {
	t.Helper()
	var out modeSet
	r.rig.ownerOK(t, "POST", "/mission/api/"+url.PathEscape(r.missionID)+"/mode", body, &out)
	if !out.OK || out.To != to {
		t.Fatalf("POST mode %v answered %+v, want to %s", body, out, to)
	}
	waitUntil(t, 20*time.Second, "mission_mode_set to "+to, func() bool {
		for _, ev := range r.missionEvents(t, r.rig.ov, "mission_mode_set") {
			if stringVal(payloadOf(ev)["to"]) == to {
				return true
			}
		}
		return false
	})
	time.Sleep(3 * time.Second) // the mission.mode push reaches the minions
	return out
}

// --- the subtests -----------------------------------------------------------------------------------------------

// trustModes runs M1 to M4 after S6; each of M1 to M3 creates its own mission (the mode is chosen before Start).
func (r *run) trustModes(t *testing.T, ts *trustScript) {
	if !trustModesOn() {
		t.Skip("trust modes subtests are off (TRELLIS_E2E_TRUST_MODES=0)")
	}
	t.Cleanup(ts.openAll)
	tr := &run{rig: r.rig, script: r.script, taskOf: map[string]string{}}
	for _, g := range []string{"m1", "m2", "m3"} { // the modes decide who approves, not the scripted model; only M3's lease part holds m3b
		ts.gate(g).open()
	}
	ts.gate("m3b").open()
	for _, sc := range []struct {
		name string
		fn   func(*testing.T, *run, *trustScript)
	}{
		{"M1_Apprentice", m1Apprentice},
		{"M2_Operator", m2Operator},
		{"M3_Supervisor", m3Supervisor},
		{"M4_Audit", m4Audit},
	} {
		sc := sc
		if !t.Run(sc.name, func(t *testing.T) { sc.fn(t, tr, ts) }) {
			tr.dumpEvidence(t)
			t.Fatalf("%s failed; later trust subtests depend on it", sc.name)
		}
	}
}

// trustMission creates and plans a mission, the owner chooses its mode on the overlord, then Start (four tasks).
func (tr *run) trustMission(t *testing.T, mode string) {
	tr.taskOf = map[string]string{}
	spec := tr.rig.mission
	body := spec.createBody(tr.rig.env.appOrigin, tr.rig.env.appCmd)
	body["text"], body["objective"] = spec.Trust.Text, spec.Trust.Objective
	var created struct {
		Mission missionRec `json:"mission"`
	}
	tr.rig.ownerOK(t, "POST", "/mission/api/missions", body, &created)
	tr.missionID = created.Mission.MissionID
	if tr.missionID == "" {
		t.Fatal("POST /mission/api/missions returned no mission_id for the trust mission")
	}
	waitUntil(t, 30*time.Second, "trust mission planned", func() bool {
		return len(tr.missionEvents(t, tr.rig.ov, "mission_planned")) >= 1
	})
	var plan struct {
		Plan *struct {
			Steps []planStep `json:"steps"`
		} `json:"plan"`
	}
	tr.rig.ownerOK(t, "GET", "/mission/api/"+url.PathEscape(tr.missionID)+"/plan", nil, &plan)
	if plan.Plan == nil || len(plan.Plan.Steps) != len(spec.Trust.Steps) {
		t.Fatalf("trust plan has %+v steps, want %d", plan.Plan, len(spec.Trust.Steps))
	}
	// The mode is the owner's choice on the overlord and is made BEFORE Start: no task row exists yet, so no mission.mode
	// push can reach a minion; the mode reaches it on every task body (plan/fanout.ts, wired in aux-node/src/missions.ts).
	tr.setMode(t, map[string]any{"mode": mode}, mode)
	var started struct {
		TaskIDs []string `json:"task_ids"`
	}
	tr.rig.ownerOK(t, "POST", "/mission/api/"+url.PathEscape(tr.missionID)+"/start", map[string]any{}, &started)
	if len(started.TaskIDs) != len(plan.Plan.Steps) {
		t.Fatalf("start made %d tasks for %d steps", len(started.TaskIDs), len(plan.Plan.Steps))
	}
	for i, st := range plan.Plan.Steps {
		tr.taskOf[markerOf(st.Instruction)] = started.TaskIDs[i]
	}
}

// minionOf is the index of the minion that carries out the step with this marker.
func (tr *run) minionOf(t *testing.T, marker string) int {
	t.Helper()
	for _, st := range tr.rig.mission.Trust.Steps {
		if markerOf(st.Instruction) == marker {
			return st.Minion
		}
	}
	t.Fatalf("no trust step with marker %s", marker)
	return 0
}

type runApproval struct {
	ID        string `json:"id"`
	MissionID string `json:"mission_id"`
	TaskID    string `json:"task_id"`
	State     string `json:"state"`
}

// minionApprovals are the run approvals of this mission on minion i's own page (GET /mission/api/minion/run-approvals).
func (tr *run) minionApprovals(t *testing.T, i int) []runApproval {
	t.Helper()
	code, _, body := tr.rig.minionHTTP(t, i, "GET", "/mission/api/minion/run-approvals", nil)
	if code != 200 {
		t.Fatalf("minion %d run-approvals: status %d: %s", i+1, code, body)
	}
	var out struct {
		Approvals []runApproval `json:"approvals"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatalf("decode run-approvals of minion %d: %v", i+1, err)
	}
	var mine []runApproval
	for _, a := range out.Approvals {
		if a.MissionID == tr.missionID {
			mine = append(mine, a)
		}
	}
	return mine
}

// noOwnerSteps fails when anything but Start asked the owner for approval: a run approval on either minion, an order card.
func (tr *run) noOwnerSteps(t *testing.T) {
	t.Helper()
	for i := range tr.rig.mns {
		if a := tr.minionApprovals(t, i); len(a) != 0 {
			t.Fatalf("minion %d asked the owner to approve a run: %+v", i+1, a)
		}
	}
	if cards := tr.orderCards(t); len(cards) != 0 {
		t.Fatalf("an order card asked the owner to confirm acts: %+v", cards)
	}
}

// actsOk waits until every trust task has an executed pane_action with this mode's rule (the minion gate never holds an act).
func (tr *run) actsOk(t *testing.T, rule string) {
	t.Helper()
	for _, m := range trustMarkers {
		box, task := tr.rig.mns[tr.minionOf(t, m)].box, tr.taskOf[m]
		waitUntil(t, 120*time.Second, fmt.Sprintf("%s pane_action ok with %s", m, rule), func() bool {
			return hasAct(tr.actsOf(t, box, task), rule, "ok")
		})
	}
}

// m1Apprentice: every run needs the owner's approval, given ON THE MINION's page before the task acts; the overlord chat
// only says it is waiting.
func m1Apprentice(t *testing.T, tr *run, _ *trustScript) {
	tr.trustMission(t, "advisor")
	pending := map[string]runApproval{}
	for _, m := range trustMarkers {
		i, task := tr.minionOf(t, m), tr.taskOf[m]
		waitUntil(t, 120*time.Second, m+" waits for the owner's approval on its minion's page", func() bool {
			for _, a := range tr.minionApprovals(t, i) {
				if a.TaskID == task && a.State == "pending" {
					pending[m] = a
					return true
				}
			}
			return false
		})
		if acts := tr.actsOf(t, tr.rig.mns[i].box, task); len(acts) != 0 {
			t.Fatalf("%s acted before the owner approved: %v", m, acts)
		}
	}
	waitUntil(t, 30*time.Second, "the overlord chat says a minion waits for the owner's approval", func() bool {
		for _, msg := range tr.chat(t) {
			if strings.Contains(msg.Text, "Waiting for the owner's approval") {
				return true
			}
		}
		return false
	})
	for m, a := range pending {
		code, _, body := tr.rig.minionHTTP(t, tr.minionOf(t, m), "POST", "/mission/api/minion/run-approvals/"+url.PathEscape(a.ID), map[string]any{"decision": "approve"})
		if code != 200 {
			t.Fatalf("approve %s on its minion: status %d: %s", m, code, body)
		}
	}
	tr.actsOk(t, "mode_advisor")
	if cards := tr.orderCards(t); len(cards) != 0 {
		t.Fatalf("Apprentice approves per run, not per act, yet an order card exists: %+v", cards)
	}
}

// m2Operator: the owner approved running the mission (Start); a minion needs no approval, its agent just carries out the commands.
func m2Operator(t *testing.T, tr *run, _ *trustScript) {
	tr.trustMission(t, "operator")
	tr.actsOk(t, "mode_operator")
	tr.noOwnerSteps(t)
	login := "human:" + tr.rig.env.ownerLogin
	found := false
	for _, ev := range tr.missionEvents(t, tr.rig.ov, "mission_mode_set") {
		if p := payloadOf(ev); stringVal(p["to"]) == "operator" && stringVal(p["by"]) == login {
			found = true
		}
	}
	if !found {
		t.Fatalf("no mission_mode_set to operator by %s", login)
	}
}

// m3Supervisor: fully automatic after the one approval to start; the owner can still take a pane over and hand it back.
func m3Supervisor(t *testing.T, tr *run, ts *trustScript) {
	ts.rearm("m3b") // the m3 step holds before its last act so the owner's take-over can be seen
	tr.trustMission(t, "supervisor")
	mn1 := tr.rig.mns[tr.minionOf(t, "m3")]
	task := tr.taskOf["m3"]
	waitUntil(t, 120*time.Second, "m3 first act ok under supervisor", func() bool {
		return hasAct(tr.actsOf(t, mn1.box, task), "mode_supervisor", "ok")
	})
	tr.noOwnerSteps(t)

	// The owner takes over the pane while the agent is acting, then hands back.
	var paneID string
	waitUntil(t, 20*time.Second, "pane of the m3 card", func() bool {
		_, c, ok := tr.board(t).find(task)
		paneID = c.PaneID
		return ok && paneID != ""
	})
	lease := fmt.Sprintf("/canvas/%s/%s/lease", mn1.nodeID, paneID)
	tr.rig.ownerOK(t, "POST", lease, map[string]any{"op": "take_over"}, nil)
	ts.gate("m3b").open()
	// An act under a human lease is refused before any pane_action is written, so the lease_change below is the proof.
	time.Sleep(3 * time.Second)
	humanLease := false
	for _, ev := range ofKind(tr.rig.boxLedgerAll(t, mn1.box), "lease_change") {
		if strings.Contains(string(ev.Payload), "human") {
			humanLease = true
		}
	}
	if !humanLease {
		t.Fatal("no lease_change to human on the m3 minion")
	}
	tr.rig.ownerOK(t, "POST", lease, map[string]any{"op": "hand_back"}, nil)
	tr.actsOk(t, "mode_supervisor")
	tr.noOwnerSteps(t)

	// Stop and clear work in this mode as in any other.
	tr.rig.ownerOK(t, "POST", "/ops/stop", map[string]any{}, nil)
	tr.rig.ownerOK(t, "DELETE", "/ops/stop", nil, nil)
}

type auditRow struct {
	Category string `json:"category"`
	NodeID   string `json:"node_id"`
	Imported bool   `json:"imported"`
	Kind     string `json:"kind"`
	Mode     string `json:"mode"`
	ModeRule string `json:"mode_rule"`
}

func m4Audit(t *testing.T, tr *run, _ *trustScript) {
	var out struct {
		MissionID string `json:"mission_id"`
		Verified  struct {
			OK bool `json:"ok"`
		} `json:"verified"`
		Rows []auditRow `json:"rows"`
	}
	tr.rig.ownerOK(t, "GET", "/mission/api/"+url.PathEscape(tr.missionID)+"/audit", nil, &out)
	cats := map[string]int{}
	minionRows := map[string]bool{}
	for _, row := range out.Rows {
		cats[row.Category]++
		for _, m := range tr.rig.mns {
			if strings.Contains(row.NodeID, m.nodeID) {
				minionRows[m.nodeID] = true
			}
		}
	}
	for _, c := range []string{"observations", "overrides", "executions"} { // no "orders": R73 has no per-act order cards
		if cats[c] == 0 {
			t.Fatalf("audit has no %s rows: %v", c, cats)
		}
	}
	if len(minionRows) < 2 {
		t.Fatalf("audit rows carry the node ids of %d minions, want both", len(minionRows))
	}
	if !out.Verified.OK {
		t.Fatalf("audit chain check is not ok: %+v", out.Verified)
	}
	hasRule := false
	for _, row := range out.Rows {
		if row.Category == "executions" && row.ModeRule != "" && row.Mode != "" {
			hasRule = true
		}
	}
	if !hasRule {
		t.Fatal("no executions row carries mode and mode_rule")
	}
	code, b := tr.rig.ownerJSON(t, "GET", "/mission/api/"+url.PathEscape(tr.missionID)+"/audit?format=csv", nil)
	if code != 200 || !strings.HasPrefix(string(b), "category,") {
		t.Fatalf("audit csv: status %d, starts %q", code, truncate(string(b), 80))
	}
}
