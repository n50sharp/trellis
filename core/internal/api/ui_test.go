package api_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/term"
)

// Spec 015 entry test: term.run and fleet.invites are registered with the aux permission and reach their
// package through the real api server; a wrong principal is E_FORBIDDEN, the right one is never "unknown method".
func TestUIMethodsRegisteredAndReach(t *testing.T) {
	for _, m := range []string{"term.run", "fleet.invites"} {
		perms, ok := api.MethodPermissions[m]
		if !ok || len(perms) != 1 || perms[0] != api.PermAux {
			t.Fatalf("%s permissions = %v, want [aux]", m, perms)
		}
	}
	params := map[string]any{"request_id": "r1", "command": "echo hi", "approved_by": "human:owner@example.test"}
	for _, tc := range []struct {
		principal, method string
		wantForbidden     bool
	}{{"plugin", "term.run", true}, {"plugin", "fleet.invites", true}, {"aux", "term.run", false}, {"aux", "fleet.invites", false}} {
		srv := &api.Server{Term: term.New(term.Config{})}
		conn := dialAPIEndpoint(t, startHTTPServer(t, tc.principal, srv))
		r := sendRPC(t, conn, bufio.NewReader(conn), map[string]any{"jsonrpc": "2.0", "id": 1, "method": tc.method, "params": params})
		conn.Close()
		if r.Error == nil {
			t.Fatalf("%s as %s: want an error (stub or forbidden), got a result", tc.method, tc.principal)
		}
		if got := r.Error.Data.Code == "E_FORBIDDEN"; got != tc.wantForbidden {
			t.Errorf("%s as %s: code %q, forbidden want %v", tc.method, tc.principal, r.Error.Data.Code, tc.wantForbidden)
		}
		if strings.Contains(strings.ToLower(r.Error.Message), "unknown method") {
			t.Errorf("%s as %s: unknown method: %s", tc.method, tc.principal, r.Error.Message)
		}
	}
}

// A vault value typed into a command never reaches the ledger: ledger.append redacts terminal_* payloads.
func TestLedgerAppendRedactsTerminalPayload(t *testing.T) {
	const secret = "s3cret-vault-value"
	srv := &api.Server{Redact: func(b []byte) []byte { return bytes.ReplaceAll(b, []byte(secret), []byte("[redacted]")) }}
	conn := dialAPIEndpoint(t, startHTTPServer(t, "aux", srv))
	defer conn.Close()
	rd := bufio.NewReader(conn)
	ev := map[string]any{"kind": "terminal_requested", "payload": map[string]any{
		"request_id": "r1", "node": "n-1", "command": "curl -H 'x: " + secret + "' example.test", "by": "human:owner@example.test"}}
	if r := sendRPC(t, conn, rd, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ledger.append", "params": map[string]any{"events": []any{ev}}}); r.Error != nil {
		t.Fatalf("ledger.append: %+v", r.Error)
	}
	r := sendRPC(t, conn, rd, map[string]any{"jsonrpc": "2.0", "id": 2, "method": "ledger.read", "params": map[string]any{"limit": 10}})
	if r.Error != nil {
		t.Fatalf("ledger.read: %+v", r.Error)
	}
	got := string(r.Result)
	if strings.Contains(got, secret) || !strings.Contains(got, "[redacted]") {
		t.Fatalf("ledger holds the secret or lost the event: %s", got)
	}
}

// R30: provider.setup is PermAux only; when no handler is registered it returns E_UNAVAILABLE.
func TestProviderSetupMethodRegisteredAndPermAux(t *testing.T) {
	perms, ok := api.MethodPermissions["provider.setup"]
	if !ok || len(perms) != 1 || perms[0] != api.PermAux {
		t.Fatalf("provider.setup permissions = %v, want [aux]", perms)
	}
	params := map[string]any{"provider": "nous", "base_url": "https://llm.example.test/v1", "key": "sk-test"}
	for _, tc := range []struct {
		principal     string
		wantForbidden bool
	}{{"plugin", true}, {"agent:coder", true}, {"aux", false}} {
		srv := &api.Server{}
		if !tc.wantForbidden {
			srv.Handle("provider.setup", func(_ context.Context, principal string, _ json.RawMessage) (any, *errs.Error) {
				return map[string]any{"ok": true, "key_set": true}, nil
			})
		}
		conn := dialAPIEndpoint(t, startHTTPServer(t, tc.principal, srv))
		r := sendRPC(t, conn, bufio.NewReader(conn), map[string]any{"jsonrpc": "2.0", "id": 1, "method": "provider.setup", "params": params})
		conn.Close()
		if tc.wantForbidden {
			if r.Error == nil || r.Error.Data.Code != "E_FORBIDDEN" {
				t.Fatalf("provider.setup as %s = %+v, want E_FORBIDDEN", tc.principal, r.Error)
			}
			continue
		}
		if r.Error != nil {
			t.Fatalf("provider.setup as aux failed: %+v", r.Error)
		}
	}
	// Unconfigured server returns E_UNAVAILABLE, never "unknown method".
	srv := &api.Server{}
	conn := dialAPIEndpoint(t, startHTTPServer(t, "aux", srv))
	defer conn.Close()
	r := sendRPC(t, conn, bufio.NewReader(conn), map[string]any{"jsonrpc": "2.0", "id": 2, "method": "provider.setup", "params": params})
	if r.Error == nil || r.Error.Data.Code != "E_UNAVAILABLE" {
		t.Fatalf("unconfigured provider.setup = %+v, want E_UNAVAILABLE", r.Error)
	}
}
