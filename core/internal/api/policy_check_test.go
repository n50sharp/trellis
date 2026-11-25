package api_test

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/policy"
)

// Entry test (spec 013): policy.check and policy.versions over the real api server.
func TestPolicyCheckAndVersionsOverAPI(t *testing.T) {
	pol := filepath.Join("..", "..", "..", "policy")
	policy.PackagedDir = pol
	def, err := os.ReadFile(filepath.Join(pol, "default.cedar"))
	if err != nil {
		t.Fatal(err)
	}
	sock, _, _, cleanup := startTestServer(t, func(api.Peer) (string, error) { return "aux", nil })
	defer cleanup()
	conn := dialAPIEndpoint(t, sock)
	defer conn.Close()
	r := bufio.NewReader(conn)
	call := func(id int, method string, params map[string]any, out any) {
		t.Helper()
		resp := sendRPC(t, conn, r, map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
		if resp.Error != nil {
			t.Fatalf("%s: %+v", method, resp.Error)
		}
		if err := json.Unmarshal(resp.Result, out); err != nil {
			t.Fatal(err)
		}
	}
	var chk policy.CheckResult
	call(1, "policy.check", map[string]any{"policies": string(def) + "\n@id(\"x\") forbid (principal, action == Action::\"fs.write\", resource);\n"}, &chk)
	if chk.OK || len(chk.Golden.Flipped) == 0 {
		t.Fatalf("check = %+v", chk)
	}
	call(2, "policy.check", map[string]any{"policies": string(def)}, &chk)
	if !chk.OK {
		t.Fatalf("clean check = %+v", chk)
	}
	var v policy.VersionsResult
	call(3, "policy.versions", map[string]any{"version": "0"}, &v)
	if v.Current.Version != "0" || len(v.Versions) != 1 || v.Files["policies"] != string(def) {
		t.Fatalf("versions = %+v", v)
	}
}
