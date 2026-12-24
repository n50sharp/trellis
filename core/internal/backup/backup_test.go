package backup

import (
	"context"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/release"
)

// NewTestState builds <tmp>/trellis/state with a ledger, registry, realm, a blob and a policy version.
func newState(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	st := filepath.Join(root, "trellis", "state")
	if err := os.MkdirAll(st, 0o755); err != nil {
		t.Fatal(err)
	}
	l, err := ledger.Open(filepath.Join(st, "ledger.db"), "n_test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := realm.CreateOnce(context.Background(), st, "n_test", l); err != nil {
		t.Fatal(err)
	}
	l.Close()
	r, err := registry.Open(st)
	if err != nil {
		t.Fatal(err)
	}
	r.Close()
	os.MkdirAll(filepath.Join(st, "blobs", "ab"), 0o755)
	os.WriteFile(filepath.Join(st, "blobs", "ab", "cd"), []byte("blob"), 0o644)
	os.MkdirAll(filepath.Join(st, "policy", "versions", "1"), 0o755)
	os.WriteFile(filepath.Join(st, "policy", "versions", "1", "meta.json"), []byte("{}"), 0o644)
	aux := filepath.Join(root, "aux")
	os.MkdirAll(aux, 0o755)
	os.WriteFile(filepath.Join(aux, "aux.toml"), []byte("x=1\n"), 0o644)
	t.Setenv("TRELLIS_AUX_CONFIG", aux)
	return st
}

func TestRunVerifyKeepAndKey(t *testing.T) {
	OpenOwnLedger = true
	t.Cleanup(func() { OpenOwnLedger = false })
	st := newState(t)
	if _, err := Run(st, RunParams{}); err == nil || !strings.Contains(err.Error(), "no owner backup key: run trellisd backup init-key --out <file>") {
		t.Fatalf("want no-key error, got %v", err)
	}
	keyFile := filepath.Join(t.TempDir(), "owner.key")
	fp, err := InitKey(st, keyFile, false)
	if err != nil || fp == "" {
		t.Fatal(fp, err)
	}
	if _, err := InitKey(st, keyFile, false); err == nil {
		t.Fatal("init-key replaced an existing key without --force")
	}
	target := t.TempDir()
	tick := time.Date(2026, 11, 25, 10, 0, 0, 0, time.UTC)
	now = func() time.Time { tick = tick.Add(time.Second); return tick }
	t.Cleanup(func() { now = time.Now })
	var res RunResult
	for i := 0; i < 4; i++ {
		if res, err = Run(st, RunParams{Target: target, Keep: 2}); err != nil || !res.OK || res.Integrity != "ok" {
			t.Fatalf("run %d: %+v %v", i, res, err)
		}
	}
	ents, _ := os.ReadDir(target)
	if len(ents) != 2 {
		t.Fatalf("keep=2 left %d backups", len(ents))
	}
	for _, f := range []string{"core/ledger.db", "core/registry.db", "core/realm/realm_id", "core/realm/epoch", "core/blobs/ab/cd", "policy/versions/1/meta.json", "auxiliary/config/aux.toml", "core/realm.key.enc"} {
		if _, err := os.Stat(filepath.Join(res.Dir, filepath.FromSlash(f))); err != nil {
			t.Fatalf("missing %s: %v", f, err)
		}
	}
	priv, _ := os.ReadFile(keyFile)
	pk, _ := ParsePrivate(priv)
	enc, _ := os.ReadFile(filepath.Join(res.Dir, "core", "realm.key.enc"))
	plain, err := Open(pk, enc)
	orig, _ := os.ReadFile(filepath.Join(st, "realm", "realm.key"))
	if err != nil || string(plain) != string(orig) {
		t.Fatalf("realm key does not round-trip: %v", err)
	}
	if _, err := os.Stat(filepath.Join(res.Dir, "core", "realm", "realm.key")); err == nil {
		t.Fatal("plain realm key was backed up")
	}
	s, _ := Status(st)
	if s.Last["backup_id"] != res.BackupID || s.KeyFP == nil || *s.KeyFP != fp {
		t.Fatalf("status %+v", s)
	}
	w, _ := ledger.Open(filepath.Join(st, "ledger.db"), "n_test")
	evs, _ := w.Read(1, 100)
	w.Close()
	n := 0
	for _, e := range evs {
		if e.Kind == "backup_run" {
			n++
		}
	}
	if n != 4 {
		t.Fatalf("backup_run events = %d, want 4", n)
	}
	if err := Verify(res.Dir); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(res.Dir, "core", "blobs", "ab", "cd")
	os.WriteFile(p, []byte("bloc"), 0o644)
	if err := Verify(res.Dir); err == nil {
		t.Fatal("flipped byte verified")
	}
}

