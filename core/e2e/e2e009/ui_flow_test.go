//go:build e2e && privileged

// UI flow on the live rig (specs/015-ui-flow/spec.md scenarios 1 to 6 and 8, tasks.md T214), run after the fleet tail of
// TestE2E009MissionCore: U1 Welcome (provider and key), U2 Mission setup (assist patch, mission with sub objectives and
// roles, planned), U3 Team (members, labelled install lines, request_sent -> pending -> joined), U4 Operate (stage and
// mode), U5 Terminal (approve, deny, forbid, stop; ledgered without output text). Everything goes through the front
// door (/ops/setup/*) and /mission/api/*; the app is only TRELLIS_E2E_APP_ORIGIN, the data is testdata/ui-flow.json
// (example.test names). The team is joined by the rig itself (rig_test.go uiInstallLine and uiApprove).
package e2e009_test

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// uiFlowOn is true unless TRELLIS_E2E_UI_FLOW=0.
func uiFlowOn() bool { return strings.TrimSpace(os.Getenv("TRELLIS_E2E_UI_FLOW")) != "0" }

type uiFlowSpec struct {
	Welcome struct {
		Name, Provider, Model, Key string
	} `json:"welcome"`
	Assist struct {
		Text  string          `json:"text"`
		Say   string          `json:"say"`
		Patch json.RawMessage `json:"patch"`
	} `json:"assist"`
	Mission struct {
		Text            string   `json:"text"`
		Objective       string   `json:"objective"`
		SuccessCriteria []string `json:"success_criteria"`
		SubObjectives   []string `json:"sub_objectives"`
		Roles           []struct {
			Name string `json:"name"`
			Does string `json:"does"`
		} `json:"roles"`
		Steps []string `json:"steps"`
	} `json:"mission"`
	Team []struct {
		MemberID string `json:"member_id"`
		Name     string `json:"name"`
	} `json:"team"`
	Terminal struct {
		ApproveCommand string `json:"approve_command"`
		ApproveOutput  string `json:"approve_output"`
		DenyCommand    string `json:"deny_command"`
		DenyOutput     string `json:"deny_output"`
		StopCommand    string `json:"stop_command"`
		StopOutput     string `json:"stop_output"`
		Forbidden      string `json:"forbidden"`
	} `json:"terminal"`
}

func loadUIFlow(t *testing.T) uiFlowSpec {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "ui-flow.json"))
	if err != nil {
		t.Fatalf("ui flow testdata: %v", err)
	}
	var s uiFlowSpec
	if err := json.Unmarshal(raw, &s); err != nil || len(s.Team) != 2 || len(s.Mission.SubObjectives) != 2 || len(s.Mission.Steps) != 2 || len(s.Mission.Roles) < 1 {
		t.Fatalf("ui flow testdata: %v (%+v)", err, s)
	}
	return s
}

// --- rig side: the team joins with labelled front-door lines ------------------------------------------------------

// uiJoinLog is what GET /mission/api/team showed for each minion while it joined.
type uiJoinLog struct {
	mu     sync.Mutex
	on     bool
	states [2][]string
}

func (l *uiJoinLog) add(i int, st string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if n := len(l.states[i]); n == 0 || l.states[i][n-1] != st {
		l.states[i] = append(l.states[i], st)
	}
}

func (r *e9Rig) uiTeamState(t *testing.T, i int) (state, nodeID string, agentNo int) {
	t.Helper()
	var team struct {
		Members []struct {
			MemberID string `json:"member_id"`
			AgentNo  int    `json:"agent_no"`
			State    string `json:"state"`
			NodeID   string `json:"node_id"`
		} `json:"members"`
	}
	code, b := r.ownerJSON(t, "GET", "/mission/api/team", nil)
	if code/100 != 2 || json.Unmarshal(b, &team) != nil {
		return "", "", 0
	}
	id := loadUIFlow(t).Team[i].MemberID
	for _, m := range team.Members {
		if m.MemberID == id {
			return m.State, m.NodeID, m.AgentNo
		}
	}
	return "", "", 0
}

