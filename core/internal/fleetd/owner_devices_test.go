package fleetd

// docs/v1.5.0/ax20-tailscale-optional.md section D4, "Built by ax26": a signed-in device lets another one in with a
// one-time code, sees the devices and removes one. The rig and its helpers are those of owner_local_test.go.

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

const (
	phoneUA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Version/18.1 Mobile/15E148 Safari/604.1"
	noCode  = "22222222" // typed when no code is live
)

var codeShape = regexp.MustCompile(`^[2-9A-HJ-NP-Z]{8}$`)

// newCode asks for a code as the signed-in browser.
func (g *ownerRig) newCode(t *testing.T, cookie string) (string, time.Time) {
	t.Helper()
	resp, b := g.ask(t, "POST", ownerBase+"/ops/owner/devices/code", "{}", "Cookie", cookie)
	var a struct {
		Code      string    `json:"code"`
		ExpiresAt time.Time `json:"expires_at"`
	}
	if resp.StatusCode != 200 || json.Unmarshal([]byte(b), &a) != nil || !codeShape.MatchString(a.Code) {
		t.Fatalf("new code = %d %s", resp.StatusCode, b)
	}
	return a.Code, a.ExpiresAt
}

// otherCode is a code that is not this one.
func otherCode(code string) string {
	if code[0] == '2' {
		return "3" + code[1:]
	}
	return "2" + code[1:]
}

// enter types code on the sign-in page of a browser with no session that calls from the address from.
func (g *ownerRig) enter(t *testing.T, from, code, ua string) (int, string, []*http.Cookie) {
	t.Helper()
	cl := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{DisableKeepAlives: true, TLSClientConfig: g.tls(t),
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{LocalAddr: &net.TCPAddr{IP: net.ParseIP(from)}}).DialContext(ctx, network, g.at(PortFrontDoor))
		}}}
	body, _ := json.Marshal(map[string]string{"code": code})
	req, err := http.NewRequest("POST", ownerBase+"/ops/owner/signin", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", ua)
	req.Header.Set("Origin", ownerBase)
	resp, err := cl.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b), resp.Cookies()
}

// letIn types a good code and gives the new cookie as name=value.
func (g *ownerRig) letIn(t *testing.T, from, code, ua string) string {
	t.Helper()
	status, b, cs := g.enter(t, from, code, ua)
	if status != 200 || strings.TrimSpace(b) != `{"ok":true}` || len(cs) != 1 {
		t.Fatalf("sign-in with %q = %d %s %v", code, status, b, cs)
	}
	if c := cs[0]; c.Name != "__Host-kheira" || len(c.Value) != 43 || !c.Secure || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode ||
		c.Path != "/" || c.Domain != "" || c.MaxAge != 400*24*3600 {
		t.Errorf("cookie = %v", c)
	}
	return cs[0].Name + "=" + cs[0].Value
}

// noEntry types a code and wants that status and no cookie.
func (g *ownerRig) noEntry(t *testing.T, want int, from, code string) {
	t.Helper()
	if status, b, cs := g.enter(t, from, code, phoneUA); status != want || len(cs) != 0 {
		t.Errorf("sign-in from %s with %q = %d %s %v, want %d and no cookie", from, code, status, b, cs, want)
	}
}

// wrong types a wrong code and wants 403 with that many tries left.
func (g *ownerRig) wrong(t *testing.T, from, code string, left int) {
	t.Helper()
	status, b, cs := g.enter(t, from, code, phoneUA)
	var a struct {
		Error     string `json:"error"`
		TriesLeft int    `json:"tries_left"`
	}
	if status != 403 || json.Unmarshal([]byte(b), &a) != nil || a.Error != errs.E_FORBIDDEN || a.TriesLeft != left || len(cs) != 0 {
		t.Errorf("wrong code from %s = %d %s %v, want 403 with %d tries left", from, status, b, cs, left)
	}
}

// moveClock sets the clock of codes and tries that far ahead.
func (g *ownerRig) moveClock(d time.Duration) {
	o := g.rt.canvas().owners
	o.mu.Lock()
	defer o.mu.Unlock()
	o.ahead = d
}

func (g *ownerRig) remove(t *testing.T, id, cookie string, hdr ...string) (*http.Response, string) {
	t.Helper()
	return g.ask(t, "DELETE", ownerBase+"/ops/owner/devices/"+id, "", append([]string{"Cookie", cookie}, hdr...)...)
}

