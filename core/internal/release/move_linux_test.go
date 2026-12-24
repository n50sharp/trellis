// The core gives the old agent folders their new names at a start, or leaves everything as it was.
// Design: docs/v1.5.0/ax13-linux-folders.md 5.4 (conditions C1 to C4, steps 1 to 5).
package release

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

// tree is every path under a folder with its mode and content.
type tree map[string]string

// oldMachine is a Linux system install of 1.4.x in a temp folder (lib, etc, run, bin, sbin), with systemd played by the
// systemctl method: load, active and file are what it says about the unit, stopLeaves is the state after a stop.
type oldMachine struct {
	t     *testing.T
	dir   string
	mover folderMover

	load, active, file, start, stopLeaves string
	systemdErr                            error

	before   tree     // the disk when the last move began
	recorded int      // the ledger events of the moves before it
	asked    int      // systemctl calls of any kind
	calls    []string // the ones that are not show
	logged   []string
}

const (
	callStop  = "stop trellis-aux.service"
	callStart = "start --no-block trellis-aux.service"
)

func newOldMachine(t *testing.T) *oldMachine {
	t.Helper()
	m := &oldMachine{t: t, dir: t.TempDir(), load: "loaded", active: "active", file: "enabled", stopLeaves: "inactive"}
	m.start = m.at("sbin/trellis-aux-run")
	writeSlots(t, m.at("lib/aux"), "1.4.7")
	for name, text := range map[string]string{
		"lib/aux/a/release.json":     "slot a",
		"lib/aux/state/skills/x":     "a skill",
		"lib/core/core.txt":          "the core's own",
		"etc/aux/agents/one.toml":    "an agent",
		"etc/core.toml":              "core settings",
		"run/aux/pane.sock":          "left over",
		"run/core/aux.sock":          "the core's socket",
		"bin/trellisd":               "the core",
		"sbin/trellis-aux-run":       linuxStarter14,
		"sbin/something-else-of-his": "not ours",
	} {
		m.put(name, text, 0o644)
	}
	m.chmod("sbin/trellis-aux-run", 0o755)
	m.chmod("etc/aux", 0o750)
	m.mover = folderMover{
		stateDir: m.at("lib/core"), root: m.at("lib"), settings: m.at("etc"), run: m.at("run"), bin: m.at("bin"),
		systemctl: m.systemctl,
		now:       (&fakeClock{now: time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)}).Now,
		ledger:    openTestLedger(t, t.TempDir()),
		logf:      func(f string, a ...any) { m.logged = append(m.logged, fmt.Sprintf(f, a...)) },
	}
	return m
}

func (m *oldMachine) systemctl(ctx context.Context, args ...string) (string, error) {
	m.asked++
	if args[len(args)-1] != "trellis-aux.service" {
		m.t.Errorf("systemctl %q is not about trellis-aux.service", args)
	}
	if limit, ok := ctx.Deadline(); !ok || time.Until(limit) > 20*time.Second {
		m.t.Errorf("systemctl %q may take longer than 20 seconds", args)
	}
	if args[0] != "show" {
		m.calls = append(m.calls, strings.Join(args, " "))
	}
	if m.systemdErr != nil {
		return "", m.systemdErr
	}
	switch args[0] {
	case "show":
		if m.load == "not-found" {
			return "LoadState=not-found\nActiveState=inactive\nUnitFileState=\n", nil
		}
		return fmt.Sprintf("LoadState=%s\nActiveState=%s\nUnitFileState=%s\n"+
			"ExecStart={ path=%[4]s ; argv[]=%[4]s ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n",
			m.load, m.active, m.file, m.start), nil
	case "stop":
		m.wantTree(m.before) // the agent part has its files open until here
		m.active = m.stopLeaves
	case "start":
		m.active = "activating"
	default:
		m.t.Errorf("unexpected systemctl %q", args)
	}
	return "", nil
}

func (m *oldMachine) at(name string) string { return filepath.Join(m.dir, filepath.FromSlash(name)) }

func (m *oldMachine) must(err error) {
	m.t.Helper()
	if err != nil {
		m.t.Fatal(err)
	}
}

func (m *oldMachine) put(name, text string, mode os.FileMode) {
	m.t.Helper()
	m.must(os.MkdirAll(filepath.Dir(m.at(name)), 0o755))
	m.must(os.WriteFile(m.at(name), []byte(text), mode))
}

