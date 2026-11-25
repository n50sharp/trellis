package fleetd

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/tailnet"
)

type frontDoorStopRig struct {
	*memStopRig
	owner, tagged, other *tailnet.FakeNode
	addr                 string
}

func newFrontDoorStopRig(t *testing.T, wrapOv func(fleet.Transport, []*memMinion) fleet.Transport) *frontDoorStopRig {
	t.Helper()
	rig := newMemStopRig(t, wrapOv)
	fn := tailnet.NewFakeNet()
	ovNode := fn.AddNode(tailnet.Peer{Host: "trellis-ov", Tags: []string{"tag:trellis-overlord"}, Online: true})
	owner := fn.AddNode(tailnet.Peer{Host: "laptop", Online: true})
	tagged := fn.AddNode(tailnet.Peer{Host: "trellis-mi", Tags: []string{"tag:trellis-minion"}, Online: true})
	other := fn.AddNode(tailnet.Peer{Host: "guest", Online: true})

	rig.ov.node = loginNode{ovNode, map[string]string{
		"laptop":     "cheng@example.com",
		"trellis-mi": "cheng@example.com",
		"guest":      "guest@example.com",
	}}
	rig.ov.SetCanvas(Canvas{OwnerLogin: "cheng@example.com"})
	t.Cleanup(func() { canvases.Delete(rig.ov) })

	ln, err := ovNode.Listen("tcp", ":"+PortFrontDoor)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: rig.ov.frontDoor()}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	addr, _ := ovNode.Self().Addr()
	return &frontDoorStopRig{
		memStopRig: rig, owner: owner, tagged: tagged, other: other,
		addr: net.JoinHostPort(addr.String(), PortFrontDoor),
	}
}

func (g *frontDoorStopRig) do(t *testing.T, from *tailnet.FakeNode, method, path string, rawBody []byte, hdr http.Header) (*http.Response, []byte) {
	t.Helper()
	cl := &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			DisableKeepAlives: true,
			DialContext:       func(ctx context.Context, _, _ string) (net.Conn, error) { return from.Dial(ctx, "tcp", g.addr) },
		},
	}
	var rd io.Reader
	if rawBody != nil {
		rd = bytes.NewReader(rawBody)
	}
	req, err := http.NewRequest(method, "http://"+g.addr+path, rd)
	if err != nil {
		t.Fatal(err)
	}
	// As the browser does: the Resume button's DELETE /ops/stop has no body and no Content-Type (stop.mjs).
	if method != http.MethodGet && !(method == http.MethodDelete && rawBody == nil) && hdr.Get("Content-Type") == "" {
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
	return resp, b
}

func TestFrontDoorStopLifecycle(t *testing.T) {
	g := newFrontDoorStopRig(t, nil)

	// 1. Initial GET /ops/stop.
	resp, b := g.do(t, g.owner, http.MethodGet, "/ops/stop", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /ops/stop = %d %s", resp.StatusCode, b)
	}
	var st FleetStopStatus
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatal(err)
	}
	if st.Stopped || st.KillInflight || st.Local || st.By != "" || st.At != "" || st.Nodes == nil || len(st.Nodes) != 0 {
		t.Fatalf("initial status = %+v (raw %s)", st, b)
	}

	// 2. POST /ops/stop {} -> defaults kill_inflight=true, stops overlord and both minions, gates launches.
	resp, b = g.do(t, g.owner, http.MethodPost, "/ops/stop", []byte(`{}`), nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST /ops/stop = %d %s", resp.StatusCode, b)
	}
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatal(err)
	}
	if !st.Stopped || !st.KillInflight || !st.Local || st.By != "human:cheng@example.com" || st.At == "" || len(st.Nodes) != 2 {
		t.Fatalf("POST /ops/stop status = %+v", st)
	}
	for _, n := range st.Nodes {
		if !n.Sent || n.Error != "" {
			t.Fatalf("node result = %+v", n)
		}
	}
	for _, m := range g.minions {
		ms, err := m.stop.Status()
		if err != nil || !ms.Local || !ms.KillInflight || ms.By != "overlord" {
			t.Fatalf("minion %s stop = %+v, err=%v", m.host, ms, err)
		}
		assertLaunchGated(t, m.launcher, true)
	}

	// 3. GET /ops/stop reflects active stop.
	resp, b = g.do(t, g.owner, http.MethodGet, "/ops/stop", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /ops/stop after POST = %d %s", resp.StatusCode, b)
	}
	st = FleetStopStatus{}
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatal(err)
	}
	if !st.Stopped || !st.Local || st.By != "human:cheng@example.com" || len(st.Nodes) != 2 {
		t.Fatalf("GET after POST = %+v", st)
	}

	// 4. DELETE /ops/stop -> clears overlord and both minions.
	resp, b = g.do(t, g.owner, http.MethodDelete, "/ops/stop", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("DELETE /ops/stop = %d %s", resp.StatusCode, b)
	}
	st = FleetStopStatus{}
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatal(err)
	}
	if st.Stopped || st.KillInflight || st.Local || st.By != "" || st.At != "" || len(st.Nodes) != 2 {
		t.Fatalf("DELETE status = %+v", st)
	}
	for _, m := range g.minions {
		if ms, _ := m.stop.Status(); ms.Local {
			t.Fatalf("minion %s not cleared: %+v", m.host, ms)
		}
		assertLaunchGated(t, m.launcher, false)
	}

	// 5. POST /ops/stop {"kill_inflight":false} -> node.pause.
	resp, b = g.do(t, g.owner, http.MethodPost, "/ops/stop", []byte(`{"kill_inflight":false}`), nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST kill_inflight=false = %d %s", resp.StatusCode, b)
	}
	st = FleetStopStatus{}
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatal(err)
	}
	if !st.Stopped || st.KillInflight || !st.Local {
		t.Fatalf("POST kill_inflight=false status = %+v", st)
	}
	for _, m := range g.minions {
		if ms, _ := m.stop.Status(); !ms.Local || ms.KillInflight {
			t.Fatalf("minion %s after pause = %+v", m.host, ms)
		}
	}
}