// TestMain points every default dir outside the state dir at a temp dir, so no test reads or writes this machine's
// install (bk0 Evidence 11: a restore with the env on the live aux config would delete it). Tests that need a dir set
// it themselves.
func TestMain(m *testing.M) {
	tmp, err := os.MkdirTemp("", "backup-test-dirs-")
	if err != nil {
		panic(err)
	}
	defaultCoreConfig = func() string { return filepath.Join(tmp, "config") }
	defaultHomes = func() string { return filepath.Join(tmp, "agents") }
	linuxPlaces = func(st string) release.Places {
		return release.PlacesOf(filepath.Dir(st), filepath.Join(tmp, "etc"), filepath.Join(tmp, "run"))
	}
	os.Setenv("TRELLIS_AUX_CONFIG", filepath.Join(tmp, "auxconf"))
	os.Setenv("TRELLIS_AUX_STATE", filepath.Join(tmp, "auxstate"))
	code := m.Run()
	os.RemoveAll(tmp)
	os.Exit(code)
}

func writeFiles(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for rel, body := range files {
		p := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// bk1a step 2: core config, aux config, learned skills and aux state files, and the agents' skills and notes go into the
// backup; the aux databases, .bak copies, browser profiles (O4) and checkpoints do not. A restore writes them back
// into the dirs it is given and touches neither the env's aux dirs nor this machine's defaults (bk0 Evidence 11).
func TestRestoreUsesGivenDirs(t *testing.T) {
	OpenOwnLedger = true
	t.Cleanup(func() { OpenOwnLedger = false })
	st := newState(t)
	root := t.TempDir()
	src := Dirs{AuxConfig: filepath.Join(root, "src", "auxconf"), AuxState: filepath.Join(root, "src", "auxstate"),
		CoreConfig: filepath.Join(root, "src", "config"), Homes: filepath.Join(root, "src", "agents")}
	writeFiles(t, src.AuxConfig, map[string]string{"agents/alpha.toml": "a", "models.toml": "m"})
	writeFiles(t, src.AuxState, map[string]string{"skills/s1.md": "s", "realm-skills/r.md": "r", "team.json": "{}", "node.db": "x", "mission.db-wal": "x"})
	writeFiles(t, src.CoreConfig, map[string]string{"core.toml": "c", "egress.toml": "e", "owner-keys.json": "[]", "core.toml.bak": "old"})
	writeFiles(t, src.Homes, map[string]string{"alpha/skills/k.md": "k", "alpha/notes/n.md": "n", "alpha/panes/cookie": "c", "alpha/checkpoints/c1": "c"})
	key := filepath.Join(root, "owner.key")
	if _, err := InitKey(st, key, false); err != nil {
		t.Fatal(err)
	}
	res, err := Run(st, RunParams{Target: filepath.Join(root, "tgt"), Dirs: src})
	if err != nil || !res.OK {
		t.Fatalf("run: %v %+v", err, res)
	}
	saved := []string{"auxiliary/config/agents/alpha.toml", "auxiliary/config/models.toml", "auxiliary/state/skills/s1.md", "auxiliary/state/realm-skills/r.md",
		"auxiliary/state/team.json", "core/config/core.toml", "core/config/egress.toml", "core/config/owner-keys.json",
		"agents/alpha/skills/k.md", "agents/alpha/notes/n.md", "core/vault.enc", "core/realm.key.enc"}
	for _, f := range saved {
		if _, err := os.Stat(filepath.Join(res.Dir, filepath.FromSlash(f))); err != nil {
			t.Errorf("backup misses %s", f)
		}
	}
	for _, f := range []string{"auxiliary/state/node.db", "auxiliary/state/mission.db-wal", "core/config/core.toml.bak", "agents/alpha/panes/cookie", "agents/alpha/checkpoints/c1"} {
		if _, err := os.Stat(filepath.Join(res.Dir, filepath.FromSlash(f))); err == nil {
			t.Errorf("backup holds %s", f)
		}
	}

	// The env names "live" aux dirs; the restore is given others and must leave the live ones alone.
	live := filepath.Join(root, "live")
	writeFiles(t, live, map[string]string{"auxconf/agents/live.toml": "live", "auxstate/node.db": "live"})
	t.Setenv("TRELLIS_AUX_CONFIG", filepath.Join(live, "auxconf"))
	t.Setenv("TRELLIS_AUX_STATE", filepath.Join(live, "auxstate"))
	dst := Dirs{AuxConfig: filepath.Join(root, "dst", "auxconf"), AuxState: filepath.Join(root, "dst", "auxstate"),
		CoreConfig: filepath.Join(root, "dst", "config"), Homes: filepath.Join(root, "dst", "agents")}
	writeFiles(t, dst.AuxState, map[string]string{"node.db": "stale", "fleet.db-shm": "stale"})
	writeFiles(t, dst.Homes, map[string]string{"alpha/skills/new-since.md": "x", "alpha/panes/keep": "p"})
	fresh := filepath.Join(root, "fresh")
	if _, err := Restore(RestoreConfig{Dir: res.Dir, StateDir: fresh, KeyFile: key, BumpEpoch: true,
		AuxConfig: dst.AuxConfig, AuxState: dst.AuxState, CoreConfig: dst.CoreConfig, Homes: dst.Homes}); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"auxconf/agents/alpha.toml", "auxconf/models.toml", "auxstate/skills/s1.md", "auxstate/realm-skills/r.md", "auxstate/team.json",
		"config/core.toml", "config/egress.toml", "config/owner-keys.json", "agents/alpha/skills/k.md", "agents/alpha/notes/n.md", "agents/alpha/panes/keep"} {
		if _, err := os.Stat(filepath.Join(root, "dst", filepath.FromSlash(f))); err != nil {
			t.Errorf("restore did not write %s", f)
		}
	}
	for _, f := range []string{"auxstate/node.db", "auxstate/fleet.db-shm", "agents/alpha/skills/new-since.md"} {
		if _, err := os.Stat(filepath.Join(root, "dst", filepath.FromSlash(f))); err == nil {
			t.Errorf("restore left %s", f)
		}
	}
	for _, f := range []string{"auxconf/agents/live.toml", "auxstate/node.db"} {
		if string(mustRead(filepath.Join(live, filepath.FromSlash(f)))) != "live" {
			t.Errorf("restore touched the env's %s", f)
		}
	}
}

// givenDirs are the four dirs under <root>/<name>, so a run or a restore that gets them reads no default.
func givenDirs(root, name string) Dirs {
	return Dirs{AuxConfig: filepath.Join(root, name, "auxconf"), AuxState: filepath.Join(root, name, "auxstate"),
		CoreConfig: filepath.Join(root, name, "config"), Homes: filepath.Join(root, name, "agents")}
}

// wantFiles checks that dir holds every named file with its content.
func wantFiles(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for rel, body := range files {
		got, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(rel)))
		if err != nil || string(got) != body {
			t.Errorf("%s: got %q (%v), want %q", rel, got, err, body)
		}
	}
}

