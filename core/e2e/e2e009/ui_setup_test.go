//go:build e2e && privileged

// UI flow, setup gate (specs/015-ui-flow/spec.md, owner 26 Nov; tasks.md T219), run after U5 of the same live rig:
// U6 the setup gate (first visit starts at Welcome, Operation only after Finish), U7 the saved setup survives a restart of
// core and aux and holds no secret, U8 a new mission and Reset (Reset asks for the confirm word and keeps missions,
// machines and the vault key), U9 the minion's own pages on 127.0.0.1:4480 (loopback only, welcome -> join -> operate,
// saved locally). Everything goes through the front door (/mission/*) and, for the minion, curl inside its container.
package e2e009_test

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

const minionPagePort = "4480"

// noRedirect is the owner's browser without following redirects: the 302 and its Location are what the gate is.
var noRedirect = &http.Client{
	Timeout:       30 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// ownerRaw is ownerJSON without following redirects; it returns the status, the Location header and the body.
func (r *e9Rig) ownerRaw(t *testing.T, method, path string, body any) (int, string, []byte) {
	t.Helper()
	var rd *strings.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = strings.NewReader(string(b))
	} else {
		rd = strings.NewReader("")
	}
	req, err := http.NewRequest(method, r.canvasURL(path), rd)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := noRedirect.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	var sb strings.Builder
	buf := make([]byte, 4096)
	for {
		n, e := resp.Body.Read(buf)
		sb.Write(buf[:n])
		if e != nil {
			break
		}
	}
	return resp.StatusCode, resp.Header.Get("Location"), []byte(sb.String())
}

// wantRedirect checks GET path answers 302 to a Location holding page.
func (r *e9Rig) wantRedirect(t *testing.T, path, page string) {
	t.Helper()
	code, loc, body := r.ownerRaw(t, "GET", path, nil)
	if code != http.StatusFound || !strings.Contains(loc, page) {
		t.Fatalf("GET %s = %d Location %q (%.200s), want 302 to %s", path, code, loc, body, page)
	}
	t.Logf("checked: GET %s -> 302 %s", path, loc)
}

// errShape checks an error body is {error:{code,message}}.
func errShape(t *testing.T, what string, body []byte) {
	t.Helper()
	var e struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(body, &e) != nil || e.Error.Code == "" || e.Error.Message == "" {
		t.Fatalf("%s: body %.200s is not {error:{code,message}}", what, body)
	}
	t.Logf("checked: %s -> {error:{code:%s,message:...}}", what, e.Error.Code)
}

// finish posts the Finish button's call.
func (r *e9Rig) finish(t *testing.T) (int, []byte) {
	t.Helper()
	code, _, b := r.ownerRaw(t, "POST", "/mission/api/flow/finish", map[string]any{})
	return code, b
}

// walkToOperate does what the owner does on each page, step by step, until the flow says operate, then presses Finish.
func (r *run) walkToOperate(t *testing.T, u *uiState) {
	t.Helper()
	rig := r.rig
	for i := 0; i < 6; i++ {
		f := r.flow(t)
		switch f.Step {
		case "welcome":
			w := u.spec.Welcome
			rig.ownerOK(t, "PUT", "/mission/api/welcome", map[string]any{"name": w.Name, "provider": w.Provider, "model": w.Model}, nil)
		case "mission":
			m := u.spec.Mission
			rig.ownerOK(t, "POST", "/mission/api/missions", map[string]any{"text": m.Text, "fields": map[string]any{
				"objective": m.Objective, "success_criteria": m.SuccessCriteria, "sub_objectives": m.SubObjectives, "systems": []string{rig.env.appOrigin},
			}}, nil)
		case "team":
			members := []map[string]any{}
			for _, m := range u.spec.Team {
				members = append(members, map[string]any{"member_id": m.MemberID, "name": m.Name})
			}
			rig.ownerOK(t, "PUT", "/mission/api/team", map[string]any{"members": members}, nil)
			// The step stays "team" until Finish (the Finish button lives on the Team page).
			if code, b := rig.finish(t); code != 200 {
				t.Fatalf("finish at the team step = %d %s, want 200", code, b)
			}
			return
		case "operate":
			if code, b := rig.finish(t); code != 200 {
				t.Fatalf("finish at the operate step = %d %s, want 200", code, b)
			}
			return
		default:
			t.Fatalf("flow step %q is unknown", f.Step)
		}
	}
	t.Fatalf("flow did not reach operate in 6 moves: %+v", r.flow(t))
}