func (m *oldMachine) chmod(name string, mode os.FileMode) {
	m.t.Helper()
	m.must(os.Chmod(m.at(name), mode))
}

func (m *oldMachine) tree() tree {
	m.t.Helper()
	got := tree{}
	m.must(filepath.WalkDir(m.dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		st, err := d.Info()
		if err != nil {
			return err
		}
		var text []byte
		if !d.IsDir() {
			if text, err = os.ReadFile(p); err != nil {
				return err
			}
		}
		rel, err := filepath.Rel(m.dir, p)
		got[filepath.ToSlash(rel)] = st.Mode().String() + " " + string(text)
		return err
	}))
	return got
}

func (m *oldMachine) wantTree(want tree) {
	m.t.Helper()
	got := m.tree()
	for _, p := range slices.Sorted(maps.Keys(want)) {
		if g, ok := got[p]; !ok {
			m.t.Errorf("%s is gone", p)
		} else if g != want[p] {
			m.t.Errorf("%s is %.200q, want %.200q", p, g, want[p])
		}
	}
	for _, p := range slices.Sorted(maps.Keys(got)) {
		if _, ok := want[p]; !ok {
			m.t.Errorf("%s should not be there", p)
		}
	}
}

// move runs one move and keeps what was on the disk and in the ledger before it.
func (m *oldMachine) move() {
	m.t.Helper()
	m.before, m.recorded, m.calls, m.logged = m.tree(), len(m.movedEvents()), nil, nil
	m.mover.move(context.Background())
}

func (m *oldMachine) wantCalls(want ...string) {
	m.t.Helper()
	if !slices.Equal(m.calls, want) {
		m.t.Errorf("systemctl was asked %q, want %q", m.calls, want)
	}
}

func (m *oldMachine) movedEvents() []ledger.Event {
	m.t.Helper()
	return slices.DeleteFunc(readLedgerEvents(m.t, m.mover.ledger), func(e ledger.Event) bool { return e.Kind != events.KindReleaseFoldersMoved })
}

// wantRecorded checks that the last move wrote one ledger event, with only these old folders in it.
func (m *oldMachine) wantRecorded(moved ...string) {
	m.t.Helper()
	paths := []string{}
	for _, old := range moved {
		paths = append(paths, m.at(old))
	}
	evs := m.movedEvents()[m.recorded:]
	if len(evs) != 1 {
		m.t.Fatalf("%d new ledger events, want one", len(evs))
	}
	var payload map[string][]string
	if err := json.Unmarshal(evs[0].Payload, &payload); err != nil || len(payload) != 1 || !slices.Equal(payload["moved"], paths) {
		m.t.Errorf("ledger payload %s (err=%v), want only moved = %q", evs[0].Payload, err, paths)
	}
}

// renamed is the disk before the last move with these old folders under the new name and, with newStarter, the new
// start file.
func (m *oldMachine) renamed(newStarter bool, moved ...string) tree {
	want := tree{}
	for p, v := range m.before {
		for _, old := range moved {
			if rest, ok := strings.CutPrefix(p+"/", old+"/"); ok {
				p = path.Join(path.Dir(old), "auxiliary", rest)
			}
		}
		want[p] = v
	}
	if newStarter {
		want["sbin/trellis-aux-run"] = "-rwxr-xr-x " + LinuxStarter
		want["sbin/trellis-aux-run.bak-20261224"] = "-rw-r--r-- " + linuxStarter14
	}
	return want
}

// wantMoved checks a finished move: the folders are renamed, the old socket folder is gone, all else is as it was.
func (m *oldMachine) wantMoved(newStarter bool, moved ...string) {
	m.t.Helper()
	want := m.renamed(newStarter, moved...)
	maps.DeleteFunc(want, func(p, _ string) bool { return p == "run/aux" || strings.HasPrefix(p, "run/aux/") })
	m.wantTree(want)
	if !slices.Equal(m.logged, []string{"agent folders: moved"}) {
		m.t.Errorf("logged %q", m.logged)
	}
	m.wantRecorded(moved...)
}

// wantNotMoved checks a move that did nothing: the disk is as it was, and one log line says why.
func (m *oldMachine) wantNotMoved(calls []string, reasons ...string) {
	m.t.Helper()
	m.wantTree(m.before)
	m.wantCalls(calls...)
	if len(m.logged) != 1 || !strings.HasPrefix(m.logged[0], "agent folders: not moved: ") {
		m.t.Fatalf("logged %q, want one line that says it did not move", m.logged)
	}
	for _, r := range reasons {
		if !strings.Contains(m.logged[0], r) {
			m.t.Errorf("logged %q, want %q in it", m.logged[0], r)
		}
	}
	if evs := m.movedEvents(); len(evs) != 0 {
		m.t.Errorf("%d ledger events for no move", len(evs))
	}
}

