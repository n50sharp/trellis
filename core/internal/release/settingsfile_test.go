// The core renames the settings file aux.toml to auxiliary.toml when no older agent part can come back.
// Design: docs/v1.5.0/ax13-linux-folders.md 5.9 (and L6, L9, L10).
package release

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// settingsMachine is a release root with its settings folder inside it, as %ProgramData%\Trellis is laid out.
type settingsMachine struct {
	t         *testing.T
	root, dir string
	logged    []string
}

func newSettingsMachine(t *testing.T) *settingsMachine {
	t.Helper()
	root := t.TempDir()
	m := &settingsMachine{t: t, root: root, dir: filepath.Join(root, "auxconf")}
	if err := os.MkdirAll(m.dir, 0o755); err != nil {
		t.Fatal(err)
	}
	return m
}

// slots writes state.json: the version of each slot, which one is current, and whether it is still on trial.
func (m *settingsMachine) slots(current, a, b string, trial bool) {
	m.t.Helper()
	st := State{Current: current, LKG: current, Slots: SlotsState{
		A: SlotState{Version: a, Status: SlotActive},
		B: SlotState{Version: b, Status: SlotIdle},
	}}
	if trial {
		until := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
		st.ProbationUntil = &until
		if current == SlotB {
			st.Slots.B.Status = SlotProbation
		} else {
			st.Slots.A.Status = SlotProbation
		}
	}
	raw, err := json.Marshal(st)
	if err != nil {
		m.t.Fatal(err)
	}
	p := filepath.Join(m.root, "auxiliary", "state.json")
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		m.t.Fatal(err)
	}
	if err := os.WriteFile(p, raw, 0o644); err != nil {
		m.t.Fatal(err)
	}
}

// write and read go through literalName, so a Windows that reads aux.toml as a device still writes a file.
func (m *settingsMachine) write(name, text string) {
	m.t.Helper()
	if err := os.WriteFile(literalName(filepath.Join(m.dir, name)), []byte(text), 0o644); err != nil {
		m.t.Fatal(err)
	}
}

// files is "name=text" of every settings file there is.
func (m *settingsMachine) files() string {
	m.t.Helper()
	var out []string
	for _, name := range []string{"aux.toml", "auxiliary.toml"} {
		if b, err := os.ReadFile(literalName(filepath.Join(m.dir, name))); err == nil {
			out = append(out, name+"="+string(b))
		}
	}
	return strings.Join(out, " ")
}

func (m *settingsMachine) rename() {
	RenameSettingsFile(m.root, m.dir, func(f string, a ...any) { m.logged = append(m.logged, fmt.Sprintf(f, a...)) })
}

func TestSettingsFileIsRenamedOnlyWhenNoOlderAgentPartCanRun(t *testing.T) {
	for _, tc := range []struct {
		name          string
		current, a, b string
		trial         bool
		want          bool
	}{
		{"1.5.0 and no trial", SlotA, "1.5.0", "1.4.7", false, true},
		{"a newer one in slot b", SlotB, "1.4.7", "1.6.0", false, true},
		{"a trial is running", SlotA, "1.5.0", "1.4.7", true, false},
		{"the active part is 1.4.7", SlotA, "1.4.7", "1.5.0", false, false},
		{"the current slot is b, a 1.4.7", SlotB, "1.5.0", "1.4.7", false, false},
		{"a pre-release of 1.5.0", SlotA, "1.5.0-rc1", "", false, false},
		{"a version nobody can read", SlotA, "dev", "", false, false},
		{"nothing is active", "", "1.5.0", "1.5.0", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newSettingsMachine(t)
			m.slots(tc.current, tc.a, tc.b, tc.trial)
			m.write("aux.toml", "x=1")
			m.rename()
			want, lines := "aux.toml=x=1", 0
			if tc.want {
				want, lines = "auxiliary.toml=x=1", 1
			}
			if got := m.files(); got != want {
				t.Fatalf("files = %q, want %q", got, want)
			}
			if len(m.logged) != lines {
				t.Fatalf("log = %q, want %d line(s)", m.logged, lines)
			}
			if tc.want && !(strings.Contains(m.logged[0], "aux.toml") && strings.Contains(m.logged[0], "auxiliary.toml")) {
				t.Fatalf("the log line must name both files: %q", m.logged[0])
			}
		})
	}
}

