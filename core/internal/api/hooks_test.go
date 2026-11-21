package api

import (
	"context"
	"encoding/json"
	"testing"

	"trellis.dev/core/internal/errs"
)

func TestHandleRegisteredMethod(t *testing.T) {
	s := &Server{}
	var gotPrincipal string
	s.Handle("secret.list", func(_ context.Context, principal string, _ json.RawMessage) (any, *errs.Error) {
		gotPrincipal = principal
		return map[string]int{"n": 1}, nil
	})
	s.Handle("proc.list", func(context.Context, string, json.RawMessage) (any, *errs.Error) {
		return nil, errs.New(errs.E_BAD_REQUEST, "bad")
	})
	res, code, e := s.dispatch(context.Background(), "agent:a", "secret.list", nil)
	if e != nil || code != 0 || res.(map[string]int)["n"] != 1 || gotPrincipal != "agent:a" {
		t.Fatalf("registered handler: res=%v code=%d err=%v principal=%q", res, code, e, gotPrincipal)
	}
	if _, code, e = s.dispatch(context.Background(), "aux", "proc.list", nil); e == nil || code != rpcCodeInvalidParams {
		t.Fatalf("bad request: code=%d err=%v", code, e)
	}
	if _, code, e = s.dispatch(context.Background(), "aux", "proc.launch", nil); e == nil || code != rpcCodeMethodNotFound {
		t.Fatalf("unregistered: code=%d err=%v", code, e)
	}
}
