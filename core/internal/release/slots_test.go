// The slots folder is <root>/auxiliary; a machine that already has <root>/aux/state.json keeps the old one.
// Design: docs/v1.5.0/ax0-installed-folder-and-installer.md section 4.1.
package release

import (
	"bytes"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// writeSlots makes a slots folder by hand, with slot b active on version, and returns the bytes of its state.json.
func writeSlots(t *testing.T, dir, version string) []byte {
	t.Helper()
	raw := []byte(fmt.Sprintf(`{"current":"b","lkg":"b","probation_until":null,"slots":{`+
		`"a":{"bundle_hash":"","version":"","status":"idle"},"b":{"bundle_hash":"","version":%q,"status":"active"}}}`, version))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{"state.json": raw, "current": []byte("b")} {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return raw
}

// wantSlotB checks that NewManager and ReadStatus both read dir: slot b is current, on version.
func wantSlotB(t *testing.T, root, dir, version string) {
	t.Helper()
	mgr, err := NewManager(Config{Root: root})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	disk, err := ReadStatus(root)
	if err != nil {
		t.Fatalf("ReadStatus: %v", err)
	}
	for who, st := range map[string]State{"NewManager": mgr.Status(), "ReadStatus": disk} {
		if st.Current != SlotB || st.Slots.B.Version != version || st.Slots.B.Status != SlotActive {
			t.Fatalf("%s: current %q, slot b %+v, want b on %s", who, st.Current, st.Slots.B, version)
		}
	}
	if got, err := mgr.SlotDir(SlotB); err != nil || got != filepath.Join(dir, SlotB) {
		t.Fatalf("SlotDir(b) = %q (err=%v), want it under %s", got, err, dir)
	}
	if cur, err := mgr.CurrentSlot(); err != nil || cur != SlotB {
		t.Fatalf("CurrentSlot = %q (err=%v), want b", cur, err)
	}
}

func TestFreshRootUsesAuxiliary(t *testing.T) {
	root := t.TempDir()
	mgr, err := NewManager(Config{Root: root})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	dir := filepath.Join(root, "auxiliary")
	for _, name := range []string{"a", "b", "state.json"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Fatalf("new folder lacks %s: %v", name, err)
		}
	}
	if _, err := os.Lstat(filepath.Join(root, "aux")); !os.IsNotExist(err) {
		t.Fatalf("a fresh root got an aux folder (err=%v)", err)
	}
	if st, err := ReadStatus(root); err != nil || st.Current != "" || st.Slots.A.Status != SlotIdle {
		t.Fatalf("ReadStatus = %+v (err=%v)", st, err)
	}
	if got, err := mgr.SlotDir(SlotA); err != nil || got != filepath.Join(dir, "a") {
		t.Fatalf("SlotDir(a) = %q (err=%v)", got, err)
	}
}

func TestOldFolderStaysInUse(t *testing.T) {
	root := t.TempDir()
	old := filepath.Join(root, "aux")
	writeSlots(t, old, "1.4.7")
	wantSlotB(t, root, old, "1.4.7")
	if _, err := os.Lstat(filepath.Join(root, "auxiliary")); !os.IsNotExist(err) {
		t.Fatalf("an auxiliary folder was made next to the one in use (err=%v)", err)
	}
}

func TestBothFoldersNewWins(t *testing.T) {
	t.Run("both hold a state", func(t *testing.T) {
		root := t.TempDir()
		old, dir := filepath.Join(root, "aux"), filepath.Join(root, "auxiliary")
		before := writeSlots(t, old, "1.4.7")
		writeSlots(t, dir, "1.5.0")
		wantSlotB(t, root, dir, "1.5.0")
		if after, err := os.ReadFile(filepath.Join(old, "state.json")); err != nil || !bytes.Equal(after, before) {
			t.Fatalf("the old state.json changed (err=%v): %s", err, after)
		}
	})
	t.Run("an empty new folder does not count", func(t *testing.T) {
		root := t.TempDir()
		old, dir := filepath.Join(root, "aux"), filepath.Join(root, "auxiliary")
		writeSlots(t, old, "1.4.7")
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		wantSlotB(t, root, old, "1.4.7")
		if ents, err := os.ReadDir(dir); err != nil || len(ents) != 0 {
			t.Fatalf("the unused folder was written to: %v (err=%v)", ents, err)
		}
	})
}

// Slots, settings and sockets are found one by one, so a half-done move still resolves (ax13-linux-folders.md 5.2).
func TestPlacesEachByItsOwnRule(t *testing.T) {
	for _, tc := range []struct {
		name            string
		dirs, files     []string // made under the temp folder
		slots, settings string   // folder names wanted; the sockets follow the slots
	}{
		{"new slots, old settings", nil, []string{"root/auxiliary/state.json", "etc/aux/aux.toml"}, "auxiliary", "aux"},
		{"old slots, new settings", nil, []string{"root/aux/state.json", "etc/auxiliary/agents/x.toml"}, "aux", "auxiliary"},
		{"new settings hold only empty folders", []string{"etc/auxiliary/agents", "etc/aux"}, nil, "auxiliary", "aux"},
		{"nothing at all", nil, nil, "auxiliary", "auxiliary"},
		{"old settings empty, no new ones", []string{"etc/aux"}, nil, "auxiliary", "aux"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tmp := t.TempDir()
			under := func(p string) string { return filepath.Join(tmp, filepath.FromSlash(p)) }
			mkdir := func(dir string) {
				if err := os.MkdirAll(dir, 0o755); err != nil {
					t.Fatal(err)
				}
			}
			for _, d := range append([]string{"root", "etc", "run"}, tc.dirs...) {
				mkdir(under(d))
			}
			for _, f := range tc.files {
				mkdir(filepath.Dir(under(f)))
				if err := os.WriteFile(under(f), []byte("{}"), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			before := listTree(t, tmp)

			got := PlacesOf(under("root"), under("etc"), under("run"))
			slots := under("root/" + tc.slots)
			want := Places{Slots: slots, State: filepath.Join(slots, "state"), Settings: under("etc/" + tc.settings), Run: under("run/" + tc.slots)}
			if got != want {
				t.Fatalf("PlacesOf = %+v, want %+v", got, want)
			}
			if p, c := got.PaneSocket(), got.CanvasSocket(); p != filepath.Join(want.Run, "pane.sock") || c != filepath.Join(want.Run, "canvas.sock") {
				t.Fatalf("sockets %q and %q, want them in %s", p, c, want.Run)
			}
			// SystemPlaces takes the core's state folder; its settings are the real machine's, so they are not checked.
			sys := SystemPlaces(under("root/core"))
			if run := filepath.FromSlash("/run/trellis/" + tc.slots); sys.Slots != slots || sys.State != want.State || sys.Run != run {
				t.Fatalf("SystemPlaces = %+v, want slots %s and run %s", sys, slots, run)
			}
			if after := listTree(t, tmp); !slices.Equal(after, before) {
				t.Fatalf("looking changed the disk: %q, before %q", after, before)
			}
		})
	}
}

func listTree(t *testing.T, dir string) []string {
	t.Helper()
	var paths []string
	err := filepath.WalkDir(dir, func(p string, _ fs.DirEntry, err error) error {
		paths = append(paths, p)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return paths
}
