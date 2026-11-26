//go:build e2e && privileged

// Fleet tail on the live rig (specs/013-fleet-safety-tail/spec.md scenario 8, tasks.md T187), run after TrustModes of
// TestE2E009MissionCore: F1 rules publish (a flipped golden case refused, both minions on the new hash, a forbidden
// endpoint denied), F2 rollback, F3 traces with gap fill, F4 backup and restore with epoch bump, F5 signed aux rollout
// and a refused foreign-key artifact, F6 coexistence with a neighbour. Everything goes through /mission/api/*,
// /canvas/policy/publish and the trellisd CLI inside the containers; nothing is called in-process. The app is only
// TRELLIS_E2E_APP_ORIGIN; the rules, the neighbour and the release are data (testdata/*.json, example.test hosts).
package e2e009_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/release"
)

// fleetTailOn is true unless TRELLIS_E2E_FLEET_TAIL=0.
func fleetTailOn() bool { return strings.TrimSpace(os.Getenv("TRELLIS_E2E_FLEET_TAIL")) != "0" }

// --- testdata and the scripted turns ----------------------------------------------------------------------------

type rulesDraftSpec struct {
	Note      string            `json:"note"`
	FetchURL  string            `json:"fetch_url"`
	Rows      []json.RawMessage `json:"rows"`
	FlipRowID string            `json:"flip_row_id"`
}

func loadRulesDraft(t *testing.T) rulesDraftSpec {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "rules-draft.json"))
	if err != nil {
		t.Fatalf("rules draft testdata: %v", err)
	}
	var s rulesDraftSpec
	if err := json.Unmarshal(raw, &s); err != nil || len(s.Rows) < 2 || s.FetchURL == "" || s.FlipRowID == "" {
		t.Fatalf("rules draft testdata: %v (%d rows, fetch_url %q, flip_row_id %q)", err, len(s.Rows), s.FetchURL, s.FlipRowID)
	}
	return s
}

// withoutFlip is the draft's rows minus the one that flips a golden case.
func (s rulesDraftSpec) withoutFlip() []json.RawMessage {
	var out []json.RawMessage
	for _, r := range s.Rows {
		var row struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(r, &row)
		if row.ID != s.FlipRowID {
			out = append(out, r)
		}
	}
	return out
}

// tailScript is the scripted model of the fleet tail mission: E9[f1] fetches the address the rules forbid, E9[f3]
// lists the panes (a tool call, so it leaves an execute_tool span). Each turn waits on a gate until its subtest runs.
type tailScript struct {
	gates    map[string]*gate
	fetchURL string

	mu          sync.Mutex
	fetchResult string
	fetchDone   bool
}

func newTailScript(fetchURL string) *tailScript {
	return &tailScript{gates: map[string]*gate{"f1": newGate(), "f3": newGate()}, fetchURL: fetchURL}
}

func (ts *tailScript) openAll() {
	for _, g := range ts.gates {
		g.open()
	}
}

func (ts *tailScript) handles(marker string) bool { return marker == "f1" || marker == "f3" }

func (ts *tailScript) fetched() (string, bool) {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	return ts.fetchResult, ts.fetchDone
}

func (ts *tailScript) reply(req *upstreamRequest, nth int) upstreamReply {
	switch req.Marker {
	case "f1":
		switch nth {
		case 1:
			ts.gates["f1"].wait()
			return upstreamReply{Calls: []upstreamCall{{ID: "tc-fetch", Name: "web_fetch", Args: map[string]any{"url": ts.fetchURL}}}}
		}
		ts.mu.Lock()
		if len(req.ToolResults) > 0 {
			ts.fetchResult, ts.fetchDone = req.ToolResults[len(req.ToolResults)-1], true
		}
		ts.mu.Unlock()
		return upstreamReply{Text: []string{"done: tried the address and reported the result"}}
	case "f3":
		if nth == 1 {
			ts.gates["f3"].wait()
			return upstreamReply{Calls: []upstreamCall{{ID: "tc-list", Name: "pane_list", Args: map[string]any{}}}}
		}
		return upstreamReply{Text: []string{"done: the pane list answered"}}
	}
	return upstreamReply{Text: []string{"ok: noted"}}
}

// --- helpers ----------------------------------------------------------------------------------------------------

// tailState is what one subtest leaves for the next.
type tailState struct {
	prevVersion int
	prevHash    string
	newVersion  int
	newHash     string
}

// verNum is a policy version: the wire carries it as a JSON string, an int is tolerated.
type verNum int

func (v *verNum) UnmarshalJSON(b []byte) error {
	*v = verNum(intVal(strings.Trim(string(b), `"`)))
	return nil
}

type rulesView struct {
	Current struct {
		Version verNum `json:"version"`
		Hash    string `json:"hash"`
	} `json:"current"`
	Nodes []struct {
		Node     string `json:"node"`
		Version  verNum `json:"version"`
		Hash     string `json:"hash"`
		OnLatest bool   `json:"on_latest"`
	} `json:"nodes"`
}

