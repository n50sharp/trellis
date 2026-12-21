// Command trellis-boot is the Trellis core boot shim K0 (docs/spec/03-architecture.md §5.1, ADR-006, 05-design.md §6.3, §9).
package main

import (
	"context"
	"crypto/ed25519"
	"flag"
	"fmt"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"trellis.dev/core/internal/boot"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/install"
	"trellis.dev/core/internal/version"
)

var pinnedOwnerKeys string

// installEnv and installRunner are seams for tests of `install --mode user` (internal/install).
var (
	installService                = boot.InstallService
	installRunner  install.Runner = install.ExecRunner{}
	installEnv                    = func() install.Env {
		e := install.Env{GOOS: runtime.GOOS, LocalAppData: os.Getenv("LOCALAPPDATA"), ProgramData: os.Getenv("ProgramData"), ProgramFiles: os.Getenv("ProgramFiles"),
			XDGDataHome: os.Getenv("XDG_DATA_HOME"), XDGConfigHome: os.Getenv("XDG_CONFIG_HOME"), XDGRuntimeDir: os.Getenv("XDG_RUNTIME_DIR")}
		e.Home, _ = os.UserHomeDir()
		if u, err := user.Current(); err == nil {
			e.UserName = u.Username
		}
		return e
	}
)
var systemOwnerKeysPath = map[bool]string{false: "/etc/trellis/owner-keys.json", true: filepath.Join(os.Getenv("ProgramData"), "Trellis", "config", "owner-keys.json")}[runtime.GOOS == "windows"]

func main()                                           { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }
func run(args []string, stdout, stderr io.Writer) int { return runContext(nil, args, stdout, stderr) }
func runContext(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	isSvc, _ := boot.IsWindowsService()
	if len(args) == 0 && isSvc {
		args = []string{"run"}
	}
	if len(args) == 1 && args[0] == "version" {
		fmt.Fprintf(stdout, "trellis-boot %s (%s) %s/%s\n", version.Version, version.Commit, runtime.GOOS, runtime.GOARCH)
		return 0
	}
	if len(args) == 0 || (args[0] != "run" && args[0] != "install" && args[0] != "uninstall") {
		fmt.Fprintln(stderr, "usage: trellis-boot <version|run|install|uninstall> [flags] [-- trellisd serve args]")
		return 2
	}
	cmd, fs, ownerSpec := args[0], flag.NewFlagSet(args[0], flag.ContinueOnError), ""
	fs.SetOutput(stderr)
	cfg := boot.Config{Ctx: ctx, ServiceName: boot.ServiceName, Stderr: stderr}
	fs.StringVar(&cfg.BinDir, "bin-dir", "", "trellisd dir")
	fs.StringVar(&cfg.StateDir, "state-dir", "", "boot.status dir")
	fs.StringVar(&cfg.ServiceName, "service-name", boot.ServiceName, "service name")
	fs.StringVar(&cfg.ServiceName, "name", boot.ServiceName, "service name")
	fs.StringVar(&ownerSpec, "owner-keys", "", "owner release keys JSON or path")
	logPath := ""
	fs.StringVar(&logPath, "log", "", "append boot and core output to this file")
	modeStr, isolation := "", false
	fs.BoolVar(&isolation, "isolation", false, "install (user mode): also install the admin helper trellis-priv for per-agent OS accounts (needs admin once)")
	fs.StringVar(&modeStr, "mode", "", "install mode: user (default, no admin) or system (isolation, needs admin)")
	if err := fs.Parse(args[1:]); err != nil {
		return 2
	}
	mode, merr := install.ParseMode(modeStr)
	if merr != nil {
		fmt.Fprintf(stderr, "trellis-boot: %v\n", merr)
		return 2
	}
	// A Windows scheduled task (and a service) starts with no usable stdio: handing that stderr to the core
	// makes every start fail with an invalid handle. Use --log when given, else drop the output.
	if logPath != "" {
		if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err == nil {
			if f, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
				defer f.Close()
				stderr = f
			}
		}
	} else if f, ok := stderr.(*os.File); ok {
		if _, err := f.Stat(); err != nil {
			stderr = io.Discard
		}
	}
	cfg.Stderr = stderr
	exe, err := os.Executable()
	if mode == install.ModeUser && (cmd == "install" || cmd == "uninstall") {
		return runUserInstall(cmd, isolation, stdout, stderr)
	}
	switch cmd {
	case "uninstall":
		err = boot.UninstallService(cfg.ServiceName)
	case "install":
		sa := []string{"run", "--service-name", cfg.ServiceName}
		for _, kv := range [][2]string{{"--bin-dir", cfg.BinDir}, {"--state-dir", cfg.StateDir}, {"--owner-keys", ownerSpec}, {"--log", logPath}} {
			if kv[1] != "" {
				sa = append(sa, kv[0], kv[1])
			}
		}
		if len(fs.Args()) > 0 {
			sa = append(append(sa, "--"), fs.Args()...)
		}
		if err == nil {
			err = installService(cfg.ServiceName, exe, sa...)
		}
	case "run":
		if cfg.BinDir == "" {
			cfg.BinDir = filepath.Dir(exe)
		}
		if cfg.OwnerKeys, err = loadOwnerKeysMode(ownerSpec, mode == install.ModeUser); err == nil {
			cfg.CoreArgs = fs.Args()
			if isSvc {
				err = boot.RunService(cfg.ServiceName, cfg)
			} else {
				err = boot.Run(cfg)
			}
		}
	}
	if err != nil {
		fmt.Fprintf(stderr, "trellis-boot: %v\n", err)
		return 1
	}
	return 0
}

