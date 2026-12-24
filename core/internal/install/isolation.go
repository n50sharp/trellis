package install

// Isolation = the optional admin helper `trellis-priv` (docs/spec/notes/r33-user-level-services.md
// Option B). `trellis-boot install --isolation` / `install.sh --isolation` / `install.ps1 -Isolation` run ONE admin step:
// a root-owned copy of the helper and a socket-activated systemd unit (Linux) or a LocalSystem service (Windows).
// Nothing here is rendered or run unless isolation was asked for.

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"

	"trellis.dev/core/internal/release"
)

// Helper install locations: root-owned directories, because root runs the file and a user-writable copy would be a
// privilege escalation.
const (
	LinuxPrivExe   = "/usr/local/libexec/trellis/trellis-priv"
	WindowsPrivExe = `C:\Program Files\Trellis\priv\trellis-priv.exe`
	WindowsPrivSvc = "TrellisPriv"
	systemdDir     = "/etc/systemd/system"
)

// IsolationSpec is who the helper serves and what it may touch.
type IsolationSpec struct {
	GOOS     string
	OwnerUID int    // Linux
	OwnerGID int    // Linux
	OwnerSID string // Windows
	Root     string // the owner's Trellis state dir (Layout.DataRoot)
	HomesDir string // Layout.HomesDir
	// launch.as: where the helper may start agents from. Empty = the user layout's own places (withDefaults).
	AuxRoot  string // the slots folder; empty = release.SlotsDir(Root)
	NodeExe  string // the only argv[0]; empty = the helper's built-in default
	Trellisd string // sandbox trampoline (Linux): <Root>/bin/trellisd
}

func (s IsolationSpec) withDefaults() IsolationSpec {
	if s.AuxRoot == "" {
		s.AuxRoot = join(s.GOOS, s.Root, filepath.Base(release.SlotsDir(s.Root)))
	}
	if s.Trellisd == "" && s.GOOS != "windows" {
		s.Trellisd = join(s.GOOS, s.Root, "bin", "trellisd")
	}
	return s
}

// SpecFor builds the spec for a user-mode layout and an owner.
func SpecFor(l Layout, uid, gid int, sid string) (IsolationSpec, error) {
	if l.Mode != ModeUser || l.DataRoot == "" {
		return IsolationSpec{}, errors.New("isolation is added to a user-level install; this layout has no state dir for the helper")
	}
	sp := IsolationSpec{GOOS: l.GOOS, OwnerUID: uid, OwnerGID: gid, OwnerSID: sid, Root: l.DataRoot, HomesDir: l.HomesDir}
	return sp, sp.validate()
}

func (s IsolationSpec) validate() error {
	if s.GOOS == "windows" {
		if !strings.HasPrefix(s.OwnerSID, "S-1-") || strings.ContainsAny(s.OwnerSID, " \t\"") {
			return fmt.Errorf("owner SID %q is not a SID", s.OwnerSID)
		}
	} else if s.OwnerUID <= 0 {
		return fmt.Errorf("owner uid %d: the helper serves a normal user, not root", s.OwnerUID)
	}
	if s.Root == "" || s.HomesDir == "" {
		return errors.New("the helper needs the state dir and the homes dir")
	}
	return nil
}

// PrivServeArgs are the arguments of `trellis-priv serve` for this owner.
func (s IsolationSpec) PrivServeArgs() []string {
	s = s.withDefaults()
	a := []string{"serve", "--systemd", "--owner-uid", fmt.Sprint(s.OwnerUID)}
	if s.GOOS == "windows" {
		a = []string{"serve", "--owner-sid", s.OwnerSID}
	}
	a = append(a, "--root", s.Root, "--homes-dir", s.HomesDir, "--aux-root", s.AuxRoot)
	if s.Trellisd != "" {
		a = append(a, "--trellisd", s.Trellisd)
	}
	if s.NodeExe != "" {
		a = append(a, "--node", s.NodeExe)
	}
	return a
}

// SocketName and ServiceName are the unit names for one owner: a socket-activated unit per uid.
func (s IsolationSpec) SocketName() string { return fmt.Sprintf("trellis-priv-%d.socket", s.OwnerUID) }
func (s IsolationSpec) ServiceName() string {
	return fmt.Sprintf("trellis-priv-%d.service", s.OwnerUID)
}

// SystemdSocketUnit renders the root socket unit: /run/trellis-priv/<uid>.sock owned by the owner, mode 0600.
// Accept=no: systemd starts one long-running helper on the first connection and hands it the socket (fd 3), because
// the agents launch.as starts are its children and must outlive a request.
func SystemdSocketUnit(s IsolationSpec) string {
	return fmt.Sprintf(`[Unit]
Description=Trellis admin helper socket for uid %[1]d (isolation)

[Socket]
ListenStream=/run/trellis-priv/%[1]d.sock
SocketUser=%[1]d
SocketGroup=%[2]d
SocketMode=0600
DirectoryMode=0755
Accept=no
Service=%[3]s

[Install]
WantedBy=sockets.target
`, s.OwnerUID, s.OwnerGID, s.ServiceName())
}

// SystemdServiceUnit renders the helper service the socket starts. It only accepts the owner uid and a short list of
// ops; it never runs a command it was handed (launch.as starts the pinned node runtime only).
func SystemdServiceUnit(s IsolationSpec) string {
	var args []string
	for _, a := range s.PrivServeArgs() {
		args = append(args, sdq(a))
	}
	return fmt.Sprintf(`[Unit]
Description=Trellis admin helper for uid %d

[Service]
User=root
StandardError=journal
ExecStart=%s %s
KillMode=control-group
Restart=on-failure
PrivateTmp=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
`, s.OwnerUID, sdq(LinuxPrivExe), strings.Join(args, " "))
}