// missionIDs lists the ids in GET /mission/api/missions (any list shape: the ids are found by key).
func (r *e9Rig) missionIDs(t *testing.T) []string {
	t.Helper()
	var raw any
	r.ownerOK(t, "GET", "/mission/api/missions", nil, &raw)
	var ids []string
	var walk func(v any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			if id, ok := x["mission_id"].(string); ok {
				ids = append(ids, id)
			}
			for _, c := range x {
				walk(c)
			}
		case []any:
			for _, c := range x {
				walk(c)
			}
		}
	}
	walk(raw)
	return ids
}

func hasStr(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}

// --- U6 --------------------------------------------------------------------------------------------------------

func u6SetupGate(t *testing.T, r *run, u *uiState) {
	rig := r.rig
	// U1 to U5 already set the overlord up, so the first visit is made fresh the way the owner does it: Reset.
	rig.ownerOK(t, "POST", "/mission/api/flow/reset", map[string]any{"confirm": "reset"}, nil)
	t.Logf("checked: Reset made the overlord a fresh one (the gate is what a first visit sees)")

	rig.wantRedirect(t, "/mission/", "welcome.html")
	// Before Finish the Operation page forwards to the step the owner is on (it lives under /mission/static/).
	rig.wantRedirect(t, "/mission/static/operate.html", "welcome.html")
	code, _, b := rig.ownerRaw(t, "POST", "/mission/api/flow/finish", map[string]any{})
	if code != 409 {
		t.Fatalf("finish at the welcome step = %d %s, want 409", code, b)
	}
	errShape(t, "POST flow/finish before the welcome", b)

	w := u.spec.Welcome
	rig.ownerOK(t, "PUT", "/mission/api/welcome", map[string]any{"name": w.Name, "provider": w.Provider, "model": w.Model}, nil)
	step := func() (string, int, int) {
		var f struct {
			Step string `json:"step"`
			Team struct {
				Size    int `json:"size"`
				Joined  int `json:"joined"`
				Invited int `json:"invited"`
			} `json:"team"`
		}
		rig.ownerOK(t, "GET", "/mission/api/flow", nil, &f)
		inv := f.Team.Invited
		if inv < f.Team.Joined {
			inv = f.Team.Joined
		}
		return f.Step, f.Team.Size, inv
	}
	st, size, invited := step()
	t.Logf("after the welcome the flow is at %q (team size %d, invited or joined %d)", st, size, invited)
	if st == "mission" {
		rig.wantRedirect(t, "/mission/static/operate.html", "mission-setup.html")
		m := u.spec.Mission
		rig.ownerOK(t, "POST", "/mission/api/missions", map[string]any{"text": m.Text, "fields": map[string]any{
			"objective": m.Objective, "success_criteria": m.SuccessCriteria, "sub_objectives": m.SubObjectives, "systems": []string{rig.env.appOrigin},
		}}, nil)
		st, size, invited = step()
	}
	if st != "team" {
		t.Fatalf("flow after welcome and mission = %q, want team (Operation opens only after Finish)", st)
	}
	rig.wantRedirect(t, "/mission/static/operate.html", "team.html")
	if size < 1 || invited < 1 {
		code, _, b = rig.ownerRaw(t, "POST", "/mission/api/flow/finish", map[string]any{})
		if code != 409 {
			t.Fatalf("finish at the team step with no team = %d %s, want 409", code, b)
		}
		errShape(t, "POST flow/finish before the team step is answered", b)
		members := []map[string]any{}
		for _, m := range u.spec.Team {
			members = append(members, map[string]any{"member_id": m.MemberID, "name": m.Name})
		}
		rig.ownerOK(t, "PUT", "/mission/api/team", map[string]any{"members": members}, nil)
	} else {
		// Reset keeps machines and the team (U8 asserts it), so an empty team cannot be made here: the empty-team 409 is
		// the finishBlocker unit test's job, and this log says so instead of passing silently.
		t.Logf("NOT checked here: finish with an empty team -> 409 (Reset kept the team of %d, %d invited or joined; covered by the finishBlocker unit test)", size, invited)
	}
	if code, b := rig.finish(t); code != 200 {
		t.Fatalf("finish after welcome, mission and team = %d %s, want 200", code, b)
	}
	rig.wantRedirect(t, "/mission/", "operate.html")
	t.Logf("checked: U6 gate: welcome first, operate closed until Finish (302 to the current step), finish 409 before welcome, then 200, /mission/ -> operate.html")
}