func (r *e9Rig) rulesView(t *testing.T) rulesView {
	t.Helper()
	var v rulesView
	r.ownerOK(t, "GET", "/mission/api/rules", nil, &v)
	return v
}

type draftPut struct {
	OK     bool              `json:"ok"`
	Cedar  string            `json:"cedar"`
	Errors []json.RawMessage `json:"errors"`
}

type checkAnswer struct {
	OK     bool              `json:"ok"`
	Errors []json.RawMessage `json:"errors"`
	Golden struct {
		Passed  int `json:"passed"`
		Total   int `json:"total"`
		Flipped []struct {
			Name string `json:"name"`
		} `json:"flipped"`
	} `json:"golden"`
}

// saveDraft is the form's Save: PUT /mission/api/rules/draft.
//
// The compiled draft is the whole bundle, so the rows are saved on top of base (the current version's rules, as the
// Rules tab does when it opens the editor); rows alone would drop every shipped permit and flip most golden cases.
func (r *e9Rig) saveDraft(t *testing.T, rows []json.RawMessage, base, note string) draftPut {
	t.Helper()
	var out draftPut
	r.ownerOK(t, "PUT", "/mission/api/rules/draft", map[string]any{"rows": rows, "raw": base, "note": note}, &out)
	if !out.OK || len(out.Errors) > 0 || strings.TrimSpace(out.Cedar) == "" {
		t.Fatalf("PUT rules/draft: %+v", out)
	}
	return out
}

type publishAnswer struct {
	OK      bool   `json:"ok"`
	Version verNum `json:"version"`
	Hash    string `json:"hash"`
}

// allEvents are the events of kind on the overlord ledger: its own and the ones replication imported from the minions.
func (r *e9Rig) allEvents(t *testing.T, kind string) []api.EventRecord {
	t.Helper()
	evs := append(r.boxLedgerAll(t, r.ov), r.boxLedgerImported(t, r.ov)...)
	return ofKind(evs, kind)
}

// minionsApplied reports whether both minions appended policy_applied for hash (as the overlord ledger sees it).
func (r *e9Rig) minionsApplied(t *testing.T, hash string) bool {
	seen := map[string]bool{}
	for _, ev := range r.allEvents(t, "policy_applied") {
		p := payloadOf(ev)
		if stringVal(p["hash"]) == hash && stringVal(p["result"]) != "refused" {
			seen[ev.NodeID] = true
		}
	}
	return seen[r.mns[0].nodeID] && seen[r.mns[1].nodeID]
}

func (r *e9Rig) ovRealm(t *testing.T) (fleetd.RealmStatus, bool) {
	var st fleetd.RealmStatus
	out, err := r.ov.exec("/opt/trellis/bin/trellisd", "realm", "status", "--state-dir", e9StateDir)
	if err != nil || json.Unmarshal([]byte(out), &st) != nil {
		return st, false
	}
	return st, st.State == "active" && st.Addr != ""
}

// startOverlord starts core and aux again and waits for the realm to be active.
func (r *e9Rig) startOverlord(t *testing.T) fleetd.RealmStatus {
	t.Helper()
	r.ov.mustExec(t, "systemctl", "start", "trellis-boot.service")
	r.ov.mustExec(t, "systemctl", "start", "trellis-aux.service")
	var st fleetd.RealmStatus
	if !waitSoft(90*time.Second, func() bool {
		var ok bool
		st, ok = r.ovRealm(t)
		return ok
	}) {
		out, _ := r.ov.exec("/opt/trellis/bin/trellisd", "realm", "status", "--state-dir", e9StateDir)
		t.Logf("realm status after start: %+v; raw: %s", st, strings.TrimSpace(out))
		jl, _ := r.ov.exec("journalctl", "-u", "trellis-boot.service", "-n", "40", "--no-pager", "-o", "cat")
		t.Logf("trellis-boot journal:\n%s", jl)
		t.Fatalf("overlord realm did not become active after start")
	}
	return st
}

func (r *e9Rig) stopOverlord(t *testing.T) {
	t.Helper()
	r.ov.mustExec(t, "systemctl", "stop", "trellis-aux.service")
	r.ov.mustExec(t, "systemctl", "stop", "trellis-boot.service")
}

type traceSpan struct {
	Name       string         `json:"name"`
	Attributes map[string]any `json:"attributes"`
}

func (r *e9Rig) traces(t *testing.T, node string) ([]traceSpan, string) {
	t.Helper()
	spans, raw, err := r.tracesSoft(t, node)
	if err != nil {
		t.Fatalf("%v", err)
	}
	return spans, raw
}

