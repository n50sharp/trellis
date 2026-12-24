package backup

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/vault"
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

// newMinion builds an overlord state (only for its pin and owner key) and a minion state pinned to it: role
// minion, highest epoch 5, and the overlord's owner.pub copied in as the one fleet owner key (what
// `trellisd backup set-key` does). It returns the minion state dir, the owner private key file and the pin.
func newMinion(t *testing.T, root string) (string, string, realm.Pin) {
	t.Helper()
	ctx := context.Background()
	ost := filepath.Join(root, "overlord")
	os.MkdirAll(ost, 0o755)
	ol, err := ledger.Open(filepath.Join(ost, "ledger.db"), "n_over")
	if err != nil {
		t.Fatal(err)
	}
	id, err := realm.CreateOnce(ctx, ost, "n_over", ol)
	ol.Close()
	if err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(root, "owner.key")
	if _, err := InitKey(ost, key, false); err != nil {
		t.Fatal(err)
	}
	pinFile := filepath.Join(root, "pin.json")
	if err := realm.Export(pinFile, id, "nodekey:o", "100.64.0.1:4222", "over"); err != nil {
		t.Fatal(err)
	}
	st := filepath.Join(root, "minion")
	os.MkdirAll(st, 0o755)
	ml, err := ledger.Open(filepath.Join(st, "ledger.db"), "n_min")
	if err != nil {
		t.Fatal(err)
	}
	defer ml.Close()
	ps, err := realm.Install(st, pinFile, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ps.Observe(5); err != nil {
		t.Fatal(err)
	}
	if err := realm.SetRole(ctx, st, realm.RoleMinion, "admin", "test", false, ml); err != nil {
		t.Fatal(err)
	}
	os.MkdirAll(filepath.Join(st, "backup"), 0o755)
	if err := os.WriteFile(filepath.Join(st, "backup", "owner.pub"), mustRead(filepath.Join(ost, "backup", "owner.pub")), 0o644); err != nil {
		t.Fatal(err)
	}
	return st, key, ps.Pin()
}

// bk1a (bk0 Evidence 10): a minion backs itself up and a restore keeps it a minion with its pin and highest
// epoch, writes no realm key and needs no --bump-epoch (a minion has no epoch of its own to bump).
func TestMinionRoundTrip(t *testing.T) {
	root := t.TempDir()
	t.Setenv("TRELLIS_AUX_CONFIG", filepath.Join(root, "auxconf"))
	t.Setenv("TRELLIS_AUX_STATE", filepath.Join(root, "auxstate"))
	st, key, pin := newMinion(t, root)
	OpenOwnLedger = true
	t.Cleanup(func() { OpenOwnLedger = false })
	res, err := Run(st, RunParams{Target: filepath.Join(root, "tgt")})
	if err != nil || !res.OK {
		t.Fatalf("minion backup: %v %+v", err, res)
	}
	var man map[string]any
	if err := json.Unmarshal(mustRead(filepath.Join(res.Dir, "manifest.json")), &man); err != nil || man["role"] != "minion" || man["v"] != float64(1) {
		t.Fatalf("manifest role %v v %v (%v)", man["role"], man["v"], err)
	}
	if _, err := os.Stat(filepath.Join(res.Dir, "core", "realm.key.enc")); err == nil {
		t.Fatal("minion backup holds a realm key")
	}
	wantSeq, wantHash := headOf(t, filepath.Join(res.Dir, "core", "ledger.db"))
	fresh := filepath.Join(root, "fresh")
	if _, err := Restore(RestoreConfig{Dir: res.Dir, StateDir: fresh, KeyFile: key, AuxState: filepath.Join(root, "auxstate2")}); err != nil {
		t.Fatalf("minion restore: %v", err)
	}
	if role, err := realm.LoadRole(fresh); err != nil || role != realm.RoleMinion {
		t.Fatalf("restored role = %q, %v; want minion (a minion restored as overlord is a second overlord)", role, err)
	}
	ps, err := realm.OpenPinStore(fresh)
	if err != nil {
		t.Fatalf("pin after restore: %v", err)
	}
	if ps.Pin() != pin || ps.Highest() != 5 {
		t.Fatalf("pin after restore: %+v highest %d; want %+v highest 5", ps.Pin(), ps.Highest(), pin)
	}
	if _, err := os.Stat(filepath.Join(fresh, realm.Dir, realm.RealmKeyFile)); err == nil {
		t.Fatal("minion restore wrote a realm key")
	}
	if _, err := realm.LoadIdentity(fresh); err == nil {
		t.Fatal("minion restore wrote a realm identity")
	}
	if seq, h := headOf(t, filepath.Join(fresh, "ledger.db")); seq != wantSeq || h != wantHash {
		t.Fatalf("minion ledger head %d %s, want %d %s (no event may follow the backup's head before bk1c's sync)", seq, h, wantSeq, wantHash)
	}
}

// bk1a (bk0 Evidence 9): vault secrets survive a restore, sealed to the owner key (never a plain value in the
// backup), and the backup does not touch the live vault.
func TestVaultSurvivesRestore(t *testing.T) {
	root := t.TempDir()
	t.Setenv("TRELLIS_AUX_CONFIG", filepath.Join(root, "auxconf"))
	t.Setenv("TRELLIS_AUX_STATE", filepath.Join(root, "auxstate"))
	st := filepath.Join(root, "state")
	os.MkdirAll(st, 0o755)
	l, _ := ledger.Open(filepath.Join(st, "ledger.db"), "n_test")
	if _, err := realm.CreateOnce(context.Background(), st, "n_test", l); err != nil {
		t.Fatal(err)
	}
	l.Close()
	v, err := vault.Open(st)
	if err != nil {
		t.Fatal(err)
	}
	secrets := []struct {
		scope, name, value, user string
		agents                   []string
	}{
		{"node", "openai_key", "sk-live-0001-aaaa", "core:test", nil},
		{"node", "slack_bot", "xoxb-live-0003-cccc", "agent:beta", []string{"beta"}},
		{"agent:alpha", "gh_token", "ghp-live-0002-bbbb", "agent:alpha", nil},
	}
	for _, s := range secrets {
		if err := v.Put(s.scope, s.name, []byte(s.value), "admin", s.agents...); err != nil {
			t.Fatal(err)
		}
	}
	if err := v.Put("node", "old_key", []byte("revoked-0004"), "admin"); err != nil {
		t.Fatal(err)
	}
	if err := v.Revoke("node", "old_key", "admin"); err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(root, "owner.key")
	if _, err := InitKey(st, key, false); err != nil {
		t.Fatal(err)
	}
	OpenOwnLedger = true
	t.Cleanup(func() { OpenOwnLedger = false })
	res, err := Run(st, RunParams{Target: filepath.Join(root, "tgt")})
	if err != nil || !res.OK {
		t.Fatalf("run: %v %+v", err, res)
	}
	for _, m := range v.List("") {
		if m.LastUsed != nil {
			t.Fatalf("backup marked %s/%s used in the live vault", m.Scope, m.Name)
		}
	}
	filepath.WalkDir(res.Dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			for _, s := range secrets {
				if bytes.Contains(mustRead(p), []byte(s.value)) {
					t.Errorf("plain secret %s in backup file %s", s.name, p)
				}
			}
		}
		return nil
	})
	fresh := filepath.Join(root, "fresh")
	if _, err := Restore(RestoreConfig{Dir: res.Dir, StateDir: fresh, KeyFile: key, AuxState: filepath.Join(root, "auxstate"), BumpEpoch: true}); err != nil {
		t.Fatal(err)
	}
	rv, err := vault.Open(fresh)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range secrets {
		got, err := rv.Use(s.scope, s.name, s.user, "test", "")
		if err != nil || string(got) != s.value {
			t.Fatalf("secret %s/%s after restore: %q, %v", s.scope, s.name, got, err)
		}
	}
	for _, m := range rv.List("") {
		if m.Name == "slack_bot" && (len(m.Agents) != 1 || m.Agents[0] != "beta") {
			t.Fatalf("slack_bot agents after restore: %v", m.Agents)
		}
		if m.Name == "old_key" {
			t.Fatal("a revoked secret came back")
		}
	}
}