// uiInstallLine sets the team (first minion) and mints the member's labelled line through the front door; "" means the
// rig falls back to the trellisd CLI invite (UI flow off, or the front door refused).
func (r *e9Rig) uiInstallLine(t *testing.T, i int, authkey string) string {
	t.Helper()
	if !uiFlowOn() || i > 1 {
		return ""
	}
	spec := loadUIFlow(t)
	if i == 0 {
		members := []map[string]any{}
		for _, m := range spec.Team {
			members = append(members, map[string]any{"member_id": m.MemberID, "name": m.Name})
		}
		if code, b := r.ownerJSON(t, "PUT", "/mission/api/team", map[string]any{"members": members}); code/100 != 2 {
			t.Logf("ui flow: PUT team refused (%d %s); the rig joins with the CLI invite", code, b)
			return ""
		}
	}
	// The front door keeps the authkey after the first POST (O_EXCL), so a later member finds it already present.
	if code, b := r.ownerJSON(t, "POST", "/ops/setup/authkey", map[string]any{"authkey": authkey}); code/100 != 2 && !strings.Contains(string(b), "already present") {
		t.Logf("ui flow: POST authkey refused (%d %s); the rig joins with the CLI invite", code, b)
		return ""
	}
	var out struct {
		Line string `json:"line"`
	}
	code, b := r.ownerJSON(t, "POST", "/ops/setup/install-line", map[string]any{"os": "linux", "label": spec.Team[i].MemberID})
	if code/100 != 2 || json.Unmarshal(b, &out) != nil || out.Line == "" {
		t.Logf("ui flow: POST install-line refused (%d); the rig joins with the CLI invite", code)
		return ""
	}
	r.ui.mu.Lock()
	r.ui.on = true
	r.ui.mu.Unlock()
	if st, _, _ := r.uiTeamState(t, i); st != "" {
		r.ui.add(i, st)
	}
	return strings.TrimSpace(out.Line)
}

// uiJoinAsksPolicy drops the default rule that approves an invited join on the spot, so with the UI flow on a join has
// no matching rule (Cedar ask) and lands quarantined = pending until the owner approves it from the Team page.
func uiJoinAsksPolicy(p []byte) []byte {
	if !uiFlowOn() {
		return p
	}
	s := string(p)
	i := strings.Index(s, "@id(\"permit-node-join-invited\")")
	if i < 0 {
		return p
	}
	j := strings.Index(s[i:], "};")
	if j < 0 {
		return p
	}
	return []byte(s[:i] + s[i+j+2:])
}

// uiJoinPermit is the rule uiJoinAsksPolicy drops (the shipped invited-join permit), "" when p has none.
func uiJoinPermit(p []byte) string {
	s := string(p)
	i := strings.Index(s, "@id(\"permit-node-join-invited\")")
	if i < 0 {
		return ""
	}
	j := strings.Index(s[i:], "};")
	if j < 0 {
		return ""
	}
	return s[i : i+j+2]
}

// uiRestoreJoinPermit runs before the fleet tail: the team has joined, so the owner puts the shipped invited-join rule
// back (published like any rules change). Until then the golden case join_invited_permit stays flipped and the publish
// gate refuses every draft and every rollback to the version without it.
func (r *e9Rig) uiRestoreJoinPermit(t *testing.T) {
	t.Helper()
	if !uiFlowOn() {
		return
	}
	cur := r.rulesView(t).Current
	var ver struct {
		Files map[string]json.RawMessage `json:"files"`
	}
	r.ownerOK(t, "GET", fmt.Sprintf("/mission/api/rules/versions/%d", cur.Version), nil, &ver)
	var base string
	if err := json.Unmarshal(ver.Files["policies"], &base); err != nil || strings.TrimSpace(base) == "" {
		t.Fatalf("current version %d has no policies text: %v", cur.Version, err)
	}
	if strings.Contains(base, "permit-node-join-invited") {
		return
	}
	orig, err := os.ReadFile(filepath.Join(r.env.policyDir, "default.cedar"))
	if err != nil {
		t.Fatal(err)
	}
	put := r.saveDraft(t, []json.RawMessage{}, base+"\n"+uiJoinPermit(orig)+"\n", "put the invited-join rule back after the team joined")
	var chk checkAnswer
	r.ownerOK(t, "POST", "/mission/api/rules/check", map[string]any{}, &chk)
	if len(chk.Golden.Flipped) != 0 || len(chk.Errors) != 0 {
		t.Fatalf("check of the restored join rule: %+v", chk)
	}
	var pub publishAnswer
	r.ownerOK(t, "POST", "/canvas/policy/publish", map[string]any{"policies": put.Cedar, "note": "put the invited-join rule back after the team joined"}, &pub)
	if !pub.OK || pub.Hash == "" {
		t.Fatalf("publish of the restored join rule answered %+v", pub)
	}
	waitUntil(t, 30*time.Second, "both minions applied the restored join rule", func() bool { return r.minionsApplied(t, pub.Hash) })
}