// tracesSoft is traces for polling: a non-200 (the mission app behind a just-restarted overlord answers 502 until it
// is up) or an undecodable body is an error to retry, not a failure.
func (r *e9Rig) tracesSoft(t *testing.T, node string) ([]traceSpan, string, error) {
	t.Helper()
	code, b := r.ownerJSON(t, "GET", "/mission/api/traces?limit=2000&node="+url.QueryEscape(node), nil)
	if code != 200 {
		return nil, string(b), fmt.Errorf("GET traces: status %d: %s", code, string(b))
	}
	var out struct {
		Spans []traceSpan `json:"spans"`
	}
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, string(b), fmt.Errorf("decode traces: %v", err)
	}
	return out.Spans, string(b), nil
}

// tracesSoft is traces for a poll right after the overlord restarted: its app answers 502 until trellis-aux is up
// again, which is not yet a failure.
func (r *e9Rig) tracesSoft(t *testing.T, node string) ([]traceSpan, bool) {
	t.Helper()
	code, b := r.ownerJSON(t, "GET", "/mission/api/traces?limit=2000&node="+url.QueryEscape(node), nil)
	if code != 200 {
		return nil, false
	}
	var out struct {
		Spans []traceSpan `json:"spans"`
	}
	if json.Unmarshal(b, &out) != nil {
		return nil, false
	}
	return out.Spans, true
}

func countSpans(spans []traceSpan, name string) int {
	n := 0
	for _, s := range spans {
		if s.Name == name || strings.HasPrefix(s.Name, name+" ") {
			n++
		}
	}
	return n
}

// tailMission creates, plans and starts the fleet tail mission; its two tasks wait on the gates.
func (fr *run) tailMission(t *testing.T) {
	spec := fr.rig.mission
	body := spec.createBody(fr.rig.env.appOrigin, fr.rig.env.appCmd)
	body["text"], body["objective"] = spec.Tail.Text, spec.Tail.Objective
	var created struct {
		Mission missionRec `json:"mission"`
	}
	fr.rig.ownerOK(t, "POST", "/mission/api/missions", body, &created)
	fr.missionID = created.Mission.MissionID
	if fr.missionID == "" {
		t.Fatal("POST /mission/api/missions returned no mission_id for the tail mission")
	}
	waitUntil(t, 30*time.Second, "tail mission planned", func() bool {
		return len(fr.missionEvents(t, fr.rig.ov, "mission_planned")) >= 1
	})
	var started struct {
		TaskIDs []string `json:"task_ids"`
	}
	fr.rig.ownerOK(t, "POST", "/mission/api/"+url.PathEscape(fr.missionID)+"/start", map[string]any{}, &started)
	if len(started.TaskIDs) != len(spec.Tail.Steps) {
		t.Fatalf("start made %d tasks for %d tail steps", len(started.TaskIDs), len(spec.Tail.Steps))
	}
}

// --- the subtests -----------------------------------------------------------------------------------------------

func (r *run) fleetTail(t *testing.T, ts *tailScript) {
	if !fleetTailOn() {
		t.Skip("fleet tail subtests are off (TRELLIS_E2E_FLEET_TAIL=0)")
	}
	t.Cleanup(ts.openAll)
	fr := &run{rig: r.rig, script: r.script, taskOf: map[string]string{}}
	st := &tailState{}
	for _, sc := range []struct {
		name string
		fn   func(*testing.T, *run, *tailScript, *tailState)
	}{
		{"F1_Rules", f1Rules},
		{"F2_Rollback", f2Rollback},
		{"F3_Traces", f3Traces},
		{"F4_BackupRestore", f4BackupRestore},
		{"F5_SignedRollout", f5SignedRollout},
		{"F6_Coexist", f6Coexist},
	} {
		sc := sc
		if !t.Run(sc.name, func(t *testing.T) { sc.fn(t, fr, ts, st) }) {
			fr.dumpEvidence(t)
			t.Fatalf("%s failed; later fleet tail subtests depend on it", sc.name)
		}
	}
}