func TestSettingsFileNothingToRename(t *testing.T) {
	for _, tc := range []struct {
		name  string
		files map[string]string
		want  string
	}{
		{"both are there", map[string]string{"aux.toml": "old", "auxiliary.toml": "new"}, "aux.toml=old auxiliary.toml=new"},
		{"no file", nil, ""},
		{"only the new one", map[string]string{"auxiliary.toml": "new"}, "auxiliary.toml=new"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newSettingsMachine(t)
			m.slots(SlotA, "1.5.0", "", false)
			for name, text := range tc.files {
				m.write(name, text)
			}
			m.rename()
			if got := m.files(); got != tc.want {
				t.Fatalf("files = %q, want %q", got, tc.want)
			}
			if len(m.logged) != 0 {
				t.Fatalf("log = %q, want none", m.logged)
			}
		})
	}
}

func TestSettingsFileStaysWithoutASlotsState(t *testing.T) {
	m := newSettingsMachine(t)
	m.write("aux.toml", "x=1")
	m.rename()
	if got := m.files(); got != "aux.toml=x=1" || len(m.logged) != 0 {
		t.Fatalf("files = %q, log = %q", got, m.logged)
	}
}

// A rename that fails says so in one line and leaves the file.
func TestSettingsFileRenameThatFailsIsLogged(t *testing.T) {
	m := newSettingsMachine(t)
	m.slots(SlotA, "1.5.0", "", false)
	m.write("aux.toml", "x=1")
	real := literalName
	literalName = func(p string) string {
		if filepath.Base(p) == "auxiliary.toml" {
			return filepath.Join(filepath.Dir(p), "no-such-folder", "auxiliary.toml")
		}
		return real(p)
	}
	t.Cleanup(func() { literalName = real })
	m.rename()
	literalName = real
	if got := m.files(); got != "aux.toml=x=1" {
		t.Fatalf("files = %q", got)
	}
	if len(m.logged) != 1 || !strings.Contains(m.logged[0], "not renamed") {
		t.Fatalf("log = %q, want one line that says it was not renamed", m.logged)
	}
}

// The old name is opened through literalName: a system that reads aux.toml as a device needs another form of the path.
func TestSettingsFileOldNameIsOpenedInItsLiteralForm(t *testing.T) {
	m := newSettingsMachine(t)
	m.slots(SlotA, "1.5.0", "", false)
	stand := filepath.Join(m.dir, "stands-for-aux.toml")
	if err := os.WriteFile(stand, []byte("x=1"), 0o644); err != nil {
		t.Fatal(err)
	}
	real := literalName
	literalName = func(p string) string {
		if filepath.Base(p) == "aux.toml" {
			return stand
		}
		return real(p)
	}
	t.Cleanup(func() { literalName = real })
	m.rename()
	literalName = real
	if got := m.files(); got != "auxiliary.toml=x=1" {
		t.Fatalf("files = %q, log = %q", got, m.logged)
	}
}

func TestLiteralPath(t *testing.T) {
	for _, tc := range []struct{ goos, in, want string }{
		{"windows", `C:\ProgramData\Trellis\auxconf\aux.toml`, `\\?\C:\ProgramData\Trellis\auxconf\aux.toml`},
		{"windows", `\\?\C:\ProgramData\Trellis\auxconf\aux.toml`, `\\?\C:\ProgramData\Trellis\auxconf\aux.toml`},
		{"linux", "/etc/trellis/aux/aux.toml", "/etc/trellis/aux/aux.toml"},
	} {
		if got := literalPath(tc.goos, tc.in); got != tc.want {
			t.Errorf("literalPath(%q, %q) = %q, want %q", tc.goos, tc.in, got, tc.want)
		}
	}
}

// A core with a release root of its own (a test, a rig, a user install) never renames the system's file.
func TestSettingsFileOfAnotherCoreIsLeftAlone(t *testing.T) {
	m := newSettingsMachine(t)
	m.slots(SlotA, "1.5.0", "", false)
	m.dir = t.TempDir() // not under m.root
	m.write("aux.toml", "x=1")
	m.rename()
	if got := m.files(); got != "aux.toml=x=1" || len(m.logged) != 0 {
		t.Fatalf("files = %q, log = %q", got, m.logged)
	}
	if !ownSettings(systemRoot, filepath.Join(SystemSettings, "aux")) || !ownSettings(systemRoot, filepath.Join(SystemSettings, "auxiliary")) {
		t.Fatal("the Linux system core must own /etc/trellis")
	}
	if ownSettings(m.root, filepath.Join(SystemSettings, "aux")) {
		t.Fatal("a core with another root must not own /etc/trellis")
	}
}
