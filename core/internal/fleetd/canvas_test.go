package fleetd

import (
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
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/live"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
)

var _ LoginWhoIs = (*tailnet.TSNetNode)(nil)

// loginNode adds the tailnet login (UserProfile.LoginName in tsnet) to a FakeNode's WhoIs, keyed by host.
type loginNode struct {
	*tailnet.FakeNode
	logins map[string]string
}

func (n loginNode) WhoIsLogin(ctx context.Context, addr string) (tailnet.Peer, string, error) {
	p, err := n.WhoIs(ctx, addr)
	return p, n.logins[p.Host], err
}

type fakeLive struct {
	mu      sync.Mutex
	reqs    []map[string]any
	timeout time.Duration
	reply   []byte
	replies map[string][]byte // per node, when set
	err     error
	pubs    []live.Header
	bodies  []map[string]any
}

func (f *fakeLive) Request(_ context.Context, node, kind string, body []byte, to time.Duration) (live.Message, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var m map[string]any
	_ = json.Unmarshal(body, &m)
	m["_node"], m["_kind"] = node, kind
	f.reqs, f.timeout = append(f.reqs, m), to
	if f.err != nil {
		return live.Message{}, f.err
	}
	if r, ok := f.replies[node]; ok {
		return live.Message{Body: r}, nil
	}
	return live.Message{Body: f.reply}, nil
}

func (f *fakeLive) Publish(_ context.Context, _ string, h live.Header, body []byte) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var m map[string]any
	_ = json.Unmarshal(body, &m)
	f.pubs, f.bodies = append(f.pubs, h), append(f.bodies, m)
	return false, nil
}

type fakeApprovals struct {
	op               broker.Op
	approver, id     string
	approve, decided bool
	missing          bool // Show answers E_NOT_FOUND: the request lives on another node
}

func (f *fakeApprovals) Show(_ context.Context, id string) (broker.View, error) {
	if f.missing {
		return broker.View{}, errs.New(errs.E_NOT_FOUND, "broker: no request "+id)
	}
	return broker.View{Request: broker.Request{ID: id, Op: f.op}}, nil
}

func (f *fakeApprovals) Decide(_ context.Context, approver, id string, approve bool, _ string) (broker.Ticket, error) {
	f.approver, f.id, f.approve, f.decided = approver, id, approve, true
	return broker.Ticket{RequestID: id, State: "approved", Op: f.op}, nil
}

type canvasRig struct {
	ov, owner, tagged, other *tailnet.FakeNode
	rt                       *Runtime
	lv                       *fakeLive
	ap                       *fakeApprovals
	auxLogins                chan string
}

func newCanvasRig(t *testing.T) *canvasRig {
	t.Helper()
	fn := tailnet.NewFakeNet()
	g := &canvasRig{
		ov:     fn.AddNode(tailnet.Peer{Host: "trellis-ov", Tags: []string{"tag:trellis-overlord"}, Online: true}),
		owner:  fn.AddNode(tailnet.Peer{Host: "laptop", Online: true}),
		tagged: fn.AddNode(tailnet.Peer{Host: "trellis-mi", Tags: []string{"tag:trellis-minion"}, Online: true}),
		other:  fn.AddNode(tailnet.Peer{Host: "guest", Online: true}),
		lv:     &fakeLive{}, ap: &fakeApprovals{op: broker.OpAppAct}, auxLogins: make(chan string, 8),
	}
	// overlord aux canvas server on a real unix socket: echoes the login header, streams /stream in chunks.
	dir, err := os.MkdirTemp("", "cv") // short: sun_path is 108 bytes and TMPDIR may be long
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	sock := filepath.Join(dir, "canvas.sock")
	if len(sock) > 100 {
		t.Skipf("TMPDIR too long for an AF_UNIX socket path: %s", sock)
	}
	aln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	auxSrv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		g.auxLogins <- strings.Join(q.Header.Values("Trellis-Login"), ",")
		if strings.HasSuffix(q.URL.Path, "/stream") {
			_, _ = w.Write([]byte("frame-1"))
			w.(http.Flusher).Flush()
			<-release // the first chunk must reach the client while the stream is still open
			return
		}
		_, _ = io.WriteString(w, "aux:"+q.URL.Path)
	})}
	go func() { _ = auxSrv.Serve(aln) }()
	t.Cleanup(func() { _ = auxSrv.Close() })

	g.rt = &Runtime{node: loginNode{g.ov, map[string]string{"laptop": "cheng@example.com", "trellis-mi": "cheng@example.com",
		"guest": "guest@example.com"}}}
	g.rt.SetCanvas(Canvas{OwnerLogin: "cheng@example.com", AuxSocket: sock, Live: g.lv, Approvals: g.ap})
	mux := http.NewServeMux()
	g.rt.canvasRoutes(mux)
	ln, err := g.ov.Listen("tcp", ":"+PortFrontDoor)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: mux}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })
	return g
}

