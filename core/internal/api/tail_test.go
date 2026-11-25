package api_test

import (
	"bufio"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
)

// Spec 013 entry test: each tail method is registered with its permissions and reaches its package
// through the real server. Stays green once the stubs are filled (only the unknown-method code is checked).
func TestTailMethodsRegisteredAndReachPackages(t *testing.T) {
	want := map[string][]api.PrincipalType{
		"policy.check":    {api.PermAux, api.PermAdmin},
		"policy.versions": {api.PermAux, api.PermAdmin},
		"release.apply":   {api.PermAux},
		"backup.run":      {api.PermAux, api.PermAdmin},
		"backup.status":   {api.PermAux, api.PermAdmin},
	}
	for m, perms := range want {
		got := api.MethodPermissions[m]
		if len(got) != len(perms) {
			t.Fatalf("%s permissions = %v, want %v", m, got, perms)
		}
	}
	for _, tc := range []struct {
		principal string
		forbidden bool
	}{{"agent:coder", true}, {"aux", false}} {
		sock, _, _, cleanup := startTestServer(t, func(api.Peer) (string, error) { return tc.principal, nil })
		conn := dialAPIEndpoint(t, sock)
		r := bufio.NewReader(conn)
		id := 1
		for m := range want {
			id++
			resp := sendRPC(t, conn, r, map[string]any{"jsonrpc": "2.0", "id": id, "method": m, "params": map[string]any{}})
			if tc.forbidden {
				if resp.Error == nil || resp.Error.Data.Code != errs.E_FORBIDDEN {
					t.Fatalf("%s as %s: want E_FORBIDDEN, got %+v", m, tc.principal, resp.Error)
				}
			} else if resp.Error != nil && resp.Error.Code == -32601 {
				t.Fatalf("%s as %s: unknown method", m, tc.principal)
			}
		}
		conn.Close()
		cleanup()
	}
}
