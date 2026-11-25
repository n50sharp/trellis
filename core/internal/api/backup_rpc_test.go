package api_test

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/backup"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
)

// Entry test: backup.run and backup.status over the real api server (spec 013 E23-S01).
func TestBackupRunAndStatusOverRPC(t *testing.T) {
	st := t.TempDir()
	w, err := ledger.Open(filepath.Join(st, "ledger.db"), "n-test01")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	if _, err := realm.CreateOnce(context.Background(), st, "n-test01", w); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TRELLIS_AUX_CONFIG", filepath.Join(st, "noaux"))
	if _, err := backup.InitKey(st, filepath.Join(t.TempDir(), "k"), false); err != nil {
		t.Fatal(err)
	}
	backup.Ledger = w
	t.Cleanup(func() { backup.Ledger = nil })

	sock := testAPIEndpoint(t)
	srv := &api.Server{Ledger: w, Policy: testPolicyEngine(t), NodeID: "n-test01", Role: "overlord",
		Principal: func(api.Peer) (string, error) { return "aux", nil }, Tail: api.TailConfig{StateDir: st}}
	ln, err := api.Listen(sock)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	defer func() {
		cancel()
		ln.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
		}
	}()
	conn := dialAPIEndpoint(t, sock)
	defer conn.Close()
	r := bufio.NewReader(conn)

	target := filepath.Join(t.TempDir(), "tgt")
	resp := sendRPC(t, conn, r, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "backup.run", "params": map[string]any{"target": target}})
	if resp.Error != nil {
		t.Fatalf("backup.run: %+v", resp.Error)
	}
	var res backup.RunResult
	if err := json.Unmarshal(resp.Result, &res); err != nil || !res.OK || res.Integrity != "ok" {
		t.Fatalf("result %s %v", resp.Result, err)
	}
	if _, err := os.Stat(filepath.Join(res.Dir, "manifest.json")); err != nil {
		t.Fatal(err)
	}
	resp = sendRPC(t, conn, r, map[string]any{"jsonrpc": "2.0", "id": 2, "method": "backup.status", "params": map[string]any{}})
	var s backup.StatusResult
	if err := json.Unmarshal(resp.Result, &s); err != nil || s.Last["backup_id"] != res.BackupID || s.KeyFP == nil {
		t.Fatalf("status %s %v", resp.Result, err)
	}
	if seq, _ := w.Head(); seq < 2 {
		t.Fatalf("backup_run not appended through the serve ledger (head %d)", seq)
	}
}
