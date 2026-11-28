package install

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf16"
)

// ErrSystemInstallRunning is returned when a system install (root unit / TrellisBoot service) is running: a second copy
// beside it would fight over the same tailnet node, ports and pipe.
var ErrSystemInstallRunning = errors.New("a system-level Trellis install is already running on this machine")

// CheckNoRunningSystemInstall refuses to go on while the system unit or service is running. Upgrading from a system
// install to a user install is a scripted migration (R42), not this installer.
func CheckNoRunningSystemInstall(e Env, r Runner) error {
	running := false
	if e.GOOS == "windows" {
		out, err := r.Run("sc.exe", "query", SystemServiceName)
		running = err == nil && strings.Contains(out, "RUNNING")
	} else {
		out, err := r.Run("systemctl", "is-active", UnitName)
		running = err == nil && strings.TrimSpace(out) == "active"
	}
	if !running {
		return nil
	}
	return fmt.Errorf("%w: it is the %s. Not installing a second copy beside it. Stop and remove it first, or keep using it (--mode system); moving it to your user is a separate migration step", ErrSystemInstallRunning, map[bool]string{true: "TrellisBoot service", false: UnitName + " unit"}[e.GOOS == "windows"])
}

// ApplyOptions tunes Apply.
type ApplyOptions struct {
	Runner Runner
	DryRun bool // check and report; write and start nothing

	// Test seams for ApplyIsolation: where the helper exe and the systemd units are written (empty = the real paths).
	ExeDirOverride  string
	UnitDirOverride string
}

func (o ApplyOptions) destOverride(dst string) string {
	if o.ExeDirOverride == "" {
		return dst
	}
	return filepath.Join(o.ExeDirOverride, filepath.Base(dst))
}

// Apply installs a user-mode layout: writes the unit (Linux) or task XML (Windows) and registers and starts it.
// The binaries are already in l.BinDir (the installer scripts put them there after checking checksums).
func Apply(e Env, l Layout, o ApplyOptions) error {
	if l.Mode != ModeUser {
		return errors.New("install.Apply handles user mode only; system mode is the package or service install")
	}
	if o.Runner == nil {
		o.Runner = ExecRunner{}
	}
	if err := CheckNoRunningSystemInstall(e, o.Runner); err != nil {
		return err
	}
	if o.DryRun {
		return nil
	}
	for _, d := range []string{l.BinDir, l.StateDir, l.ConfigDir, l.PolicyDir, filepath.Dir(l.LogPath)} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return err
		}
	}
	if l.GOOS == "windows" {
		return applyWindows(e, l, o.Runner)
	}
	if err := os.MkdirAll(l.UnitDir, 0o755); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(l.AuxEndpoint), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(l.UnitDir, UnitName), []byte(SystemdUnit(l)), 0o644); err != nil {
		return err
	}
	for _, c := range [][]string{{"daemon-reload"}, {"enable", "--now", UnitName}} {
		if out, err := o.Runner.Run("systemctl", append([]string{"--user"}, c...)...); err != nil {
			return fmt.Errorf("systemctl --user %s: %w: %s", c[0], err, strings.TrimSpace(out))
		}
	}
	return nil
}

func applyWindows(e Env, l Layout, r Runner) error {
	if e.UserName == "" {
		return errors.New("cannot tell which Windows user to register the logon task for")
	}
	xmlPath := filepath.Join(l.ConfigDir, "trellis-boot-task.xml")
	if err := os.WriteFile(xmlPath, utf16le(WindowsTaskXML(l, e.UserName)), 0o600); err != nil {
		return err
	}
	if out, err := r.Run("schtasks.exe", "/Create", "/TN", l.TaskName, "/XML", xmlPath, "/F"); err != nil {
		return fmt.Errorf("schtasks /Create: %w: %s", err, strings.TrimSpace(out))
	}
	if out, err := r.Run("schtasks.exe", "/Run", "/TN", l.TaskName); err != nil {
		return fmt.Errorf("schtasks /Run: %w: %s", err, strings.TrimSpace(out))
	}
	return nil
}

// Remove stops and unregisters a user-mode install; files and state are left for the caller (--purge).
func Remove(e Env, l Layout, r Runner) error {
	if l.Mode != ModeUser {
		return errors.New("install.Remove handles user mode only")
	}
	if r == nil {
		r = ExecRunner{}
	}
	if l.GOOS == "windows" {
		_, _ = r.Run("schtasks.exe", "/End", "/TN", l.TaskName)
		if out, err := r.Run("schtasks.exe", "/Delete", "/TN", l.TaskName, "/F"); err != nil && !strings.Contains(out, "cannot find") {
			return fmt.Errorf("schtasks /Delete: %w: %s", err, strings.TrimSpace(out))
		}
		return nil
	}
	_, _ = r.Run("systemctl", "--user", "disable", "--now", UnitName)
	if err := os.Remove(filepath.Join(l.UnitDir, UnitName)); err != nil && !os.IsNotExist(err) {
		return err
	}
	_, _ = r.Run("systemctl", "--user", "daemon-reload")
	return nil
}

// utf16le is what schtasks /XML reads most reliably: UTF-16 little endian with a byte order mark.
func utf16le(s string) []byte {
	u := utf16.Encode([]rune(s))
	b := make([]byte, 0, 2+2*len(u))
	b = append(b, 0xFF, 0xFE)
	for _, c := range u {
		b = append(b, byte(c), byte(c>>8))
	}
	return b
}
