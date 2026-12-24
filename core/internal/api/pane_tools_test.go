package api

import (
	"bufio"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"trellis.dev/core/internal/errs"
)

// fakePaneAux is an in-process aux pane socket: it records each request and answers with reply(method, params).
type fakePaneAux struct {
	path string
	mu   sync.Mutex
	reqs []map[string]any
}

func startFakePaneAux(t *testing.T, reply func(method string, params map[string]any) string) *fakePaneAux {
	t.Helper()
	dir, err := os.MkdirTemp("", "pt")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	f := &fakePaneAux{path: filepath.Join(dir, "pane.sock")}
	ln, err := net.Listen("unix", f.path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				line, err := bufio.NewReader(c).ReadBytes('\n')
				if err != nil {
					return
				}
				var req struct {
					ID     any            `json:"id"`
					Method string         `json:"method"`
					Params map[string]any `json:"params"`
				}
				if json.Unmarshal(line, &req) != nil {
					return
				}
				f.mu.Lock()
				f.reqs = append(f.reqs, map[string]any{"method": req.Method, "params": req.Params})
				f.mu.Unlock()
				_, _ = c.Write([]byte(`{"jsonrpc":"2.0","id":1,` + reply(req.Method, req.Params) + "}\n"))
			}(c)
		}
	}()
	return f
}

func (f *fakePaneAux) requests() []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]map[string]any(nil), f.reqs...)
}

func paneRPC(t *testing.T, s *Server, req string) map[string]any {
	t.Helper()
	c, done := serveOne(t, s)
	defer func() { _ = c.Close(); <-done }()
	go func() { _, _ = c.Write([]byte(req + "\n")) }()
	line, err := bufio.NewReader(c).ReadString('\n')
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(line), &out); err != nil {
		t.Fatalf("bad response %q: %v", line, err)
	}
	return out
}

func rpcErrCode(resp map[string]any) string {
	e, _ := resp["error"].(map[string]any)
	if e == nil {
		return ""
	}
	if d, _ := e["data"].(map[string]any); d != nil {
		if c, _ := d["code"].(string); c != "" {
			return c
		}
	}
	return ""
}

func newPaneProxyServer(principal, sock string) *Server {
	s := &Server{Principal: func(Peer) (string, error) { return principal, nil }, PaneSocket: sock}
	return s
}

