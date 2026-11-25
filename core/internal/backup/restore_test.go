package backup

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
)

// headOf is the seq and hash of the newest event in a ledger.
func headOf(t *testing.T, path string) (int64, string) {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var seq int64
	var h string
	if err := db.QueryRow(`SELECT seq, hash FROM events ORDER BY seq DESC LIMIT 1`).Scan(&seq, &h); err != nil {
		t.Fatal(err)
	}
	return seq, h
}

func TestRestore(t *testing.T) {
	root := t.TempDir()
	t.Setenv("TRELLIS_AUX_CONFIG", filepath.Join(root, "noaux"))
	st := filepath.Join(root, "state")
	os.MkdirAll(st, 0o755)
	l, _ := ledger.Open(filepath.Join(st, "ledger.db"), "n_test")
	id, err := realm.CreateOnce(context.Background(), st, "n_test", l)
	if err != nil {
		t.Fatal(err)
	}
	l.Close()
	key := filepath.Join(root, "owner.key")
	if _, err := InitKey(st, key, false); err != nil {
		t.Fatal(err)
	}
	OpenOwnLedger = true
	res, err := Run(st, RunParams{Target: filepath.Join(root, "tgt")})
	if err != nil || !res.OK {
		t.Fatalf("run: %v %+v", err, res)
	}
	wantSeq, wantHash := headOf(t, filepath.Join(res.Dir, "core", "ledger.db"))
	realmKey := mustRead(filepath.Join(st, realm.Dir, realm.RealmKeyFile))
	cfg := RestoreConfig{Dir: res.Dir, StateDir: filepath.Join(root, "new"), KeyFile: key}

	if _, err := Restore(cfg); err == nil || !strings.Contains(err.Error(), "--bump-epoch") {
		t.Fatalf("no bump: %v", err)
	}
	if _, err := os.Stat(cfg.StateDir); err == nil {
		t.Fatal("refused restore wrote the state dir")
	}
	cfg.BumpEpoch = true
	cfg.Lock = func() (io.Closer, error) { return nil, errors.New("held by serve") }
	if _, err := Restore(cfg); err == nil || !strings.Contains(err.Error(), "held by serve") {
		t.Fatalf("lock: %v", err)
	}
	cfg.Lock = nil
	other := filepath.Join(root, "other.key")
	if _, err := InitKey(filepath.Join(root, "ost"), other, false); err != nil {
		t.Fatal(err)
	}
	bad := cfg
	bad.KeyFile = other
	if _, err := Restore(bad); err == nil {
		t.Fatal("wrong owner key accepted")
	}
	if _, err := os.Stat(cfg.StateDir); err == nil {
		t.Fatal("wrong key wrote the state dir")
	}

	auxSt := filepath.Join(root, "auxstate")
	os.MkdirAll(auxSt, 0o755)
	os.WriteFile(filepath.Join(auxSt, "node.db"), []byte("stale"), 0o600)
	t.Setenv("TRELLIS_AUX_STATE", auxSt)
	r, err := Restore(cfg)
	if _, e := os.Stat(filepath.Join(auxSt, "node.db")); e == nil {
		t.Fatal("aux projection db survived a restore with no --aux-state")
	}
	if err != nil {
		t.Fatal(err)
	}
	if r.EpochTo <= id.Epoch() || r.EpochTo != r.EpochFrom+1 {
		t.Fatalf("epochs %+v", r)
	}
	if got := mustRead(filepath.Join(cfg.StateDir, realm.Dir, realm.RealmKeyFile)); string(got) != string(realmKey) {
		t.Fatal("realm key not restored")
	}
	if role, err := realm.LoadRole(cfg.StateDir); err != nil || role != realm.RoleOverlord {
		t.Fatalf("restored role = %q, %v; want overlord (the node would start as an unpinned minion)", role, err)
	}
	nid, err := realm.LoadIdentity(cfg.StateDir)
	if err != nil || nid.Epoch() != r.EpochTo || nid.RealmID() != id.RealmID() {
		t.Fatalf("identity %v %v", nid, err)
	}
	db, _ := sql.Open("sqlite", filepath.Join(cfg.StateDir, "ledger.db"))
	defer db.Close()
	var gotHash, prev string
	if err := db.QueryRow(`SELECT hash FROM events WHERE seq = ?`, wantSeq).Scan(&gotHash); err != nil || gotHash != wantHash {
		t.Fatalf("ledger head not preserved: %q want %q (%v)", gotHash, wantHash, err)
	}
	if err := db.QueryRow(`SELECT prev_hash FROM events WHERE seq = ?`, wantSeq+1).Scan(&prev); err != nil || prev != wantHash {
		t.Fatalf("restore_done not chained on the head: %q (%v)", prev, err)
	}
	var kind string
	if err := db.QueryRow(`SELECT kind FROM events ORDER BY seq DESC LIMIT 1`).Scan(&kind); err != nil || kind != "restore_done" {
		t.Fatalf("last event %q %v", kind, err)
	}

	// A minion that saw epoch EpochTo fences the old overlord's epoch.
	seal := id.Sealer()
	old, _ := seal(envelope.Envelope{Kind: "realm.announce"})
	pin := filepath.Join(root, "pin.json")
	if err := realm.Export(pin, id, "nodekey:x", "100.64.0.1:4222", "h1"); err != nil {
		t.Fatal(err)
	}
	ps, err := realm.Install(filepath.Join(root, "minion"), pin, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ps.Observe(r.EpochTo); err != nil {
		t.Fatal(err)
	}
	if got := ps.Fence(old); got != realm.ReasonStaleEpoch {
		t.Fatalf("fence old epoch: %q", got)
	}
}
