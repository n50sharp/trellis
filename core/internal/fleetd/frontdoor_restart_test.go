package fleetd

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
)

func TestFrontdoorRestartLocalAndProbationAndMinion(t *testing.T) {
	g := newFrontDoorStopRig(t, nil)
	t.Cleanup(func() {
		frontdoorRestarts.Delete(g.ov)
		minionRestartSenders.Delete(g.ov)
	})

	var probation bool
	var localCalls []string
	RegisterRestart(g.ov, func(_ context.Context, target, principal, _ string) (RestartResponse, error) {
		if probation {
			return RestartResponse{}, errs.New(errs.E_CONFLICT, "restart refused: upgrade probation is active")
		}
		localCalls = append(localCalls, target+"@"+principal)
		return RestartResponse{OK: true, Target: target, Message: "Restarting " + target + "."}, nil
	})

	var minionCalls []string
	RegisterMinionRestartSender(g.ov, func(_ context.Context, n registry.Node, target, principal, _ string) error {
		minionCalls = append(minionCalls, n.NodeID+":"+target+"@"+principal)
		return nil
	})

	mux := http.NewServeMux()
	g.ov.restartRoutes(mux)
	ovNode := g.ov.node.(loginNode).FakeNode
	ln, err := ovNode.Listen("tcp", ":8449")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: mux}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	ovAddr, _ := ovNode.Self().Addr()
	addr := net.JoinHostPort(ovAddr.String(), "8449")

	do := func(from *tailnet.FakeNode, method, path string, body any) (int, []byte) {
		t.Helper()
		cl := &http.Client{
			Timeout: 5 * time.Second,
			Transport: &http.Transport{
				DisableKeepAlives: true,
				DialContext:       func(ctx context.Context, _, _ string) (net.Conn, error) { return from.Dial(ctx, "tcp", addr) },
			},
		}
		var rd io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rd = bytes.NewReader(b)
		}
		req, err := http.NewRequest(method, "http://"+addr+path, rd)
		if err != nil {
			t.Fatal(err)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := cl.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		out, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, out
	}

	// 1. Non-owner is forbidden.
	if code, _ := do(g.other, http.MethodGet, "/ops/restart", nil); code != http.StatusForbidden {
		t.Fatalf("non-owner GET /ops/restart = %d, want 403", code)
	}

	// 2. Owner GET /ops/restart returns active nodes.
	code, raw := do(g.owner, http.MethodGet, "/ops/restart", nil)
	if code != http.StatusOK {
		t.Fatalf("owner GET /ops/restart = %d (%s), want 200", code, raw)
	}

	// 3. Bad target -> 400.
	if code, _ := do(g.owner, http.MethodPost, "/ops/restart", map[string]string{"target": "invalid"}); code != http.StatusBadRequest {
		t.Fatalf("bad target = %d, want 400", code)
	}

	// 4. Local aux restart -> 200.
	code, raw = do(g.owner, http.MethodPost, "/ops/restart", map[string]string{"target": "aux"})
	if code != http.StatusOK || !strings.Contains(string(raw), `"target":"aux"`) {
		t.Fatalf("local aux = %d %s", code, raw)
	}
	if len(localCalls) != 1 || localCalls[0] != "aux@human:cheng@example.com" {
		t.Fatalf("localCalls = %v", localCalls)
	}

	// 5. Probation active -> 409 Conflict with plain message.
	probation = true
	code, raw = do(g.owner, http.MethodPost, "/ops/restart", map[string]string{"target": "all"})
	if code != http.StatusConflict || !strings.Contains(string(raw), "probation") {
		t.Fatalf("probation = %d %s, want 409 with probation", code, raw)
	}
	probation = false

	// 6. Minion target -> forwards to minion.
	nodes, err := g.ov.reg.List(context.Background())
	if err != nil || len(nodes) == 0 {
		t.Fatalf("expected active minion in registry, got %v err=%v", nodes, err)
	}
	minionID := nodes[0].NodeID
	code, raw = do(g.owner, http.MethodPost, "/ops/restart", map[string]string{"target": "all", "node": minionID})
	if code != http.StatusOK || !strings.Contains(string(raw), minionID) {
		t.Fatalf("minion restart = %d %s", code, raw)
	}
	if len(minionCalls) != 1 || !strings.HasPrefix(minionCalls[0], minionID+":all@") {
		t.Fatalf("minionCalls = %v", minionCalls)
	}

	// 7. Minion-side RegisterRestart registers node.restart OnKind handler and executes RestartHandler.
	var handled []string
	mn := &Runtime{handlers: map[string]fleet.KindHandler{}}
	RegisterRestart(mn, func(_ context.Context, target, principal, reason string) (RestartResponse, error) {
		handled = append(handled, target+"@"+principal+":"+reason)
		return RestartResponse{OK: true, Target: target, Message: "Restarting " + target + "."}, nil
	})
	t.Cleanup(func() { frontdoorRestarts.Delete(mn) })

	h, ok := mn.handlers["node.restart"]
	if !ok || h == nil {
		t.Fatalf("RegisterRestart did not register node.restart OnKind handler")
	}
	payload, _ := json.Marshal(map[string]string{
		"target": "all",
		"reason": "agent tool",
		"by":     "human:cheng@example.com",
	})
	if err := h(envelope.Envelope{Kind: "node.restart", Payload: payload}, fleet.Msg{}); err != nil {
		t.Fatalf("node.restart handler error: %v", err)
	}
	if len(handled) != 1 || handled[0] != "all@human:cheng@example.com:agent tool" {
		t.Fatalf("handled = %v", handled)
	}
}

func TestFrontDoorMuxMountsRestartRoutes(t *testing.T) {
	g := newFrontDoorStopRig(t, nil)
	var called []string
	RegisterRestart(g.ov, func(_ context.Context, target, principal, reason string) (RestartResponse, error) {
		called = append(called, target+"@"+principal+":"+reason)
		return RestartResponse{OK: true, Target: target, Message: "Restarting " + target}, nil
	})
	t.Cleanup(func() { frontdoorRestarts.Delete(g.ov) })

	ovNode := g.ov.node.(loginNode).FakeNode
	ln, err := ovNode.Listen("tcp", ":8450")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: g.ov.frontDoor()}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	ovAddr, _ := ovNode.Self().Addr()
	addr := net.JoinHostPort(ovAddr.String(), "8450")
	cl := &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			DisableKeepAlives: true,
			DialContext:       func(ctx context.Context, _, _ string) (net.Conn, error) { return g.owner.Dial(ctx, "tcp", addr) },
		},
	}
	resp, err := cl.Post("http://"+addr+"/ops/restart", "application/json", strings.NewReader(`{"target":"all","reason":"mux wiring"}`))
	if err != nil {
		t.Fatalf("POST /ops/restart: %v", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("frontDoor POST /ops/restart = %d %s", resp.StatusCode, raw)
	}
	if len(called) != 1 || !strings.HasPrefix(called[0], "all@human:") {
		t.Fatalf("called = %v", called)
	}
}
