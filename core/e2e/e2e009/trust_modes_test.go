//go:build e2e && privileged

// Trust modes on the live rig (specs/012-trust-modes/spec.md scenario 7's automated companion, tasks.md T167): one
// subtest per mode and the audit view, run after S6 of TestE2E009MissionCore on a second mission whose steps wait on
// gates in the scripted model until the subtest that needs them has set the mode. M1 Advisor drafts, M2 Operator
// confirms one order across two minions, M3 Supervisor runs a SOP act without a card and asks for the rest, M4 reads
// the audit. The app stays the env origin; the SOP label is the first button's label from TRELLIS_E2E_SOP_LABEL.
package e2e009_test

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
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
var trustGates = []string{"m1", "m1end", "m2", "m3", "m3b"}

type trustScript struct {
	gates map[string]*gate
	mu    sync.Mutex
	steer bool
}

func newTrustScript() *trustScript {
	ts := &trustScript{gates: map[string]*gate{}}
	for _, g := range trustGates {
		ts.gates[g] = newGate()
	}
	return ts
}

func (ts *trustScript) openAll() {
	for _, g := range ts.gates {
		g.open()
	}
}

func (ts *trustScript) handles(marker string) bool {
	for _, m := range trustMarkers {
		if m == marker {
			return true
		}
	}
	return false
}