func TestMovesAll(t *testing.T) {
	m := newOldMachine(t)
	m.move()
	m.mover.startAgentPart(context.Background())
	m.wantCalls(callStop, callStart) // the stop itself checks that the disk is still the old one

	m.logged = m.logged[:1] // the second line is about the start
	m.wantMoved(true, "lib/aux", "etc/aux")

	m.active = "active"
	m.move()
	m.wantTree(m.before)
	m.wantCalls()
	if len(m.logged) != 1 || !strings.HasPrefix(m.logged[0], "agent folders: not moved: ") || len(m.movedEvents()) != 1 {
		t.Errorf("the second move logged %q, %d ledger events in all", m.logged, len(m.movedEvents()))
	}
}

func TestKeptOldCoreBlocks(t *testing.T) {
	const sig = `{"v":1,"kind":"core","name":"trellisd","version":%q}`
	for _, tc := range []struct{ name, core, sig, reason string }{
		{"signature says 1.4.7", "a core", fmt.Sprintf(sig, "1.4.7"), "1.4.7"},
		{"it answers 1.4.7", "#!/bin/sh\n[ \"$*\" = version ] && echo 'trellisd 1.4.7 (x)'\n", "", "1.4.7"},
		{"it answers nothing", "#!/bin/sh\n", "", "does not say its version"},
		{"it cannot run", "a core", "", "does not say its version"},
		{"signature says 1.5.0", "a core", fmt.Sprintf(sig, "1.5.0"), ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newOldMachine(t)
			m.put("bin/trellisd.lkg", tc.core, 0o755)
			if tc.sig != "" {
				m.put("bin/trellisd.lkg.sig.json", tc.sig, 0o644)
			}
			m.move()
			if tc.reason == "" {
				m.wantMoved(true, "lib/aux", "etc/aux")
			} else {
				m.wantNotMoved(nil, m.at("bin/trellisd.lkg"), tc.reason)
			}
		})
	}
}

func TestHandMadeStarterBlocks(t *testing.T) {
	for _, tc := range []struct{ name, text string }{ // no text: no file
		{"another file with other text", "#!/bin/sh\nexec node /srv/mine.js\n"},
		{"one byte more", linuxStarter14 + "\n"},
		{"a very big file", linuxStarter14 + strings.Repeat("#", 1<<20)},
		{"a missing file", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newOldMachine(t) // its own trellis-aux-run stays there: the file the unit names counts
			m.start = m.at("sbin/mine")
			if tc.text != "" {
				m.put("sbin/mine", tc.text, 0o755)
			}
			m.move()
			m.wantNotMoved(nil, m.start)
			if !strings.HasSuffix(m.logged[0], "which Kheira did not write: run linux-agent-part.sh once") {
				t.Errorf("logged %q, want it to end with what to do", m.logged[0])
			}
		})
	}
}

func TestAgentPartWillNotStop(t *testing.T) {
	m := newOldMachine(t)
	m.stopLeaves = "deactivating"
	m.move()
	m.wantNotMoved([]string{callStop}, "did not stop", "deactivating")
	m.mover.startAgentPart(context.Background())
	m.wantCalls(callStop, callStart)
}

func TestResumesAfterCut(t *testing.T) {
	starter2 := func(m *oldMachine) { // step 1
		m.put("sbin/trellis-aux-run", LinuxStarter, 0o755)
		m.put("sbin/trellis-aux-run.bak-20261223", linuxStarter14, 0o644)
	}
	for _, tc := range []struct {
		name  string
		cut   func(m *oldMachine)
		moved []string
	}{
		{"after the start file", starter2, []string{"lib/aux", "etc/aux"}},
		{"after the slots", func(m *oldMachine) {
			starter2(m)
			m.must(os.Rename(m.at("lib/aux"), m.at("lib/auxiliary")))
		}, []string{"etc/aux"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newOldMachine(t)
			tc.cut(m)
			m.active = "inactive"
			m.move()
			m.wantMoved(false, tc.moved...)
			m.wantCalls()
		})
	}
}

