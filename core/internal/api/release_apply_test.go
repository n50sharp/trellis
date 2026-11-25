package api_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/version"
)

// Spec 013 entry test: release.apply over the real api server, signed and unsigned core artifact.
func TestReleaseApplyOverAPI(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	bin := t.TempDir()
	old := release.BinDir
	release.BinDir = func() string { return bin }
	defer func() { release.BinDir = old }()
	version.Version = "1.0.0"
	blobs, err := blob.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	put := func(b []byte) string {
		h, err := blobs.Put(bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		return h.String()
	}
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test01")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	restarted := make(chan struct{}, 1)
	srv := &api.Server{Ledger: w, Policy: testPolicyEngine(t), NodeID: "n-test01", Role: "minion", Blobs: blobs,
		Principal: func(api.Peer) (string, error) { return "aux", nil },
		Tail:      api.TailConfig{OwnerKeys: []ed25519.PublicKey{pub}, Restart: func() { restarted <- struct{}{} }}}
	sock := testAPIEndpoint(t)
	ln, err := api.Listen(sock)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = srv.Serve(ctx, ln) }()
	conn := dialAPIEndpoint(t, sock)
	defer conn.Close()
	r := bufio.NewReader(conn)

	art := []byte("core v2")
	name := "trellisd-" + runtime.GOOS + "-" + runtime.GOARCH
	call := func(sig []byte, id int) rpcResponse {
		return sendRPC(t, conn, r, map[string]any{"jsonrpc": "2.0", "id": id, "method": "release.apply", "params": map[string]any{
			"targets": []release.ApplyTarget{{Name: name, Kind: "core", Ref: put(art), SigRef: put(sig)}}}})
	}
	resp := call([]byte(`{"v":1}`), 1)
	if resp.Error == nil || resp.Error.Data.Code != errs.EBadSignature {
		t.Fatalf("unsigned: %+v", resp.Error)
	}
	if ents, _ := os.ReadDir(bin); len(ents) != 0 {
		t.Fatalf("unsigned wrote %v", ents)
	}
	m, _ := envelope.SignArtifact(envelope.ArtifactSig{V: 1, Kind: "core", Name: name, Version: "1.1.0",
		Expires: time.Now().Add(time.Hour).UTC().Format(time.RFC3339)}, art, "k1", priv)
	sig, _ := json.Marshal(m)
	resp = call(sig, 2)
	var res release.ApplyResult
	if resp.Error != nil || json.Unmarshal(resp.Result, &res) != nil || !res.Restart || res.Staged[0].Version != "1.1.0" {
		t.Fatalf("signed: %+v %s", resp.Error, resp.Result)
	}
	select {
	case <-restarted:
	case <-time.After(2 * time.Second):
		t.Fatal("no restart")
	}
	if b, _ := os.ReadFile(filepath.Join(bin, "trellisd.next")); string(b) != "core v2" {
		t.Fatalf("next = %q", b)
	}
}
