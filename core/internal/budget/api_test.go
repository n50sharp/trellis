package budget_test

// budget.status and budget.set through the core JSON-RPC server (api.Server.ServeConn over an in-memory
// pipe, the same line protocol as the socket and the named pipe).

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/ledger"
)

type pipeConn struct{ net.Conn }

func (pipeConn) Peer() api.Peer { return api.Peer{PID: 1} }

func call(t *testing.T, srv *api.Server, principal, method string, params any) (json.RawMessage, map[string]any) {
	t.Helper()
	srv.Principal = func(api.Peer) (string, error) { return principal, nil }
	a, b := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { srv.ServeConn(ctx, pipeConn{b}); close(done) }()
	defer func() { cancel(); _ = a.Close(); <-done }()
	req, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if _, err := a.Write(append(req, '\n')); err != nil {
		t.Fatal(err)
	}
	line, err := bufio.NewReader(a).ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	var resp struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Data map[string]any `json:"data"`
		} `json:"error"`
	}
	if err := json.Unmarshal(line, &resp); err != nil {
		t.Fatalf("%s: %v", line, err)
	}
	if resp.Error != nil {
		return nil, resp.Error.Data
	}
	return resp.Result, nil
}

func TestBudgetAPI(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "node-1")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	p, _ := json.Marshal(map[string]any{"provider": "fake", "model": "m", "lane": "main", "input": 1, "output": 1,
		"cache_read": 0, "cache_write": 0, "cost": 0.04, "billed": true})
	for _, a := range []string{"coder", "writer"} {
		if _, err := w.Append(ctx, []ledger.Event{{Kind: "usage", AgentID: a, Principal: "agent:" + a,
			Sensitivity: ledger.SensitivityInternal, Payload: p}}); err != nil {
			t.Fatal(err)
		}
	}
	b, err := budget.Open(w, budget.Options{Config: budget.Config{AgentDailyUSD: 0.05, NodeMonthlyUSD: 10},
		OverridesPath: filepath.Join(dir, "budget.json")})
	if err != nil {
		t.Fatal(err)
	}
	srv := &api.Server{Ledger: w, Budget: b}

	raw, e := call(t, srv, "admin", "budget.status", map[string]any{})
	if e != nil {
		t.Fatal(e)
	}
	var st budget.Status
	_ = json.Unmarshal(raw, &st)
	if len(st.Agents) != 2 || st.Agents[0].Day.SpentUSD != 0.04 || st.Agents[0].Day.State != "warning" ||
		st.Node.SpentUSD != 0.08 || st.Node.LimitUSD != 10 || st.Agents[0].Lanes["main"] != 0.04 {
		t.Fatalf("admin status %s", raw)
	}
	raw, e = call(t, srv, "agent:coder", "budget.status", nil)
	_ = json.Unmarshal(raw, &st)
	if e != nil || len(st.Agents) != 1 || st.Agents[0].AgentID != "coder" {
		t.Fatalf("agent status %s %v", raw, e)
	}
	if _, e = call(t, srv, "agent:coder", "budget.status", map[string]any{"agent_id": "writer"}); e == nil || e["code"] != "E_FORBIDDEN" {
		t.Fatalf("agent read another agent: %v", e)
	}
	if _, e = call(t, srv, "agent:coder", "budget.set", map[string]any{"period": "day", "limit_usd": 9}); e == nil || e["code"] != "E_FORBIDDEN" {
		t.Fatalf("agent budget.set: %v", e)
	}
	if _, e = call(t, srv, "aux", "budget.status", nil); e == nil || e["code"] != "E_FORBIDDEN" {
		t.Fatalf("aux budget.status: %v", e)
	}
	raw, e = call(t, srv, "admin", "budget.set", map[string]any{"agent_id": "coder", "period": "day", "limit_usd": 1})
	_ = json.Unmarshal(raw, &st)
	if e != nil || st.Agents[0].Day.LimitUSD != 1 || st.Agents[0].Day.State != "ok" {
		t.Fatalf("budget.set %s %v", raw, e)
	}
	if _, e = call(t, srv, "admin", "budget.set", map[string]any{"period": "year", "limit_usd": 1}); e == nil || e["code"] != "E_BAD_REQUEST" {
		t.Fatalf("bad period: %v", e)
	}
	if _, e = call(t, &api.Server{Ledger: w}, "admin", "budget.status", nil); e == nil || e["code"] != "E_UNAVAILABLE" {
		t.Fatalf("no budget: %v", e)
	}
	// Persisted: a restarted core keeps the raised limit.
	b2, _ := budget.Open(w, budget.Options{Config: budget.Config{AgentDailyUSD: 0.05}, OverridesPath: filepath.Join(dir, "budget.json")})
	if b2.DayLimit("coder") != 1 || b2.DayLimit("writer") != 0.05 {
		t.Fatalf("limits after restart %v %v", b2.DayLimit("coder"), b2.DayLimit("writer"))
	}
}