func TestPaneProxyAgentStampsCallerAndReturnsResultUnchanged(t *testing.T) {
	aux := startFakePaneAux(t, func(method string, params map[string]any) string {
		switch method {
		case "pane.open":
			return `"result":{"pane":{"pane_id":"p1","agent_id":"coder","app":"https://app.test","url":"https://app.test/","lease":{"state":"agent","holder":"coder"}},"snapshot":"[e1] button Go","extra":"kept"}`
		case "pane.act":
			if req, _ := params["request"].(map[string]any); req != nil && req["kind"] == "screenshot" {
				return `"result":{"ok":true,"step":1,"kind":"screenshot","summary":"Captured screenshot","screenshot":{"media_type":"image/jpeg","base64":"ZmFrZS1qcGVn"}}`
			}
			return `"result":{"ok":true,"step":1,"kind":"click","summary":"clicked e1","steps":[{"ok":true}]}`
		case "pane.list":
			return `"result":{"panes":[{"pane_id":"p1","agent_id":"coder","app":"https://app.test","url":"https://app.test/x","title":"App X","source":"owner_open_app","opened_by":"human:ana","opened_at":"2026-11-27T01:00:00Z","in_canvas":"main","lease":{"state":"agent","holder":"coder"}}]}`
		}
		return `"error":{"code":-32601,"message":"nope"}`
	})
	s := newPaneProxyServer("agent:coder", aux.path)

	resp := paneRPC(t, s, `{"jsonrpc":"2.0","id":1,"method":"pane.open","params":{"url":"https://app.test/","session_id":"s1"}}`)
	res, _ := resp["result"].(map[string]any)
	if res == nil || res["extra"] != "kept" || res["snapshot"] != "[e1] button Go" {
		t.Fatalf("pane.open result not passed through: %v", resp)
	}
	if pane, _ := res["pane"].(map[string]any); pane["pane_id"] != "p1" {
		t.Fatalf("pane id = %v", res["pane"])
	}
	resp = paneRPC(t, s, `{"jsonrpc":"2.0","id":2,"method":"pane.act","params":{"pane_id":"p1","request":{"kind":"click","ref":"e1"},"intent":"press go"}}`)
	if res, _ := resp["result"].(map[string]any); res == nil || res["ok"] != true {
		t.Fatalf("pane.act = %v", resp)
	}
	resp = paneRPC(t, s, `{"jsonrpc":"2.0","id":20,"method":"pane.act","params":{"pane_id":"p1","request":{"kind":"screenshot"}}}`)
	if res, _ := resp["result"].(map[string]any); res == nil || res["ok"] != true {
		t.Fatalf("pane.act screenshot = %v", resp)
	} else if shot, _ := res["screenshot"].(map[string]any); shot == nil || shot["media_type"] != "image/jpeg" || shot["base64"] != "ZmFrZS1qcGVn" {
		t.Fatalf("pane.act screenshot field = %v", res["screenshot"])
	}
	resp = paneRPC(t, s, `{"jsonrpc":"2.0","id":3,"method":"pane.list"}`)
	lres, _ := resp["result"].(map[string]any)
	panes, _ := lres["panes"].([]any)
	if len(panes) != 1 {
		t.Fatalf("pane.list = %v", resp)
	}
	p0, _ := panes[0].(map[string]any)
	for k, want := range map[string]string{"title": "App X", "source": "owner_open_app", "opened_by": "human:ana", "opened_at": "2026-11-27T01:00:00Z", "in_canvas": "main", "url": "https://app.test/x"} {
		if p0[k] != want {
			t.Fatalf("pane.list forwards %s = %v, want %s (%v)", k, p0[k], want, p0)
		}
	}

	reqs := aux.requests()
	if len(reqs) != 4 {
		t.Fatalf("aux saw %d requests, want 4", len(reqs))
	}
	for _, r := range reqs {
		if p := r["params"].(map[string]any); p["agent_id"] != "coder" {
			t.Fatalf("%v forwarded agent_id %v, want coder", r["method"], p["agent_id"])
		}
	}
	open := reqs[0]["params"].(map[string]any)
	if open["session_id"] != "s1" || open["url"] != "https://app.test/" {
		t.Fatalf("pane.open params = %v", open)
	}
	act := reqs[1]["params"].(map[string]any)
	if rq, _ := act["request"].(map[string]any); rq["ref"] != "e1" || act["intent"] != "press go" {
		t.Fatalf("pane.act params = %v", act)
	}
}

