package api_test

import (
	"bufio"
	"context"
	"encoding/json"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

func TestNodeRestartPermissionsAndDispatch(t *testing.T) {
	if !api.IsMethodAllowed("node.restart", "aux") {
		t.Fatal("aux should be allowed to call node.restart")
	}
	if !api.IsMethodAllowed("node.restart", "admin") {
		t.Fatal("admin should be allowed to call node.restart")
	}
	if api.IsMethodAllowed("node.restart", "agent:coder") {
		t.Fatal("agent should not be allowed to call node.restart directly")
	}
	if api.IsMethodAllowed("node.restart", "plugin:p1@n1") {
		t.Fatal("plugin should not be allowed to call node.restart")
	}

	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	var called []api.RestartParams
	var principal string
	srv := &api.Server{
		Ledger: w,
		Principal: func(api.Peer) (string, error) {
			return principal, nil
		},
		Restart: func(_ context.Context, p string, params api.RestartParams) (api.RestartResult, error) {
			called = append(called, params)
			if params.Reason == "probation" {
				return api.RestartResult{}, errs.New(errs.E_CONFLICT, "restart refused: upgrade probation is active")
			}
			return api.RestartResult{OK: true, Target: params.Target, Node: params.Node, Message: "restarting " + params.Target}, nil
		},
	}

	ep := testOpsEndpoint(t)
	ln, err := api.Listen(ep)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = srv.Serve(ctx, ln) }()

	call := func(id int, p string, params any) (json.RawMessage, *errs.Error) {
		t.Helper()
		principal = p
		c := dialOpsEndpoint(t, ep)
		defer c.Close()
		req, _ := json.Marshal(map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"method":  "node.restart",
			"params":  params,
		})
		if _, err := c.Write(append(req, '\n')); err != nil {
			t.Fatal(err)
		}
		line, err := bufio.NewReader(c).ReadBytes('\n')
		if err != nil {
			t.Fatal(err)
		}
		var resp struct {
			Result json.RawMessage `json:"result"`
			Error  *struct {
				Code    int         `json:"code"`
				Message string      `json:"message"`
				Data    *errs.Error `json:"data"`
			} `json:"error"`
		}
		if err := json.Unmarshal(line, &resp); err != nil {
			t.Fatal(err)
		}
		if resp.Error != nil {
			if resp.Error.Data != nil {
				return nil, resp.Error.Data
			}
			return nil, errs.New(errs.E_INTERNAL, resp.Error.Message)
		}
		return resp.Result, nil
	}

	// 1. Forbidden for agent.
	if _, e := call(1, "agent:coder", map[string]any{"target": "aux"}); e == nil || e.Code != errs.E_FORBIDDEN {
		t.Fatalf("agent call got err=%+v, want E_FORBIDDEN", e)
	}

	// 2. Bad target -> E_BAD_REQUEST.
	if _, e := call(2, "aux", map[string]any{"target": "bogus"}); e == nil || e.Code != errs.E_BAD_REQUEST {
		t.Fatalf("bad target got err=%+v, want E_BAD_REQUEST", e)
	}

	// 3. Valid aux restart.
	resRaw, e := call(3, "aux", map[string]any{"target": "aux"})
	if e != nil {
		t.Fatalf("aux restart error: %+v", e)
	}
	var res api.RestartResult
	if err := json.Unmarshal(resRaw, &res); err != nil {
		t.Fatal(err)
	}
	if !res.OK || res.Target != "aux" {
		t.Fatalf("unexpected result: %+v", res)
	}

	// 4. Probation conflict propagates E_CONFLICT.
	if _, e := call(4, "admin", map[string]any{"target": "all", "reason": "probation"}); e == nil || e.Code != errs.E_CONFLICT {
		t.Fatalf("probation got err=%+v, want E_CONFLICT", e)
	}
	if len(called) != 2 || called[0].Target != "aux" || called[1].Target != "all" {
		t.Fatalf("unexpected calls recorded: %+v", called)
	}
}
