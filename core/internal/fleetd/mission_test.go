package fleetd

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/tailnet"
)

const missionTestPort = "4444" // the canvas rig holds :4443 with /canvas/ only; this serves the whole front door

// missionDo sends one request over FakeNet to the overlord's full front door, never following redirects.
func missionDo(t *testing.T, g *canvasRig, from *tailnet.FakeNode, method, path string, body any, hdr http.Header) (*http.Response, string) {
	t.Helper()
	addr, _ := g.ov.Self().Addr()
	hp := net.JoinHostPort(addr.String(), missionTestPort)
	cl := &http.Client{Timeout: 5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{DisableKeepAlives: true,
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return from.Dial(ctx, "tcp", hp) }}}
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, "http://"+hp+path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range hdr {
		req.Header[k] = v
	}
	resp, err := cl.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, string(b)
}

// /mission/ is routed on the front door and does not shadow /canvas/ or /v1/realm; unconfigured it refuses.
func TestFrontDoorMissionPrefix(t *testing.T) {
	rt := &Runtime{}
	fd := rt.frontDoor()
	for _, p := range []string{"/mission/", "/mission/api/missions", "/canvas/"} {
		w := httptest.NewRecorder()
		fd.ServeHTTP(w, httptest.NewRequest("GET", p, nil))
		if w.Code != http.StatusForbidden {
			t.Errorf("GET %s = %d, want 403 (not configured)", p, w.Code)
		}
	}
	canvases.Delete(rt)
}

// /mission/ and /mission/api/* go to overlord aux like /canvas/,
// owner-only, with the core's Trellis-Login; GET / sends the owner to /mission/.
func TestMissionOwnerOnlyProxyAndHomeRedirect(t *testing.T) {
	g := newCanvasRig(t)
	ln, err := g.ov.Listen("tcp", ":"+missionTestPort)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: g.rt.frontDoor()}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close(); canvases.Delete(g.rt) })
	for _, from := range []*tailnet.FakeNode{g.tagged, g.other} {
		for _, p := range []string{"/mission/", "/mission/api/missions", "/"} {
			if resp, _ := missionDo(t, g, from, "GET", p, nil, nil); resp.StatusCode != http.StatusForbidden {
				t.Fatalf("%s GET %s: status %d, want 403", from.Self().Host, p, resp.StatusCode)
			}
		}
	}
	forged := http.Header{"Trellis-Login": {"mallory@example.com"}}
	for _, c := range []struct{ method, path string }{{"GET", "/mission/"}, {"GET", "/mission/api/missions"},
		{"POST", "/mission/api/missions/m-1/messages"}} {
		var body any
		if c.method == "POST" {
			body = map[string]string{"text": "hi"}
		}
		resp, b := missionDo(t, g, g.owner, c.method, c.path, body, forged)
		if resp.StatusCode != 200 || b != "aux:"+c.path {
			t.Fatalf("%s %s: %d %q", c.method, c.path, resp.StatusCode, b)
		}
		if got := <-g.auxLogins; got != "cheng@example.com" {
			t.Fatalf("aux saw Trellis-Login %q, want only the core's", got)
		}
	}
	resp, _ := missionDo(t, g, g.owner, "GET", "/", nil, nil)
	if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "/mission/" {
		t.Fatalf("GET / = %d Location %q, want 302 /mission/", resp.StatusCode, resp.Header.Get("Location"))
	}
}