// --- U7 --------------------------------------------------------------------------------------------------------

// setupRecordFiles lists the setup record in an aux state dir: <state>/welcome.json, the one file the Welcome step writes
// and Finish completes (aux/packages/mission/src/welcome/welcome.ts, minionui/ui.ts), on the overlord and on a minion.
func setupRecordFiles(t *testing.T, box *lxdBox) []string {
	t.Helper()
	out, err := box.Exec("find", "/var/lib/trellis/aux-state", "-type", "f", "-name", "welcome.json")
	if err != nil {
		t.Fatalf("find the setup record in %s: %v", box.Name, err)
	}
	var files []string
	for _, l := range strings.Split(strings.TrimSpace(out), "\n") {
		if l = strings.TrimSpace(l); l != "" {
			files = append(files, l)
		}
	}
	return files
}

func u7SetupSurvivesRestart(t *testing.T, r *run, u *uiState) {
	rig := r.rig
	rig.wantRedirect(t, "/mission/", "operate.html")
	rig.stopOverlord(t)
	rig.startOverlord(t)
	waitUntil(t, 90*time.Second, "the front door answers after the restart", func() bool {
		req, _ := http.NewRequest("GET", rig.canvasURL("/mission/api/flow"), nil)
		resp, err := noRedirect.Do(req)
		if err != nil {
			return false
		}
		_ = resp.Body.Close()
		return resp.StatusCode == 200
	})
	rig.wantRedirect(t, "/mission/", "operate.html")

	files := setupRecordFiles(t, rig.ov)
	if len(files) == 0 {
		t.Fatal("no setup record welcome.json in /var/lib/trellis/aux-state on the overlord")
	}
	for _, f := range files {
		body := rig.ov.MustExec(t, "cat", f)
		if strings.Contains(body, u.spec.Welcome.Key) {
			t.Fatalf("the setup record %s holds the AI key value", f)
		}
		t.Logf("checked: setup record %s exists (%d bytes) and holds no AI key value", f, len(body))
	}
	t.Logf("checked: U7 after a restart of core and aux /mission/ -> operate.html")
}

// --- U8 --------------------------------------------------------------------------------------------------------