// uiApprove runs after the minion joined with a labelled line: the team shows it pending, the owner approves, joined.
func (r *e9Rig) uiApprove(t *testing.T, i int, nodeID string) {
	t.Helper()
	r.ui.mu.Lock()
	on := r.ui.on && i <= 1
	r.ui.mu.Unlock()
	if !on {
		return
	}
	waitUntil(t, 60*time.Second, fmt.Sprintf("team member %d pending", i+1), func() bool {
		st, _, _ := r.uiTeamState(t, i)
		if st != "" {
			r.ui.add(i, st)
		}
		return st == "pending"
	})
	r.ownerOK(t, "POST", "/ops/setup/approve/"+url.PathEscape(nodeID), map[string]any{}, nil)
	waitUntil(t, 60*time.Second, fmt.Sprintf("team member %d joined", i+1), func() bool {
		st, _, _ := r.uiTeamState(t, i)
		if st != "" {
			r.ui.add(i, st)
		}
		return st == "joined"
	})
}

// --- the scripted turns -----------------------------------------------------------------------------------------

// uiScript answers the assist and planner turns of the UI flow and hands everything else to the main script.
func (r *run) uiScript(spec uiFlowSpec) scriptFunc {
	assist, _ := json.Marshal(map[string]any{"say": spec.Assist.Say, "patch": spec.Assist.Patch})
	type step struct {
		Instruction   string `json:"instruction"`
		Assignee      string `json:"assignee"`
		AppOrigin     string `json:"app_origin"`
		CriterionRefs []int  `json:"criterion_refs"`
	}
	return func(req *upstreamRequest, nth int) upstreamReply {
		// The planner's memory can put an older marker (S1's E9[plan], the assist's E9[uassist]) ahead of the mission's own
		// in the prompt, so the UI flow's two markers are looked for anywhere in it, the plan one first.
		marker := req.Marker
		switch {
		case strings.Contains(req.AllText, "E9[uplan]"):
			marker = "uplan"
		case strings.Contains(req.AllText, "E9[uassist]"):
			marker = "uassist"
		}
		switch marker {
		case "uassist":
			return upstreamReply{Text: []string{string(assist)}}
		case "uplan":
			var steps []step
			for i, ins := range spec.Mission.Steps {
				steps = append(steps, step{Instruction: ins, Assignee: "minion:" + r.rig.mns[i].nodeID, AppOrigin: r.rig.env.appOrigin, CriterionRefs: []int{1}})
			}
			b, _ := json.Marshal(map[string]any{"steps": steps})
			return upstreamReply{Text: []string{string(b)}}
		}
		return r.script.reply(req, nth)
	}
}

// headerProxy fronts the scripted upstream and records the Authorization header of every request.
type headerProxy struct {
	mu   sync.Mutex
	auth []string
	next http.Handler
}

func (p *headerProxy) ServeHTTP(w http.ResponseWriter, q *http.Request) {
	p.mu.Lock()
	p.auth = append(p.auth, q.Header.Get("Authorization"))
	p.mu.Unlock()
	p.next.ServeHTTP(w, q)
}

// shapes is the scheme word and length of every Authorization header seen (never the value).
func (p *headerProxy) shapes() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := []string{}
	for _, a := range p.auth {
		w, _, _ := strings.Cut(a, " ")
		out = append(out, fmt.Sprintf("%q/%d", w, len(a)))
	}
	return out
}

