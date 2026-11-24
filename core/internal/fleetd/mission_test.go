package fleetd

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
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

// spec 009 O9e: /mission/ is routed on the front door and does not shadow /canvas/ or /v1/realm; unconfigured it refuses.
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

// T114 (spec 009 design decision 7, scenario 8): /mission/ and /mission/api/* go to overlord aux like /canvas/,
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
