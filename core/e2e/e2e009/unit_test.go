//go:build e2e && privileged

// Unprivileged unit checks of the e2e009 helpers (no LXD, no tailnet, no network):
// go test -tags "$(bash scripts/go-tags.sh e2e privileged)" -run TestUnit ./e2e/e2e009/
package e2e009_test

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func TestUnit_MissionTestdataIsAppAgnostic(t *testing.T) {
	spec, err := loadMissionSpec(filepath.Join("testdata", "mission.json"))
	if err != nil {
		t.Fatalf("testdata/mission.json: %v", err)
	}
	// The suite names no app: the testdata has no origin, the app comes only from env.
	raw, _ := json.Marshal(spec)
	if strings.Contains(string(raw), "http://") || strings.Contains(string(raw), "https://") {
		t.Fatalf("mission testdata carries an origin; the app must come from TRELLIS_E2E_APP_ORIGIN: %s", raw)
	}
	origin := "http://192.0.2.10:4173"
	body := spec.createBody(origin, "")
	apps := body["apps"].([]map[string]any)
	if len(apps) != 1 || apps[0]["origin"] != origin || apps[0]["source"] != "web" {
		t.Fatalf("apps = %v", apps)
	}
	if got := spec.createBody(origin, "xeyes")["apps"].([]map[string]any); len(got) != 2 || got[1]["source"] != "desktop" {
		t.Fatalf("desktop app not added from TRELLIS_E2E_APP_CMD: %v", got)
	}

	var plan struct {
		Steps []struct {
			Instruction string `json:"instruction"`
			Assignee    string `json:"assignee"`
			AppOrigin   string `json:"app_origin"`
		} `json:"steps"`
	}
	if err := json.Unmarshal([]byte(spec.planReply([]string{"n1", "n2"}, origin)), &plan); err != nil {
		t.Fatal(err)
	}
	if len(plan.Steps) != len(spec.Steps)+1 {
		t.Fatalf("plan steps = %d", len(plan.Steps))
	}
	for _, st := range plan.Steps {
		if st.AppOrigin != origin || (st.Assignee != "minion:n1" && st.Assignee != "minion:n2") {
			t.Fatalf("bad plan step %+v", st)
		}
	}
}

func TestUnit_NormalizeOrigin(t *testing.T) {
	for in, want := range map[string]string{"http://10.0.0.1:4173/": "http://10.0.0.1:4173", " https://app.test ": "https://app.test"} {
		if got, err := normalizeOrigin(in); err != nil || got != want {
			t.Fatalf("normalizeOrigin(%q) = %q, %v", in, got, err)
		}
	}
	for _, bad := range []string{"", "ftp://x", "http://x/path", "10.0.0.1:80"} {
		if _, err := normalizeOrigin(bad); err == nil {
			t.Fatalf("normalizeOrigin(%q) accepted", bad)
		}
	}
	if h, p := originHostPort("https://app.test"); h != "app.test" || p != "443" {
		t.Fatalf("originHostPort = %s %s", h, p)
	}
}

func TestUnit_MissionScriptFlow(t *testing.T) {
	spec, err := loadMissionSpec(filepath.Join("testdata", "mission.json"))
	if err != nil {
		t.Fatal(err)
	}
	ms := &missionScript{spec: spec, origin: "http://192.0.2.10", hold4: newGate(), hold5: newGate(),
		nodeIDs: func() []string { return []string{"n1", "n2"} }}
	ms.hold4.open()
	ms.hold5.open()

	if rep := ms.reply(&upstreamRequest{Marker: "plan"}, 1); len(rep.Text) != 1 || !strings.Contains(rep.Text[0], "minion:n1") {
		t.Fatalf("planner reply = %+v", rep)
	}
	gap := markerOf(spec.Gap.Instruction)
	if rep := ms.reply(&upstreamRequest{Marker: gap}, 1); !strings.Contains(rep.Text[0], spec.Gap.Need) {
		t.Fatalf("gap reply = %+v", rep)
	}
	watched := markerOf(spec.Steps[0].Instruction)
	want := []string{"pane_list", "pane_act", "pane_snapshot", "mission_finding", "pane_snapshot"}
	for i, name := range want {
		rep := ms.reply(&upstreamRequest{Marker: watched, AllText: "pane p-01ABC opened"}, i+1)
		if len(rep.Calls) != 1 || rep.Calls[0].Name != name {
			t.Fatalf("watched turn %d = %+v, want %s", i+1, rep, name)
		}
	}
	if rep := ms.reply(&upstreamRequest{Marker: watched, AllText: "steer: " + spec.SteerText}, 6); len(rep.Text) == 0 || !ms.sawSteer() {
		t.Fatalf("final turn = %+v steer=%v", rep, ms.sawSteer())
	}
	if rep := ms.reply(&upstreamRequest{Marker: markerOf(spec.Steps[1].Instruction)}, 3); len(rep.Text) == 0 {
		t.Fatalf("check step does not end after act: %+v", rep)
	}
}