// loadOwnerKeysMode loads the pinned owner keys; in user mode a named key file that is not there yet (the installer copies it after
// staging aux) means "no pinned keys yet", not a failed start.
func loadOwnerKeysMode(spec string, userMode bool) (map[string]ed25519.PublicKey, error) {
	if userMode && spec != "" && !strings.HasPrefix(strings.TrimSpace(spec), "{") {
		if _, err := os.Stat(spec); os.IsNotExist(err) {
			return nil, nil
		}
	}
	if spec == "" {
		spec = pinnedOwnerKeys
	}
	if spec == "" {
		if _, err := os.Stat(systemOwnerKeysPath); err != nil || !filepath.IsAbs(systemOwnerKeysPath) {
			return nil, nil
		}
		spec = systemOwnerKeysPath
	}
	b, err := []byte(spec), error(nil)
	if !strings.HasPrefix(strings.TrimSpace(spec), "{") {
		if b, err = os.ReadFile(spec); err != nil {
			return nil, fmt.Errorf("read owner keys %q: %w", spec, err)
		}
	}
	return envelope.ParseOwnerKeys(b)
}

// runUserInstall is `install|uninstall --mode user`: the per-user logon task (Windows) or `systemd --user` unit (Linux),
// no admin. The binaries must already sit in the user layout's bin dir (the installer scripts put them there).
func runUserInstall(cmd string, isolation bool, stdout, stderr io.Writer) int {
	env := installEnv()
	l, err := install.LayoutFor(install.ModeUser, env)
	if err == nil && cmd == "uninstall" {
		err = install.Remove(env, l, installRunner)
	} else if err == nil {
		err = install.Apply(env, l, install.ApplyOptions{Runner: installRunner})
		if err == nil && isolation {
			err = install.ApplyIsolationForCurrentUser(l, install.ApplyOptions{Runner: installRunner})
		}
	}
	if err != nil {
		fmt.Fprintf(stderr, "trellis-boot: %v\n", err)
		return 1
	}
	if cmd == "uninstall" {
		fmt.Fprintf(stdout, "trellis-boot: user install removed (files and state kept in %s)\n", filepath.Dir(l.StateDir))
	} else {
		fmt.Fprintf(stdout, "trellis-boot: installed for your user under %s; no admin needed\n", filepath.Dir(l.BinDir))
		if l.GOOS != "windows" {
			fmt.Fprintf(stdout, "trellis-boot: %s\n", install.LingerHint(env.UserName))
		}
	}
	return 0
}