func (ts *trustScript) sawSteer() bool {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	return ts.steer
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
			ts.gates["m1"].wait()
			return list
		case 2:
			return snap
		case 3, 5: // screenshots carry the frame hash the test compares before and after the drafted click
			return shot(nth)
		case 4:
			return click(anyElem, "Try the first control")
		case 6:
			ts.gates["m1end"].wait()
			return snap
		}
		if strings.Contains(req.AllText, "The owner did:") {
			ts.mu.Lock()
			ts.steer = true
			ts.mu.Unlock()
		}
		return done
	case "m2a", "m2b":
		switch nth {
		case 1:
			ts.gates["m2"].wait()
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
			ts.gates["m3"].wait()
			return list
		case 2:
			return snap
		case 3:
			return click(isLabel, "Click the SOP-covered control")
		case 4:
			return click(notLabel, "Click a control the SOP does not cover")
		case 5:
			ts.gates["m3b"].wait()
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

// trustModes runs M1 to M4 after S6; the mission they use is created by M1.
func (r *run) trustModes(t *testing.T, ts *trustScript) {
	if !trustModesOn() {
		t.Skip("trust modes subtests are off (TRELLIS_E2E_TRUST_MODES=0)")
	}
	t.Cleanup(ts.openAll)
	tr := &run{rig: r.rig, script: r.script, taskOf: map[string]string{}}
	for _, sc := range []struct {
		name string
		fn   func(*testing.T, *run, *trustScript)
	}{
		{"M1_Advisor", m1Advisor},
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

// trustMission creates, plans and starts the second mission; its four tasks wait on the gates.
func (tr *run) trustMission(t *testing.T) {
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

func m1Advisor(t *testing.T, tr *run, ts *trustScript) {
	tr.trustMission(t)
	tr.setMode(t, map[string]any{"mode": "advisor"}, "advisor")
	ts.gates["m1"].open()
	mn1 := tr.rig.mns[1].box
	task := tr.taskOf["m1"]

	// The agent's click is drafted, not run: pane_action drafted with the advisor rule, one recommendation in the chat.
	waitUntil(t, 120*time.Second, "drafted pane_action on minion 1", func() bool {
		return hasAct(tr.actsOf(t, mn1, task), "advisor_draft", "drafted")
	})
	var hashes []string
	waitUntil(t, 30*time.Second, "two screenshot observations (frame_hash) on the overlord ledger", func() bool {
		hashes = hashes[:0]
		for _, ev := range tr.missionEvents(t, tr.rig.ov, "pane_observed") {
			if h := stringVal(payloadOf(ev)["frame_hash"]); h != "" {
				hashes = append(hashes, h)
			}
		}
		return len(hashes) >= 2
	})
	var recs []chatMsg
	waitUntil(t, 30*time.Second, "recommendation message in the chat", func() bool {
		recs = recs[:0]
		for _, m := range tr.chat(t) {
			if m.Type == "recommendation" {
				recs = append(recs, m)
			}
		}
		return len(recs) >= 1
	})
	if len(recs) != 1 {
		t.Fatalf("%d recommendation messages, want exactly 1", len(recs))
	}

	// Nothing changed in the app: the snapshot after the drafted click has the hash of the one before.
	if len(hashes) < 2 || hashes[len(hashes)-1] != hashes[len(hashes)-2] {
		t.Fatalf("frame hashes before and after the drafted click differ or are missing: %v", hashes)
	}

	// The owner marks it done: mission_recommendation_done, and a steer reaches the turn.
	rec := recs[0].ref("rec_id")
	tr.rig.ownerOK(t, "POST", fmt.Sprintf("/mission/api/%s/recommendations/%s/done", url.PathEscape(tr.missionID), url.PathEscape(rec)), map[string]any{}, nil)
	waitUntil(t, 20*time.Second, "mission_recommendation_done", func() bool {
		return len(tr.missionEvents(t, tr.rig.ov, "mission_recommendation_done")) >= 1
	})
	ts.gates["m1end"].open()
	waitUntil(t, 60*time.Second, "steer reaches the advisor turn", ts.sawSteer)
}

func m2Operator(t *testing.T, tr *run, ts *trustScript) {
	set := tr.setMode(t, map[string]any{"mode": "operator"}, "operator")
	if set.From != "advisor" {
		t.Fatalf("mode change from %q, want advisor", set.From)
	}
	login := "human:" + tr.rig.env.ownerLogin
	found := false
	for _, ev := range tr.missionEvents(t, tr.rig.ov, "mission_mode_set") {
		if p := payloadOf(ev); stringVal(p["from"]) == "advisor" && stringVal(p["to"]) == "operator" && stringVal(p["by"]) == login {
			found = true
		}
	}
	if !found {
		t.Fatalf("no mission_mode_set advisor -> operator by %s", login)
	}
	ts.gates["m2"].open()

	// Both minions try a reversible click: ONE order card with two rows, confirmed row by row as the card does.
	var rows []orderRow
	waitUntil(t, 120*time.Second, "one order card with two pending rows", func() bool {
		cards := tr.orderCards(t)
		for _, c := range cards {
			if len(c.Rows) == 2 {
				rows = c.Rows
				return len(cards) == 1
			}
		}
		return false
	})
	for _, row := range rows {
		tr.confirmRow(t, row)
	}
	for i, m := range []string{"m2a", "m2b"} {
		box, task := tr.rig.mns[i].box, tr.taskOf[m]
		waitUntil(t, 60*time.Second, fmt.Sprintf("%s pane_action ok with operator_confirm", m), func() bool {
			return hasAct(tr.actsOf(t, box, task), "operator_confirm", "ok")
		})
	}
}

func m3Supervisor(t *testing.T, tr *run, ts *trustScript) {
	label := sopLabel()
	if label == "" {
		t.Skip("TRELLIS_E2E_SOP_LABEL is not set: M3 needs the label of the env app's first button")
	}
	raw, err := os.ReadFile(filepath.Join("testdata", "sop-e2e-check", "SKILL.md"))
	if err != nil {
		t.Fatal(err)
	}
	dir := "/var/lib/trellis/agents/" + e9PlannerAgent + "/skills/sop-e2e-check"
	tr.rig.ov.mustExec(t, "mkdir", "-p", dir)
	tr.rig.ov.writeFile(t, dir+"/SKILL.md", []byte(strings.ReplaceAll(string(raw), "__SOP_LABEL__", label)), 0o644)
	waitUntil(t, 30*time.Second, "SOP sop-e2e-check listed and valid", func() bool {
		var out struct {
			Sops []struct {
				Name  string `json:"name"`
				Valid bool   `json:"valid"`
			} `json:"sops"`
		}
		code, b := tr.rig.ownerJSON(t, "GET", "/mission/api/sops", nil)
		if code != 200 || json.Unmarshal(b, &out) != nil {
			return false
		}
		for _, s := range out.Sops {
			if s.Name == "sop-e2e-check" && s.Valid {
				return true
			}
		}
		return false
	})
	tr.setMode(t, map[string]any{"mode": "supervisor", "sops": []string{"sop-e2e-check"}}, "supervisor")
	ts.gates["m3"].open()
	mn1 := tr.rig.mns[1]
	task := tr.taskOf["m3"]

	// The matching act runs with no card; the non-matching one is confirmed (operator_fallback).
	waitUntil(t, 120*time.Second, "SOP act ran on minion 1", func() bool {
		return hasAct(tr.actsOf(t, mn1.box, task), "sop:sop-e2e-check", "ok")
	})
	for _, p := range tr.actsOf(t, mn1.box, task) {
		if stringVal(p["mode_rule"]) == "sop:sop-e2e-check" && stringVal(p["approval_request_id"]) != "" {
			t.Fatalf("the SOP act waited for a confirmation: %v", p)
		}
	}
	var row orderRow
	waitUntil(t, 60*time.Second, "confirmation card for the act outside the SOP", func() bool {
		rows := tr.pendingRows(t)
		if len(rows) > 0 {
			row = rows[0]
		}
		return len(rows) > 0
	})
	tr.confirmRow(t, row)
	waitUntil(t, 60*time.Second, "operator_fallback act ok", func() bool {
		return hasAct(tr.actsOf(t, mn1.box, task), "operator_fallback", "ok")
	})

	// The owner takes over the pane while the agent is acting, then hands back.
	var paneID string
	waitUntil(t, 20*time.Second, "pane of the m3 card", func() bool {
		_, c, ok := tr.board(t).find(task)
		paneID = c.PaneID
		return ok && paneID != ""
	})
	lease := fmt.Sprintf("/canvas/%s/%s/lease", mn1.nodeID, paneID)
	tr.rig.ownerOK(t, "POST", lease, map[string]any{"op": "take_over"}, nil)
	ts.gates["m3b"].open()
	// An act under a human lease is refused before any pane_action is written, so the lease_change below is the proof.
	time.Sleep(3 * time.Second)
	humanLease := false
	for _, ev := range ofKind(tr.rig.boxLedgerAll(t, mn1.box), "lease_change") {
		if strings.Contains(string(ev.Payload), "human") {
			humanLease = true
		}
	}
	if !humanLease {
		t.Fatal("no lease_change to human on minion 1")
	}
	tr.rig.ownerOK(t, "POST", lease, map[string]any{"op": "hand_back"}, nil)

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
	for _, c := range []string{"observations", "orders", "overrides", "executions"} {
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
