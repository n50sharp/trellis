package api

import (
	"context"
	"errors"
	"testing"

	"trellis.dev/core/internal/errs"
)

func TestGateUnavailableWhileNil(t *testing.T) {
	srv := &Server{}
	for _, m := range []string{"gate.run", "gate.report"} {
		_, _, e := srv.dispatch(context.Background(), "aux", m, []byte(`{}`))
		if e == nil || e.Code != errs.E_UNAVAILABLE {
			t.Fatalf("%s: got %v, want E_UNAVAILABLE", m, e)
		}
	}
}

func TestCheckChangeRefusesFleetSend(t *testing.T) {
	srv := &Server{CheckChange: func(kind string, _ []byte) error { return errors.New("no") }}
	_, _, e := srv.dispatch(context.Background(), "aux", "fleet.send", []byte(`{"kind":"change.propose","payload":{}}`))
	if e == nil {
		t.Fatal("change.propose was not vetted")
	}
}