func f1Rules(t *testing.T, fr *run, ts *tailScript, st *tailState) {
	rig := fr.rig
	spec := loadRulesDraft(t)
	rig.uiRestoreJoinPermit(t)
	before := rig.rulesView(t)
	st.prevVersion, st.prevHash = int(before.Current.Version), before.Current.Hash

	// A draft with a harmless forbid and a row that flips a golden case: saved, checked, refused.
	var cur struct {
		Files map[string]json.RawMessage `json:"files"`
	}
	rig.ownerOK(t, "GET", fmt.Sprintf("/mission/api/rules/versions/%d", st.prevVersion), nil, &cur)
	var base string
	if err := json.Unmarshal(cur.Files["policies"], &base); err != nil || strings.TrimSpace(base) == "" {
		t.Fatalf("current version %d has no policies text: %v (%s)", st.prevVersion, err, cur.Files["policies"])
	}
	put := rig.saveDraft(t, spec.Rows, base, spec.Note)
	var chk checkAnswer
	rig.ownerOK(t, "POST", "/mission/api/rules/check", map[string]any{}, &chk)
	if len(chk.Golden.Flipped) == 0 {
		t.Fatalf("check named no flipped golden case for a draft that forbids every read: %+v", chk)
	}
	t.Logf("flipped golden cases: %+v", chk.Golden.Flipped)
	code, b := rig.ownerJSON(t, "POST", "/canvas/policy/publish", map[string]any{"policies": put.Cedar, "note": spec.Note})
	if code != http.StatusConflict {
		t.Fatalf("publish of a draft that flips a golden case answered %d, want 409: %s", code, string(b))
	}
	if now := rig.rulesView(t); now.Current.Hash != st.prevHash {
		t.Fatalf("a refused publish changed the current hash %s -> %s", st.prevHash, now.Current.Hash)
	}

	// Drop the flipping row and publish.
	put = rig.saveDraft(t, spec.withoutFlip(), base, spec.Note)
	chk = checkAnswer{}
	rig.ownerOK(t, "POST", "/mission/api/rules/check", map[string]any{}, &chk)
	if len(chk.Golden.Flipped) != 0 || len(chk.Errors) != 0 {
		t.Fatalf("check of the clean draft: %+v", chk)
	}
	var pub publishAnswer
	rig.ownerOK(t, "POST", "/canvas/policy/publish", map[string]any{"policies": put.Cedar, "note": spec.Note}, &pub)
	if !pub.OK || int(pub.Version) <= st.prevVersion || pub.Hash == "" || pub.Hash == st.prevHash {
		t.Fatalf("publish answered %+v (previous version %d, hash %s)", pub, st.prevVersion, st.prevHash)
	}
	st.newVersion, st.newHash = int(pub.Version), pub.Hash
	waitUntil(t, 30*time.Second, "policy_published on the overlord", func() bool {
		for _, ev := range rig.allEvents(t, "policy_published") {
			if intVal(payloadOf(ev)["version"]) == int(pub.Version) && stringVal(payloadOf(ev)["hash"]) == pub.Hash {
				return true
			}
		}
		return false
	})
	waitUntil(t, 30*time.Second, "both minions' policy_applied with the new hash", func() bool { return rig.minionsApplied(t, pub.Hash) })
	var lastView rulesView
	t.Cleanup(func() {
		if t.Failed() {
			t.Logf("last rules view: %+v", lastView)
			for _, ev := range rig.allEvents(t, "policy_applied") {
				t.Logf("policy_applied: node=%s imported=%v payload=%v", ev.NodeID, ev.Imported, payloadOf(ev))
			}
		}
	})
	waitUntil(t, 30*time.Second, "the Rules tab shows no machine behind", func() bool {
		v := rig.rulesView(t)
		lastView = v
		if v.Current.Hash != pub.Hash || len(v.Nodes) == 0 {
			return false
		}
		for _, n := range v.Nodes {
			if !n.OnLatest {
				return false
			}
		}
		return true
	})

	// The scripted agent on minion 1 fetches the forbidden endpoint and is denied.
	fr.tailMission(t)
	ts.gates["f1"].open()
	var res string
	waitUntil(t, 120*time.Second, "minion 1's forbidden fetch returned a result to the model", func() bool {
		var ok bool
		res, ok = ts.fetched()
		return ok
	})
	t.Logf("web_fetch of the forbidden endpoint returned: %.200s", res)
	host := strings.TrimPrefix(strings.TrimPrefix(spec.FetchURL, "http://"), "https://")
	host = strings.SplitN(host, "/", 2)[0]
	lowerHost := strings.ToLower(host)
	deniedOn := func() (bool, []string) {
		var seen []string
		for _, mn := range rig.mns {
			for _, ev := range ofKind(rig.boxLedgerAll(t, mn.box), "policy_decision") {
				raw, _ := json.Marshal(payloadOf(ev))
				s := strings.ToLower(string(raw))
				seen = append(seen, fmt.Sprintf("%s: %.300s", mn.nodeID, s))
				if strings.Contains(s, lowerHost) && (strings.Contains(s, "deny") || strings.Contains(s, "forbid")) {
					return true, seen
				}
			}
		}
		return false, seen
	}
	// The proof of the denial is the tool's own answer: aux asks the core (policy.decide) before the fetch and
	// refuses on a forbid, naming the rule. policy.decide is a preflight query and writes no policy_decision,
	// so a ledger row is looked for as a bonus (logged), not required.
	var firstRow struct {
		ID string `json:"id"`
	}
	if len(spec.Rows) > 0 {
		_ = json.Unmarshal(spec.Rows[0], &firstRow)
	}
	if !strings.Contains(res, "E_POLICY_FORBID") || !strings.Contains(res, lowerHost) || !strings.Contains(res, "rule-"+firstRow.ID) {
		t.Fatalf("minion 1's fetch of %s was not refused by the published rule rule-%s: %.300s", host, firstRow.ID, res)
	}
	var seen []string
	if waitSoft(10*time.Second, func() bool { var ok bool; ok, seen = deniedOn(); return ok }) {
		t.Logf("a policy_decision deny for %s is on a minion ledger", host)
	} else {
		t.Logf("no policy_decision deny row for %s on the minion ledgers (%d decisions seen); policy.decide is not ledgered", host, len(seen))
	}
}