// v1.5.0: agent settings and state sit under auxiliary/ in a new backup; no folder and no manifest path is called aux.
func TestBackupHasNoFolderCalledAux(t *testing.T) {
	st := newState(t)
	root := t.TempDir()
	src, dst := givenDirs(root, "src"), givenDirs(root, "dst")
	conf := map[string]string{"auxiliary.toml": "new=1\n", "aux.toml": "old=1\n", "agents/alpha.toml": "a"}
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
	if err := filepath.WalkDir(res.Dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.IsDir() && d.Name() == "aux" {
			t.Errorf("backup holds a folder called aux: %s", p)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	wantFiles(t, filepath.Join(res.Dir, "auxiliary", "config"), conf)
	wantFiles(t, filepath.Join(res.Dir, "auxiliary", "state"), state)

	var m Manifest
	if err := json.Unmarshal(mustRead(filepath.Join(res.Dir, "manifest.json")), &m); err != nil {
		t.Fatal(err)
	}
	if m.V != 1 {
		t.Errorf("manifest v = %d, want 1", m.V)
	}
	for _, f := range m.Files {
		if slices.Contains(strings.Split(f.Path, "/"), "aux") {
			t.Errorf("manifest path %s has an aux segment", f.Path)
		}
	}

	if _, err := Restore(RestoreConfig{Dir: res.Dir, StateDir: filepath.Join(root, "fresh"), KeyFile: key, BumpEpoch: true,
		AuxConfig: dst.AuxConfig, AuxState: dst.AuxState, CoreConfig: dst.CoreConfig, Homes: dst.Homes}); err != nil {
		t.Fatal(err)
	}
	wantFiles(t, dst.AuxConfig, conf)
	wantFiles(t, dst.AuxState, state)
}

// wantDirs checks the agent settings and state dirs that goos gets for this state dir.
func wantDirs(t *testing.T, goos, stateDir, what, conf, state string) {
	t.Helper()
	if got := auxConfigDir(goos, stateDir); got != conf {
		t.Errorf("%s: settings dir %q, want %q", what, got, conf)
	}
	if got := auxStateDir(goos, stateDir); got != state {
		t.Errorf("%s: state dir %q, want %q", what, got, state)
	}
}

func mkdirs(t *testing.T, dirs ...string) {
	t.Helper()
	for _, d := range dirs {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

// v1.5.0: the Windows defaults are the installed folders auxconf and auxstate; the old ones only while the new are not
// there; a set variable wins.
func TestWindowsDefaultsAreTheInstalledFolders(t *testing.T) {
	pd := t.TempDir()
	t.Setenv("ProgramData", pd)
	t.Setenv("TRELLIS_AUX_CONFIG", "")
	t.Setenv("TRELLIS_AUX_STATE", "")
	root := filepath.Join(pd, "Trellis")
	st := filepath.Join(root, "state")
	conf, state := filepath.Join(root, "auxconf"), filepath.Join(root, "auxstate")
	oldConf, oldState := filepath.Join(root, "config", "aux"), filepath.Join(root, "aux", "state")
	check := func(what, wantConf, wantState string) {
		t.Helper()
		wantDirs(t, "windows", st, what, wantConf, wantState)
		if got := DefaultAuxConfig("windows", st); got != wantConf {
			t.Errorf("%s: DefaultAuxConfig %q, want %q", what, got, wantConf)
		}
	}
	check("nothing on disk", conf, state)
	mkdirs(t, oldConf, oldState)
	check("only the old folders", oldConf, oldState)
	mkdirs(t, conf, state)
	check("both", conf, state)

	set, setState := filepath.Join(pd, "set-conf"), filepath.Join(pd, "set-state")
	t.Setenv("TRELLIS_AUX_CONFIG", set)
	t.Setenv("TRELLIS_AUX_STATE", setState)
	wantDirs(t, "windows", st, "variables set", set, setState)
}

// v1.5.0: the Linux defaults are the release's places (release/slots.go): a machine that has not moved keeps the old
// ones.
func TestLinuxDefaultsFollowTheMove(t *testing.T) {
	tmp := t.TempDir()
	root, etc := filepath.Join(tmp, "lib"), filepath.Join(tmp, "etc")
	was := linuxPlaces
	t.Cleanup(func() { linuxPlaces = was })
	linuxPlaces = func(st string) release.Places {
		return release.PlacesOf(filepath.Dir(st), etc, filepath.Join(tmp, "run"))
	}
	t.Setenv("TRELLIS_AUX_CONFIG", "")
	t.Setenv("TRELLIS_AUX_STATE", "")
	st := filepath.Join(root, "state")
	check := func(what, conf, state string) {
		t.Helper()
		wantDirs(t, "linux", st, what, conf, state)
		if got := DefaultAuxConfig("linux", st); got != conf {
			t.Errorf("%s: DefaultAuxConfig %q, want %q", what, got, conf)
		}
		if runtime.GOOS == "linux" { // resolve takes this machine's OS and must pass the state dir through
			if d := (Dirs{}).resolve(st); d.AuxConfig != conf || d.AuxState != state {
				t.Errorf("%s: resolve gives %q and %q, want %q and %q", what, d.AuxConfig, d.AuxState, conf, state)
			}
		}
	}
	check("new machine", filepath.Join(etc, "auxiliary"), filepath.Join(root, "auxiliary", "state"))
	writeFiles(t, tmp, map[string]string{"etc/aux/aux.toml": "x", "lib/aux/state.json": "{}"})
	check("unmoved machine", filepath.Join(etc, "aux"), filepath.Join(root, "aux", "state"))
	writeFiles(t, tmp, map[string]string{"etc/auxiliary/auxiliary.toml": "x", "lib/auxiliary/state.json": "{}"})
	check("moved machine", filepath.Join(etc, "auxiliary"), filepath.Join(root, "auxiliary", "state"))
}

// bk1a step 2: `backup set-key` gives every machine the one fleet owner key; a backup made there opens with that
// owner's private key.
func TestSetKey(t *testing.T) {
	root := t.TempDir()
	key := filepath.Join(root, "owner.key")
	fp, err := InitKey(filepath.Join(root, "overlord"), key, false)
	if err != nil {
		t.Fatal(err)
	}
	pub := filepath.Join(root, "overlord", "backup", "owner.pub")
	st := filepath.Join(root, "minion")
	if got, err := SetKey(st, pub, false); err != nil || got != fp {
		t.Fatalf("set-key: %q %v, want %s", got, err, fp)
	}
	if got, err := SetKey(st, pub, false); err != nil || got != fp {
		t.Fatalf("same key again: %q %v", got, err)
	}
	if string(mustRead(filepath.Join(st, "backup", "owner.pub"))) != string(mustRead(pub)) {
		t.Fatal("owner.pub not installed")
	}
	if _, err := InitKey(filepath.Join(root, "other"), filepath.Join(root, "other.key"), false); err != nil {
		t.Fatal(err)
	}
	otherPub := filepath.Join(root, "other", "backup", "owner.pub")
	if _, err := SetKey(st, otherPub, false); err == nil || !strings.Contains(err.Error(), "--force") {
		t.Fatalf("another key without --force: %v", err)
	}
	if _, err := SetKey(st, key, true); err == nil {
		t.Fatal("a private key file was accepted as the public key")
	}
	if s, _ := Status(st); s.KeyFP == nil || *s.KeyFP != fp {
		t.Fatalf("status key %v, want %s", s.KeyFP, fp)
	}
	if _, err := SetKey(st, otherPub, true); err != nil {
		t.Fatal(err)
	}
}