func (g *canvasRig) do(t *testing.T, from *tailnet.FakeNode, method, path string, body any, hdr http.Header) (*http.Response, []byte) {
	t.Helper()
	addr, _ := g.ov.Self().Addr()
	hp := net.JoinHostPort(addr.String(), PortFrontDoor)
	cl := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{DisableKeepAlives: true,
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
	if h := hdr.Get("Host"); h != "" {
		req.Host = h
	}
	resp, err := cl.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if strings.HasSuffix(path, "/stream") {
		return resp, nil
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, b
}

func TestCanvasOwnerOnlyAndProxyStripsForgedLogin(t *testing.T) {
	g := newCanvasRig(t)
	for _, from := range []*tailnet.FakeNode{g.tagged, g.other} {
		if resp, _ := g.do(t, from, "GET", "/canvas/", nil, nil); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("%s: status %d, want 403", from.Self().Host, resp.StatusCode)
		}
		if resp, _ := g.do(t, from, "POST", "/canvas/approvals/r1", map[string]string{"decision": "approve"}, nil); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("%s: approvals status %d, want 403", from.Self().Host, resp.StatusCode)
		}
	}
	if got := g.rt.CanvasCounters()["denied"]; got != 4 {
		t.Fatalf("denied = %d, want 4", got)
	}
	if g.ap.decided {
		t.Fatal("a refused device reached the approvals path")
	}
	forged := http.Header{"Trellis-Login": {"mallory@example.com"}, "trellis-login": {"x"}}
	resp, b := g.do(t, g.owner, "GET", "/canvas/api/panes", nil, forged)
	if resp.StatusCode != 200 || string(b) != "aux:/canvas/api/panes" {
		t.Fatalf("proxy: %d %q", resp.StatusCode, b)
	}
	if got := <-g.auxLogins; got != "cheng@example.com" {
		t.Fatalf("aux saw Trellis-Login %q, want only the core's", got)
	}
	resp, _ = g.do(t, g.owner, "GET", "/canvas/m-1/p-1/stream", nil, forged)
	defer resp.Body.Close()
	<-g.auxLogins
	chunk := make(chan string, 1)
	go func() { buf := make([]byte, 64); n, _ := resp.Body.Read(buf); chunk <- string(buf[:n]) }()
	select {
	case c := <-chunk:
		if c != "frame-1" {
			t.Fatalf("stream chunk %q", c)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("stream buffered: first chunk not delivered while open")
	}
}

func TestCanvasLeaseTimeoutChangesNothingAndInputNeedsLease(t *testing.T) {
	g := newCanvasRig(t)
	g.lv.err = errs.New(errs.E_TIMEOUT, "live: request timed out")
	resp, b := g.do(t, g.owner, "POST", "/canvas/m-1/p-1/lease", map[string]string{"op": "take_over"}, nil)
	if resp.StatusCode != http.StatusGatewayTimeout || !strings.Contains(string(b), "not taken") {
		t.Fatalf("timeout: %d %s", resp.StatusCode, b)
	}
	if g.lv.timeout != 5*time.Second || g.lv.reqs[0]["_kind"] != "live.lease" || g.lv.reqs[0]["login"] != "cheng@example.com" ||
		g.lv.reqs[0]["op"] != "take_over" || g.lv.reqs[0]["pane_id"] != "p-1" || g.lv.reqs[0]["_node"] != "m-1" {
		t.Fatalf("lease request %v timeout %v", g.lv.reqs[0], g.lv.timeout)
	}
	batch := map[string]any{"sent_at": time.Now().UTC().Format(time.RFC3339Nano), "login": "mallory", "seq": 99,
		"events": []map[string]any{{"type": "down", "x": 1, "y": 2, "button": "left", "clicks": 1, "mods": 0}}}
	if resp, _ := g.do(t, g.owner, "POST", "/canvas/m-1/p-1/input?lease_id=L1", batch, nil); resp.StatusCode != http.StatusConflict {
		t.Fatalf("input without lease: %d", resp.StatusCode)
	}
	if len(g.lv.pubs) != 0 || g.rt.CanvasCounters()["input_refused"] != 1 {
		t.Fatalf("refused input published %d, counters %v", len(g.lv.pubs), g.rt.CanvasCounters())
	}

	g.lv.err = nil
	g.lv.reply = []byte(`{"ok":true,"state":"human","holder":"human:cheng@example.com","lease_id":"L2","since":"t","event_id":"e"}`)
	resp, b = g.do(t, g.owner, "POST", "/canvas/m-1/p-1/lease", map[string]string{"op": "take_over"}, nil)
	if resp.StatusCode != 200 || !strings.Contains(string(b), `"lease_id":"L2"`) {
		t.Fatalf("lease: %d %s", resp.StatusCode, b)
	}
	if resp, _ := g.do(t, g.owner, "POST", "/canvas/m-1/p-1/input?lease_id=L1", batch, nil); resp.StatusCode != http.StatusConflict {
		t.Fatalf("stale lease id: %d", resp.StatusCode)
	}
	for i := 0; i < 2; i++ {
		if resp, b := g.do(t, g.owner, "POST", "/canvas/m-1/p-1/input?lease_id=L2", batch, nil); resp.StatusCode != 200 {
			t.Fatalf("input: %d %s", resp.StatusCode, b)
		}
	}
	h, in := g.lv.pubs[0], g.lv.bodies[0]
	if h.Kind != "live.input" || h.PaneID != "p-1" || in["login"] != "cheng@example.com" || in["lease_id"] != "L2" ||
		in["pane_id"] != "p-1" || len(in["events"].([]any)) != 1 {
		t.Fatalf("published %+v %v", h, in)
	}
	if s0, s1 := in["seq"].(float64), g.lv.bodies[1]["seq"].(float64); s0 == 99 || s1 <= s0 {
		t.Fatalf("seq %v then %v", s0, s1)
	}
	// hand back carries the cached lease id and clears the cache.
	g.lv.reply = []byte(`{"ok":true,"state":"agent","holder":"agent","lease_id":"L3"}`)
	g.do(t, g.owner, "POST", "/canvas/m-1/p-1/lease", map[string]string{"op": "hand_back", "note": "done"}, nil)
	if r := g.lv.reqs[len(g.lv.reqs)-1]; r["lease_id"] != "L2" || r["note"] != "done" {
		t.Fatalf("hand_back request %v", r)
	}
	if resp, _ := g.do(t, g.owner, "POST", "/canvas/m-1/p-1/input?lease_id=L2", batch, nil); resp.StatusCode != http.StatusConflict {
		t.Fatalf("input after hand back: %d", resp.StatusCode)
	}
	if resp, _ := g.do(t, g.owner, "POST", "/canvas/m-1/p-1/lease", map[string]string{"op": "steal"}, nil); resp.StatusCode != 400 {
		t.Fatalf("bad op: %d", resp.StatusCode)
	}
}

func TestCanvasApprovalDecidesAsHumanAppActOnly(t *testing.T) {
	g := newCanvasRig(t)
	resp, b := g.do(t, g.owner, "POST", "/canvas/approvals/r-7", map[string]string{"decision": "approve"}, nil)
	if resp.StatusCode != 200 || !g.ap.decided || g.ap.approver != "human:cheng@example.com" || g.ap.id != "r-7" || !g.ap.approve {
		t.Fatalf("decide: %d %s %+v", resp.StatusCode, b, g.ap)
	}
	g.ap.decided, g.ap.op = false, broker.Op("fs.write")
	if resp, _ := g.do(t, g.owner, "POST", "/canvas/approvals/r-8", map[string]string{"decision": "approve"}, nil); resp.StatusCode != 403 || g.ap.decided {
		t.Fatalf("non app.act: %d decided %v", resp.StatusCode, g.ap.decided)
	}
	g.ap.op = broker.OpAppAct
	if resp, _ := g.do(t, g.owner, "POST", "/canvas/approvals/r-9", map[string]string{"decision": "maybe"}, nil); resp.StatusCode != 400 || g.ap.decided {
		t.Fatalf("bad decision: %d", resp.StatusCode)
	}
}

func TestCanvasRefusesCrossOriginStateChanges(t *testing.T) {
	g := newCanvasRig(t)
	addr, _ := g.ov.Self().Addr()
	own := "http://" + net.JoinHostPort(addr.String(), PortFrontDoor)
	dec := map[string]string{"decision": "approve"}
	for name, h := range map[string]http.Header{
		"text/plain":       {"Content-Type": {"text/plain"}},
		"no content type":  {"Content-Type": {""}},
		"foreign origin":   {"Origin": {"https://evil.example"}},
		"null origin":      {"Origin": {"null"}},
		"cross-site fetch": {"Sec-Fetch-Site": {"cross-site"}},
		"same-site fetch":  {"Sec-Fetch-Site": {"same-site"}},
		"rebound host":     {"Host": {"evil.example:4443"}, "Origin": {"http://evil.example:4443"}},
	} {
		if resp, _ := g.do(t, g.owner, "POST", "/canvas/approvals/r1", dec, h); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("%s: status %d, want 403", name, resp.StatusCode)
		}
	}
	if resp, _ := g.do(t, g.owner, "POST", "/canvas/m-1/p-1/lease", map[string]string{"op": "take_over"},
		http.Header{"Origin": {"https://evil.example"}}); resp.StatusCode != http.StatusForbidden || len(g.lv.reqs) != 0 {
		t.Fatalf("cross-origin lease: %d, %d requests", resp.StatusCode, len(g.lv.reqs))
	}
	if resp, _ := g.do(t, g.owner, "GET", "/canvas/", nil, http.Header{"Host": {"evil.example"}}); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("rebound GET: %d", resp.StatusCode)
	}
	if g.ap.decided || g.rt.CanvasCounters()["denied"] != 9 {
		t.Fatalf("decided %v, counters %v", g.ap.decided, g.rt.CanvasCounters())
	}
	h := http.Header{"Origin": {own}, "Sec-Fetch-Site": {"same-origin"}, "Content-Type": {"application/json; charset=utf-8"}}
	if resp, b := g.do(t, g.owner, "POST", "/canvas/approvals/r1", dec, h); resp.StatusCode != 200 || !g.ap.decided {
		t.Fatalf("same-origin decide: %d %s", resp.StatusCode, b)
	}
	for host, want := range map[string]bool{"trellis-ov": true, "TRELLIS-OV.tail1.ts.net.:4443": true,
		"trellis-ov.evil.example": false, "trellis-ovx.tail1.ts.net": false, "[::1]:4443": false} {
		if got := g.rt.canvasOwnHost(host); got != want {
			t.Fatalf("canvasOwnHost(%q) = %v", host, got)
		}
	}
}

