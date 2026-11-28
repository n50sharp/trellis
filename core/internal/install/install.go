// Package install is the user-level vs system-level install of Trellis (R33 card 1, docs/spec/notes/r33-user-level-services.md,
// docs/spec/03-architecture.md "trellis-boot"). It computes the file layout for each mode, renders the systemd unit or the
// Windows logon task, and registers them through an injectable Runner, so every path and unit file is testable as a
// normal user on any OS.
//
//	user   (default) no admin: Windows per-user task "At log on" under %LOCALAPPDATA%\Trellis; Linux `systemd --user`
//	       unit under ~/.local/share/trellis (XDG). Agents run as the same user.
//	system (isolation) today's install: Windows service TrellisBoot as LocalSystem, Linux root unit from the .deb.
package install

import (
	"errors"
	"fmt"
	"os/exec"
	"strings"
)

// Mode is the install mode: ModeUser is the default.
type Mode string

const (
	ModeUser   Mode = "user"
	ModeSystem Mode = "system"
)

// UnitName is the systemd unit (user and system mode use the same name in different managers).
const UnitName = "trellis-boot.service"

// SystemServiceName is the Windows service of a system install; UserTaskName is the user task, kept apart so both can be told apart.
const (
	SystemServiceName = "TrellisBoot"
	UserTaskName      = "TrellisBoot-User"
	windowsPipe       = `\\.\pipe\trellis-core`
)

// ParseMode reads --mode: empty means user.
func ParseMode(s string) (Mode, error) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "", "user":
		return ModeUser, nil
	case "system":
		return ModeSystem, nil
	}
	return "", fmt.Errorf("--mode must be user (default, no admin) or system (isolation, needs admin), not %q", s)
}

// Env is everything the layout reads from the machine, so tests pass it in.
type Env struct {
	GOOS                                          string
	Home, LocalAppData, ProgramData, ProgramFiles string
	XDGDataHome, XDGConfigHome, XDGRuntimeDir     string
	UserName                                      string // Windows DOMAIN\user for the logon task
}

// Layout is where one install keeps its files.
type Layout struct {
	Mode                                                 Mode
	GOOS                                                 string
	BinDir, StateDir, ConfigDir, PolicyDir, ConfigFile   string
	OwnerKeysPath, Ledger, LogPath, AuxEndpoint, UnitDir string
	HomesDir, WorkspacesDir                              string // user mode only: agents are the same OS user, their homes are subfolders
	DataRoot                                             string // user mode only: the Trellis state dir the admin helper may touch (holds core/, agents/, ws/)
	ServiceName, TaskName                                string // Windows service (system) / task (user)
}

// Paths lists every directory or file the layout names, for tests and --check.
func (l Layout) Paths() []string {
	return []string{l.BinDir, l.StateDir, l.ConfigDir, l.PolicyDir, l.ConfigFile, l.OwnerKeysPath, l.Ledger, l.LogPath, l.AuxEndpoint, l.UnitDir}
}

func sep(goos string) string {
	if goos == "windows" {
		return `\`
	}
	return "/"
}

func join(goos string, parts ...string) string { return strings.Join(parts, sep(goos)) }

// LayoutFor returns the file layout of mode on env.
func LayoutFor(mode Mode, e Env) (Layout, error) {
	g := e.GOOS
	l := Layout{Mode: mode, GOOS: g}
	switch {
	case mode == ModeSystem && g == "windows":
		pd, pf := orDefault(e.ProgramData, `C:\ProgramData`), orDefault(e.ProgramFiles, `C:\Program Files`)
		data := join(g, pd, "Trellis")
		l.BinDir, l.StateDir, l.ConfigDir = join(g, pf, "Trellis", "bin"), join(g, data, "core"), join(g, data, "config")
		l.PolicyDir, l.LogPath = join(g, data, "policy"), join(g, data, "logs", "boot.log")
		l.AuxEndpoint, l.ServiceName = windowsPipe, SystemServiceName
	case mode == ModeSystem:
		l.BinDir, l.StateDir, l.ConfigDir = "/opt/trellis/bin", "/var/lib/trellis/core", "/etc/trellis"
		l.PolicyDir, l.LogPath, l.AuxEndpoint, l.UnitDir = "/etc/trellis/policy", "/var/log/trellis/boot.log", "/run/trellis/core/aux.sock", "/lib/systemd/system"
	case mode == ModeUser && g == "windows":
		if e.LocalAppData == "" {
			return l, errors.New("cannot find %LOCALAPPDATA% to install under; is this a normal user session?")
		}
		root := join(g, e.LocalAppData, "Trellis")
		l.BinDir, l.StateDir, l.ConfigDir = join(g, root, "bin"), join(g, root, "core"), join(g, root, "config")
		l.PolicyDir, l.LogPath = join(g, root, "config", "policy"), join(g, root, "logs", "boot.log")
		l.AuxEndpoint, l.TaskName = windowsPipe, UserTaskName
		l.HomesDir, l.WorkspacesDir, l.DataRoot = join(g, root, "agents"), join(g, root, "ws"), root
	case mode == ModeUser:
		if e.Home == "" {
			return l, errors.New("cannot find your home directory to install under")
		}
		data := join(g, orDefault(e.XDGDataHome, join(g, e.Home, ".local", "share")), "trellis")
		cfgBase := orDefault(e.XDGConfigHome, join(g, e.Home, ".config"))
		l.BinDir, l.StateDir, l.ConfigDir = join(g, data, "bin"), join(g, data, "core"), join(g, cfgBase, "trellis")
		l.PolicyDir, l.LogPath, l.UnitDir = join(g, l.ConfigDir, "policy"), join(g, data, "logs", "boot.log"), join(g, cfgBase, "systemd", "user")
		l.HomesDir, l.WorkspacesDir, l.DataRoot = join(g, data, "agents"), join(g, data, "ws"), data
		if e.XDGRuntimeDir != "" {
			l.AuxEndpoint = join(g, e.XDGRuntimeDir, "trellis", "aux.sock")
		} else {
			l.AuxEndpoint = join(g, data, "run", "aux.sock")
		}
	default:
		return l, fmt.Errorf("unknown mode %q", mode)
	}
	l.ConfigFile, l.OwnerKeysPath = join(g, l.ConfigDir, "core.toml"), join(g, l.ConfigDir, "owner-keys.json")
	l.Ledger = join(g, l.StateDir, "ledger.db")
	return l, nil
}

func orDefault(v, d string) string {
	if v != "" {
		return v
	}
	return d
}

// ServeArgs are the arguments after `--` that trellis-boot hands to `trellisd serve`.
//
// System mode relies on the compiled-in /etc/trellis and ProgramData defaults; user mode names every path, because those
// defaults are system paths a normal user cannot write.
func (l Layout) ServeArgs() []string {
	a := []string{"--ledger", l.Ledger, "--policy", l.PolicyDir}
	if l.GOOS == "windows" {
		a = append(a, "--pipe", l.AuxEndpoint)
	} else {
		a = append(a, "--socket", l.AuxEndpoint)
	}
	if l.Mode == ModeUser {
		a = append(a, "--state-dir", l.StateDir, "--core-config", l.ConfigFile, "--homes-dir", l.HomesDir, "--workspaces-dir", l.WorkspacesDir)
	}
	return a
}

// BootArgs are the trellis-boot arguments: `run --bin-dir .. --state-dir .. [--owner-keys ..] [--log ..] -- serve args`.
func (l Layout) BootArgs() []string {
	a := []string{"run", "--bin-dir", l.BinDir, "--state-dir", l.StateDir}
	if l.Mode == ModeUser {
		a = append(a, "--owner-keys", l.OwnerKeysPath, "--mode", "user")
	}
	if l.GOOS == "windows" {
		a = append(a, "--log", l.LogPath)
	}
	return append(append(a, "--"), l.ServeArgs()...)
}

// BootExe is the trellis-boot executable path.
func (l Layout) BootExe() string {
	if l.GOOS == "windows" {
		return join(l.GOOS, l.BinDir, "trellis-boot.exe")
	}
	return join(l.GOOS, l.BinDir, "trellis-boot")
}

func sdq(s string) string {
	if strings.ContainsAny(s, " \t\"'\\") {
		return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(s) + `"`
	}
	return s
}

