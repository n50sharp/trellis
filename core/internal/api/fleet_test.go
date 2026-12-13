package api

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"testing"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/fleetobj"
	"trellis.dev/core/internal/netpolicy"
	"trellis.dev/core/internal/registry"
)

type fakeFleet struct {
	principal string
	reg       *registry.Registry
	rotated   bool
}

func (f *fakeFleet) Status(context.Context) (fleetd.Status, error) {
	return fleetd.Status{Role: "overlord", State: "active", Link: "up"}, nil
}
func (f *fakeFleet) RealmStatus() fleetd.RealmStatus {
	return fleetd.RealmStatus{Role: "overlord", Epoch: 1}
}
func (f *fakeFleet) Promote(context.Context) (fleetd.RealmStatus, error) {
	return fleetd.RealmStatus{Epoch: 2}, nil
}
func (f *fakeFleet) Send(_ context.Context, principal string, p fleetd.SendParams) (fleetd.SendResult, error) {
	f.principal = principal
	if principal != "admin" {
		return fleetd.SendResult{}, errs.New(errs.E_FORBIDDEN, "core-only")
	}
	return fleetd.SendResult{MsgID: "m1"}, nil
}
func (f *fakeFleet) Request(context.Context, string, fleetd.SendParams) (fleetd.RequestResult, error) {
	return fleetd.RequestResult{}, nil
}
func (f *fakeFleet) Subscribe([]string) (<-chan fleetd.Delivery, func()) {
	return make(chan fleetd.Delivery), func() {}
}
func (f *fakeFleet) Doctor(context.Context) ([]netpolicy.Finding, error) { return nil, nil }
func (f *fakeFleet) Registry() *registry.Registry                        { return f.reg }
func (f *fakeFleet) Approve(context.Context, string, string) error       { return nil }
func (f *fakeFleet) Revoke(context.Context, string, string, string) error {
	return nil
}
func (f *fakeFleet) SetScopes(context.Context, string, []string, string) error { return nil }
func (f *fakeFleet) SendObject(_ context.Context, _ string, ref blob.Hash) (fleetobj.Manifest, error) {
	return fleetobj.Manifest{Ref: ref, Size: 3, Chunks: 1, ChunkSize: fleetobj.ChunkSize}, nil
}
func (f *fakeFleet) RotateKey(context.Context) error { f.rotated = true; return nil }

func TestFleetMethodsDisabled(t *testing.T) {
	s := &Server{}
	for _, m := range []string{"fleet.status", "fleet.send", "fleet.request", "fleet.subscribe", "realm.status", "realm.promote", "fleet.doctor",
		"node.list", "node.approve", "node.revoke", "node.scope_set", "fleet.send_object"} {
		_, _, e := s.dispatch(context.Background(), "admin", m, nil)
		if e == nil || e.Code != errs.E_UNAVAILABLE {
			t.Fatalf("%s: %v", m, e)
		}
	}
}

func TestNodeAndSendObjectMethods(t *testing.T) {
	reg, err := registry.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Close()
	f := &fakeFleet{reg: reg}
	s := &Server{Fleet: f}

	if _, _, e := s.dispatch(context.Background(), "admin", "node.list", nil); e != nil {
		t.Fatalf("node.list: %v", e)
	}
	// On a minion (Registry == nil), node.list returns E_CONFLICT.
	f.reg = nil
	if _, _, e := s.dispatch(context.Background(), "admin", "node.list", nil); e == nil || e.Code != errs.E_CONFLICT {
		t.Fatalf("minion node.list: %v", e)
	}
	f.reg = reg

	for _, tc := range []struct {
		m, p string
	}{
		{"node.approve", `{"node_id":"n_1"}`},
		{"node.revoke", `{"node_id":"n_1","reason":"lost"}`},
		{"node.scope_set", `{"node_id":"n_1","scopes":["view","work"]}`},
		{"fleet.send_object", `{"to":"n_1","ref":"sha256:` + "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" + `"}`},
	} {
		if _, _, e := s.dispatch(context.Background(), "admin", tc.m, json.RawMessage(tc.p)); e != nil {
			t.Fatalf("%s: %v", tc.m, e)
		}
	}
	for _, m := range []string{"node.list", "node.approve", "node.revoke", "node.scope_set"} {
		if IsMethodAllowed(m, "aux") || !IsMethodAllowed(m, "admin") {
			t.Fatalf("permissions %s", m)
		}
	}
	if !IsMethodAllowed("fleet.send_object", "aux") || !IsMethodAllowed("fleet.send_object", "admin") || IsMethodAllowed("fleet.send_object", "agent:coder") {
		t.Fatal("permissions fleet.send_object")
	}
	if _, _, e := s.dispatch(context.Background(), "admin", "fleet.request", json.RawMessage(`{"kind":"key.rotate","payload":{}}`)); e != nil || !f.rotated {
		t.Fatalf("rotate-key via fleet.request: %v rotated=%v", e, f.rotated)
	}
}