func (p *headerProxy) seen(want string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, a := range p.auth {
		if a == want {
			return true
		}
	}
	return false
}

// --- the subtests -----------------------------------------------------------------------------------------------

type uiState struct {
	spec  uiFlowSpec
	proxy *headerProxy
	srv   *http.Server
	// mission is the UI flow mission (U2); steps are its plan.
	missionID string
}

// uiFlow runs U1 to U9 after the fleet tail.
func (r *run) uiFlow(t *testing.T) {
	if !uiFlowOn() {
		t.Skip("ui flow subtests are off (TRELLIS_E2E_UI_FLOW=0)")
	}
	u := &uiState{spec: loadUIFlow(t)}
	ur := &run{rig: r.rig, script: r.script, taskOf: map[string]string{}}
	r.rig.upstream.setScript(ur.uiScript(u.spec))
	t.Cleanup(func() {
		r.rig.upstream.setScript(r.script.reply)
		if u.srv != nil {
			_ = u.srv.Close()
		}
	})
	for _, sc := range []struct {
		name string
		fn   func(*testing.T, *run, *uiState)
	}{
		{"U1_Welcome", u1Welcome},
		{"U2_MissionSetup", u2MissionSetup},
		{"U3_Team", u3Team},
		{"U4_Operate", u4Operate},
		{"U5_Terminal", u5Terminal},
		{"U6_SetupGate", u6SetupGate},
		{"U7_SetupSurvivesRestart", u7SetupSurvivesRestart},
		{"U8_NewMissionAndReset", u8NewMissionAndReset},
		{"U9_MinionPages", u9MinionPages},
	} {
		sc := sc
		if !t.Run(sc.name, func(t *testing.T) { sc.fn(t, ur, u) }) {
			ur.dumpEvidence(t)
			t.Fatalf("%s failed; later ui flow subtests depend on it", sc.name)
		}
	}
}

type flowRec struct {
	Step        string `json:"step"`
	WelcomeDone bool   `json:"welcome_done"`
	MissionID   string `json:"mission_id"`
	Team        struct {
		Size   int `json:"size"`
		Joined int `json:"joined"`
	} `json:"team"`
}

func (r *run) flow(t *testing.T) flowRec {
	t.Helper()
	var f flowRec
	r.rig.ownerOK(t, "GET", "/mission/api/flow", nil, &f)
	return f
}