// SystemdUnit renders trellis-boot.service for l: the root unit of a system install (same as packaging/linux) or a
// `systemd --user` unit (no User=, no StateDirectory=, WantedBy=default.target).
func SystemdUnit(l Layout) string {
	var args []string
	for _, a := range l.BootArgs() {
		args = append(args, sdq(a))
	}
	var b strings.Builder
	b.WriteString("[Unit]\nDescription=Trellis Harness Boot Shim\n")
	if l.Mode == ModeSystem {
		b.WriteString("After=network-online.target\nWants=network-online.target\n")
	}
	b.WriteString("\n[Service]\nType=notify\n")
	fmt.Fprintf(&b, "ExecStart=%s %s\n", sdq(l.BootExe()), strings.Join(args, " "))
	if l.Mode == ModeSystem {
		b.WriteString("RuntimeDirectory=trellis/core\nRuntimeDirectoryMode=0755\n")
	}
	b.WriteString("TimeoutStartSec=300s\nWatchdogSec=30s\nRestart=always\nRestartSec=5s\n")
	if l.Mode == ModeSystem {
		b.WriteString("User=root\nGroup=root\nStateDirectory=trellis/core\nStateDirectoryMode=0700\n")
	}
	wanted := "default.target"
	if l.Mode == ModeSystem {
		wanted = "multi-user.target"
	}
	fmt.Fprintf(&b, "\n[Install]\nWantedBy=%s\n", wanted)
	return b.String()
}

// WindowsTaskXML renders the per-user "At log on" task: runs as userName with the interactive token, least privilege
// (no UAC, no SYSTEM, no stored password), no time limit, restarts on failure, one instance.
func WindowsTaskXML(l Layout, userName string) string {
	x := xmlEscape
	var quoted []string
	for _, a := range l.BootArgs() {
		if strings.ContainsAny(a, " \t\"") {
			a = `"` + strings.ReplaceAll(a, `"`, `\"`) + `"`
		}
		quoted = append(quoted, a)
	}
	return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Trellis Harness boot shim (user level)</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>` + x(userName) + `</UserId></LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author"><UserId>` + x(userName) + `</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec><Command>` + x(l.BootExe()) + `</Command><Arguments>` + x(strings.Join(quoted, " ")) + `</Arguments></Exec>
  </Actions>
</Task>
`
}

func xmlEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&apos;").Replace(s)
}

// LingerHint is the one admin step that makes a Linux user install start at boot instead of at first login.
func LingerHint(user string) string {
	return fmt.Sprintf("starts when you log in; to start at boot without a login run once as an admin: sudo loginctl enable-linger %s", user)
}

// Runner runs a command and returns its combined output; tests pass a fake.
type Runner interface {
	Run(name string, args ...string) (string, error)
}

// ExecRunner runs real commands.
type ExecRunner struct{}

func (ExecRunner) Run(name string, args ...string) (string, error) {
	out, err := exec.Command(name, args...).CombinedOutput()
	return string(out), err
}