// WindowsPrivBinPath is the `sc.exe create binPath=` value: the root-owned exe and its arguments.
func WindowsPrivBinPath(s IsolationSpec) string {
	q := func(a string) string { return `"` + strings.ReplaceAll(a, `"`, `\"`) + `"` }
	parts := []string{q(WindowsPrivExe)}
	for _, a := range s.PrivServeArgs() {
		parts = append(parts, q(a))
	}
	return strings.Join(parts, " ")
}

// IsolationFiles lists the files and registrations ApplyIsolation makes, for a --dry-run / --check report.
func IsolationFiles(s IsolationSpec) []string {
	if s.GOOS == "windows" {
		return []string{WindowsPrivExe, "service " + WindowsPrivSvc + " (LocalSystem)"}
	}
	return []string{LinuxPrivExe, filepath.Join(systemdDir, s.SocketName()), filepath.Join(systemdDir, s.ServiceName())}
}

// ApplyIsolation does the one admin step. srcExe is the downloaded, checksum-verified trellis-priv; it is copied to a
// root-owned path first. It must run as root (Linux) or elevated (Windows); the caller has checked that.
func ApplyIsolation(s IsolationSpec, srcExe string, o ApplyOptions) error {
	if err := s.validate(); err != nil {
		return err
	}
	if o.Runner == nil {
		o.Runner = ExecRunner{}
	}
	if o.DryRun {
		return nil
	}
	dst := LinuxPrivExe
	if s.GOOS == "windows" {
		dst = WindowsPrivExe
	}
	if err := copyExe(srcExe, o.destOverride(dst)); err != nil {
		return err
	}
	if s.GOOS == "windows" {
		return applyIsolationWindows(s, o.Runner)
	}
	dir := o.UnitDirOverride
	if dir == "" {
		dir = systemdDir
	}
	for name, body := range map[string]string{s.SocketName(): SystemdSocketUnit(s), s.ServiceName(): SystemdServiceUnit(s)} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			return err
		}
	}
	for _, c := range [][]string{{"daemon-reload"}, {"enable", "--now", s.SocketName()}} {
		if out, err := o.Runner.Run("systemctl", c...); err != nil {
			return fmt.Errorf("systemctl %s: %w: %s", c[0], err, strings.TrimSpace(out))
		}
	}
	return nil
}

func applyIsolationWindows(s IsolationSpec, r Runner) error {
	_, _ = r.Run("sc.exe", "stop", WindowsPrivSvc)
	_, _ = r.Run("sc.exe", "delete", WindowsPrivSvc)
	if out, err := r.Run("sc.exe", "create", WindowsPrivSvc, "binPath=", WindowsPrivBinPath(s), "obj=", "LocalSystem", "start=", "auto", "DisplayName=", "Trellis admin helper"); err != nil {
		return fmt.Errorf("sc create %s: %w: %s", WindowsPrivSvc, err, strings.TrimSpace(out))
	}
	if out, err := r.Run("sc.exe", "start", WindowsPrivSvc); err != nil {
		return fmt.Errorf("sc start %s: %w: %s", WindowsPrivSvc, err, strings.TrimSpace(out))
	}
	return nil
}

// RemoveIsolation stops and removes the helper and its units; the owner's Trellis state is not touched.
func RemoveIsolation(s IsolationSpec, o ApplyOptions) error {
	if o.Runner == nil {
		o.Runner = ExecRunner{}
	}
	if s.GOOS == "windows" {
		_, _ = o.Runner.Run("sc.exe", "stop", WindowsPrivSvc)
		_, _ = o.Runner.Run("sc.exe", "delete", WindowsPrivSvc)
		return removeIfThere(o.destOverride(WindowsPrivExe))
	}
	dir := o.UnitDirOverride
	if dir == "" {
		dir = systemdDir
	}
	_, _ = o.Runner.Run("systemctl", "disable", "--now", s.SocketName())
	_, _ = o.Runner.Run("systemctl", "stop", s.ServiceName())
	for _, n := range []string{s.SocketName(), s.ServiceName()} {
		if err := removeIfThere(filepath.Join(dir, n)); err != nil {
			return err
		}
	}
	_, _ = o.Runner.Run("systemctl", "daemon-reload")
	return removeIfThere(o.destOverride(LinuxPrivExe))
}

func removeIfThere(p string) error {
	if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func copyExe(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	tmp := dst + ".new"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

// ApplyIsolationForCurrentUser is `trellis-boot install --isolation`: the one admin step for the user who runs it (or
// SUDO_UID's user). The helper binary must sit next to the others in the layout's bin dir.
func ApplyIsolationForCurrentUser(l Layout, o ApplyOptions) error {
	u, err := user.Current()
	if su, e := user.LookupId(os.Getenv("SUDO_UID")); e == nil && l.GOOS != "windows" {
		u = su
	}
	if err != nil {
		return err
	}
	uid, _ := strconv.Atoi(u.Uid)
	gid, _ := strconv.Atoi(u.Gid)
	sid, exe := "", "trellis-priv"
	if l.GOOS == "windows" {
		sid, exe, uid, gid = u.Uid, exe+".exe", 0, 0 // os/user's Uid is the SID on Windows
	}
	s, err := SpecFor(l, uid, gid, sid)
	if err != nil {
		return err
	}
	return ApplyIsolation(s, join(l.GOOS, l.BinDir, exe), o)
}