func TestCodeSignsASecondBrowserIn(t *testing.T) {
	g := newOwnerRig(t)
	pc := g.signIn(t, edgeUA)
	g.want(t, 401, "", "POST", ownerBase+"/ops/owner/devices/code", "{}")
	code, until := g.newCode(t, pc)
	if d := time.Until(until); d < 9*time.Minute || d > 10*time.Minute {
		t.Errorf("the code lasts %s, want 10 minutes", d)
	}
	_ = filepath.WalkDir(g.dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() {
			if raw, _ := os.ReadFile(p); bytes.Contains(raw, []byte(code)) {
				t.Errorf("%s holds the code", p)
			}
		}
		return nil
	})
	body := `{"code":"` + code + `"}`
	for _, c := range [][]string{{ownerBase, "https://evil.example.com"}, {"https://localhost:4443", "https://localhost:4443"}} {
		resp, b := g.ask(t, "POST", c[0]+"/ops/owner/signin", body, "Origin", c[1])
		if resp.StatusCode != 403 || len(resp.Cookies()) != 0 {
			t.Errorf("sign-in at %s from %s = %d %s %v, want 403", c[0], c[1], resp.StatusCode, b, resp.Cookies())
		}
	}
	typed := " " + strings.ToLower(code[:2]) + " " + strings.ToLower(code[2:4]) + "-" + code[4:] + " "
	phone := g.letIn(t, "127.0.0.3", typed, phoneUA)
	g.want(t, 200, "", "GET", ownerBase+"/mission/", "", "Cookie", phone)
	g.want(t, 200, "", "GET", ownerBase+"/mission/", "", "Cookie", pc)
	l := g.devices(t)
	if len(l) != 2 || l[1].Name != "iPhone · Safari" || l[1].LastAddr != "127.0.0.3" {
		t.Fatalf("devices = %+v", l)
	}
	wantChanges(t, g, "device added: Windows · Edge", "device added by code: iPhone · Safari ("+l[1].ID+")")
}

func TestCodeWorksOnce(t *testing.T) {
	g := newOwnerRig(t)
	pc := g.signIn(t, edgeUA)
	g.noEntry(t, 410, "127.0.0.1", noCode) // never made
	code, _ := g.newCode(t, pc)
	g.letIn(t, "127.0.0.1", code, phoneUA)
	g.noEntry(t, 410, "127.0.0.1", code)
	old, _ := g.newCode(t, pc)
	next, _ := g.newCode(t, pc)
	if old == next {
		t.Fatalf("the same code twice: %s", old)
	}
	g.wrong(t, "127.0.0.1", old, 4) // replaced: to the live code it is a wrong one
	g.letIn(t, "127.0.0.1", next, phoneUA)
	g.noEntry(t, 410, "127.0.0.1", old)
	g.noEntry(t, 410, "127.0.0.1", next)
	if n := len(g.devices(t)); n != 3 {
		t.Errorf("%d devices, want 3", n)
	}
}

func TestFiveWrongTriesKillTheCode(t *testing.T) {
	g := newOwnerRig(t)
	pc := g.signIn(t, edgeUA)
	code, _ := g.newCode(t, pc)
	for left := 4; left > 0; left-- {
		g.wrong(t, "127.0.0.1", otherCode(code), left)
	}
	g.noEntry(t, 410, "127.0.0.1", otherCode(code))
	g.noEntry(t, 410, "127.0.0.1", code)
	wantChanges(t, g, "device added: Windows · Edge", "code for a new device stopped after 5 wrong tries")
	code, _ = g.newCode(t, pc) // a new one starts over
	g.wrong(t, "127.0.0.1", otherCode(code), 4)
	g.letIn(t, "127.0.0.1", code, phoneUA)
}

func TestOldCodeIs410(t *testing.T) {
	g := newOwnerRig(t)
	pc := g.signIn(t, edgeUA)
	code, _ := g.newCode(t, pc)
	g.moveClock(9 * time.Minute)
	g.letIn(t, "127.0.0.1", code, phoneUA)
	code, _ = g.newCode(t, pc)
	g.moveClock(20 * time.Minute)
	g.noEntry(t, 410, "127.0.0.1", code)
	if n := len(g.devices(t)); n != 2 {
		t.Errorf("%d devices, want 2", n)
	}
}

