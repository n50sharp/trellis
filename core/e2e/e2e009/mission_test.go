//go:build e2e && privileged

// Mission testdata and the scripted fake model for e2e009 (specs/009-missions/spec.md scenarios 1 to 6, design
// decisions 2 and 4). The mission text, criteria and step instructions come from testdata/mission.json (or
// TRELLIS_E2E_MISSION_FILE) so any app can be swapped in; the app itself is only ever the origin from
// TRELLIS_E2E_APP_ORIGIN (plus TRELLIS_E2E_APP_CMD for a desktop source). Each step instruction carries one
// E9[<marker>] tag so the fake upstream can tell the planner turn and each minion turn apart.
package e2e009_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
)

type missionStep struct {
	Instruction string `json:"instruction"`
	// Minion is the index of the minion the planner assigns the step to (0 or 1).
	Minion int `json:"minion"`
}

type missionSpec struct {
	Text            string            `json:"text"`
	Objective       string            `json:"objective"`
	SuccessCriteria []string          `json:"success_criteria"`
	Scope           string            `json:"scope"`
	Constraints     []string          `json:"constraints"`
	Interests       []string          `json:"interests"`
	TimeWindow      map[string]string `json:"time_window"`
	AppID           string            `json:"app_id"`
	AppName         string            `json:"app_name"`
	// Steps are the planned tasks: the first is the long one the suite watches (kanban, canvas, alert, steer),
	// the second runs to done, Gap is the step the agent cannot do with its tools (capability_gap).
	Steps []missionStep `json:"steps"`
	Gap   struct {
		missionStep
		Need string `json:"need"`
	} `json:"gap"`
	FindingText string `json:"finding_text"`
	SteerText   string `json:"steer_text"`
	AskNote     string `json:"ask_note"`
	// Trust is the second mission the trust-mode subtests run (spec 012 scenario 7): its steps wait on gates in the
	// scripted model until the subtest that needs them has set the mode.
	Trust struct {
		Text      string        `json:"text"`
		Objective string        `json:"objective"`
		Steps     []missionStep `json:"steps"`
	} `json:"trust"`
	// Tail is the third mission, run by the fleet tail subtests (spec 013 scenario 8, fleet_tail_test.go): E9[f1] on
	// minion 1 fetches the address the rules forbid, E9[f3] on minion 2 runs while the overlord is stopped.
	Tail struct {
		Text      string        `json:"text"`
		Objective string        `json:"objective"`
		Steps     []missionStep `json:"steps"`
	} `json:"tail"`
}

func loadMissionSpec(path string) (missionSpec, error) {
	var s missionSpec
	raw, err := os.ReadFile(path)
	if err != nil {
		return s, err
	}
	if err := json.Unmarshal(raw, &s); err != nil {
		return s, err
	}
	return s, s.validate()
}

func (s missionSpec) validate() error {
	if strings.TrimSpace(s.Text) == "" || strings.TrimSpace(s.Objective) == "" {
		return errors.New("text and objective are required")
	}
	if len(s.SuccessCriteria) == 0 {
		return errors.New("at least one success criterion is required")
	}
	if len(s.Interests) == 0 {
		return errors.New("at least one interest is required (scenario 5 matches a finding to it)")
	}
	if len(s.Steps) < 2 {
		return errors.New("at least two steps are required (scenario 1)")
	}
	if s.AppID == "" {
		return errors.New("app_id is required (the record id the suite gives the env origin)")
	}
	seen := map[string]bool{}
	all := append(append([]missionStep{}, s.Steps...), s.Gap.missionStep)
	for i, st := range all {
		m := markerOf(st.Instruction)
		if m == "" {
			return fmt.Errorf("step %d instruction has no E9[<marker>] tag", i+1)
		}
		if seen[m] {
			return fmt.Errorf("step %d repeats marker %q", i+1, m)
		}
		seen[m] = true
		if st.Minion < 0 || st.Minion > 1 {
			return fmt.Errorf("step %d minion must be 0 or 1", i+1)
		}
	}
	if markerOf(s.Text) != "plan" && markerOf(s.Objective) != "plan" {
		return errors.New("text or objective must carry E9[plan] (the planner turn marker)")
	}
	for i, st := range s.Trust.Steps {
		if m := markerOf(st.Instruction); m == "" || seen[m] || st.Minion < 0 || st.Minion > 1 {
			return fmt.Errorf("trust step %d needs its own E9[<marker>] tag and minion 0 or 1", i+1)
		} else {
			seen[m] = true
		}
	}
	for i, st := range s.Tail.Steps {
		if m := markerOf(st.Instruction); m == "" || seen[m] || st.Minion < 0 || st.Minion > 1 {
			return fmt.Errorf("tail step %d needs its own E9[<marker>] tag and minion 0 or 1", i+1)
		} else {
			seen[m] = true
		}
	}
	if s.Gap.Need == "" || s.FindingText == "" || s.SteerText == "" {
		return errors.New("gap.need, finding_text and steer_text are required")
	}
	if markerOf(s.SteerText) != "" {
		return errors.New("steer_text must not carry a marker (it lands inside the running turn)")
	}
	return nil
}