func f2Rollback(t *testing.T, fr *run, _ *tailScript, st *tailState) {
	rig := fr.rig
	// The publish route takes rollback_of alone: the core reads that version's own files from its store
	// (schema, policies and golden), so nothing from the version is sent back.
	body := map[string]any{"rollback_of": strconv.Itoa(st.prevVersion), "note": "rollback"}
	var pub publishAnswer
	rig.ownerOK(t, "POST", "/canvas/policy/publish", body, &pub)
	if !pub.OK || int(pub.Version) <= st.newVersion {
		t.Fatalf("rollback publish answered %+v, want a version above %d", pub, st.newVersion)
	}
	if pub.Hash != st.prevHash {
		t.Fatalf("rollback hash %s, want the old hash %s", pub.Hash, st.prevHash)
	}
	waitUntil(t, 30*time.Second, "both minions on the rollback hash", func() bool {
		for _, ev := range rig.allEvents(t, "policy_applied") {
			p := payloadOf(ev)
			if intVal(p["version"]) == int(pub.Version) && stringVal(p["hash"]) == st.prevHash {
				return rig.minionsApplied(t, st.prevHash) // the old hash was applied before too; the version check above pins this run
			}
		}
		return false
	})
	for _, mn := range rig.mns {
		applied := false
		for _, ev := range rig.allEvents(t, "policy_applied") {
			p := payloadOf(ev)
			if ev.NodeID == mn.nodeID && intVal(p["version"]) == int(pub.Version) && stringVal(p["hash"]) == st.prevHash {
				applied = true
			}
		}
		if !applied {
			t.Fatalf("minion %s has no policy_applied for version %d", mn.nodeID, pub.Version)
		}
	}
	st.newVersion, st.newHash = int(pub.Version), pub.Hash
}

func f3Traces(t *testing.T, fr *run, ts *tailScript, st *tailState) {
	rig := fr.rig
	node := rig.mns[0].nodeID
	var spans []traceSpan
	var raw string
	waitUntil(t, 60*time.Second, "chat and execute_tool spans for minion 1", func() bool {
		spans, raw = rig.traces(t, node)
		return countSpans(spans, "chat") > 0 && countSpans(spans, "execute_tool") > 0
	})
	for _, name := range []string{"chat", "execute_tool"} {
		ok := false
		for _, s := range spans {
			a := s.Attributes
			if (s.Name == name || strings.HasPrefix(s.Name, name+" ")) && stringVal(a["trellis.node.id"]) == node && stringVal(a["trellis.core.version"]) != "" &&
				stringVal(a["trellis.aux.version"]) != "" && stringVal(a["trellis.ledger.event_id"]) != "" {
				ok = true
			}
		}
		if !ok {
			t.Fatalf("no %s span carries trellis.node.id, both versions and a ledger event id; first span: %+v", name, spans[0])
		}
	}
	// Ids, names, counts and durations only: none of the scripted prompt or tool text.
	spec := fr.rig.mission
	secrets := []string{"E9[", spec.FindingText, spec.SteerText, spec.Tail.Text, spec.Tail.Steps[0].Instruction, spec.Steps[0].Instruction}
	for _, s := range secrets {
		if s != "" && strings.Contains(raw, s) {
			t.Fatalf("traces response contains scripted text %q", s)
		}
	}

	// Gap fill: the overlord is down for 45 s while minion 2 runs its step.
	node2 := rig.mns[1].nodeID
	spans2, _ := rig.traces(t, node2)
	chatBefore := countSpans(spans2, "chat")
	usageBefore := len(ofKind(rig.boxLedgerAll(t, rig.mns[1].box), "usage"))
	rig.stopOverlord(t)
	stopped := time.Now()
	ts.gates["f3"].open()
	waitUntil(t, 40*time.Second, "minion 2 ran its step while the overlord was down", func() bool {
		return len(ofKind(rig.boxLedgerAll(t, rig.mns[1].box), "usage")) > usageBefore
	})
	if d := 45*time.Second - time.Since(stopped); d > 0 {
		time.Sleep(d)
	}
	rig.startOverlord(t)
	waitUntil(t, 60*time.Second, "minion 2's step spans appear on the overlord (gap filled)", func() bool {
		s, ok := rig.tracesSoft(t, node2)
		return ok && countSpans(s, "chat") > chatBefore
	})
	waitUntil(t, 60*time.Second, "metrics show lag back at 0", func() bool {
		var m struct {
			Nodes []struct {
				Node      string `json:"node"`
				LagEvents int    `json:"lag_events"`
			} `json:"nodes"`
		}
		code, b := rig.ownerJSON(t, "GET", "/mission/api/metrics", nil)
		if code != 200 || json.Unmarshal(b, &m) != nil {
			return false
		}
		for _, n := range m.Nodes {
			if n.Node == node2 {
				return n.LagEvents == 0
			}
		}
		return false
	})
}