func TestTooFastIs429(t *testing.T) {
	g := newOwnerRig(t)
	pc := g.signIn(t, edgeUA)
	for range 10 { // ten a minute from one address; with no live code each is 410
		g.noEntry(t, 410, "127.0.0.2", noCode)
	}
	g.noEntry(t, 429, "127.0.0.2", noCode)
	code, _ := g.newCode(t, pc)
	g.noEntry(t, 429, "127.0.0.2", code) // the right code is not looked at, so not used up
	g.wrong(t, "127.0.0.3", otherCode(code), 4)
	for range 6 {
		g.noEntry(t, 429, "127.0.0.2", otherCode(code))
	}
	g.wrong(t, "127.0.0.3", otherCode(code), 3) // a refused try does not count against the code
	g.moveClock(2 * time.Minute)
	g.letIn(t, "127.0.0.2", code, phoneUA)
	g.moveClock(4 * time.Minute)
	for i := range 60 { // sixty a minute from all addresses
		g.noEntry(t, 410, fmt.Sprint("127.0.0.", 10+i/10), noCode)
	}
	g.noEntry(t, 429, "127.0.0.30", noCode)
	g.moveClock(6 * time.Minute)
	g.noEntry(t, 410, "127.0.0.30", noCode)
}

func TestCodeDiesWithItsDevice(t *testing.T) {
	g := newOwnerRig(t)
	pc, phone := g.signIn(t, edgeUA), g.signIn(t, phoneUA)
	code, _ := g.newCode(t, phone)
	g.want(t, 200, "", "POST", ownerBase+"/ops/owner/signout", "{}", "Cookie", phone)
	g.noEntry(t, 410, "127.0.0.1", code)

	phone = g.signIn(t, phoneUA)
	code, _ = g.newCode(t, phone)
	if resp, b := g.remove(t, g.devices(t)[1].ID, pc); resp.StatusCode != 200 {
		t.Fatalf("remove = %d %s", resp.StatusCode, b)
	}
	g.noEntry(t, 410, "127.0.0.1", code)

	code, _ = g.newCode(t, pc)
	if err := SignOutAllOwners(g.dir); err != nil {
		t.Fatal(err)
	}
	g.noEntry(t, 410, "127.0.0.1", code) // no other request comes in first
}

func TestRemovedDeviceIsOutAtOnce(t *testing.T) {
	g := newOwnerRig(t)
	pc, phone := g.signIn(t, edgeUA), g.signIn(t, phoneUA)
	l := g.devices(t)
	picture, talk := g.stream(t, "/canvas/n/p/stream", phone), g.websocket(t, phone)
	mine := g.stream(t, "/canvas/n/p/stream", pc)
	goesOn(t, "the picture", picture)
	goesOn(t, "the websocket", talk)
	goesOn(t, "my picture", mine)
	if resp, b := g.remove(t, l[1].ID, ""); resp.StatusCode != 401 {
		t.Errorf("remove without a session = %d %s", resp.StatusCode, b)
	}
	if resp, b := g.remove(t, l[1].ID, pc, "Origin", "https://evil.example.com"); resp.StatusCode != 403 {
		t.Errorf("remove from another site = %d %s", resp.StatusCode, b)
	}
	if resp, b := g.remove(t, "nobody", pc); resp.StatusCode != 404 {
		t.Errorf("remove of an unknown id = %d %s", resp.StatusCode, b)
	}
	resp, b := g.remove(t, l[1].ID, pc)
	if resp.StatusCode != 200 || strings.TrimSpace(b) != `{"ok":true}` || len(resp.Cookies()) != 0 {
		t.Fatalf("remove = %d %s %v", resp.StatusCode, b, resp.Cookies())
	}
	ends(t, "the removed device's picture", picture, time.Second)
	ends(t, "the removed device's websocket", talk, time.Second)
	goesOn(t, "my picture", mine)
	g.want(t, 401, "", "GET", ownerBase+"/mission/", "", "Cookie", phone)
	g.want(t, 200, "", "GET", ownerBase+"/mission/", "", "Cookie", pc)
	if now := g.devices(t); len(now) != 1 || now[0].ID != l[0].ID {
		t.Errorf("devices = %+v", now)
	}

	resp, b = g.remove(t, l[0].ID, pc) // this browser itself
	if cs := resp.Cookies(); resp.StatusCode != 200 || len(cs) != 1 || cs[0].Name != "__Host-kheira" || cs[0].Value != "" || cs[0].MaxAge >= 0 {
		t.Errorf("remove of myself = %d %s %v", resp.StatusCode, b, resp.Header)
	}
	ends(t, "my own picture", mine, time.Second)
	g.want(t, 401, "", "GET", ownerBase+"/mission/", "", "Cookie", pc)
	wantChanges(t, g, "device added: Windows · Edge", "device added: iPhone · Safari",
		"device removed: iPhone · Safari ("+l[1].ID+")", "device signed out: Windows · Edge ("+l[0].ID+")")
}

