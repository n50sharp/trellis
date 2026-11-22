package fleet

import (
	"encoding/json"
	"io/fs"
	"testing"
)

// schema/v1/fleet/join.json (spec 007 design decision 2): each $defs entry parses with the
// fleet schema subset and accepts or refuses sample bodies.
func TestJoinSchema(t *testing.T) {
	raw, err := fs.ReadFile(schemaFS, "schema/join.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Defs map[string]json.RawMessage `json:"$defs"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	defs := map[string]*schemaNode{}
	for _, name := range []string{"request", "signature_header", "response", "credential"} {
		n, err := parseSchema(doc.Defs[name])
		if err != nil || doc.Defs[name] == nil {
			t.Fatalf("$defs.%s: %v", name, err)
		}
		defs[name] = n
	}
	cred := `{"v":1,"node_id":"m1","tailnet_key":"nodekey:ab","node_pub":"00ff","scopes":["view","pause_kill"],` +
		`"realm":"r1","epoch":1,"issued_at":"2026-11-22T00:00:00Z","expires":"2026-11-22T01:00:00Z","sig":"c2ln"}`
	good := map[string]string{
		"request": `{"v":1,"node_pub":"00ff","hostname":"h","os":"linux","arch":"amd64","versions":{"core":"0.7.0"},` +
			`"nonce":"n1","ts":"2026-11-22T00:00:00Z","invite":"inv"}`,
		"signature_header": `{"name":"Trellis-Signature","value":"c2ln"}`,
		"response":         `{"outcome":"approve","reason":"invite valid","node_id":"m1","scopes":["view","pause_kill"],"credential":` + cred + `}`,
		"credential":       cred,
	}
	for name, body := range good {
		if err := validatePayload(defs[name], []byte(body)); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	bad := map[string]string{
		"request":  `{"v":1,"node_pub":"00ff","hostname":"h","os":"plan9","arch":"amd64","versions":{"core":"0.7.0"},"nonce":"n1","ts":"t"}`,
		"response": `{"outcome":"maybe","reason":"x"}`,
	}
	for name, body := range bad {
		if err := validatePayload(defs[name], []byte(body)); err == nil {
			t.Errorf("%s: accepted a bad body", name)
		}
	}
}