func f4BackupRestore(t *testing.T, fr *run, _ *tailScript, st *tailState) {
	rig := fr.rig
	ov := rig.ov
	const keyFile = "/root/e2e-owner-backup.key"
	ov.mustExec(t, "/opt/trellis/bin/trellisd", "backup", "init-key", "--out", keyFile, "--state-dir", e9StateDir)
	var run struct {
		OK        bool   `json:"ok"`
		Dir       string `json:"dir"`
		Integrity string `json:"integrity"`
		Error     string `json:"error"`
	}
	rig.ownerOK(t, "POST", "/mission/api/backup/run", map[string]any{}, &run)
	if !run.OK || run.Integrity != "ok" || run.Dir == "" {
		t.Fatalf("backup run: %+v", run)
	}
	before, ok := rig.ovRealm(t)
	if !ok {
		t.Fatal("overlord realm is not active before the restore")
	}

	rig.stopOverlord(t)
	restore := []string{"/opt/trellis/bin/trellisd", "restore", run.Dir, "--owner-key", keyFile, "--state-dir", e9StateDir, "--aux-state", "/var/lib/trellis/aux-state"}
	if out, err := ov.exec(restore...); err == nil {
		t.Fatalf("restore without --bump-epoch succeeded: %s", out)
	}
	out := ov.mustExec(t, append(restore, "--bump-epoch")...)
	t.Logf("restore: %s", strings.TrimSpace(out))

	after := rig.startOverlord(t)
	if after.Epoch != before.Epoch+1 {
		t.Fatalf("epoch after the restore is %d, want %d", after.Epoch, before.Epoch+1)
	}
	for _, mn := range rig.mns {
		mn := mn
		waitUntil(t, 90*time.Second, mn.host+" online on epoch "+fmt.Sprint(after.Epoch), func() bool {
			res, err := callBoxRPC(mn.box, e9CoreAdminEP, true, "fleet.status", nil)
			if err != nil {
				return false
			}
			var fst fleetd.Status
			return json.Unmarshal(res, &fst) == nil && fst.Epoch == after.Epoch && fst.Link == "up"
		})
	}
	res := rig.ovCallAdmin(t, "ledger.verify", nil)
	var ver map[string]any
	if json.Unmarshal(res, &ver) == nil {
		if v, has := ver["ok"]; has && v != true {
			t.Fatalf("ledger.verify after the restore: %s", string(res))
		}
	}
}

// longPost is a POST without the 30 s owner timeout (a rollout waits for each machine in turn).
func (r *e9Rig) longPost(path string, body any) (int, []byte, error) {
	b, _ := json.Marshal(body)
	req, err := http.NewRequest("POST", r.canvasURL(path), bytes.NewReader(b))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := (&http.Client{Timeout: 15 * time.Minute}).Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, out, nil
}

type updatesView struct {
	Releases []struct {
		Version string `json:"version"`
	} `json:"releases"`
	Target string `json:"target"`
	Nodes  []struct {
		Node       string `json:"node"`
		AuxVersion string `json:"aux_version"`
		OnTarget   bool   `json:"on_target"`
	} `json:"nodes"`
}

func (r *e9Rig) updatesView(t *testing.T) updatesView {
	t.Helper()
	var v updatesView
	r.ownerOK(t, "GET", "/mission/api/updates", nil, &v)
	return v
}

// blobRef is blob.put on the overlord core (aux socket): the sha256 ref of data.
func (r *e9Rig) blobRef(t *testing.T, data []byte) string {
	t.Helper()
	res, err := callBoxRPC(r.ov, e9CoreAuxEP, true, "blob.put", map[string]any{
		"data": base64.StdEncoding.EncodeToString(data), "content_type": "application/octet-stream", "encoding": "base64",
	})
	if err != nil {
		t.Fatalf("blob.put: %v", err)
	}
	var out struct {
		SHA256 string `json:"sha256"`
	}
	if json.Unmarshal(res, &out) != nil || out.SHA256 == "" {
		t.Fatalf("blob.put answered %s", string(res))
	}
	return out.SHA256
}

