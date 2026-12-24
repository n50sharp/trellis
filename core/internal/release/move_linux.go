package release

// The core gives the old agent folders (aux) their new name (auxiliary) by itself, at a start, when it is safe.
// Design: docs/v1.5.0/ax13-linux-folders.md 5.4, conditions C1 to C4 and steps 1 to 5.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

const (
	agentUnit        = "trellis-aux.service"
	systemBin        = "/opt/trellis/bin"
	firstCoreWithNew = "1.5.0" // the first core that knows the new folder names

	// trellis-boot waits 60 s for READY; all the waits of one start together stay below that.
	agentStopWait = 20 * time.Second
	systemctlWait = 5 * time.Second
)

// folderMover holds everything the move touches, so a test can give it a temp root and its own systemctl.
type folderMover struct {
	stateDir                 string // of the core that is starting
	root, settings, run, bin string // of a system install
	systemctl                func(ctx context.Context, args ...string) (string, error)
	now                      func() time.Time
	ledger                   *ledger.Writer
	logf                     func(string, ...any)
}

func systemMover(stateDir string, w *ledger.Writer, logf func(string, ...any)) folderMover {
	return folderMover{
		stateDir: stateDir, root: systemRoot, settings: SystemSettings, run: SystemRun, bin: systemBin,
		systemctl: func(ctx context.Context, args ...string) (string, error) {
			out, err := exec.CommandContext(ctx, "systemctl", args...).Output()
			return string(out), err
		},
		now: time.Now, ledger: w, logf: logf,
	}
}

// MoveAgentFolders moves the old agent folders of a system install to their new names, or logs why it does not. Call it
// before anything reads the slots or takes a socket path: a running core keeps the paths it has resolved.
func MoveAgentFolders(ctx context.Context, stateDir string, w *ledger.Writer, logf func(string, ...any)) {
	systemMover(stateDir, w, logf).move(ctx)
}

// StartAgentPart starts the agent part of a system install when its unit is enabled and not active. It runs at every
// core start and remembers nothing, so a core that died after it stopped the agent part cannot leave it down. An owner
// who wants the agent part off disables the unit.
func StartAgentPart(ctx context.Context, stateDir string, logf func(string, ...any)) {
	systemMover(stateDir, nil, logf).startAgentPart(ctx)
}

// isSystem is false for a core with a state folder of its own (a test, a rig): it touches nothing.
func (m folderMover) isSystem() bool {
	return filepath.Clean(m.stateDir) == filepath.Join(m.root, "core")
}

func (m folderMover) move(ctx context.Context) {
	if !m.isSystem() {
		return
	}
	moved, err := m.moveAll(ctx)
	if err != nil && len(moved) == 0 {
		m.logf("agent folders: not moved: %v", err)
		return
	}
	if err != nil {
		m.logf("agent folders: only %s moved, the next start tries again: %v", strings.Join(moved, " and "), err)
	} else {
		m.logf("agent folders: moved")
	}
	rec := Manager{ledger: m.ledger, principal: "core"}
	if err := rec.appendEventLocked(events.KindReleaseFoldersMoved, map[string]any{"moved": moved}); err != nil {
		m.logf("agent folders: the move is not in the ledger: %v", err)
	}
}

// moveAll checks C1 to C4, then takes the steps. It returns the old paths that are gone.
func (m folderMover) moveAll(ctx context.Context) (moved []string, err error) {
	dirs, err := m.foldersToMove()
	if err != nil {
		return nil, err
	}
	if err := m.keptCoreKnowsNewNames(ctx); err != nil {
		return nil, err
	}
	unit, err := m.readUnit(ctx)
	if err != nil {
		return nil, err
	}
	oldStarter, err := unit.oldStarter()
	if err != nil {
		return nil, err
	}
	if err := m.stopAgentPart(ctx, unit); err != nil {
		return nil, err
	}

	if oldStarter != "" {
		if err := atomicWriteFile(oldStarter+".bak-"+m.now().Format("20060102"), []byte(linuxStarter14), 0o644); err != nil {
			return nil, err
		}
		if err := atomicWriteFile(oldStarter, []byte(LinuxStarter), 0o755); err != nil {
			return nil, err
		}
	}
	for _, old := range dirs {
		dst := newNameOf(old)
		if err := removeEmptyTree(dst); err != nil {
			return moved, err
		}
		if err := atomicReplaceFile(old, dst); err != nil { // os.Rename, then the parent folder is synced
			return moved, err
		}
		moved = append(moved, old)
	}
	// Only dead sockets: the agent part is stopped and this core has dialled nothing yet.
	if err := os.RemoveAll(filepath.Join(m.run, oldAgentDir)); err != nil {
		m.logf("agent folders: the old socket folder stays until the next machine start: %v", err)
	}
	return moved, nil
}

func newNameOf(old string) string { return filepath.Join(filepath.Dir(old), newAgentDir) }

// foldersToMove is C1: the old folders in use (slots first) whose new name is free or holds no file.
func (m folderMover) foldersToMove() ([]string, error) {
	p := PlacesOf(m.root, m.settings, m.run)
	var dirs []string
	unused := ""
	for _, dir := range []string{p.Slots, p.Settings} {
		if filepath.Base(dir) != oldAgentDir {
			if old := filepath.Join(filepath.Dir(dir), oldAgentDir); exists(old) {
				unused += fmt.Sprintf("; %s is left alone, %s is the one in use", old, dir)
			}
			continue
		}
		if dst := newNameOf(dir); holdsFile(dst) {
			return nil, fmt.Errorf("%s is in the way, it already holds files", dst)
		}
		dirs = append(dirs, dir)
	}
	if len(dirs) == 0 {
		return nil, errors.New("no old folder is in use" + unused)
	}
	return dirs, nil
}

