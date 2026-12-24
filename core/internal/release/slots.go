package release

// Where the agent part lives, under the new folder name (auxiliary) or the old one (aux). Design:
// docs/v1.5.0/ax13-linux-folders.md 5.2 and docs/v1.5.0/ax0-installed-folder-and-installer.md 4.1. This file only
// looks: it makes, moves and removes nothing. No other product line joins these folder names by hand.

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

const (
	newAgentDir = "auxiliary"
	oldAgentDir = "aux"

	// The parents of the agent folders on a Linux system install.
	systemRoot     = "/var/lib/trellis"
	SystemSettings = "/etc/trellis"
	SystemRun      = "/run/trellis"
)

// SlotsDir is the folder with a, b, state.json and current: the new one when it holds state.json, else the old one
// when it holds state.json (a machine that has not moved yet), else the new one (a new machine).
func SlotsDir(root string) string {
	dir := filepath.Join(root, newAgentDir)
	if old := filepath.Join(root, oldAgentDir); !exists(filepath.Join(dir, "state.json")) && exists(filepath.Join(old, "state.json")) {
		return old
	}
	return dir
}

// Places are the folders of the agent part on Linux.
type Places struct{ Slots, State, Settings, Run string }

// PlacesOf finds each place by its own rule, so a half-done move still resolves. root is the release root, settings
// and run are the parents of the settings and the socket folder. The sockets follow the slots, because the old
// starter always pairs old slots with old sockets.
func PlacesOf(root, settings, run string) Places {
	slots := SlotsDir(root)
	conf := filepath.Join(settings, newAgentDir)
	if old := filepath.Join(settings, oldAgentDir); !holdsFile(conf) && exists(old) {
		conf = old
	}
	return Places{Slots: slots, State: filepath.Join(slots, "state"), Settings: conf, Run: filepath.Join(run, filepath.Base(slots))}
}

// SystemPlaces are the places for a core with this state dir ("" = the system one).
func SystemPlaces(stateDir string) Places {
	root := systemRoot
	if stateDir != "" {
		root = filepath.Dir(filepath.Clean(stateDir))
	}
	return PlacesOf(root, SystemSettings, SystemRun)
}

// PaneSocket and CanvasSocket are what the core dials unless it is told otherwise.
func (p Places) PaneSocket() string   { return filepath.Join(p.Run, "pane.sock") }
func (p Places) CanvasSocket() string { return filepath.Join(p.Run, "canvas.sock") }

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// holdsFile reports whether dir holds a file at any depth: folders alone, made by hand, must not hide real settings.
func holdsFile(dir string) bool {
	found := errors.New("found")
	return filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			return found
		}
		return nil // an unreadable folder holds nothing we could use
	}) == found
}
