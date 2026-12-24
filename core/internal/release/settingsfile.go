package release

// The core gives the settings file aux.toml its new name, auxiliary.toml, once no agent part that knows only the old
// name can run on the machine again. Design: docs/v1.5.0/ax13-linux-folders.md 5.9 (and L6, L9, L10).

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const (
	newSettingsFile       = "auxiliary.toml"
	oldSettingsFile       = "aux.toml"
	firstAgentWithNewFile = "1.5.0" // the first agent part that reads the new name
)

// RenameSettingsFile renames aux.toml in the settings folder dir of the core whose release root is root. It does so
// only when the active agent part is 1.5.0 or newer and no trial runs: from then on no older agent part comes back.
// With both files there nothing is renamed. It logs one line when it renamed or could not; it changes nothing else.
func RenameSettingsFile(root, dir string, logf func(string, ...any)) {
	if !ownSettings(root, dir) || !agentReadsNewName(root) {
		return
	}
	was, file := literalName(filepath.Join(dir, oldSettingsFile)), literalName(filepath.Join(dir, newSettingsFile))
	_, err := os.Lstat(was)
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	if err == nil {
		switch _, err = os.Lstat(file); {
		case err == nil:
			return // the new one is read, and the old one is the owner's to delete
		case errors.Is(err, os.ErrNotExist):
			err = atomicReplaceFile(was, file)
		}
	}
	if err != nil {
		logf("settings file: %s in %s was not renamed to %s: %v", oldSettingsFile, dir, newSettingsFile, err)
		return
	}
	logf("settings file: %s is now called %s, in %s", oldSettingsFile, newSettingsFile, dir)
}

// ownSettings keeps a core that a test or a rig starts with a root of its own away from the system's settings (design
// 5.4, N7). The settings folder is inside the release root (Windows), or it is /etc/trellis and the root is the system's.
func ownSettings(root, dir string) bool {
	root = filepath.Clean(root)
	if root == systemRoot && filepath.Dir(dir) == SystemSettings {
		return true
	}
	rel, err := filepath.Rel(root, dir)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// agentReadsNewName is true when the slots say that the active agent part is 1.5.0 or newer and not on trial. Whatever
// cannot be read counts as false.
func agentReadsNewName(root string) bool {
	st, err := ReadStatus(root)
	if err != nil || st.ProbationUntil != nil {
		return false
	}
	var slot SlotState
	switch st.Current {
	case SlotA:
		slot = st.Slots.A
	case SlotB:
		slot = st.Slots.B
	}
	c, err := CompareVersions(slot.Version, firstAgentWithNewFile)
	return err == nil && c >= 0 && slot.Status != SlotProbation
}

// literalName is literalPath for this system; a test replaces it.
var literalName = func(p string) string { return literalPath(runtime.GOOS, p) }

// literalPath is the form of a full path that the system opens as written. Windows may read a file called aux.toml as
// the device AUX unless the path starts with \\?\.
func literalPath(goos, p string) string {
	if goos != "windows" || strings.HasPrefix(p, `\\`) {
		return p
	}
	return `\\?\` + p
}