func TestListMarksThisBrowser(t *testing.T) {
	g := newOwnerRig(t)
	pc, phone := g.signIn(t, edgeUA), g.signIn(t, phoneUA)
	g.want(t, 401, "", "GET", ownerBase+"/ops/owner/devices", "")
	file := g.devices(t)
	for me, c := range []string{pc, phone} {
		b := g.want(t, 200, "", "GET", ownerBase+"/ops/owner/devices", "", "Cookie", c)
		var a struct{ Devices []map[string]any }
		if err := json.Unmarshal([]byte(b), &a); err != nil || len(a.Devices) != 2 {
			t.Fatalf("list = %s (%v)", b, err)
		}
		for _, d := range a.Devices { // in any order
			i := slices.IndexFunc(file, func(r deviceRow) bool { return r.ID == d["id"] })
			if i < 0 {
				t.Fatalf("an unknown row: %v", d)
			}
			keys := slices.Sorted(maps.Keys(d))
			if !slices.Equal(keys, []string{"added", "id", "last_addr", "last_used", "name", "this_browser"}) {
				t.Errorf("a row has %q", keys)
			}
			added, err1 := time.Parse(time.RFC3339, fmt.Sprint(d["added"]))
			used, err2 := time.Parse(time.RFC3339, fmt.Sprint(d["last_used"]))
			if d["name"] != file[i].Name || d["last_addr"] != "127.0.0.1" || d["this_browser"] != (i == me) ||
				err1 != nil || err2 != nil || added.Unix() != file[i].Added.Unix() || used.IsZero() {
				t.Errorf("asked by %d, row %d = %v", me, i, d)
			}
		}
		if a.Devices[0]["id"] == a.Devices[1]["id"] {
			t.Errorf("one device twice: %s", b)
		}
		_, secret, _ := strings.Cut(c, "=")
		if strings.Contains(b, secret) || strings.Contains(b, file[0].Hash) || strings.Contains(b, file[1].Hash) {
			t.Errorf("the list gives away a secret or its hash: %s", b)
		}
	}
}

// tailDoor is the whole front door of a Tailscale group whose owner is cheng@example.com.
func tailDoor(t *testing.T) *canvasRig {
	t.Helper()
	g := newCanvasRig(t)
	ln, err := g.ov.Listen("tcp", ":"+missionTestPort)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: g.rt.frontDoor()}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close(); canvases.Delete(g.rt) })
	return g
}

func TestRoutesAre404InATailscaleGroup(t *testing.T) {
	g := tailDoor(t)
	for _, c := range []struct{ method, path string }{{"POST", "/ops/owner/devices/code"}, {"POST", "/ops/owner/signin"},
		{"GET", "/ops/owner/devices"}, {"DELETE", "/ops/owner/devices/x"}, {"GET", "/ca.crt"}, {"GET", "/ca.json"}} {
		var body any
		if c.method == "POST" {
			body = map[string]string{}
		}
		if resp, b := missionDo(t, g, g.owner, c.method, c.path, body, nil); resp.StatusCode != http.StatusNotFound {
			t.Errorf("%s %s = %d %s, want 404", c.method, c.path, resp.StatusCode, b)
		}
	}
}

func TestSetupStatusOfATailscaleGroupIsUnchanged(t *testing.T) {
	g := tailDoor(t)
	dir := t.TempDir()
	g.rt.SetCanvas(Canvas{OwnerLogin: "cheng@example.com", ConfigPath: filepath.Join(dir, "core.toml"), GetDir: dir})
	resp, b := missionDo(t, g, g.owner, "GET", "/ops/setup", nil, nil)
	want := `{"owner_login":"cheng@example.com","authkey_present":false,"get_dir_ok":true,"overlord_host":"trellis-ov"}` + "\n"
	if resp.StatusCode != 200 || b != want {
		t.Errorf("GET /ops/setup = %d %q, want %q", resp.StatusCode, b, want)
	}
}