func TestHalfMoveIsRecorded(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root may write in a read-only folder")
	}
	m := newOldMachine(t)
	m.chmod("etc", 0o555)
	t.Cleanup(func() { _ = os.Chmod(m.at("etc"), 0o755) }) // else the temp folder cannot be removed
	m.move()
	m.wantTree(m.renamed(true, "lib/aux"))
	if len(m.logged) != 1 || !strings.HasPrefix(m.logged[0], "agent folders: only "+m.at("lib/aux")+" moved") {
		t.Errorf("logged %q, want one line that names the slots folder", m.logged)
	}
	m.wantRecorded("lib/aux")

	m.chmod("etc", 0o755)
	m.move()
	m.wantMoved(false, "etc/aux")
}

func TestOtherStateDirTouchesNothing(t *testing.T) {
	m := newOldMachine(t)
	m.mover.stateDir = m.at("rig/core")
	m.move()
	m.active = "inactive" // enabled and down: a system core would start it
	m.mover.startAgentPart(context.Background())
	m.wantTree(m.before)
	if m.asked != 0 || len(m.logged) != 0 || len(m.movedEvents()) != 0 {
		t.Errorf("%d systemctl calls, logged %q, %d ledger events, want nothing", m.asked, m.logged, len(m.movedEvents()))
	}
}

func TestCoreDiedAfterRename(t *testing.T) {
	m := newOldMachine(t)
	m.move() // then this core dies: nobody started the agent part
	m.move()
	m.wantTree(m.before)
	m.wantCalls()
	m.mover.startAgentPart(context.Background())
	m.wantCalls(callStart)
}

func TestStartAgentPart(t *testing.T) {
	for _, tc := range []struct {
		load, file, active string
		cancelled, starts  bool
	}{
		{load: "loaded", file: "enabled", active: "inactive", starts: true},
		{load: "loaded", file: "enabled", active: "failed", starts: true},
		{load: "loaded", file: "enabled", active: "deactivating", starts: true},
		{load: "loaded", file: "enabled", active: "active"},
		{load: "loaded", file: "disabled", active: "inactive"},
		{load: "not-found"},
		{load: "loaded", file: "enabled", active: "inactive", cancelled: true},
	} {
		t.Run(fmt.Sprintf("%s %s %s cancelled=%v", tc.load, tc.file, tc.active, tc.cancelled), func(t *testing.T) {
			m := newOldMachine(t)
			m.load, m.file, m.active = tc.load, tc.file, tc.active
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if tc.cancelled {
				cancel()
			}
			m.mover.startAgentPart(ctx)
			if tc.starts {
				m.wantCalls(callStart)
			} else {
				m.wantCalls()
			}
		})
	}
}

func TestMovesWithoutUnit(t *testing.T) {
	m := newOldMachine(t)
	m.load = "not-found"
	m.must(os.RemoveAll(m.at("sbin")))
	m.move()
	m.wantMoved(false, "lib/aux", "etc/aux")
	m.wantCalls()
}

func TestSilentSystemdBlocks(t *testing.T) {
	m := newOldMachine(t)
	m.systemdErr = errors.New("no bus")
	m.move()
	m.wantNotMoved(nil, "no bus")
}

func TestNewFolderInTheWay(t *testing.T) {
	t.Run("it holds a file", func(t *testing.T) {
		m := newOldMachine(t)
		m.put("lib/auxiliary/a/half-copied", "x", 0o644)
		m.move()
		m.wantNotMoved(nil, m.at("lib/auxiliary"))
	})
	t.Run("it holds only empty folders", func(t *testing.T) {
		m := newOldMachine(t)
		m.must(os.MkdirAll(m.at("lib/auxiliary/a/b"), 0o755))
		m.must(os.MkdirAll(m.at("etc/auxiliary/agents"), 0o755))
		m.move()
		for p := range m.before { // they are replaced, so they are not part of what must stay
			if strings.HasPrefix(p, "lib/auxiliary") || strings.HasPrefix(p, "etc/auxiliary") {
				delete(m.before, p)
			}
		}
		m.wantMoved(true, "lib/aux", "etc/aux")
	})
	t.Run("it is the one in use", func(t *testing.T) {
		m := newOldMachine(t)
		writeSlots(t, m.at("lib/auxiliary"), "1.5.0")
		m.put("etc/auxiliary/agents/one.toml", "newer", 0o644)
		m.move()
		m.wantNotMoved(nil, m.at("lib/aux")+" is left alone", m.at("etc/aux")+" is left alone")
	})
}
