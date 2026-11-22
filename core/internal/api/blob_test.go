package api_test

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
)

func TestBlobGet(t *testing.T) {
	var principal atomic.Value
	principal.Store("admin")

	ep, _, _, bs, _, cleanup := startOpsServer(t, true, func(api.Peer) (string, error) {
		return principal.Load().(string), nil
	})
	defer cleanup()

	conn := dialOpsEndpoint(t, ep)
	defer conn.Close()
	r := bufio.NewReader(conn)

	// 1. Round-trip put via store, then blob.get as admin (canonical sha256:<hex> and bare hex, plus 0-byte and 8 MiB boundary).
	exact8MiB := make([]byte, api.MaxBlobGetBytes)
	for i := range exact8MiB {
		exact8MiB[i] = byte((i*31 + 7) & 0xff)
	}
	for _, tc := range []struct {
		name    string
		payload []byte
		bareHex bool
	}{
		{name: "transcript_text", payload: []byte("helper transcript line 1\nline 2\n")},
		{name: "empty_blob", payload: []byte{}},
		{name: "bare_hex_ref", payload: []byte(`{"audit":"export","count":3}`), bareHex: true},
		{name: "exact_8mib", payload: exact8MiB},
	} {
		h, err := bs.Put(bytes.NewReader(tc.payload))
		if err != nil {
			t.Fatalf("%s: bs.Put: %v", tc.name, err)
		}
		ref := h.String()
		if tc.bareHex {
			ref = h.Hex()
		}

		principal.Store("admin")
		resp := sendOpsRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0",
			"id":      1,
			"method":  "blob.get",
			"params":  map[string]any{"ref": ref},
		})
		if resp.Error != nil {
			t.Fatalf("%s: blob.get failed: %+v", tc.name, resp.Error)
		}
		var res api.BlobGetResult
		if err := json.Unmarshal(resp.Result, &res); err != nil {
			t.Fatalf("%s: unmarshal BlobGetResult: %v", tc.name, err)
		}
		if res.Size != len(tc.payload) {
			t.Fatalf("%s: size = %d, want %d", tc.name, res.Size, len(tc.payload))
		}
		got, err := base64.StdEncoding.DecodeString(res.Data)
		if err != nil {
			t.Fatalf("%s: decode base64: %v", tc.name, err)
		}
		if !bytes.Equal(got, tc.payload) {
			t.Fatalf("%s: decoded payload mismatch (got %d bytes, want %d)", tc.name, len(got), len(tc.payload))
		}
	}

	// 2. Malformed refs and missing/invalid params -> E_INVALID (errs.E_BAD_REQUEST).
	validHex := strings.Repeat("a", 64)
	for _, tc := range []struct {
		name   string
		params any
	}{
		{name: "nil_params", params: nil},
		{name: "empty_object", params: map[string]any{}},
		{name: "empty_ref", params: map[string]any{"ref": ""}},
		{name: "non_string_ref", params: map[string]any{"ref": 123}},
		{name: "wrong_prefix", params: map[string]any{"ref": "sha512:" + validHex}},
		{name: "uppercase_prefix", params: map[string]any{"ref": "SHA256:" + validHex}},
		{name: "uppercase_hex", params: map[string]any{"ref": "sha256:" + strings.ToUpper(validHex)}},
		{name: "uppercase_bare_hex", params: map[string]any{"ref": strings.ToUpper(validHex)}},
		{name: "short_hex", params: map[string]any{"ref": "sha256:00"}},
		{name: "short_bare_hex", params: map[string]any{"ref": strings.Repeat("a", 63)}},
		{name: "long_bare_hex", params: map[string]any{"ref": strings.Repeat("a", 65)}},
		{name: "non_hex_char", params: map[string]any{"ref": "sha256:g" + strings.Repeat("a", 63)}},
		{name: "path_traversal", params: map[string]any{"ref": "sha256:../../etc/passwd"}},
		{name: "bare_traversal", params: map[string]any{"ref": "../../etc/passwd"}},
		{name: "whitespace", params: map[string]any{"ref": " sha256:" + validHex}},
	} {
		principal.Store("admin")
		resp := sendOpsRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0",
			"id":      2,
			"method":  "blob.get",
			"params":  tc.params,
		})
		if resp.Error == nil || resp.Error.Data.Code != api.CodeInvalid {
			t.Fatalf("malformed %s: got (%s, %+v), want %s", tc.name, resp.Result, resp.Error, api.CodeInvalid)
		}
	}

	// 3. Missing blob -> E_NOT_FOUND (both canonical and bare hex).
	missingSum := sha256.Sum256([]byte("blob-does-not-exist"))
	missingHex := hex.EncodeToString(missingSum[:])
	for _, ref := range []string{"sha256:" + missingHex, missingHex} {
		principal.Store("admin")
		resp := sendOpsRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0",
			"id":      3,
			"method":  "blob.get",
			"params":  map[string]any{"ref": ref},
		})
		if resp.Error == nil || resp.Error.Data.Code != errs.E_NOT_FOUND {
			t.Fatalf("missing %q: got (%s, %+v), want E_NOT_FOUND", ref, resp.Result, resp.Error)
		}
	}

	// 4. Oversize blob (> 8 MiB) -> E_INVALID mentioning streaming transport not yet available.
	overPayload := make([]byte, api.MaxBlobGetBytes+1)
	overHash, err := bs.Put(bytes.NewReader(overPayload))
	if err != nil {
		t.Fatalf("bs.Put oversize: %v", err)
	}
	principal.Store("admin")
	overResp := sendOpsRPC(t, conn, r, map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "blob.get",
		"params":  map[string]any{"ref": overHash.String()},
	})
	if overResp.Error == nil || overResp.Error.Data.Code != api.CodeInvalid {
		t.Fatalf("oversize: got (%s, %+v), want %s", overResp.Result, overResp.Error, api.CodeInvalid)
	}
	if !strings.Contains(strings.ToLower(overResp.Error.Data.Message), "streaming") {
		t.Fatalf("oversize message %q should mention streaming transport", overResp.Error.Data.Message)
	}

	// 4b. Ranged blob.get reads > 8 MiB in chunks using offset and length.
	var reassembled []byte
	for off := int64(0); off < int64(len(overPayload)); {
		resp := sendOpsRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0",
			"id":      41,
			"method":  "blob.get",
			"params":  map[string]any{"ref": overHash.String(), "offset": off, "length": api.MaxBlobGetBytes},
		})
		if resp.Error != nil {
			t.Fatalf("ranged blob.get offset=%d: %+v", off, resp.Error)
		}
		var res api.BlobGetResult
		if err := json.Unmarshal(resp.Result, &res); err != nil {
			t.Fatal(err)
		}
		got, err := base64.StdEncoding.DecodeString(res.Data)
		if err != nil {
			t.Fatal(err)
		}
		if res.Size != len(got) || res.Size == 0 {
			t.Fatalf("ranged size=%d decoded=%d", res.Size, len(got))
		}
		reassembled = append(reassembled, got...)
		off += int64(res.Size)
	}
	if !bytes.Equal(reassembled, overPayload) {
		t.Fatalf("reassembled len=%d, want %d", len(reassembled), len(overPayload))
	}
	for _, bad := range []map[string]any{
		{"ref": overHash.String(), "offset": -1},
		{"ref": overHash.String(), "length": api.MaxBlobGetBytes + 1},
		{"ref": overHash.String(), "offset": len(overPayload) + 1},
	} {
		resp := sendOpsRPC(t, conn, r, map[string]any{"jsonrpc": "2.0", "id": 42, "method": "blob.get", "params": bad})
		if resp.Error == nil || resp.Error.Data.Code != api.CodeInvalid {
			t.Fatalf("bad range %v: got (%s, %+v)", bad, resp.Result, resp.Error)
		}
	}

	// 5. Permission row (X G P A): aux, agent, plugin/mcp, admin succeed; unknown/gate fails with E_FORBIDDEN.
	permPayload := []byte("shared-perm-check-blob")
	permHash, err := bs.Put(bytes.NewReader(permPayload))
	if err != nil {
		t.Fatalf("bs.Put perm: %v", err)
	}
	for _, p := range []string{"aux", "agent:coder", "plugin:telegram@node", "mcp:git@coder", "admin"} {
		principal.Store(p)
		resp := sendOpsRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0",
			"id":      5,
			"method":  "blob.get",
			"params":  map[string]any{"ref": permHash.String()},
		})
		if resp.Error != nil {
			t.Fatalf("principal %q allowed by MethodPermissions, got error: %+v", p, resp.Error)
		}
		var res api.BlobGetResult
		if err := json.Unmarshal(resp.Result, &res); err != nil {
			t.Fatalf("principal %q unmarshal: %v", p, err)
		}
		if res.Size != len(permPayload) {
			t.Fatalf("principal %q size = %d, want %d", p, res.Size, len(permPayload))
		}
	}
	for _, p := range []string{"gate", "guest"} {
		principal.Store(p)
		resp := sendOpsRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0",
			"id":      6,
			"method":  "blob.get",
			"params":  map[string]any{"ref": permHash.String()},
		})
		if resp.Error == nil || resp.Error.Data.Code != errs.E_FORBIDDEN {
			t.Fatalf("principal %q: got (%s, %+v), want E_FORBIDDEN", p, resp.Result, resp.Error)
		}
	}
}

func TestBlobGetUnconfiguredStore(t *testing.T) {
	ep, _, _, _, _, cleanup := startOpsServer(t, false, func(api.Peer) (string, error) {
		return "admin", nil
	})
	defer cleanup()

	conn := dialOpsEndpoint(t, ep)
	defer conn.Close()
	r := bufio.NewReader(conn)

	resp := sendOpsRPC(t, conn, r, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "blob.get",
		"params":  map[string]any{"ref": "sha256:" + strings.Repeat("0", 64)},
	})
	if resp.Error == nil || resp.Error.Data.Code != errs.E_UNAVAILABLE {
		t.Fatalf("unconfigured store: got (%s, %+v), want E_UNAVAILABLE", resp.Result, resp.Error)
	}
}