func TestSetupStatusOfALocalGroup(t *testing.T) {
	g := newOwnerRig(t)
	cfg := "[fleet]\nnetwork = \"local\"\nlocal_subnets = [\"192.168.77.0/24\"]\n"
	if err := os.WriteFile(g.cfg, []byte(cfg), 0o600); err != nil {
		t.Fatal(err)
	}
	pc := g.signIn(t, edgeUA)
	status := func(addr string) map[string]any {
		t.Helper()
		b := g.want(t, 200, "", "GET", ownerBase+"/ops/setup", "", "Cookie", pc)
		var a map[string]any
		if err := json.Unmarshal([]byte(b), &a); err != nil {
			t.Fatalf("%v: %s", err, b)
		}
		for k, want := range map[string]any{"owner_login": "owner", "authkey_present": false, "network": "local", "name": "ngom-pc",
			"addr": addr, "page_fingerprint": g.cert.PageFingerprint()} {
			if a[k] != want {
				t.Errorf("%s = %v, want %v", k, a[k], want)
			}
		}
		for _, k := range []string{"get_dir_ok", "overlord_host"} {
			if _, ok := a[k]; !ok {
				t.Errorf("%s is gone: %s", k, b)
			}
		}
		if _, ok := a["local_name"]; ok {
			t.Errorf("local_name is there though empty: %s", b)
		}
		if s := fmt.Sprint(a["subnets"]); s != "[192.168.77.0/24]" {
			t.Errorf("subnets = %s", s)
		}
		if at, err := time.Parse(time.RFC3339, fmt.Sprint(a["cert_not_after"])); err != nil || at.Unix() != g.cert.NotAfter().Unix() {
			t.Errorf("cert_not_after = %v, want %s", a["cert_not_after"], g.cert.NotAfter())
		}
		return a
	}
	a := status("192.168.77.5")
	if a["addr_changed_from"] != nil || a["addr_changed_at"] != nil {
		t.Errorf("an address change before there was one: %v", a)
	}
	g.setAddrs("192.168.77.6", "127.0.0.1", "::1")
	if _, err := g.cert.Ensure(*g.addrs.Load(), time.Now()); err != nil { // the running core may have done it already
		t.Fatal(err)
	}
	a = status("192.168.77.6")
	from, at := g.cert.LastChange()
	got, err := time.Parse(time.RFC3339, fmt.Sprint(a["addr_changed_at"]))
	if from != "192.168.77.5" || a["addr_changed_from"] != from || err != nil || got.Unix() != at.Unix() {
		t.Errorf("address change = %v at %v, want %s at %s", a["addr_changed_from"], a["addr_changed_at"], from, at)
	}
}

func TestCaFilesArePublicHaveNoKeyAndNeedHttps(t *testing.T) {
	g := newOwnerRig(t)
	ca, err := g.cert.CertFile()
	if err != nil {
		t.Fatal(err)
	}
	resp, crt := g.ask(t, "GET", ownerBase+"/ca.crt", "")
	block, rest := pem.Decode([]byte(crt))
	if resp.StatusCode != 200 || crt != string(ca) || block == nil || block.Type != "CERTIFICATE" || len(rest) != 0 ||
		strings.Contains(crt, "PRIVATE KEY") {
		t.Errorf("GET /ca.crt = %d %q, want the authority's certificate alone", resp.StatusCode, crt)
	}
	if d, ct := resp.Header.Get("Content-Disposition"), resp.Header.Get("Content-Type"); d != `attachment; filename="kheira-certificate.crt"` ||
		ct != "application/x-x509-ca-cert" {
		t.Errorf("headers of /ca.crt = %q %q", d, ct)
	}
	b := g.want(t, 200, "", "GET", ownerBase+"/ca.json", "")
	var got map[string]string
	s256, s1 := g.cert.AuthorityFingerprints()
	want := map[string]string{"name": "Kheira (ngom-pc)", "sha1": s1, "sha256": s256}
	if err := json.Unmarshal([]byte(b), &got); err != nil || !maps.Equal(got, want) {
		t.Errorf("GET /ca.json = %s, want %v", b, want)
	}
	cl := &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, g.at(PortFrontDoor))
		}}}
	for _, p := range []string{"/ca.crt", "/ca.json"} {
		for accept, code := range map[string]int{"*/*": http.StatusBadRequest, pageHdr: http.StatusPermanentRedirect} {
			req, _ := http.NewRequest("GET", "http://ngom-pc:4443"+p, nil)
			req.Header.Set("Accept", accept)
			resp, err := cl.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			raw, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			loc := resp.Header.Get("Location")
			if resp.StatusCode != code || code != 400 && loc != ownerBase+p || strings.Contains(string(raw), "CERTIFICATE") ||
				strings.Contains(string(raw), "sha256") {
				t.Errorf("plain http %s (%s) = %d %q %s, want %d", p, accept, resp.StatusCode, loc, raw, code)
			}
		}
	}
}