func TestPaneProxyChecksCallerAndParams(t *testing.T) {
	aux := startFakePaneAux(t, func(string, map[string]any) string { return `"result":{"panes":[]}` })

	agent := newPaneProxyServer("agent:coder", aux.path)
	for req, want := range map[string]string{
		`{"jsonrpc":"2.0","id":1,"method":"pane.list","params":{"agent_id":"other"}}`:                          errs.E_FORBIDDEN,
		`{"jsonrpc":"2.0","id":1,"method":"pane.open","params":{}}`:                                            errs.E_BAD_REQUEST,
		`{"jsonrpc":"2.0","id":1,"method":"pane.open","params":{"url":"https://a.test","x":1}}`:                errs.E_BAD_REQUEST,
		`{"jsonrpc":"2.0","id":1,"method":"pane.snapshot","params":{}}`:                                        errs.E_BAD_REQUEST,
		`{"jsonrpc":"2.0","id":1,"method":"pane.act","params":{"pane_id":"p1","request":"click"}}`:             errs.E_BAD_REQUEST,
		`{"jsonrpc":"2.0","id":1,"method":"pane.lease","params":{"pane_id":"p1","op":"take_over"}}`:            errs.E_FORBIDDEN,
		`{"jsonrpc":"2.0","id":1,"method":"pane.lease","params":{"pane_id":"p1","op":"yield","agent_id":"x"}}`: errs.E_FORBIDDEN,
	} {
		if got := rpcErrCode(paneRPC(t, agent, req)); got != want {
			t.Fatalf("%s -> %q, want %q", req, got, want)
		}
	}
	if n := len(aux.requests()); n != 0 {
		t.Fatalf("rejected calls reached aux %d times", n)
	}

	for _, p := range []string{"admin", "plugin:telegram@n1"} {
		if got := rpcErrCode(paneRPC(t, newPaneProxyServer(p, aux.path), `{"jsonrpc":"2.0","id":1,"method":"pane.list"}`)); got != errs.E_FORBIDDEN {
			t.Fatalf("principal %s -> %q, want E_FORBIDDEN", p, got)
		}
	}

	auxSrv := newPaneProxyServer("aux", aux.path)
	if got := rpcErrCode(paneRPC(t, auxSrv, `{"jsonrpc":"2.0","id":1,"method":"pane.list"}`)); got != errs.E_BAD_REQUEST {
		t.Fatalf("aux without agent_id -> %q, want E_BAD_REQUEST", got)
	}
	if resp := paneRPC(t, auxSrv, `{"jsonrpc":"2.0","id":1,"method":"pane.list","params":{"agent_id":"coder"}}`); resp["result"] == nil {
		t.Fatalf("aux pane.list = %v", resp)
	}
	if reqs := aux.requests(); len(reqs) != 1 || reqs[0]["params"].(map[string]any)["agent_id"] != "coder" {
		t.Fatalf("aux forwarded %v", reqs)
	}
}

func TestPaneProxyErrorsAndAvailability(t *testing.T) {
	aux := startFakePaneAux(t, func(string, map[string]any) string {
		return `"error":{"code":-32000,"message":"not yours","data":{"code":"E_FORBIDDEN","message":"pane p9 belongs to another agent"}}`
	})
	resp := paneRPC(t, newPaneProxyServer("agent:coder", aux.path), `{"jsonrpc":"2.0","id":1,"method":"pane.snapshot","params":{"pane_id":"p9"}}`)
	if got := rpcErrCode(resp); got != errs.E_FORBIDDEN || !strings.Contains(resp["error"].(map[string]any)["data"].(map[string]any)["message"].(string), "another agent") {
		t.Fatalf("controller error not passed through: %v", resp)
	}

	// [pane] enabled (pane.cdp registered) but aux is not listening: retryable E_UNAVAILABLE.
	s := &Server{Principal: func(Peer) (string, error) { return "agent:coder", nil }, PaneSocket: filepath.Join(t.TempDir(), "none.sock")}
	RegisterPaneCDP(s, nil)
	resp = paneRPC(t, s, `{"jsonrpc":"2.0","id":1,"method":"pane.list"}`)
	d := resp["error"].(map[string]any)["data"].(map[string]any)
	if d["code"] != errs.E_UNAVAILABLE || d["retryable"] != true {
		t.Fatalf("missing aux socket -> %v, want retryable E_UNAVAILABLE", d)
	}

	// [pane] disabled: E_UNAVAILABLE that is not retryable, without dialing aux.
	t.Setenv("TRELLIS_PANE_SOCKET", aux.path)
	s = &Server{Principal: func(Peer) (string, error) { return "agent:coder", nil }}
	resp = paneRPC(t, s, `{"jsonrpc":"2.0","id":1,"method":"pane.list"}`)
	d = resp["error"].(map[string]any)["data"].(map[string]any)
	if d["code"] != errs.E_UNAVAILABLE || d["retryable"] != false {
		t.Fatalf("pane disabled -> %v, want non-retryable E_UNAVAILABLE", d)
	}
	if n := len(aux.requests()); n != 1 {
		t.Fatalf("aux saw %d requests, want 1 (disabled node must not dial)", n)
	}
}