func u8NewMissionAndReset(t *testing.T, r *run, u *uiState) {
	rig := r.rig
	m := u.spec.Mission
	var created struct {
		Mission missionRec `json:"mission"`
	}
	rig.ownerOK(t, "POST", "/mission/api/missions", map[string]any{"text": m.Text + " (second mission)", "fields": map[string]any{
		"objective": m.Objective, "success_criteria": m.SuccessCriteria, "sub_objectives": m.SubObjectives, "systems": []string{rig.env.appOrigin},
	}}, &created)
	second := created.Mission.MissionID
	if second == "" || second == u.missionID {
		t.Fatalf("second mission id %q (first %q), want a new id", second, u.missionID)
	}
	ids := rig.missionIDs(t)
	if !hasStr(ids, u.missionID) || !hasStr(ids, second) {
		t.Fatalf("mission list %v, want both %s and %s", ids, u.missionID, second)
	}
	t.Logf("checked: a second mission %s is listed beside %s", second, u.missionID)

	for _, body := range []map[string]any{{}, {"confirm": "yes"}} {
		code, _, b := rig.ownerRaw(t, "POST", "/mission/api/flow/reset", body)
		if code != 400 {
			t.Fatalf("reset with %v = %d %s, want 400", body, code, b)
		}
		errShape(t, fmt.Sprintf("POST flow/reset with %v", body), b)
	}
	rig.wantRedirect(t, "/mission/", "operate.html")
	t.Logf("checked: reset without the confirm word -> 400 and the setup is untouched")

	rig.ownerOK(t, "POST", "/mission/api/flow/reset", map[string]any{"confirm": "reset"}, nil)
	rig.wantRedirect(t, "/mission/", "welcome.html")
	ids = rig.missionIDs(t)
	if !hasStr(ids, u.missionID) || !hasStr(ids, second) {
		t.Fatalf("mission list after Reset %v, want both %s and %s", ids, u.missionID, second)
	}
	if st, _, _ := rig.uiTeamState(t, 0); rig.ui.on && st != "joined" {
		t.Fatalf("minion 1 is %q after Reset, want joined", st)
	}
	var team struct {
		Members []struct {
			State string `json:"state"`
		} `json:"members"`
	}
	rig.ownerOK(t, "GET", "/mission/api/team", nil, &team)
	joined := 0
	for _, mb := range team.Members {
		if mb.State == "joined" {
			joined++
		}
	}
	if joined < 1 {
		t.Fatalf("team after Reset %+v, want the joined minion kept", team)
	}
	list := string(rig.ovCallAdmin(t, "secret.list", nil))
	if !strings.Contains(list, "provider."+u.spec.Welcome.Provider) || strings.Contains(list, u.spec.Welcome.Key) {
		t.Fatalf("secret.list after Reset = %s, want the name provider.%s and no value", list, u.spec.Welcome.Provider)
	}
	t.Logf("checked: after Reset /mission/ -> welcome.html; both missions, %d joined minion(s) and the vault key provider.%s are still there", joined, u.spec.Welcome.Provider)

	// Leave the overlord set up again for whatever runs next.
	r.walkToOperate(t, u)
	rig.wantRedirect(t, "/mission/", "operate.html")
}

// --- U9 --------------------------------------------------------------------------------------------------------

// minionHTTP is curl inside minion i's container against its loopback page server (no redirect following).
func (r *e9Rig) minionHTTP(t *testing.T, i int, method, path string, body any) (int, string, string) {
	t.Helper()
	args := []string{"curl", "-sS", "--max-time", "10", "-X", method, "-w", "\n%{http_code} %{redirect_url}", "http://127.0.0.1:" + minionPagePort + path}
	if body != nil {
		b, _ := json.Marshal(body)
		args = append(args, "-H", "Content-Type: application/json", "-d", string(b))
	}
	out, err := r.mns[i].box.Exec(args...)
	if err != nil {
		t.Fatalf("minion %d %s %s: %v (%s)", i+1, method, path, err, out)
	}
	k := strings.LastIndex(out, "\n")
	if k < 0 {
		t.Fatalf("minion %d %s %s: unexpected curl output %q", i+1, method, path, out)
	}
	var code int
	var loc string
	fields := strings.Fields(out[k+1:])
	if len(fields) > 0 {
		fmt.Sscan(fields[0], &code)
	}
	if len(fields) > 1 {
		loc = fields[1]
	}
	return code, loc, out[:k]
}

func (r *e9Rig) minionWantRedirect(t *testing.T, i int, path, page string) {
	t.Helper()
	code, loc, body := r.minionHTTP(t, i, "GET", path, nil)
	if code != http.StatusFound || !strings.Contains(loc, page) {
		t.Fatalf("minion %d GET %s = %d Location %q (%.200s), want 302 to %s", i+1, path, code, loc, body, page)
	}
	t.Logf("checked: minion %d GET 127.0.0.1:%s%s -> 302 %s", i+1, minionPagePort, path, loc)
}

func (r *e9Rig) minionStep(t *testing.T, i int) string {
	t.Helper()
	code, _, body := r.minionHTTP(t, i, "GET", "/mission/api/flow", nil)
	var f struct {
		Step string `json:"step"`
	}
	if code != 200 || json.Unmarshal([]byte(body), &f) != nil {
		t.Fatalf("minion %d GET flow = %d %.200s", i+1, code, body)
	}
	return f.Step
}