func markerOf(text string) string {
	if m := e9MarkerRE.FindStringSubmatch(text); len(m) == 2 {
		return m[1]
	}
	return ""
}

// apps is the mission's app list: the env origin as a web record, plus the env desktop command when set.
func (s missionSpec) apps(origin, cmd string) []map[string]any {
	name := s.AppName
	if name == "" {
		name = s.AppID
	}
	out := []map[string]any{{"app_id": s.AppID, "name": name, "source": "web", "origin": origin}}
	if cmd != "" {
		out = append(out, map[string]any{"app_id": s.AppID + "-desktop", "name": name + " (desktop)", "source": "desktop", "command": cmd})
	}
	return out
}

// createBody is what the owner submits on the mission view (POST /mission/api/missions).
func (s missionSpec) createBody(origin, cmd string) map[string]any {
	b := map[string]any{
		"text":             s.Text,
		"objective":        s.Objective,
		"success_criteria": s.SuccessCriteria,
		"scope":            s.Scope,
		"constraints":      s.Constraints,
		"interests":        s.Interests,
		"apps":             s.apps(origin, cmd),
	}
	if len(s.TimeWindow) > 0 {
		b["time_window"] = s.TimeWindow
	}
	return b
}

// planReply is the planner agent's JSON answer (plan/turn.ts format): every step named to a minion, on the origin.
func (s missionSpec) planReply(nodeIDs []string, origin string) string {
	type step struct {
		Instruction   string `json:"instruction"`
		Assignee      string `json:"assignee"`
		AppOrigin     string `json:"app_origin"`
		CriterionRefs []int  `json:"criterion_refs"`
	}
	var steps []step
	for _, st := range append(append([]missionStep{}, s.Steps...), s.Gap.missionStep) {
		steps = append(steps, step{Instruction: st.Instruction, Assignee: "minion:" + nodeIDs[st.Minion], AppOrigin: origin, CriterionRefs: []int{1}})
	}
	b, _ := json.Marshal(map[string]any{"steps": steps})
	return string(b)
}

// trustPlanReply is the planner's answer for the trust mission: the same format as planReply, over Trust.Steps.
func (s missionSpec) trustPlanReply(nodeIDs []string, origin string) string {
	type step struct {
		Instruction   string `json:"instruction"`
		Assignee      string `json:"assignee"`
		AppOrigin     string `json:"app_origin"`
		CriterionRefs []int  `json:"criterion_refs"`
	}
	var steps []step
	for _, st := range s.Trust.Steps {
		steps = append(steps, step{Instruction: st.Instruction, Assignee: "minion:" + nodeIDs[st.Minion], AppOrigin: origin, CriterionRefs: []int{1}})
	}
	b, _ := json.Marshal(map[string]any{"steps": steps})
	return string(b)
}

// tailPlanReply is the planner's answer for the fleet tail mission: the same format as planReply, over Tail.Steps.
func (s missionSpec) tailPlanReply(nodeIDs []string, origin string) string {
	type step struct {
		Instruction   string `json:"instruction"`
		Assignee      string `json:"assignee"`
		AppOrigin     string `json:"app_origin"`
		CriterionRefs []int  `json:"criterion_refs"`
	}
	var steps []step
	for _, st := range s.Tail.Steps {
		steps = append(steps, step{Instruction: st.Instruction, Assignee: "minion:" + nodeIDs[st.Minion], AppOrigin: origin, CriterionRefs: []int{1}})
	}
	b, _ := json.Marshal(map[string]any{"steps": steps})
	return string(b)
}

// gate holds a minion turn on a tool call until the scenario that watches it opens the gate.
type gate struct {
	once sync.Once
	ch   chan struct{}
}

func newGate() *gate  { return &gate{ch: make(chan struct{})} }
func (g *gate) open() { g.once.Do(func() { close(g.ch) }) }
func (g *gate) wait() bool {
	select {
	case <-g.ch:
		return true
	case <-time.After(4 * time.Minute):
		return false
	}
}

// missionScript is the fake model for the whole run. The watched step (Steps[0]) goes: pane_list, pane_act on the
// origin, hold (scenario 4), mission_finding matching the first interest, hold (scenario 5), final answer. Other steps
// list, act, report a finding-free end. The gap step answers with the need in plain words; the planner answers with
// planReply. Anything without a known marker (follow-up tasks from chat actions) ends at once with a short answer.
type missionScript struct {
	spec    missionSpec
	origin  string
	nodeIDs func() []string
	hold4   *gate
	hold5   *gate
	// trust is the scripted M1 to M3 turns of the trust mission (trust_modes_test.go); nil until M1 sets it up.
	trust *trustScript
	// tail is the scripted F1 and F3 turns of the fleet tail mission (fleet_tail_test.go); nil until set.
	tail *tailScript

	mu        sync.Mutex
	steerSeen bool
	gapTurns  int
}

