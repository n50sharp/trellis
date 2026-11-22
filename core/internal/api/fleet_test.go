package api

import (
	"context"
	"encoding/json"
	"testing"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/netpolicy"
)

type fakeFleet struct{ principal string }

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
		return fleetd.SendResult{}, errs.New(errs.EForbidden, "core-only")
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

func TestFleetMethodsDisabled(t *testing.T) {
	s := &Server{}
	for _, m := range []string{"fleet.status", "fleet.send", "fleet.request", "fleet.subscribe", "realm.status", "realm.promote", "fleet.doctor"} {
		_, _, e := s.dispatch(context.Background(), "admin", m, nil)
		if e == nil || e.Code != errs.EUnavailable {
			t.Fatalf("%s: %v", m, e)
		}
	}
}

func TestFleetMethodsEnabled(t *testing.T) {
	f := &fakeFleet{}
	s := &Server{Fleet: f}
	out, _, e := s.dispatch(context.Background(), "aux", "fleet.status", nil)
	if e != nil || out.(fleetd.Status).State != "active" {
		t.Fatalf("%v %v", out, e)
	}
	if _, _, e := s.dispatch(context.Background(), "aux", "fleet.send", json.RawMessage(`{"kind":"node.ping","to":"n_x","payload":{}}`)); e == nil || e.Code != errs.EForbidden {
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
