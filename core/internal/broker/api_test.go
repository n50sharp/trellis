package broker_test

// Core API test of the broker methods through api.Server.ServeConn: permission table, peer-credential
// principals, params and results over a real JSON-RPC stream (net.Pipe with a fixed Peer).

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
)

type pipeConn struct {
	net.Conn
	peer api.Peer
}

func (c pipeConn) Peer() api.Peer { return c.peer }

type askAll struct{}

func (askAll) Decide(policy.Request) policy.Decision {
	return policy.Decision{Effect: policy.Ask, Reasons: []string{}, PolicyIDs: []string{}}
}

type okRunner struct {
	mu sync.Mutex
	n  int
}

func (r *okRunner) Run(context.Context, broker.Grant, broker.Action) (broker.Transcript, error) {
	r.mu.Lock()
	r.n++
	r.mu.Unlock()
	return broker.Transcript{OSUser: "root", PID: 1, Exe: "/helper", Stdout: []byte("ok")}, nil
}

type client struct {
	t  *testing.T
	c  net.Conn
	rd *bufio.Reader
	id int
}

func dial(t *testing.T, s *api.Server, uid int) *client {
	a, b := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.ServeConn(ctx, pipeConn{Conn: b, peer: api.Peer{UID: uid, PID: 7}}); close(done) }()
	t.Cleanup(func() { cancel(); a.Close(); b.Close(); <-done })
	return &client{t: t, c: a, rd: bufio.NewReader(a)}
}

type rpcErr struct {
	Data struct{ Code, Message string }
}

func (c *client) call(method string, params any, out any) *rpcErr {
	c.t.Helper()
	c.id++
	line, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": c.id, "method": method, "params": params})
	if _, err := c.c.Write(append(line, '\n')); err != nil {
		c.t.Fatal(err)
	}
	resp, err := c.rd.ReadBytes('\n')
	if err != nil {
		c.t.Fatal(err)
	}
	var r struct {
		Result json.RawMessage
		Error  *rpcErr
	}
	if err := json.Unmarshal(resp, &r); err != nil {
		c.t.Fatal(err)
	}
	if r.Error != nil {
		return r.Error
	}
	if out != nil {
		if err := json.Unmarshal(r.Result, out); err != nil {
			c.t.Fatal(err)
		}
	}
	return nil
}

func TestCoreAPIBrokerMethods(t *testing.T) {
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	rec, _ := audit.NewRecorder(w)
	bs, _ := blob.New(filepath.Join(dir, "blobs"))
	runner := &okRunner{}
	b, err := broker.New(broker.Config{StateDir: filepath.Join(dir, "state"), NodeID: "n-test", Policy: askAll{},
		Recorder: rec, Blobs: bs, Runner: runner, Resolver: broker.FileResolver{}})
	if err != nil {
		t.Fatal(err)
	}
	s := &api.Server{Ledger: w, Principal: func(p api.Peer) (string, error) {
		switch p.UID {
		case 1001:
			return "agent:coder", nil
		case 1000:
			return "admin", nil
		}
		return "", fmt.Errorf("unknown uid %d", p.UID)
	}}
	agent, owner := dial(t, s, 1001), dial(t, s, 1000)

	// Before RegisterBroker the methods answer E_UNAVAILABLE.
	if e := agent.call("escalate", map[string]any{"op": "pkg.install", "args": map[string]string{"name": "jq"}}, nil); e == nil || e.Data.Code != "E_UNAVAILABLE" {
		t.Fatalf("unregistered: %+v", e)
	}
	s.RegisterBroker(b)

	var tk broker.Ticket
	if e := agent.call("escalate", map[string]any{"op": "pkg.install", "args": map[string]string{"name": "jq"},
		"justification": "build needs jq", "session_id": "s1", "wait_ms": 0}, &tk); e != nil || tk.State != "pending" || tk.RequestID == "" {
		t.Fatalf("escalate: %+v %+v", tk, e)
	}
	if e := agent.call("escalate", map[string]any{"op": "pkg.install", "args": map[string]string{"name": "jq; reboot"}}, nil); e == nil || e.Data.Code != "E_BAD_REQUEST" {
		t.Fatalf("bad args: %+v", e)
	}
	// An agent principal calling any approvals.* method is forbidden.
	for _, m := range []string{"approvals.list", "approvals.show", "approvals.decide"} {
		if e := agent.call(m, map[string]any{"id": tk.RequestID, "decision": "approve"}, nil); e == nil || e.Data.Code != "E_FORBIDDEN" {
			t.Fatalf("agent %s: %+v", m, e)
		}
	}
	if e := owner.call("escalate", map[string]any{"op": "pkg.install", "args": map[string]string{"name": "jq"}}, nil); e == nil || e.Data.Code != "E_FORBIDDEN" {
		t.Fatalf("admin escalate: %+v", e)
	}
	var list api.ApprovalsListResult
	if e := owner.call("approvals.list", map[string]any{"state": "pending"}, &list); e != nil || len(list.Approvals) != 1 ||
		list.Approvals[0].JustificationMarked != `<<untrusted "build needs jq">>` {
		t.Fatalf("list: %+v %+v", list, e)
	}
	var v api.ApprovalView
	if e := owner.call("approvals.show", map[string]any{"id": tk.RequestID}, &v); e != nil || v.Digest != tk.Digest {
		t.Fatalf("show: %+v %+v", v, e)
	}

	// The agent long-polls escalation.status; the owner's approval arrives inside the window.
	got := make(chan broker.Ticket, 1)
	agent2 := dial(t, s, 1001)
	go func() {
		var st broker.Ticket
		agent2.call("escalation.status", map[string]any{"escalation_id": tk.RequestID, "wait_ms": 5000}, &st)
		got <- st
	}()
	time.Sleep(20 * time.Millisecond)
	var dt broker.Ticket
	if e := owner.call("approvals.decide", map[string]any{"id": tk.RequestID, "decision": "approve"}, &dt); e != nil || dt.State != "done" {
		t.Fatalf("decide: %+v %+v", dt, e)
	}
	if st := <-got; st.State != "done" || st.Result == nil || st.Result.TranscriptRef == "" {
		t.Fatalf("status after approval: %+v", st)
	}
	if e := owner.call("approvals.decide", map[string]any{"id": tk.RequestID, "decision": "deny"}, nil); e == nil || e.Data.Code != "E_CONFLICT" {
		t.Fatalf("second decision: %+v", e)
	}
	if e := owner.call("approvals.decide", map[string]any{"id": tk.RequestID, "decision": "maybe"}, nil); e == nil || e.Data.Code != "E_BAD_REQUEST" {
		t.Fatalf("bad decision: %+v", e)
	}
	var st broker.Ticket
	if e := owner.call("escalation.status", map[string]any{"escalation_id": tk.RequestID}, &st); e != nil || st.State != "done" {
		t.Fatalf("admin status: %+v %+v", st, e)
	}
	if runner.n != 1 {
		t.Fatalf("runs %d", runner.n)
	}
}