// keptCoreKnowsNewNames is C2: a kept core from before 1.5.0 that came back would not find the moved folders.
func (m folderMover) keptCoreKnowsNewNames(ctx context.Context) error {
	kept := filepath.Join(m.bin, "trellisd.lkg")
	if _, err := os.Lstat(kept); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	v := keptCoreVersion(ctx, kept)
	if c, err := CompareVersions(v, firstCoreWithNew); err != nil {
		return fmt.Errorf("the kept core %s does not say its version", kept)
	} else if c < 0 {
		return fmt.Errorf("the kept core %s is %s and knows only the old names", kept, v)
	}
	return nil
}

// keptCoreVersion reads the version as trellis-boot does (internal/boot readVersion): the signature file, else what the
// file itself answers to `version`.
func keptCoreVersion(ctx context.Context, kept string) string {
	var sig envelope.ArtifactSig
	if b, err := os.ReadFile(kept + ".sig.json"); err == nil && json.Unmarshal(b, &sig) == nil && sig.Version != "" {
		return sig.Version
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, _ := exec.CommandContext(ctx, kept, "version").Output()
	if f := strings.Fields(string(out)); len(f) >= 2 && f[0] == "trellisd" {
		return f[1]
	}
	return ""
}

// unitState is what systemd says about trellis-aux.service.
type unitState struct {
	load, active, file string
	startFiles         []string // the program of each ExecStart
}

func (m folderMover) readUnit(ctx context.Context) (unitState, error) {
	ctx, cancel := context.WithTimeout(ctx, systemctlWait)
	defer cancel()
	out, err := m.systemctl(ctx, "show", "-p", "LoadState", "-p", "ActiveState", "-p", "UnitFileState", "-p", "ExecStart", agentUnit)
	if err != nil {
		return unitState{}, fmt.Errorf("systemd does not answer about %s: %w", agentUnit, err)
	}
	var u unitState
	for line := range strings.Lines(out) {
		switch key, val, _ := strings.Cut(strings.TrimSpace(line), "="); key {
		case "LoadState":
			u.load = val
		case "ActiveState":
			u.active = val
		case "UnitFileState":
			u.file = val
		case "ExecStart": // { path=/usr/local/sbin/trellis-aux-run ; argv[]=... ; ... }
			_, rest, _ := strings.Cut(val, "path=")
			path, _, _ := strings.Cut(rest, " ; ")
			u.startFiles = append(u.startFiles, path)
		}
	}
	if u.load == "" || u.active == "" {
		return unitState{}, fmt.Errorf("systemd does not say how %s is", agentUnit)
	}
	return u, nil
}

// stopped counts "deactivating" and "activating" as not stopped: the process may still be there, or come back.
func (u unitState) stopped() bool { return u.active == "inactive" || u.active == "failed" }

// oldStarter is C3. It returns the start file to replace, or "" when there is none to replace: no unit, or its file
// already asks the core. A start file made by hand is an error: the core never rewrites it.
func (u unitState) oldStarter() (string, error) {
	if u.load == "not-found" {
		return "", nil
	}
	if len(u.startFiles) != 1 {
		return "", fmt.Errorf("%s names no single start file: run linux-agent-part.sh once", agentUnit)
	}
	file := u.startFiles[0]
	text := ""
	if st, err := os.Stat(file); err == nil && st.Mode().IsRegular() && st.Size() < 64<<10 { // not a whole node program
		b, err := os.ReadFile(file)
		if err != nil {
			return "", err
		}
		text = string(b)
	}
	switch {
	case asksTheCore(text):
		return "", nil
	case text == linuxStarter14:
		return file, nil
	}
	return "", fmt.Errorf("%s starts %s, which Kheira did not write: run linux-agent-part.sh once", agentUnit, file)
}

// stopAgentPart is C4: the agent part has its databases open and would make the old folders again.
func (m folderMover) stopAgentPart(ctx context.Context, u unitState) error {
	if u.stopped() {
		return nil
	}
	stopCtx, cancel := context.WithTimeout(ctx, agentStopWait)
	defer cancel()
	_, _ = m.systemctl(stopCtx, "stop", agentUnit) // what counts is the state it leaves
	u, err := m.readUnit(ctx)
	if err != nil {
		return err
	}
	if !u.stopped() {
		return fmt.Errorf("the agent part did not stop within %.0f seconds, it is %s", agentStopWait.Seconds(), u.active)
	}
	return nil
}

func (m folderMover) startAgentPart(ctx context.Context) {
	if !m.isSystem() || ctx.Err() != nil {
		return
	}
	u, err := m.readUnit(ctx)
	if err != nil {
		m.logf("agent part: not started: %v", err)
		return
	}
	if (u.file != "enabled" && u.file != "enabled-runtime") || u.active == "active" {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, systemctlWait)
	defer cancel()
	if _, err := m.systemctl(ctx, "start", "--no-block", agentUnit); err != nil {
		m.logf("agent part: not started: %v", err)
		return
	}
	m.logf("agent part: it was %s, systemd was asked to start it", u.active)
}

// removeEmptyTree removes dir and the folders in it. It fails on the first thing that is not an empty folder.
func removeEmptyTree(dir string) error {
	ents, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	for _, e := range ents {
		if err := removeEmptyTree(filepath.Join(dir, e.Name())); err != nil {
			return err
		}
	}
	return os.Remove(dir)
}
