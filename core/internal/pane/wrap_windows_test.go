//go:build windows

package pane

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

func TestWrapLaunchWindowsSpecAndArgv(t *testing.T) {
	home := filepath.Join(t.TempDir(), "home")
	ag := accounts.Agent{
		Name:      "coder",
		OSUser:    "trellis-a-coder",
		Home:      home,
		Workspace: filepath.Join(t.TempDir(), "ws"),
	}
	cfg := Config{
		Enabled:        true,
		ChromiumPath:   `C:\Program Files\Trellis\chromium\chrome-headless-shell.exe`,
		ChromiumSHA256: strings.Repeat("a", 64),
	}
	argv, err := BuildArgv(cfg, ag, "https://shop.example", Viewport{W: 1280, H: 800}, 20001)
	if err != nil {
		t.Fatalf("BuildArgv: %v", err)
	}

	inR, inW, pipeErr := os.Pipe()
	if pipeErr != nil {
		t.Fatal(pipeErr)
	}
	defer inR.Close()
	defer inW.Close()

	outR, outW, pipeErr := os.Pipe()
	if pipeErr != nil {
		t.Fatal(pipeErr)
	}
	defer outR.Close()
	defer outW.Close()

	var stdout, stderr bytes.Buffer
	caps := supervisor.Caps{MemBytes: 2 << 30, Procs: 512}
	spec, toClose, wrapErr := WrapLaunch(sandbox.Mechanism{}, "", ag, caps, nil, argv[0], argv[1:], inR, outW, &stdout, &stderr)
	if wrapErr != nil {
		t.Fatalf("WrapLaunch: %v", wrapErr)
	}

	if spec.Principal != "agent:coder" || spec.Kind != supervisor.KindAgent || spec.OSUser != "trellis-a-coder" {
		t.Fatalf("unexpected identity fields: %+v", spec)
	}
	if spec.Exe != argv[0] {
		t.Fatalf("Exe = %q, want %q", spec.Exe, argv[0])
	}
	if !reflect.DeepEqual(spec.Args, argv[1:]) {
		t.Fatalf("Args = %q, want %q", spec.Args, argv[1:])
	}
	if spec.Dir != home || spec.Caps != caps {
		t.Fatalf("Dir=%q Caps=%+v, want Dir=%q Caps=%+v", spec.Dir, spec.Caps, home, caps)
	}
	if len(spec.ExtraFiles) != 2 || spec.ExtraFiles[0] != inR || spec.ExtraFiles[1] != outW {
		t.Fatalf("ExtraFiles = %v, want [inR, outW]", spec.ExtraFiles)
	}
	if len(toClose) != 2 || toClose[0] != inR || toClose[1] != outW {
		t.Fatalf("toClose = %v, want [inR, outW]", toClose)
	}
	if !slices.Contains(spec.Args, "--no-sandbox") {
		t.Fatalf("Args missing --no-sandbox: %q", spec.Args)
	}
	wantCDP := "--remote-debugging-io-pipes=" + supervisor.ExtraHandlesPlaceholder
	if !slices.Contains(spec.Args, wantCDP) {
		t.Fatalf("Args missing %q: %q", wantCDP, spec.Args)
	}
	if slices.Contains(spec.Args, "--remote-debugging-pipe") {
		t.Fatalf("Windows Args must not contain --remote-debugging-pipe: %q", spec.Args)
	}
	envStr := strings.Join(spec.Env, "\n")
	for _, key := range []string{"USERPROFILE=" + home, "HOME=" + home, "SystemRoot=", "PATH=", "TEMP=" + home, "TMP=" + home} {
		if !strings.Contains(envStr, key) {
			t.Fatalf("Env missing %q in %q", key, spec.Env)
		}
	}

	if _, _, nilErr := WrapLaunch(sandbox.Mechanism{}, "", ag, caps, nil, argv[0], argv[1:], nil, outW, &stdout, &stderr); nilErr == nil {
		t.Fatal("WrapLaunch with nil cdpIn succeeded, want error")
	}
}