func u1Welcome(t *testing.T, r *run, u *uiState) {
	rig := r.rig
	if f := r.flow(t); f.Step != "welcome" || f.WelcomeDone {
		t.Fatalf("GET flow before the welcome = %+v, want step welcome", f)
	}
	// The provider's base URL is the scripted upstream behind a header recorder on the same bridge.
	ln, err := net.Listen("tcp4", net.JoinHostPort(rig.bridgeIP, "0"))
	if err != nil {
		t.Fatalf("header proxy listen: %v", err)
	}
	u.proxy = &headerProxy{next: rig.upstream}
	u.srv = &http.Server{Handler: u.proxy, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = u.srv.Serve(ln) }() // closed with the whole UI flow (uiFlow's cleanup), U2 and later still call it
	base := "http://" + ln.Addr().String()

	w := u.spec.Welcome
	var set struct {
		OK     bool `json:"ok"`
		KeySet bool `json:"key_set"`
	}
	code, body := rig.ownerJSON(t, "POST", "/ops/setup/provider", map[string]any{
		"provider": w.Provider, "base_url": base, "api": "anthropic-messages", "model": w.Model,
		"key": w.Key, "key_header": "Authorization", "key_scheme": "Bearer",
	})
	if code != 200 || json.Unmarshal(body, &set) != nil || !set.OK || !set.KeySet {
		t.Fatalf("POST /ops/setup/provider = %d %s", code, body)
	}
	if strings.Contains(string(body), w.Key) {
		t.Fatalf("the provider answer carries the key: %s", body)
	}
	var welcome struct {
		Done     bool   `json:"done"`
		Provider string `json:"provider"`
	}
	code, body = rig.ownerJSON(t, "PUT", "/mission/api/welcome", map[string]any{"name": w.Name, "provider": w.Provider, "model": w.Model})
	if code != 200 || json.Unmarshal(body, &welcome) != nil || strings.Contains(string(body), w.Key) {
		t.Fatalf("PUT welcome = %d %s", code, body)
	}
	if f := r.flow(t); !f.WelcomeDone || f.Step == "welcome" {
		t.Fatalf("GET flow after the welcome = %+v", f)
	}

	// The key is in the vault list by name, never by value; not in the ledger; the profile is in egress.toml.
	list := string(rig.ovCallAdmin(t, "secret.list", nil))
	if !strings.Contains(list, "provider."+w.Provider) || strings.Contains(list, w.Key) {
		t.Fatalf("secret.list = %s, want the name provider.%s and no value", list, w.Provider)
	}
	for _, ev := range rig.boxLedgerAll(t, rig.ov) {
		if b, _ := json.Marshal(ev); strings.Contains(string(b), w.Key) {
			t.Fatalf("ledger event %s carries the key", ev.Kind)
		}
	}
	toml := rig.ov.mustExec(t, "cat", "/etc/trellis/egress.toml")
	if !strings.Contains(toml, "[profile."+w.Provider+"]") || strings.Contains(toml, w.Key) {
		t.Fatalf("egress.toml lacks the profile or holds the key:\n%s", toml)
	}

	// An agent holds the profile and the model catalog it was launched with (they come in its bus hello), so a planner
	// that already ran in S1 to S6 takes the owner's new model when aux starts it again; on a first run no agent
	// has started yet. The restart stands for that: aux comes back and answers.
	rig.ov.mustExec(t, "systemctl", "restart", "trellis-aux.service")
	waitUntil(t, 90*time.Second, "aux answers again after the restart", func() bool {
		code, _ := rig.ownerJSON(t, "GET", "/mission/api/flow", nil)
		return code == 200
	})

	// The model call itself is proven in U2: the planner's assist turn goes out through this profile (the admin
	// principal holds no net.request permit, so a bare curl from the host would be refused by policy, as it should).
}

