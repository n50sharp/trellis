package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"trellis.dev/core/internal/install"
)

// `trellis-boot install --mode user|system`; user is the default and needs no admin.

type recRunner struct {
	calls []string
	out   map[string]string
	fail  map[string]error
}

func (r *recRunner) Run(name string, args ...string) (string, error) {
	c := name + " " + strings.Join(args, " ")
	r.calls = append(r.calls, c)
	for k, e := range r.fail {
		if strings.HasPrefix(c, k) {
			return "", e
		}
	}
	for k, o := range r.out {
		if strings.HasPrefix(c, k) {
			return o, nil
		}
	}
	return "", nil
}

func withUserInstall(t *testing.T, home string, r install.Runner) {
	t.Helper()
	pe, pr := installEnv, installRunner
	installEnv = func() install.Env {
		return install.Env{GOOS: runtime.GOOS, Home: home, LocalAppData: home, XDGRuntimeDir: filepath.Join(home, "run"), UserName: `PC\ann`}
	}
	installRunner = r
	t.Cleanup(func() { installEnv, installRunner = pe, pr })
}

func TestInstallDefaultsToUserMode(t *testing.T) {
	home := t.TempDir()
	r := &recRunner{fail: map[string]error{"systemctl is-active": errors.New("inactive"), "sc.exe query": errors.New("1060")}}
	withUserInstall(t, home, r)
	var out, errb bytes.Buffer
	if code := run([]string{"install"}, &out, &errb); code != 0 {
		t.Fatalf("exit %d: %s", code, errb.String())
	}
	joined := strings.Join(r.calls, "\n")
	if runtime.GOOS == "windows" {
		if !strings.Contains(joined, "schtasks.exe /Create /TN TrellisBoot-User") {
			t.Fatalf("calls:\n%s", joined)
		}
	} else {
		if !strings.Contains(joined, "systemctl --user enable --now trellis-boot.service") {
			t.Fatalf("calls:\n%s", joined)
		}
		if _, err := os.Stat(filepath.Join(home, ".config", "systemd", "user", "trellis-boot.service")); err != nil && os.Getenv("XDG_CONFIG_HOME") == "" {
			t.Fatalf("unit not written under the home dir: %v", err)
		}
		if !strings.Contains(out.String(), "enable-linger") {
			t.Fatalf("linux user install must print the linger hint, got %q", out.String())
		}
	}
	if strings.Contains(joined, "sc.exe create") {
		t.Fatal("user install must not create a service")
	}
}

func TestInstallUserRefusesBesideRunningSystemInstall(t *testing.T) {
	home := t.TempDir()
	r := &recRunner{out: map[string]string{
		"systemctl is-active trellis-boot.service": "active\n",
		"sc.exe query TrellisBoot":                 "STATE : 4 RUNNING",
	}}
	withUserInstall(t, home, r)
	var out, errb bytes.Buffer
	if code := run([]string{"install", "--mode", "user"}, &out, &errb); code == 0 {
		t.Fatal("must refuse")
	}
	if !strings.Contains(errb.String(), "already running") {
		t.Fatalf("plain message missing: %q", errb.String())
	}
}

func TestInstallBadMode(t *testing.T) {
	var out, errb bytes.Buffer
	if code := run([]string{"install", "--mode", "root"}, &out, &errb); code != 2 || !strings.Contains(errb.String(), "--mode") {
		t.Fatalf("code %d %q", code, errb.String())
	}
}

func TestUninstallUserMode(t *testing.T) {
	home := t.TempDir()
	r := &recRunner{fail: map[string]error{"systemctl is-active": errors.New("inactive"), "sc.exe query": errors.New("1060")}}
	withUserInstall(t, home, r)
	var out, errb bytes.Buffer
	if code := run([]string{"uninstall"}, &out, &errb); code != 0 {
		t.Fatalf("exit %d: %s", code, errb.String())
	}
	joined := strings.Join(r.calls, "\n")
	if !strings.Contains(joined, "disable --now trellis-boot.service") && !strings.Contains(joined, "schtasks.exe /Delete") {
		t.Fatalf("calls:\n%s", joined)
	}
}

func TestRunUserModeToleratesMissingOwnerKeys(t *testing.T) {
	keys, err := loadOwnerKeysMode(filepath.Join(t.TempDir(), "owner-keys.json"), true)
	if err != nil || keys != nil {
		t.Fatalf("user mode, file not there yet: keys=%v err=%v", keys, err)
	}
	if _, err := loadOwnerKeysMode(filepath.Join(t.TempDir(), "owner-keys.json"), false); err == nil {
		t.Fatal("system mode must still fail on a named key file that is missing")
	}
}

func TestInstallSystemCopiesLogFlag(t *testing.T) {
	orig := installService
	t.Cleanup(func() { installService = orig })

	var gotName, gotExe string
	var gotArgs []string
	installService = func(name, exe string, args ...string) error {
		gotName, gotExe = name, exe
		gotArgs = append([]string(nil), args...)
		return nil
	}

	stateDir := t.TempDir()
	logPath := filepath.Join(t.TempDir(), "logs", "boot.log")
	var out, errb bytes.Buffer
	if code := run([]string{"install", "--mode", "system", "--state-dir", stateDir, "--log", logPath}, &out, &errb); code != 0 {
		t.Fatalf("exit %d: %s", code, errb.String())
	}

	hasPair := func(args []string, k, v string) bool {
		for i := 0; i+1 < len(args); i++ {
			if args[i] == k && args[i+1] == v {
				return true
			}
		}
		return false
	}
	if !hasPair(gotArgs, "--state-dir", stateDir) {
		t.Fatalf("installService(%q, %q, %v) missing --state-dir %q", gotName, gotExe, gotArgs, stateDir)
	}
	if !hasPair(gotArgs, "--log", logPath) {
		t.Fatalf("installService(%q, %q, %v) missing --log %q", gotName, gotExe, gotArgs, logPath)
	}
}