func TestCanvasUnconfiguredRefusalsAreCounted(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov := fn.AddNode(tailnet.Peer{Host: "trellis-ov", Online: true})
	for _, rt := range []*Runtime{{node: loginNode{ov, nil}}, {node: ov}} {
		mux := http.NewServeMux()
		rt.canvasRoutes(mux)
		if rt.node == tailnet.Node(ov) {
			rt.SetCanvas(Canvas{OwnerLogin: "cheng@example.com"}) // configured, but the node names no login
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", "/canvas/", nil))
		if w.Code != http.StatusForbidden || rt.CanvasCounters()["denied"] != 1 {
			t.Fatalf("status %d, counters %v", w.Code, rt.CanvasCounters())
		}
		canvases.Delete(rt)
	}
}

func TestCanvasRuntimeNodeExposesLoginWhoIs(t *testing.T) {
	fn := tailnet.NewFakeNet()
	owner := fn.AddNode(tailnet.Peer{Host: "laptop", Online: true})
	s := newSide(t, fn, "trellis-ov", tailnet.TagOverlord)
	if err := s.start(t, realm.RoleOverlord, func(cfg *Config) {
		cfg.NewNode = func(tailnet.Config) (tailnet.Node, error) {
			return loginNode{s.node, map[string]string{"laptop": "cheng@example.com"}}, nil
		}
	}); err != nil {
		t.Fatalf("start overlord: %v", err)
	}
	ln, ok := s.rt.Node().(LoginWhoIs)
	if !ok {
		t.Fatalf("rt.Node() (%T) does not implement LoginWhoIs", s.rt.Node())
	}
	p, login, err := ln.WhoIsLogin(context.Background(), owner.Self().Addrs[0].String())
	if err != nil || p.Host != "laptop" || login != "cheng@example.com" {
		t.Fatalf("WhoIsLogin = (%+v, %q, %v)", p, login, err)
	}
}

func TestCanvasApprovalForwardsToOwningNode(t *testing.T) {
	g := newCanvasRig(t)
	g.ap.missing = true
	g.lv.replies = map[string][]byte{
		"m-1": []byte(`{"ok":false,"error":"E_NOT_FOUND","message":"broker: no request r-5"}`),
		"m-2": []byte(`{"request_id":"r-5","state":"approved","op":"app.act"}`),
	}
	g.rt.SetCanvas(Canvas{OwnerLogin: "cheng@example.com", AuxSocket: g.rt.canvas().AuxSocket, Live: g.lv, Approvals: g.ap,
		Nodes: func(context.Context) []string { return []string{"m-1", "m-2"} }})
	resp, b := g.do(t, g.owner, "POST", "/canvas/approvals/r-5", map[string]string{"decision": "approve", "reason": "ok"}, nil)
	if resp.StatusCode != 200 || !strings.Contains(string(b), `"state":"approved"`) || g.ap.decided {
		t.Fatalf("forward: %d %s decided %v", resp.StatusCode, b, g.ap.decided)
	}
	last := g.lv.reqs[len(g.lv.reqs)-1]
	if len(g.lv.reqs) != 2 || last["_node"] != "m-2" || last["_kind"] != "live.lease" || last["op"] != "decide_approval" ||
		last["approval_id"] != "r-5" || last["decision"] != "approve" || last["login"] != "cheng@example.com" {
		t.Fatalf("requests %v", g.lv.reqs)
	}
	// the named node is the only one asked, and its refusal keeps the canvas status.
	g.lv.reqs = nil
	g.lv.replies["m-2"] = []byte(`{"ok":false,"error":"E_FORBIDDEN","message":"canvas: only app.act approvals"}`)
	resp, _ = g.do(t, g.owner, "POST", "/canvas/approvals/r-6", map[string]string{"decision": "deny", "node": "m-2"}, nil)
	if resp.StatusCode != 403 || len(g.lv.reqs) != 1 {
		t.Fatalf("named node: %d reqs %d", resp.StatusCode, len(g.lv.reqs))
	}
	// no node knows the id: the overlord's own 404.
	g.lv.replies["m-2"] = g.lv.replies["m-1"]
	if resp, _ = g.do(t, g.owner, "POST", "/canvas/approvals/r-9", map[string]string{"decision": "approve"}, nil); resp.StatusCode != 404 {
		t.Fatalf("unknown id: %d, want 404", resp.StatusCode)
	}
}