func u2MissionSetup(t *testing.T, r *run, u *uiState) {
	rig := r.rig
	var as struct {
		Say   string          `json:"say"`
		Patch json.RawMessage `json:"patch"`
	}
	rig.ownerOK(t, "POST", "/mission/api/assist", map[string]any{"screen": "mission", "text": u.spec.Assist.Text}, &as)
	if as.Say != u.spec.Assist.Say || !strings.Contains(string(as.Patch), "sub_objectives") {
		t.Fatalf("assist answered %+v, want the scripted say and a patch with sub_objectives", as)
	}
	// The assist turn reached the scripted upstream through the provider the welcome saved, with the injected header.
	if !u.proxy.seen("Bearer " + u.spec.Welcome.Key) {
		shapes := u.proxy.shapes()
		models, _ := r.rig.ov.exec("cat", "/etc/trellis/aux/models.toml")
		egress, _ := r.rig.ov.exec("cat", "/etc/trellis/egress.toml")
		agent, _ := r.rig.ov.exec("cat", "/etc/trellis/aux/agents/overlord.toml")
		t.Fatalf("the scripted upstream saw no Authorization: Bearer *** on the assist turn; header shapes seen %v\nmodels.toml:\n%s\negress.toml:\n%s\nagents/overlord.toml:\n%s", shapes, models, egress, agent)
	}

	m := u.spec.Mission
	roles := []map[string]string{}
	for _, ro := range m.Roles {
		roles = append(roles, map[string]string{"name": ro.Name, "does": ro.Does})
	}
	var created struct {
		Mission missionRec `json:"mission"`
	}
	rig.ownerOK(t, "POST", "/mission/api/missions", map[string]any{"text": m.Text, "fields": map[string]any{
		"objective": m.Objective, "success_criteria": m.SuccessCriteria, "sub_objectives": m.SubObjectives,
		"roles": roles, "systems": []string{rig.env.appOrigin},
	}}, &created)
	r.missionID, u.missionID = created.Mission.MissionID, created.Mission.MissionID
	if r.missionID == "" || created.Mission.State != "draft" {
		t.Fatalf("created mission %+v, want an id and state draft", created.Mission)
	}
	if !waitSoft(60*time.Second, func() bool { return r.mission(t).State == "planned" }) {
		t.Logf("ui mission %+v; scripted model saw uplan x%d, uassist x%d", r.mission(t), len(rig.upstream.byMarker("uplan")), len(rig.upstream.byMarker("uassist")))
		t.Logf("last scripted model requests: %q", rig.upstream.tail(6))
		jl, _ := rig.ov.exec("sh", "-c", "journalctl -u trellis-boot.service -n 40 --no-pager -o cat | cut -c1-300; echo ---; ls /var/lib/trellis/aux-state | head -20")
		t.Logf("overlord journal:\n%s", jl)
		for _, ev := range rig.boxLedgerAll(t, rig.ov) {
			if ev.Kind == "policy_decision" || strings.HasPrefix(ev.Kind, "mission_") {
				t.Logf("ledger %s %.300v", ev.Kind, payloadOf(ev))
			}
		}
		t.Fatal("ui mission planned: timed out after 1m")
	}

	var plan struct {
		Plan *struct {
			Steps []planStep `json:"steps"`
		} `json:"plan"`
	}
	rig.ownerOK(t, "GET", "/mission/api/"+url.PathEscape(r.missionID)+"/plan", nil, &plan)
	if plan.Plan == nil || len(plan.Plan.Steps) != 2 {
		t.Fatalf("ui plan %+v, want 2 steps", plan.Plan)
	}
	reqs := rig.upstream.byMarker("uplan")
	if len(reqs) == 0 {
		t.Fatal("the planner turn never reached the scripted model")
	}
	prompt := reqs[0].AllText
	for _, want := range append(append([]string{}, m.SubObjectives...), m.Roles[0].Name, m.Roles[0].Does) {
		if !strings.Contains(prompt, want) {
			t.Fatalf("the planner prompt lacks %q", want)
		}
	}
	for i, st := range plan.Plan.Steps {
		r.taskOf[markerOf(st.Instruction)] = fmt.Sprint(i)
	}
}

func u3Team(t *testing.T, r *run, u *uiState) {
	rig := r.rig
	if !rig.ui.on {
		t.Skip("the rig joined the minions with CLI invites, not labelled front-door lines")
	}
	members := []map[string]any{}
	for _, m := range u.spec.Team {
		members = append(members, map[string]any{"member_id": m.MemberID, "name": m.Name})
	}
	var team struct {
		Size    int `json:"size"`
		Members []struct {
			MemberID string `json:"member_id"`
			AgentNo  int    `json:"agent_no"`
			State    string `json:"state"`
			NodeID   string `json:"node_id"`
		} `json:"members"`
	}
	rig.ownerOK(t, "PUT", "/mission/api/team", map[string]any{"members": members}, &team)
	rig.ownerOK(t, "GET", "/mission/api/team", nil, &team)
	if team.Size != 2 || len(team.Members) != 2 {
		t.Fatalf("team %+v, want 2 members", team)
	}
	for i, m := range team.Members {
		if m.State != "joined" || m.AgentNo != i+1 || m.NodeID != rig.mns[i].nodeID {
			t.Fatalf("member %d = %+v, want joined as Agent #%d on node %s", i+1, m, i+1, rig.mns[i].nodeID)
		}
		rig.ui.mu.Lock()
		seen := strings.Join(rig.ui.states[i], ",")
		rig.ui.mu.Unlock()
		if !strings.HasPrefix(seen, "request_sent") || !strings.Contains(seen, "pending") || !strings.HasSuffix(seen, "joined") {
			t.Fatalf("member %d went through %q, want request_sent, pending, joined", i+1, seen)
		}
	}
}