// pane.open forwards an optional canvas slot, pane.canvas_show shows an open pane in a slot; bad slots never reach aux.
func TestPaneProxyCanvasSlot(t *testing.T) {
	aux := startFakePaneAux(t, func(method string, params map[string]any) string {
		if method == "pane.canvas_show" {
			return `"result":{"pane_id":"p1","canvas":"canvas2"}`
		}
		return `"result":{"pane":{"pane_id":"p1","agent_id":"coder","app":"https://app.test","url":"https://app.test/","lease":{"state":"agent","holder":"coder"}}}`
	})
	s := newPaneProxyServer("agent:coder", aux.path)
	if resp := paneRPC(t, s, `{"jsonrpc":"2.0","id":1,"method":"pane.open","params":{"url":"https://app.test/","canvas":"main"}}`); resp["result"] == nil {
		t.Fatalf("pane.open with canvas = %v", resp)
	}
	if resp := paneRPC(t, s, `{"jsonrpc":"2.0","id":2,"method":"pane.canvas_show","params":{"pane_id":"p1","canvas":"canvas2"}}`); resp["result"] == nil {
		t.Fatalf("pane.canvas_show = %v", resp)
	}
	reqs := aux.requests()
	if len(reqs) != 2 || reqs[0]["params"].(map[string]any)["canvas"] != "main" || reqs[1]["method"] != "pane.canvas_show" || reqs[1]["params"].(map[string]any)["agent_id"] != "coder" {
		t.Fatalf("aux forwarded %v", reqs)
	}
	for req, want := range map[string]string{
		`{"jsonrpc":"2.0","id":3,"method":"pane.open","params":{"url":"https://a.test","canvas":"third"}}`:              errs.E_BAD_REQUEST,
		`{"jsonrpc":"2.0","id":3,"method":"pane.canvas_show","params":{"pane_id":"p1","canvas":"nope"}}`:                errs.E_BAD_REQUEST,
		`{"jsonrpc":"2.0","id":3,"method":"pane.canvas_show","params":{"canvas":"main"}}`:                               errs.E_BAD_REQUEST,
		`{"jsonrpc":"2.0","id":3,"method":"pane.canvas_show","params":{"pane_id":"p1","canvas":"main","agent_id":"x"}}`: errs.E_FORBIDDEN,
	} {
		if got := rpcErrCode(paneRPC(t, s, req)); got != want {
			t.Fatalf("%s -> %q, want %q", req, got, want)
		}
	}
	if n := len(aux.requests()); n != 2 {
		t.Fatalf("rejected calls reached aux: %d requests", n)
	}
}

// With no socket set, the core dials the pane socket next to the slots folder in use, asked at each dial: an installer
// may move the folder while the core's settings stay the same.
func TestPaneSocketDefaultFollowsTheSlotsFolder(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the pipe name is fixed on Windows")
	}
	t.Setenv("TRELLIS_PANE_SOCKET", "")
	root := t.TempDir()
	s := &Server{Tail: TailConfig{StateDir: filepath.Join(root, "core")}}
	want := func(when, path string) {
		t.Helper()
		if got := s.paneSocketPath(); got != path {
			t.Fatalf("%s: pane socket %q, want %q", when, got, path)
		}
	}
	putState := func(folder string) {
		t.Helper()
		if err := os.Mkdir(filepath.Join(root, folder), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, folder, "state.json"), []byte(`{"current":"a"}`), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want("empty root", "/run/trellis/auxiliary/pane.sock")
	putState("aux")
	want("old folder", "/run/trellis/aux/pane.sock")
	putState("auxiliary")
	want("both folders", "/run/trellis/auxiliary/pane.sock")
	t.Setenv("TRELLIS_PANE_SOCKET", "/x/env.sock")
	want("environment set", "/x/env.sock")
	s.PaneSocket = "/x/set.sock"
	want("PaneSocket set", "/x/set.sock")
}