func u9MinionPages(t *testing.T, r *run, u *uiState) {
	rig := r.rig
	const i = 0
	mn := rig.mns[i]

	// Loopback only: nothing answers on the minion's LAN or tailnet address for this port.
	lan := strings.TrimSpace(mn.box.MustExec(t, "sh", "-c", "ip -4 -o addr show scope global | awk '{print $4}' | cut -d/ -f1 | head -n1"))
	addrs := map[string]string{"LAN": lan}
	if out, err := mn.box.Exec("/opt/trellis/bin/trellisd", "realm", "status", "--state-dir", e9StateDir); err == nil {
		var st struct {
			Addr string `json:"addr"`
		}
		if json.Unmarshal([]byte(out), &st) == nil && st.Addr != "" {
			addrs["tailnet"] = st.Addr
		}
	}
	for what, a := range addrs {
		if c, err := net.DialTimeout("tcp", net.JoinHostPort(a, minionPagePort), 3*time.Second); err == nil {
			_ = c.Close()
			t.Fatalf("something listens on the minion's %s address %s:%s; the minion pages must be loopback only", what, a, minionPagePort)
		}
		if out, err := mn.box.Exec("curl", "-sS", "--max-time", "3", "-o", "/dev/null", "http://"+net.JoinHostPort(a, minionPagePort)+"/mission/"); err == nil {
			t.Fatalf("minion answers on its %s address %s:%s from inside (%s)", what, a, minionPagePort, out)
		}
		t.Logf("checked: nothing listens on the minion's %s address %s port %s (host dial and in-container curl both fail)", what, a, minionPagePort)
	}
	if out, err := mn.box.Exec("sh", "-c", "ss -ltnH | awk '{print $4}' | grep ':"+minionPagePort+"$' || true"); err == nil {
		for _, l := range strings.Fields(out) {
			if !strings.HasPrefix(l, "127.0.0.1:") && !strings.HasPrefix(l, "[::1]:") {
				t.Fatalf("port %s is bound on %s, want loopback only", minionPagePort, l)
			}
		}
	}

	// Welcome -> Join -> Operation.
	rig.minionWantRedirect(t, i, "/mission/", "welcome.html")
	if st := rig.minionStep(t, i); st != "welcome" {
		t.Fatalf("minion flow step %q on a first visit, want welcome", st)
	}
	code, _, b := rig.minionHTTP(t, i, "POST", "/mission/api/flow/finish", map[string]any{})
	if code != 409 {
		t.Fatalf("minion finish before join = %d %s, want 409", code, b)
	}
	errShape(t, "minion POST flow/finish before join", []byte(b))

	code, _, b = rig.minionHTTP(t, i, "PUT", "/mission/api/welcome", map[string]any{"name": u.spec.Team[i].Name, "provider": u.spec.Welcome.Provider, "model": u.spec.Welcome.Model})
	if code/100 != 2 {
		t.Fatalf("minion PUT welcome = %d %s", code, b)
	}
	// The rig joined this minion with an install line, so after the Welcome the step is join until Finish is pressed there.
	if st := rig.minionStep(t, i); st != "join" {
		t.Fatalf("minion flow step %q after the welcome, want join", st)
	}
	rig.minionWantRedirect(t, i, "/mission/operate.html", "join")
	t.Logf("checked: minion flow after the welcome is at join; operate.html forwards to the join page until Finish")
	if code, _, b = rig.minionHTTP(t, i, "POST", "/mission/api/flow/finish", map[string]any{}); code != 200 {
		t.Fatalf("minion finish after join = %d %s, want 200", code, b)
	}
	rig.minionWantRedirect(t, i, "/mission/", "operate")

	// The setup is saved locally: a restart of the minion's aux keeps it.
	mn.box.MustExec(t, "systemctl", "restart", "trellis-aux.service")
	waitUntil(t, 90*time.Second, "minion pages answer after the aux restart", func() bool {
		out, err := mn.box.Exec("curl", "-s", "--max-time", "5", "-o", "/dev/null", "-w", "%{http_code}", "http://127.0.0.1:"+minionPagePort+"/mission/api/flow")
		return err == nil && strings.TrimSpace(out) == "200"
	})
	rig.minionWantRedirect(t, i, "/mission/", "operate")
	files := setupRecordFiles(t, mn.box)
	if len(files) == 0 {
		t.Fatalf("no setup record welcome.json in /var/lib/trellis/aux-state on %s", mn.box.Name)
	}
	t.Logf("checked: U9 minion pages: loopback only, welcome -> join -> operate, finish 409 then 200, setup record %v survives an aux restart", files)
}