func TestFleetMethodsEnabled(t *testing.T) {
	f := &fakeFleet{}
	s := &Server{Fleet: f}
	out, _, e := s.dispatch(context.Background(), "aux", "fleet.status", nil)
	if e != nil || out.(fleetd.Status).State != "active" {
		t.Fatalf("%v %v", out, e)
	}
	if _, _, e := s.dispatch(context.Background(), "aux", "fleet.send", json.RawMessage(`{"kind":"node.ping","to":"n_x","payload":{}}`)); e == nil || e.Code != errs.E_FORBIDDEN {
		t.Fatalf("aux send: %v", e)
	}
	out, _, e = s.dispatch(context.Background(), "admin", "fleet.send", json.RawMessage(`{"kind":"node.ping","to":"n_x","payload":{}}`))
	if e != nil || out.(fleetd.SendResult).MsgID != "m1" {
		t.Fatalf("%v %v", out, e)
	}
	if _, code, e := s.dispatch(context.Background(), "admin", "fleet.send", json.RawMessage(`{"bogus":1}`)); e == nil || code != rpcCodeInvalidParams {
		t.Fatalf("bad params: %v", e)
	}
	if out, _, e := s.dispatch(context.Background(), "admin", "fleet.subscribe", nil); e != nil {
		t.Fatal(e)
	} else if _, ok := out.(Takeover); !ok {
		t.Fatalf("subscribe result %T", out)
	}
	if !IsMethodAllowed("realm.status", "aux") || IsMethodAllowed("realm.promote", "aux") || !IsMethodAllowed("fleet.send", "admin") {
		t.Fatal("permissions")
	}
}

type pipeAPIConn struct {
	net.Conn
	peer Peer
}

func (c pipeAPIConn) Peer() Peer { return c.peer }

func TestServerAuxStatusTracksPingLifecycle(t *testing.T) {
	s := &Server{Principal: func(p Peer) (string, error) {
		if p.PID == 99 {
			return "agent:coder", nil
		}
		return "aux", nil
	}}
	if running, restarts := s.AuxStatus(); running || restarts != 0 {
		t.Fatalf("initial = (%v, %d), want (false, 0)", running, restarts)
	}

	callPipe := func(pid int, reqs ...string) (closeFn func()) {
		srvSide, cliSide := net.Pipe()
		done := make(chan struct{})
		go func() {
			defer close(done)
			s.ServeConn(context.Background(), pipeAPIConn{Conn: srvSide, peer: Peer{PID: pid}})
		}()
		br := bufio.NewReader(cliSide)
		for _, r := range reqs {
			if _, err := cliSide.Write([]byte(r + "\n")); err != nil {
				t.Fatal(err)
			}
			if _, err := br.ReadBytes('\n'); err != nil {
				t.Fatal(err)
			}
		}
		return func() {
			_ = cliSide.Close()
			<-done
		}
	}

	// Non-ping aux call (core.hello) and agent health.ping do not mark aux running or restart.
	closeHello := callPipe(1, `{"jsonrpc":"2.0","id":1,"method":"core.hello","params":{"api":["core.v1"]}}`)
	closeHello()
	closeAgent := callPipe(99, `{"jsonrpc":"2.0","id":1,"method":"health.ping","params":{"loop_seq":1,"status":"ok"}}`)
	defer closeAgent()
	if running, restarts := s.AuxStatus(); running || restarts != 0 {
		t.Fatalf("after hello/agent ping = (%v, %d), want (false, 0)", running, restarts)
	}

	// First aux health.ping session: running=true, restarts=0.
	closeAux1 := callPipe(1,
		`{"jsonrpc":"2.0","id":1,"method":"core.hello","params":{"api":["core.v1"]}}`,
		`{"jsonrpc":"2.0","id":2,"method":"health.ping","params":{"loop_seq":1,"status":"ok"}}`,
		`{"jsonrpc":"2.0","id":3,"method":"health.ping","params":{"loop_seq":2,"status":"ok"}}`,
	)
	if running, restarts := s.AuxStatus(); !running || restarts != 0 {
		t.Fatalf("aux session 1 = (%v, %d), want (true, 0)", running, restarts)
	}

	// Aux stops: running=false, restarts=0.
	closeAux1()
	if running, restarts := s.AuxStatus(); running || restarts != 0 {
		t.Fatalf("after aux stop = (%v, %d), want (false, 0)", running, restarts)
	}

	// Aux restarts: running=true, restarts=1.
	closeAux2 := callPipe(2, `{"jsonrpc":"2.0","id":1,"method":"health.ping","params":{"loop_seq":1,"status":"ok"}}`)
	if running, restarts := s.AuxStatus(); !running || restarts != 1 {
		t.Fatalf("aux session 2 = (%v, %d), want (true, 1)", running, restarts)
	}
	closeAux2()
	if running, restarts := s.AuxStatus(); running || restarts != 1 {
		t.Fatalf("after aux stop 2 = (%v, %d), want (false, 1)", running, restarts)
	}
}