func (ms *missionScript) reply(req *upstreamRequest, nth int) upstreamReply {
	watched := markerOf(ms.spec.Steps[0].Instruction)
	gapMarker := markerOf(ms.spec.Gap.Instruction)
	if ms.trust != nil {
		if req.Marker == "tplan" {
			return upstreamReply{Text: []string{ms.spec.trustPlanReply(ms.nodeIDs(), ms.origin)}}
		}
		if ms.trust.handles(req.Marker) {
			return ms.trust.reply(req, nth)
		}
	}
	if ms.tail != nil {
		if req.Marker == "fplan" {
			return upstreamReply{Text: []string{ms.spec.tailPlanReply(ms.nodeIDs(), ms.origin)}}
		}
		if ms.tail.handles(req.Marker) {
			return ms.tail.reply(req, nth)
		}
	}
	switch req.Marker {
	case "plan":
		return upstreamReply{Text: []string{ms.planText()}}
	case gapMarker:
		ms.mu.Lock()
		ms.gapTurns++
		first := ms.gapTurns == 1
		ms.mu.Unlock()
		if first {
			return upstreamReply{Text: []string{"CAPABILITY_GAP: " + ms.spec.Gap.Need}}
		}
		return upstreamReply{Text: []string{"done: the step ran with the new capability"}}
	case "":
		if strings.Contains(req.AllText, buildTaskMarker) {
			return ms.buildReply(req)
		}
		return upstreamReply{Text: []string{"ok: noted"}}
	}
	paneID := extractPaneID(req.AllText)
	switch nth {
	case 1:
		return upstreamReply{Calls: []upstreamCall{{ID: "tc-list", Name: "pane_list", Args: map[string]any{}}}}
	case 2:
		return upstreamReply{Calls: []upstreamCall{{ID: "tc-act", Name: "pane_act", Args: map[string]any{
			"pane_id": paneID, "kind": "navigate", "url": ms.origin + "/", "intent": "Open the app's main view",
		}}}}
	}
	if req.Marker != watched {
		return upstreamReply{Text: []string{"done: main view checked, nothing to add"}}
	}
	switch nth {
	case 3:
		ms.hold4.wait()
		return upstreamReply{Calls: []upstreamCall{{ID: "tc-snap-1", Name: "pane_snapshot", Args: map[string]any{"pane_id": paneID}}}}
	case 4:
		return upstreamReply{Calls: []upstreamCall{{ID: "tc-finding", Name: "mission_finding", Args: map[string]any{
			"text": ms.spec.FindingText, "evidence": []string{"page_text"}, "matched_interest": ms.spec.Interests[0],
		}}}}
	case 5:
		ms.hold5.wait()
		return upstreamReply{Calls: []upstreamCall{{ID: "tc-snap-2", Name: "pane_snapshot", Args: map[string]any{"pane_id": paneID}}}}
	default:
		if strings.Contains(req.AllText, ms.spec.SteerText) {
			ms.mu.Lock()
			ms.steerSeen = true
			ms.mu.Unlock()
		}
		return upstreamReply{Text: []string{"done: reported the finding and followed the owner's note"}}
	}
}

// buildTaskMarker is the text of the build task the gap handler gives the minion (aux mission gap buildInstruction).
const buildTaskMarker = "build the change that closes this gap"

// driverSkillName is the app driver skill the scripted model writes; it is named after the mission's app id, never a fixed app.
func (ms *missionScript) driverSkillName() string { return "driver-" + strings.ToLower(ms.spec.AppID) }

// buildReply answers the build task: skill_manage create (an app driver for the env origin), then change_propose, then done.
func (ms *missionScript) buildReply(req *upstreamRequest) upstreamReply {
	name := ms.driverSkillName()
	switch len(req.ToolResults) {
	case 0:
		md := fmt.Sprintf("---\nname: %s\ndescription: Driver for %s: %s\nversion: 1\napp_kind: web\napp_origins:\n  - %s\n---\n# %s\n\n1. Open %s/ in the app pane.\n2. %s.\n",
			name, ms.origin, ms.spec.Gap.Need, ms.origin, name, ms.origin, ms.spec.Gap.Need)
		return upstreamReply{Calls: []upstreamCall{{ID: "tc-skill", Name: "skill_manage", Args: map[string]any{"action": "create", "name": name, "content": md}}}}
	case 1:
		return upstreamReply{Calls: []upstreamCall{{ID: "tc-change", Name: "change_propose", Args: map[string]any{
			"kind": "skill", "name": name, "need": ms.spec.Gap.Need,
			"rationale": "The mission needs this and no tool covers it; the driver skill for the app closes the gap.",
		}}}}
	}
	return upstreamReply{Text: []string{"done: proposed the driver skill " + name}}
}

func (ms *missionScript) planText() string { return ms.spec.planReply(ms.nodeIDs(), ms.origin) }

func (ms *missionScript) sawSteer() bool {
	ms.mu.Lock()
	defer ms.mu.Unlock()
	return ms.steerSeen
}