func u4Operate(t *testing.T, r *run, u *uiState) {
	rig := r.rig
	if st := r.mission(t).State; st != "planned" {
		t.Fatalf("mission state before Start = %q, want planned (stage Setting-up)", st)
	}
	var started struct {
		TaskIDs []string `json:"task_ids"`
	}
	rig.ownerOK(t, "POST", "/mission/api/"+url.PathEscape(r.missionID)+"/start", map[string]any{}, &started)
	if len(started.TaskIDs) != 2 {
		t.Fatalf("start made %d tasks, want 2", len(started.TaskIDs))
	}
	if st := r.mission(t).State; st == "planned" || st == "draft" {
		t.Fatalf("mission state after Start = %q, want the mode stage", st)
	}
	modeOf := func() string {
		var out map[string]any
		rig.ownerOK(t, "GET", "/mission/api/"+url.PathEscape(r.missionID)+"/mode", nil, &out)
		if v, ok := out["mode"].(string); ok {
			return v
		}
		if m, ok := out["mode"].(map[string]any); ok {
			return stringVal(m["mode"])
		}
		return stringVal(out["to"])
	}
	for _, to := range []string{"advisor", "operator"} {
		r.setMode(t, map[string]any{"mode": to}, to)
		if got := modeOf(); got != to {
			t.Fatalf("GET mode = %q after setting %s", got, to)
		}
	}
}

// --- U5 --------------------------------------------------------------------------------------------------------

type termRow struct {
	RequestID string `json:"request_id"`
	State     string `json:"state"`
	ExitCode  *int   `json:"exit_code"`
	Output    string `json:"output"`
	Decision  string `json:"decision"`
}

func (r *run) termRow(t *testing.T, id string) termRow {
	t.Helper()
	var out struct {
		Rows []termRow `json:"rows"`
	}
	r.rig.ownerOK(t, "GET", "/mission/api/terminal", nil, &out)
	for _, row := range out.Rows {
		if row.RequestID == id {
			return row
		}
	}
	return termRow{}
}

func (r *run) termAsk(t *testing.T, node, command string) string {
	t.Helper()
	var out struct {
		RequestID string `json:"request_id"`
		State     string `json:"state"`
	}
	r.rig.ownerOK(t, "POST", "/mission/api/terminal", map[string]any{"node": node, "command": command}, &out)
	if out.RequestID == "" || out.State != "awaiting_approval" {
		t.Fatalf("POST terminal %q answered %+v, want awaiting_approval", command, out)
	}
	return out.RequestID
}

func (r *run) termDecide(t *testing.T, id, decision string) {
	t.Helper()
	r.rig.ownerOK(t, "POST", "/mission/api/terminal/"+url.PathEscape(id)+"/decide", map[string]any{"decision": decision}, nil)
}

func (r *run) termLedger(t *testing.T) (evs []string, kinds map[string][]string) {
	t.Helper()
	kinds = map[string][]string{}
	all := r.rig.boxLedgerAll(t, r.rig.ov)
	all = append(all, r.rig.boxLedgerImported(t, r.rig.ov)...)
	all = append(all, r.rig.boxLedgerAll(t, r.rig.mns[0].box)...)
	for _, ev := range all {
		b, _ := json.Marshal(ev)
		evs = append(evs, string(b))
		if strings.HasPrefix(ev.Kind, "terminal_") {
			kinds[stringVal(payloadOf(ev)["request_id"])] = append(kinds[stringVal(payloadOf(ev)["request_id"])], ev.Kind)
		}
	}
	return evs, kinds
}

func hasKind(ks []string, k string) bool {
	for _, x := range ks {
		if x == k {
			return true
		}
	}
	return false
}