// v1.5.0: a backup made before the rename (aux/config, aux/state) still restores.
func TestRestoreOldNames(t *testing.T) {
	st := newState(t)
	root := t.TempDir()
	src, dst := givenDirs(root, "src"), givenDirs(root, "dst")
	conf := map[string]string{"aux.toml": "old=1\n", "agents/alpha.toml": "a"}
	state := map[string]string{"skills/s1.md": "s", "team.json": "{}"}
	writeFiles(t, src.AuxConfig, conf)
	writeFiles(t, src.AuxState, state)
	key := filepath.Join(root, "owner.key")
	if _, err := InitKey(st, key, false); err != nil {
		t.Fatal(err)
	}
	res, err := Run(st, RunParams{Target: filepath.Join(root, "tgt"), Dirs: src})
	if err != nil || !res.OK {
		t.Fatalf("run: %v %+v", err, res)
	}

	// Give the backup the old names, in its folders and its manifest; one that already has them stays as it is.
	if _, err := os.Stat(filepath.Join(res.Dir, "auxiliary")); err == nil {
		if err := os.Rename(filepath.Join(res.Dir, "auxiliary"), filepath.Join(res.Dir, "aux")); err != nil {
			t.Fatal(err)
		}
		var m Manifest
		if err := json.Unmarshal(mustRead(filepath.Join(res.Dir, "manifest.json")), &m); err != nil {
			t.Fatal(err)
		}
		for i, f := range m.Files {
			if rest, ok := strings.CutPrefix(f.Path, "auxiliary/"); ok {
				m.Files[i].Path = "aux/" + rest
			}
		}
		b, err := json.Marshal(m)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(res.Dir, "manifest.json"), b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	wantFiles(t, filepath.Join(res.Dir, "aux", "config"), conf)
	wantFiles(t, filepath.Join(res.Dir, "aux", "state"), state)

	if _, err := Restore(RestoreConfig{Dir: res.Dir, StateDir: filepath.Join(root, "fresh"), KeyFile: key, BumpEpoch: true,
		AuxConfig: dst.AuxConfig, AuxState: dst.AuxState, CoreConfig: dst.CoreConfig, Homes: dst.Homes}); err != nil {
		t.Fatal(err)
	}
	wantFiles(t, dst.AuxConfig, conf)
	wantFiles(t, dst.AuxState, state)
}

// bk1a (restore order step 3): a wrong owner key stops the restore before anything is written: no state dir,
// and the aux dirs (config and state, .db files included) stay as they were. Both roles.
func TestWrongKeyWritesNothing(t *testing.T) {
	for _, role := range []string{"overlord", "minion"} {
		t.Run(role, func(t *testing.T) {
			var st, key, root string
			if role == "minion" {
				root = t.TempDir()
				st, key, _ = newMinion(t, root)
			} else {
				st = newState(t)
				root = filepath.Dir(filepath.Dir(st))
				key = filepath.Join(root, "owner.key")
				if _, err := InitKey(st, key, false); err != nil {
					t.Fatal(err)
				}
			}
			auxConf, auxSt := filepath.Join(root, "auxconf"), filepath.Join(root, "auxstate")
			t.Setenv("TRELLIS_AUX_CONFIG", auxConf)
			t.Setenv("TRELLIS_AUX_STATE", auxSt)
			OpenOwnLedger = true
			t.Cleanup(func() { OpenOwnLedger = false })
			res, err := Run(st, RunParams{Target: filepath.Join(root, "tgt")})
			if err != nil || !res.OK {
				t.Fatalf("%s backup: %v %+v", role, err, res)
			}
			os.MkdirAll(filepath.Join(auxConf, "agents"), 0o755)
			os.WriteFile(filepath.Join(auxConf, "agents", "a.toml"), []byte("live"), 0o644)
			os.MkdirAll(auxSt, 0o755)
			os.WriteFile(filepath.Join(auxSt, "node.db"), []byte("live"), 0o644)
			other := filepath.Join(root, "other.key")
			if _, err := InitKey(filepath.Join(root, "ost"), other, false); err != nil {
				t.Fatal(err)
			}
			fresh := filepath.Join(root, "fresh")
			_, err = Restore(RestoreConfig{Dir: res.Dir, StateDir: fresh, KeyFile: other, AuxState: auxSt, BumpEpoch: true})
			if err == nil || !strings.Contains(err.Error(), "owner key does not open this backup") {
				t.Fatalf("wrong key: %v", err)
			}
			if _, err := os.Stat(fresh); err == nil {
				t.Fatal("wrong key wrote the state dir")
			}
			for _, p := range []string{filepath.Join(auxConf, "agents", "a.toml"), filepath.Join(auxSt, "node.db")} {
				if string(mustRead(p)) != "live" {
					t.Fatalf("wrong key changed %s", p)
				}
			}
		})
	}
}
