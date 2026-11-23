// Command trellis-boot is the Trellis core boot shim K0 (docs/spec/03-architecture.md §5.1, ADR-006, 05-design.md §6.3, §9).
package main

import (
	"context"
	"crypto/ed25519"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"trellis.dev/core/internal/boot"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/version"
)

var pinnedOwnerKeys string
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
	if err := fs.Parse(args[1:]); err != nil {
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
	switch cmd {
	case "uninstall":
		err = boot.UninstallService(cfg.ServiceName)
	case "install":
		sa := []string{"run", "--service-name", cfg.ServiceName}
		for _, kv := range [][2]string{{"--bin-dir", cfg.BinDir}, {"--state-dir", cfg.StateDir}, {"--owner-keys", ownerSpec}} {
			if kv[1] != "" {
				sa = append(sa, kv[0], kv[1])
			}
		}
		if len(fs.Args()) > 0 {
			sa = append(append(sa, "--"), fs.Args()...)
		}
		if err == nil {
			err = boot.InstallService(cfg.ServiceName, exe, sa...)
		}
	case "run":
		if cfg.BinDir == "" {
			cfg.BinDir = filepath.Dir(exe)
		}
		if cfg.OwnerKeys, err = loadOwnerKeys(ownerSpec); err == nil {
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
func loadOwnerKeys(spec string) (map[string]ed25519.PublicKey, error) {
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