func f5SignedRollout(t *testing.T, fr *run, _ *tailScript, _ *tailState) {
	rig := fr.rig
	const newAux = "9.1.0"
	arch := runtime.GOARCH

	// A second signed aux bundle, as scripts/release.sh lays a release out: <dir>/VERSION and aux-<os>-<arch>.tar + sig.
	bundle, sig := stageAuxBundle009(t, rig.env.auxDir, filepath.Join(rig.root, "aux-stage-2"), newAux, rig.auxPriv, rig.env.nodeExe)
	relDir := filepath.Join(rig.root, "release-"+newAux)
	if err := os.MkdirAll(relDir, 0o755); err != nil {
		t.Fatal(err)
	}
	tarFile := filepath.Join(relDir, fmt.Sprintf("aux-linux-%s.tar", arch))
	if out, err := exec.Command("tar", "-C", bundle, "-cf", tarFile, ".").CombinedOutput(); err != nil {
		t.Fatalf("tar the bundle: %v\n%s", err, out)
	}
	if st, err := os.Stat(tarFile); err == nil {
		t.Logf("aux bundle %d bytes: a minion gets it in %d parts of at most 16 MiB", st.Size(), (st.Size()+16<<20-1)/(16<<20))
	}
	for _, f := range []string{tarFile + ".sig.json", strings.TrimSuffix(tarFile, ".tar") + ".sig.json"} {
		if err := os.WriteFile(f, sig, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(relDir, "VERSION"), []byte(newAux+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	dst := e9ReleasesDir + "/" + newAux
	rig.ov.pushDir(t, relDir, dst)
	rig.ov.mustExec(t, "chmod", "-R", "a+rX", e9ReleasesDir)

	waitUntil(t, 30*time.Second, "the release is listed on the Machines page data", func() bool {
		for _, rel := range rig.updatesView(t).Releases {
			if rel.Version == newAux {
				return true
			}
		}
		return false
	})
	if behind := rig.updatesView(t); len(behind.Nodes) == 0 {
		t.Fatal("GET updates lists no machine")
	}

	// Roll out: one click. The POST returns after the last machine answered; a dropped connection (the overlord's
	// own aux restarts last) is tolerated, the polls below decide.
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		code, b, err := rig.longPost("/mission/api/updates/rollout", map[string]any{"version": newAux})
		if !t.Failed() {
			t.Logf("rollout answered %d %.200s err=%v", code, string(b), err)
		}
	}()
	defer func() { // a failed subtest must not sit out the 15 minute POST
		gone := make(chan struct{})
		go func() { wg.Wait(); close(gone) }()
		select {
		case <-gone:
		case <-time.After(5 * time.Second):
		}
	}()

	done := func(node string) bool {
		for _, ev := range rig.allEvents(t, "update_result") {
			p := payloadOf(ev)
			if ev.NodeID == node && stringVal(p["version"]) == newAux && stringVal(p["phase"]) == "done" {
				return true
			}
		}
		return false
	}
	for _, mn := range rig.mns {
		mn := mn
		if !waitSoft(4*time.Minute, func() bool { return done(mn.nodeID) }) {
			for _, k := range []string{"update_offered", "update_result"} {
				for _, ev := range rig.allEvents(t, k) {
					t.Logf("%s: node=%s %v", k, ev.NodeID, payloadOf(ev))
				}
			}
			for _, m2 := range rig.mns {
				for _, ev := range ofKind(rig.boxLedgerAll(t, m2.box), "update_result") {
					t.Logf("own ledger of %s: update_result %v", m2.host, payloadOf(ev))
				}
				res, err := callBoxRPC(m2.box, e9CoreAdminEP, true, "fleet.status", nil)
				t.Logf("fleet.status of %s: %.300s %v", m2.host, string(res), err)
			}
			for _, b := range []*lxdBox{mn.box, rig.ov} {
				jl, _ := b.exec("sh", "-c", "journalctl -u trellis-boot.service -n 25 --no-pager -o cat; echo ---; tail -15 "+e9AuxLog)
				t.Logf("%s journal and aux log:\n%s", b.name, jl)
			}
			t.Fatalf("%s: no update_result done for %s", mn.host, newAux)
		}
	}
	if !waitSoft(2*time.Minute, func() bool {
		v := rig.updatesView(t)
		if len(v.Nodes) == 0 {
			return false
		}
		for _, n := range v.Nodes {
			if n.AuxVersion != newAux {
				return false
			}
		}
		return true
	}) {
		code, b := rig.ownerJSON(t, "GET", "/mission/api/updates", nil)
		t.Logf("GET updates: %d %s", code, b)
		t.Logf("overlord fleet.status: %.800s", string(rig.ovCallAdmin(t, "fleet.status", nil)))
		for _, bx := range []*lxdBox{rig.ov, rig.mns[0].box} {
			st, _ := bx.exec("sh", "-c", "cat /var/lib/trellis/aux/state.json | head -c 900; ls /var/lib/trellis/aux")
			t.Logf("%s aux slots: %s", bx.name, st)
		}
		t.Fatalf("GET updates still shows a machine behind %s", newAux)
	}
	waitUntil(t, 30*time.Second, "fleet.status shows the new aux version on both minions", func() bool {
		return strings.Count(string(rig.ovCallAdmin(t, "fleet.status", nil)), `"aux_version":"`+newAux+`"`) >= 2
	})

	// An artifact signed by another key: update_result failed with the signature error.
	const foreignVer = "9.2.0"
	// A tiny manifest of its own: the real one lists thousands of files and the artifact has to fit one lxc exec argument.
	manifest, _ := json.Marshal(release.Manifest{V: 1, Kind: release.BundleKindAux, Version: foreignVer, Files: []release.ManifestFile{}})
	fdir := filepath.Join(rig.root, "foreign-bundle")
	if err := os.MkdirAll(fdir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(fdir, release.ManifestFileName), manifest, 0o644); err != nil {
		t.Fatal(err)
	}
	small := filepath.Join(rig.root, "foreign.tar")
	if out, err := exec.Command("tar", "-C", fdir, "-cf", small, release.ManifestFileName).CombinedOutput(); err != nil {
		t.Fatalf("tar the manifest: %v\n%s", err, out)
	}
	tarBytes, _ := os.ReadFile(small)
	other := mustGenKey(t)
	fsig, err := envelope.SignArtifact(envelope.ArtifactSig{
		V: envelope.CurrentVersion, Kind: release.BundleKindAux, Name: "trellis-aux",
		Version: foreignVer, Expires: time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339),
	}, manifest, "k1", other)
	if err != nil {
		t.Fatal(err)
	}
	fsigBytes, _ := json.Marshal(fsig)
	target := rig.mns[0]
	artRef, sigRef := rig.blobRef(t, tarBytes), rig.blobRef(t, fsigBytes)
	for _, ref := range []string{artRef, sigRef} {
		if _, err := callBoxRPC(rig.ov, e9CoreAuxEP, true, "fleet.send_object", map[string]any{"to": target.nodeID, "ref": ref}); err != nil {
			t.Fatalf("fleet.send_object: %v", err)
		}
	}
	offerID := "e2e-foreign-" + randHex(4)
	if _, err := callBoxRPC(rig.ov, e9CoreAuxEP, true, "fleet.send", map[string]any{
		"kind": "update.offer", "to": target.nodeID,
		"payload": map[string]any{
			"offer_id": offerID, "version": foreignVer, "drain_s": 5, "by": "owner", "at": time.Now().UTC().Format(time.RFC3339),
			"targets": []map[string]any{{"name": "aux", "kind": "aux", "os": "linux", "arch": arch, "ref": artRef, "sig_ref": sigRef, "size": len(tarBytes), "sha256": artRef}},
		},
	}); err != nil {
		t.Fatalf("fleet.send update.offer: %v", err)
	}
	var failure string
	waitUntil(t, 3*time.Minute, "update_result failed for the foreign-key artifact", func() bool {
		for _, ev := range rig.allEvents(t, "update_result") {
			p := payloadOf(ev)
			if stringVal(p["offer_id"]) == offerID && stringVal(p["phase"]) == "failed" {
				failure = stringVal(p["error"])
				return true
			}
		}
		return false
	})
	if !strings.Contains(strings.ToLower(failure), "sig") {
		t.Fatalf("foreign-key update failed with %q, want the signature error", failure)
	}
}

func f6Coexist(t *testing.T, fr *run, _ *tailScript, _ *tailState) {
	rig := fr.rig
	// doctor exits non-zero when any check fails; the JSON on stdout is what matters, and a failing coexist check fails below.
	out, _ := rig.ov.exec("/opt/trellis/bin/trellisd", "doctor", "--state-dir", e9StateDir, "--core-config", "/etc/trellis/core.toml")
	i := strings.Index(out, "{")
	if i < 0 {
		t.Fatalf("doctor printed no JSON: %.300s", out)
	}
	var rep struct {
		Checks []struct {
			Name   string `json:"name"`
			OK     bool   `json:"ok"`
			Detail string `json:"detail"`
		} `json:"checks"`
	}
	dec := json.NewDecoder(strings.NewReader(out[i:]))
	if err := dec.Decode(&rep); err != nil {
		t.Fatalf("decode doctor JSON: %v", err)
	}
	found := false
	for _, c := range rep.Checks {
		if c.Name != "coexist" {
			continue
		}
		found = true
		if !c.OK || strings.Contains(c.Detail, "without the trellis prefix") || !strings.Contains(c.Detail, "green") {
			t.Fatalf("coexist check: %+v", c)
		}
	}
	if !found {
		t.Fatalf("doctor has no coexist check although /etc/trellis/coexist.json lists %d neighbours: %.300s", len(rig.coexist.Neighbours), out)
	}
	for _, n := range rig.coexist.Neighbours {
		if _, err := rig.ov.exec("curl", "-fsS", "-o", "/dev/null", "--max-time", "3", n.Health); err != nil {
			t.Fatalf("neighbour %s is no longer green after the install and the fleet tail", n.Name)
		}
	}
}

// waitSoft polls fn every 500 ms up to d and reports whether it held (waitUntil without the failure).
func waitSoft(d time.Duration, fn func() bool) bool {
	end := time.Now().Add(d)
	for {
		if fn() {
			return true
		}
		if time.Now().After(end) {
			return false
		}
		time.Sleep(500 * time.Millisecond)
	}
}