func TestFrontDoorStopOfflineMinionAndAuth(t *testing.T) {
	var offlineID string
	g := newFrontDoorStopRig(t, func(tr fleet.Transport, minions []*memMinion) fleet.Transport {
		offlineID = minions[1].id
		return &failPubTransport{Transport: tr, failSubstr: offlineID, err: errors.New("dial timeout")}
	})

	// Non-owner and tagged peers get 403 on all methods.
	for _, from := range []*tailnet.FakeNode{g.other, g.tagged} {
		for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
			resp, _ := g.do(t, from, method, "/ops/stop", nil, nil)
			if resp.StatusCode != http.StatusForbidden {
				t.Fatalf("%s %s /ops/stop = %d, want 403", from.Self().Host, method, resp.StatusCode)
			}
		}
	}

	// Missing Content-Type or foreign Origin is refused by same-origin check.
	resp, _ := g.do(t, g.owner, http.MethodPost, "/ops/stop", []byte(`{}`), http.Header{"Content-Type": {"text/plain"}})
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("POST text/plain = %d, want 403", resp.StatusCode)
	}
	resp, _ = g.do(t, g.owner, http.MethodDelete, "/ops/stop", nil, http.Header{"Origin": {"http://evil.example"}})
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("bodiless DELETE foreign Origin = %d, want 403", resp.StatusCode)
	}
	resp, _ = g.do(t, g.owner, http.MethodPost, "/ops/stop", []byte(`{}`), http.Header{"Origin": {"http://evil.example"}})
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("POST foreign Origin = %d, want 403", resp.StatusCode)
	}

	// Bad JSON gets 400.
	resp, _ = g.do(t, g.owner, http.MethodPost, "/ops/stop", []byte(`{bad`), nil)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("POST bad json = %d, want 400", resp.StatusCode)
	}

	// Offline minion is not retried: POST /ops/stop returns 200 listing it with its error, while online minion is stopped.
	resp, b := g.do(t, g.owner, http.MethodPost, "/ops/stop", []byte(`{}`), nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST with offline minion = %d %s", resp.StatusCode, b)
	}
	var st FleetStopStatus
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatal(err)
	}
	if !st.Stopped || len(st.Nodes) != 2 {
		t.Fatalf("status = %+v", st)
	}
	seenOffline := false
	for _, n := range st.Nodes {
		if n.NodeID == offlineID {
			seenOffline = true
			if n.Sent || !strings.Contains(n.Error, "dial timeout") {
				t.Fatalf("offline node row = %+v, want sent=false and dial timeout", n)
			}
		} else if !n.Sent || n.Error != "" {
			t.Fatalf("online node row = %+v, want sent=true", n)
		}
	}
	if !seenOffline {
		t.Fatalf("offline node %s missing from %+v", offlineID, st.Nodes)
	}
	if ms, _ := g.minions[0].stop.Status(); !ms.Local || !ms.KillInflight {
		t.Fatalf("online minion stop = %+v", ms)
	}
}