func u5Terminal(t *testing.T, r *run, u *uiState) {
	tm := u.spec.Terminal
	node := r.rig.mns[0].nodeID

	// Asked: awaiting approval and nothing ran.
	askID := r.termAsk(t, node, tm.ApproveCommand)
	denyID := r.termAsk(t, node, tm.DenyCommand)
	time.Sleep(5 * time.Second)
	for _, id := range []string{askID, denyID} {
		if row := r.termRow(t, id); row.State != "awaiting_approval" || row.Output != "" {
			t.Fatalf("before the decision %s is %+v, want awaiting_approval and no output", id, row)
		}
	}
	_, kinds := r.termLedger(t)
	if hasKind(kinds[askID], "terminal_result") || hasKind(kinds[denyID], "terminal_result") {
		t.Fatal("a terminal_result exists before any decision: something ran")
	}

	// Deny: nothing ran.
	r.termDecide(t, denyID, "deny")
	waitUntil(t, 30*time.Second, "denied row", func() bool { return r.termRow(t, denyID).State == "denied" })

	// Approve: done with the output and exit 0.
	r.termDecide(t, askID, "approve")
	waitUntil(t, 60*time.Second, "approved row done", func() bool { return r.termRow(t, askID).State == "done" })
	if row := r.termRow(t, askID); !strings.Contains(row.Output, tm.ApproveOutput) || row.ExitCode == nil || *row.ExitCode != 0 {
		t.Fatalf("approved row %+v, want output %q and exit 0", row, tm.ApproveOutput)
	}

	// Forbidden path: refused with decision forbid and exit -1.
	forbidID := r.termAsk(t, node, tm.Forbidden)
	r.termDecide(t, forbidID, "approve")
	waitUntil(t, 60*time.Second, "forbidden row refused", func() bool {
		return r.termRow(t, forbidID).State != "awaiting_approval" && r.termRow(t, forbidID).State != "running"
	})
	if row := r.termRow(t, forbidID); row.Decision != "forbid" || row.ExitCode == nil || *row.ExitCode != -1 {
		t.Fatalf("forbidden row %+v, want decision forbid and exit -1", row)
	}

	// Stop switch on the machine: the next command is refused with decision stopped.
	r.rig.callMinion(t, 0, "stop.set", map[string]any{})
	cleared := false
	clear := func() {
		if !cleared {
			cleared = true
			r.rig.callMinion(t, 0, "stop.clear", map[string]any{})
		}
	}
	t.Cleanup(clear)
	stopID := r.termAsk(t, node, tm.StopCommand)
	r.termDecide(t, stopID, "approve")
	waitUntil(t, 60*time.Second, "stopped row", func() bool { return r.termRow(t, stopID).Decision == "stopped" })
	if row := r.termRow(t, stopID); row.ExitCode == nil || *row.ExitCode != -1 || strings.Contains(row.Output, tm.StopOutput) {
		t.Fatalf("stopped row %+v", row)
	}
	clear()

	// Ledger: requested and decided on the overlord, result by replication; command text only in the requested event,
	// no output text anywhere.
	if !waitSoft(60*time.Second, func() bool {
		_, k := r.termLedger(t)
		return hasKind(k[askID], "terminal_result")
	}) {
		_, k := r.termLedger(t)
		t.Fatalf("no terminal_result for the approved command %s; ledger terminal kinds by request: %v (ask %s deny %s forbid %s stop %s)", askID, k, askID, denyID, forbidID, stopID)
	}
	evs, kinds := r.termLedger(t)
	for _, id := range []string{askID, denyID} {
		if !hasKind(kinds[id], "terminal_requested") || !hasKind(kinds[id], "terminal_decided") {
			t.Fatalf("ledger kinds for %s = %v, want terminal_requested and terminal_decided", id, kinds[id])
		}
	}
	if !hasKind(kinds[askID], "terminal_result") {
		t.Fatalf("ledger kinds for %s = %v, want terminal_result", askID, kinds[askID])
	}
	for _, cmd := range []string{tm.ApproveCommand, tm.DenyCommand} {
		for _, ev := range evs {
			if strings.Contains(ev, cmd) && !strings.Contains(ev, `"terminal_requested"`) {
				t.Fatalf("command text %q outside terminal_requested: %.300s", cmd, ev)
			}
		}
	}
	for _, out := range []string{tm.ApproveOutput, tm.DenyOutput, tm.StopOutput} {
		for _, ev := range evs {
			if strings.Contains(ev, out) {
				t.Fatalf("output text %q in the ledger: %.300s", out, ev)
			}
		}
	}
}

// callMinion calls the core admin socket of minion i.
func (r *e9Rig) callMinion(t *testing.T, i int, method string, params any) {
	t.Helper()
	if _, err := callBoxRPC(r.mns[i].box, e9CoreAdminEP, true, method, params); err != nil {
		t.Fatalf("minion %d %s: %v", i+1, method, err)
	}
}