func TestMissionBrowserExtensionOriginAndProxy(t *testing.T) {
	g := newCanvasRig(t)
	type capturedReq struct {
		path, login, fwdHost, fwdProto, protoHdr string
	}
	seen := make(chan capturedReq, 8)
	dir, err := os.MkdirTemp("", "mext")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	sock := filepath.Join(dir, "aux.sock")
	aln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	auxSrv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		seen <- capturedReq{
			path:     q.URL.Path,
			login:    q.Header.Get(HeaderLogin),
			fwdHost:  q.Header.Get("X-Forwarded-Host"),
			fwdProto: q.Header.Get("X-Forwarded-Proto"),
			protoHdr: q.Header.Get("Sec-WebSocket-Protocol"),
		}
		if strings.EqualFold(q.Header.Get("Upgrade"), "websocket") {
			hj, ok := w.(http.Hijacker)
			if !ok {
				http.Error(w, "no hijack", http.StatusInternalServerError)
				return
			}
			conn, rw, err := hj.Hijack()
			if err != nil {
				return
			}
			defer conn.Close()
			_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: " + q.Header.Get("Sec-WebSocket-Protocol") + "\r\n\r\n")
			_ = rw.Flush()
			buf := make([]byte, 64)
			n, err := rw.Read(buf)
			if err != nil {
				return
			}
			_, _ = rw.WriteString("echo:" + string(buf[:n]))
			_ = rw.Flush()
			return
		}
		_, _ = io.WriteString(w, "aux:"+q.URL.Path)
	})}
	go func() { _ = auxSrv.Serve(aln) }()
	t.Cleanup(func() { _ = auxSrv.Close() })

	g.rt.SetCanvas(Canvas{OwnerLogin: "cheng@example.com", AuxSocket: sock, Live: g.lv, Approvals: g.ap})
	ln, err := g.ov.Listen("tcp", ":"+missionTestPort)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: g.rt.frontDoor()}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close(); canvases.Delete(g.rt) })

	extOrigin := "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
	extHdr := http.Header{
		"Origin":           {extOrigin},
		"Sec-Fetch-Site":   {"cross-site"},
		"X-Forwarded-Host": {"evil.example.com"},
	}

	// Owner POST /mission/api/browser/pair succeeds and forwards real host/proto.
	resp, body := missionDo(t, g, g.owner, "POST", "/mission/api/browser/pair", map[string]string{"code": "123"}, extHdr)
	if resp.StatusCode != http.StatusOK || body != "aux:/mission/api/browser/pair" {
		t.Fatalf("owner POST pair = %d %q, want 200 aux:/mission/api/browser/pair", resp.StatusCode, body)
	}
	addr, _ := g.ov.Self().Addr()
	wantHost := net.JoinHostPort(addr.String(), missionTestPort)
	got := <-seen
	if got.login != "cheng@example.com" || got.fwdHost != wantHost || got.fwdProto != "http" {
		t.Fatalf("upstream saw %+v, want login cheng@example.com fwdHost %q fwdProto http", got, wantHost)
	}

	// Non-owner and tagged device with chrome-extension origin still 403.
	for _, from := range []*tailnet.FakeNode{g.other, g.tagged} {
		if resp, _ := missionDo(t, g, from, "POST", "/mission/api/browser/pair", map[string]string{"code": "123"}, extHdr); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("%s POST pair = %d, want 403", from.Self().Host, resp.StatusCode)
		}
	}

	// Same chrome-extension origin on /mission/api/other or /mission/api/assistant still 403s for the owner.
	for _, p := range []string{"/mission/api/other", "/mission/api/assistant"} {
		if resp, _ := missionDo(t, g, g.owner, "POST", p, map[string]string{"x": "1"}, extHdr); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("owner POST %s with ext origin = %d, want 403", p, resp.StatusCode)
		}
	}

	// Owner GET+POST /mission/api/assist and /mission/api/assist/approval succeed with chrome-extension origin.
	for _, tc := range []struct {
		method, reqPath, wantBody string
		body                      any
	}{
		{"GET", "/mission/api/assist?screen=browser", "aux:/mission/api/assist", nil},
		{"POST", "/mission/api/assist", "aux:/mission/api/assist", map[string]string{"screen": "browser", "text": "hi"}},
		{"POST", "/mission/api/assist/approval", "aux:/mission/api/assist/approval", map[string]string{"request_id": "r1", "decision": "approve"}},
	} {
		resp, body := missionDo(t, g, g.owner, tc.method, tc.reqPath, tc.body, extHdr)
		if resp.StatusCode != http.StatusOK || body != tc.wantBody {
			t.Fatalf("owner %s %s = %d %q, want 200 %q", tc.method, tc.reqPath, resp.StatusCode, body, tc.wantBody)
		}
		<-seen
	}

	// Non-owner and tagged device with chrome-extension origin still 403 on /mission/api/assist*.
	for _, from := range []*tailnet.FakeNode{g.other, g.tagged} {
		if resp, _ := missionDo(t, g, from, "GET", "/mission/api/assist?screen=browser", nil, extHdr); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("%s GET /mission/api/assist = %d, want 403", from.Self().Host, resp.StatusCode)
		}
		if resp, _ := missionDo(t, g, from, "POST", "/mission/api/assist", map[string]string{"text": "hi"}, extHdr); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("%s POST /mission/api/assist = %d, want 403", from.Self().Host, resp.StatusCode)
		}
		if resp, _ := missionDo(t, g, from, "POST", "/mission/api/assist/approval", map[string]string{"request_id": "r1", "decision": "approve"}, extHdr); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("%s POST /mission/api/assist/approval = %d, want 403", from.Self().Host, resp.StatusCode)
		}
	}

	// Non-extension cross-site origin on /mission/api/browser/pair and /mission/api/assist still 403s.
	evilHdr := http.Header{"Origin": {"https://evil.example.com"}, "Sec-Fetch-Site": {"cross-site"}}
	for _, p := range []string{"/mission/api/browser/pair", "/mission/api/assist"} {
		if resp, _ := missionDo(t, g, g.owner, "POST", p, map[string]string{"code": "123"}, evilHdr); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("owner POST %s with https origin = %d, want 403", p, resp.StatusCode)
		}
	}

	// WebSocket upgrade on /mission/api/browser/session is proxied to the aux socket.
	conn, err := g.owner.Dial(t.Context(), "tcp", wantHost)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	rawReq := "GET /mission/api/browser/session HTTP/1.1\r\n" +
		"Host: " + wantHost + "\r\n" +
		"Origin: " + extOrigin + "\r\n" +
		"Sec-Fetch-Site: cross-site\r\n" +
		"Connection: Upgrade\r\n" +
		"Upgrade: websocket\r\n" +
		"Sec-WebSocket-Version: 13\r\n" +
		"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
		"Sec-WebSocket-Protocol: trellis-ext.secret-token\r\n\r\n"
	if _, err := io.WriteString(conn, rawReq); err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(conn)
	wsResp, err := http.ReadResponse(br, &http.Request{Method: "GET"})
	if err != nil {
		t.Fatal(err)
	}
	if wsResp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("WS upgrade status = %d, want 101", wsResp.StatusCode)
	}
	wsGot := <-seen
	if wsGot.path != "/mission/api/browser/session" || wsGot.login != "cheng@example.com" ||
		wsGot.fwdHost != wantHost || wsGot.fwdProto != "http" || wsGot.protoHdr != "trellis-ext.secret-token" {
		t.Fatalf("WS upstream saw %+v", wsGot)
	}
	if _, err := io.WriteString(conn, "ping"); err != nil {
		t.Fatal(err)
	}
	echo := make([]byte, len("echo:ping"))
	if _, err := io.ReadFull(br, echo); err != nil {
		t.Fatal(err)
	}
	if string(echo) != "echo:ping" {
		t.Fatalf("WS tunnel got %q, want %q", echo, "echo:ping")
	}
}

// A Tailscale group has none of the routes and open files of a local group (owner_local.go).
func TestTailscaleGroupHasNoLocalSignIn(t *testing.T) {
	g := newCanvasRig(t)
	ln, err := g.ov.Listen("tcp", ":"+missionTestPort)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: g.rt.frontDoor()}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close(); canvases.Delete(g.rt) })
	if resp, _ := missionDo(t, g, g.owner, "POST", "/ops/owner/signout", map[string]string{}, nil); resp.StatusCode != http.StatusNotFound {
		t.Errorf("signout = %d, want 404", resp.StatusCode)
	}
	if resp, b := missionDo(t, g, g.owner, "POST", "/mission/api/browser/ticket", map[string]string{}, nil); resp.StatusCode != 200 || b != "aux:/mission/api/browser/ticket" {
		t.Errorf("ticket = %d %s, want the agent side's answer", resp.StatusCode, b)
	}
	page := http.Header{"Accept": {"text/html"}}
	if resp, _ := missionDo(t, g, g.other, "GET", "/mission/static/signin.html", nil, page); resp.StatusCode != http.StatusForbidden {
		t.Errorf("a guest gets the sign-in page: %d, want 403", resp.StatusCode)
	}
}
