package pane

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/errs"
)

func TestOriginValidationTable(t *testing.T) {
	cases := []struct {
		raw  string
		want string
		ok   bool
	}{
		{"https://shop.example", "https://shop.example", true},
		{"http://localhost:8080", "http://localhost:8080", true},
		{"http://127.0.0.1:9000", "http://127.0.0.1:9000", true},
		{"http://[::1]:3000", "http://[::1]:3000", true},
		{"HTTPS://Shop.Example:8443", "https://shop.example:8443", true},
		{"", "", false},
		{"   ", "", false},
		{"shop.example", "", false},
		{"ftp://shop.example", "", false},
		{"javascript:alert(1)", "", false},
		{"file:///etc/passwd", "", false},
		{"https://", "", false},
		{"https://:8080", "", false},
		{"https://shop.example/", "", false},
		{"https://shop.example/app", "", false},
		{"https://shop.example?x=1", "", false},
		{"https://shop.example?", "", false},
		{"https://shop.example#frag", "", false},
		{"https://shop.example#", "", false},
		{"https://user@shop.example", "", false},
		{"https://user:pass@shop.example", "", false},
		{"https://shop.example:99999", "", false},
		{"https://shop.example --remote-debugging-port=9222", "", false},
		{"--remote-debugging-port=9222", "", false},
		{"https://shop.example\x00", "", false},
		{"https://shop.example,other", "", false},
	}
	for _, tc := range cases {
		got, err := ValidateOrigin(tc.raw)
		if tc.ok {
			if err != nil || got != tc.want {
				t.Errorf("ValidateOrigin(%q) = (%q, %v), want (%q, nil)", tc.raw, got, err, tc.want)
			}
		} else if err == nil {
			t.Errorf("ValidateOrigin(%q) = %q, want error", tc.raw, got)
		}
	}
}

func TestBuildArgvGolden(t *testing.T) {
	cfg := Config{
		Enabled:        true,
		ChromiumPath:   "/opt/trellis/chromium/chrome-headless-shell",
		ChromiumSHA256: strings.Repeat("a", 64),
	}
	ag := accounts.Agent{Name: "coder", OSUser: "trellis-a-coder", UID: 1001, GID: 1001, Home: "/var/lib/trellis/agents/coder"}
	origin := "https://shop.example"
	argv, err := BuildArgv(cfg, ag, origin, Viewport{W: 1280, H: 800}, 20001)
	if err != nil {
		t.Fatalf("BuildArgv: %v", err)
	}
	wantProfile := filepath.Join(ag.Home, "panes", Slug(origin))
	cdp := []string{"--remote-debugging-pipe"}
	if runtime.GOOS == "windows" {
		cdp = []string{"--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1"}
	}
	want := append([]string{
		filepath.Clean(cfg.ChromiumPath),
		"--headless",
		"--no-sandbox",
	}, cdp...)
	want = append(want,
		"--user-data-dir="+wantProfile,
		"--window-size=1280,800",
		"--proxy-server=http://127.0.0.1:20001",
		"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
		"--no-first-run",
		"--disable-extensions",
		"--disable-sync",
		"--disable-default-apps",
		"--disable-background-networking",
		"--disable-gpu",
		"--use-angle=swiftshader",
		"--enable-unsafe-swiftshader",
		"--ignore-gpu-blocklist",
		"--hide-scrollbars",
		"--mute-audio",
	)
	if !reflect.DeepEqual(argv, want) {
		t.Fatalf("BuildArgv mismatch:\ngot:  %q\nwant: %q", argv, want)
	}

	// No flag injection through origin, viewport, or proxyPort.
	badInputs := []struct {
		name      string
		origin    string
		viewport  Viewport
		proxyPort int
	}{
		{"flag in origin", "https://evil.test --remote-debugging-port=9222", Viewport{1280, 800}, 20001},
		{"origin starts with dash", "--remote-debugging-port=9222", Viewport{1280, 800}, 20001},
		{"zero width", origin, Viewport{0, 800}, 20001},
		{"negative height", origin, Viewport{1280, -1}, 20001},
		{"huge viewport", origin, Viewport{99999, 800}, 20001},
		{"zero proxy port", origin, Viewport{1280, 800}, 0},
		{"bad proxy port", origin, Viewport{1280, 800}, 70000},
	}
	for _, tc := range badInputs {
		if got, err := BuildArgv(cfg, ag, tc.origin, tc.viewport, tc.proxyPort); err == nil {
			t.Errorf("%s: BuildArgv succeeded with %q", tc.name, got)
		}
	}
}

func TestBuildArgvWindowsLoopbackPort(t *testing.T) {
	cfg := Config{
		Enabled:        true,
		ChromiumPath:   "/opt/trellis/chromium/chrome-headless-shell.exe",
		ChromiumSHA256: strings.Repeat("a", 64),
	}
	ag := accounts.Agent{Name: "coder", OSUser: "trellis-a-coder", Home: "/var/lib/trellis/agents/coder"}
	argv, err := buildArgvForOS("windows", cfg, ag, "https://shop.example", Viewport{W: 1280, H: 800}, 20001)
	if err != nil {
		t.Fatalf("buildArgvForOS(windows): %v", err)
	}
	if !slices.Contains(argv, "--no-sandbox") {
		t.Fatalf("Windows argv missing --no-sandbox: %q", argv)
	}
	for _, want := range []string{"--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1"} {
		if !slices.Contains(argv, want) {
			t.Fatalf("Windows argv missing %q: %q", want, argv)
		}
	}
	for _, a := range argv {
		if a == "--remote-debugging-pipe" || strings.HasPrefix(a, "--remote-debugging-io-pipes") {
			t.Fatalf("Windows argv must not use pipes (they never answered under the agent account): %q", argv)
		}
	}
	// Linux stays on the pipe.
	lin, _ := buildArgvForOS("linux", cfg, ag, "https://shop.example", Viewport{W: 1280, H: 800}, 20001)
	if !slices.Contains(lin, "--remote-debugging-pipe") || slices.Contains(lin, "--remote-debugging-address=127.0.0.1") {
		t.Fatalf("linux argv changed: %q", lin)
	}
}

func TestProfilePerOrigin(t *testing.T) {
	home := t.TempDir()
	ag := accounts.Agent{Name: "coder", OSUser: "trellis-a-coder", UID: os.Getuid(), GID: os.Getgid(), Home: home}
	d1, err := EnsureProfileDir(ag, "https://app-a.example")
	if err != nil {
		t.Fatalf("EnsureProfileDir app-a: %v", err)
	}
	d2, err := EnsureProfileDir(ag, "https://app-b.example")
	if err != nil {
		t.Fatalf("EnsureProfileDir app-b: %v", err)
	}
	d3, err := EnsureProfileDir(ag, "http://app-a.example:8080")
	if err != nil {
		t.Fatalf("EnsureProfileDir app-a:8080: %v", err)
	}
	if d1 == d2 || d1 == d3 || d2 == d3 {
		t.Fatalf("expected distinct profile dirs, got %q %q %q", d1, d2, d3)
	}
	d1Again, err := EnsureProfileDir(ag, "HTTPS://APP-A.EXAMPLE")
	if err != nil || d1Again != d1 {
		t.Fatalf("same origin canonicalization = (%q, %v), want %q", d1Again, err, d1)
	}
	for _, d := range []string{filepath.Dir(d1), d1, d2, d3} {
		fi, err := os.Stat(d)
		if err != nil {
			t.Fatalf("stat %s: %v", d, err)
		}
		if fi.Mode().Perm() != 0o700 {
			t.Errorf("mode(%s) = %o, want 0700", d, fi.Mode().Perm())
		}
	}
}

func TestVerifyBinary(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "chrome-headless-shell")
	content := []byte("fake-chromium-binary")
	if err := os.WriteFile(bin, content, 0o755); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(content)
	goodHex := hex.EncodeToString(sum[:])

	if err := VerifyBinary(Config{Enabled: true, ChromiumPath: bin, ChromiumSHA256: goodHex}); err != nil {
		t.Fatalf("VerifyBinary(good) = %v", err)
	}
	if err := VerifyBinary(Config{Enabled: true, ChromiumPath: bin, ChromiumSHA256: "sha256:" + strings.ToUpper(goodHex)}); err != nil {
		t.Fatalf("VerifyBinary(prefixed) = %v", err)
	}
	err := VerifyBinary(Config{Enabled: true, ChromiumPath: bin, ChromiumSHA256: strings.Repeat("0", 64)})
	var te *errs.Error
	if !errors.As(err, &te) || te.Code != errs.E_BAD_SIGNATURE {
		t.Fatalf("VerifyBinary(mismatch) = %v, want E_BAD_SIGNATURE", err)
	}
	err = VerifyBinary(Config{Enabled: false, ChromiumPath: bin, ChromiumSHA256: goodHex})
	if !errors.As(err, &te) || te.Code != errs.E_UNAVAILABLE {
		t.Fatalf("VerifyBinary(disabled) = %v, want E_UNAVAILABLE", err)
	}
	err = VerifyBinary(Config{Enabled: true, ChromiumPath: bin + ".missing", ChromiumSHA256: goodHex})
	if !errors.As(err, &te) || te.Code != errs.E_UNAVAILABLE {
		t.Fatalf("VerifyBinary(missing) = %v, want E_UNAVAILABLE", err)
	}
}

// v1.0.12 (card t_13f3b8df item 1): God's Eye View's WebGL map (Cesium) never finished loading in Kheira's pane on Ryzen,
// so clicks on the map did nothing. Headless Chromium with --disable-gpu needs the software GL flags (as
// bench/explore-score/run-explore.mjs already uses) or WebGL never gets a context.
func TestBuildArgvSoftwareWebGL(t *testing.T) {
	cfg := Config{Enabled: true, ChromiumPath: "/opt/trellis/chromium/chrome-headless-shell", ChromiumSHA256: strings.Repeat("a", 64)}
	ag := accounts.Agent{Name: "overlord", OSUser: "trellis-a-overlord", Home: "/var/lib/trellis/agents/overlord"}
	for _, goos := range []string{"linux", "windows", "darwin"} {
		argv, err := buildArgvForOS(goos, cfg, ag, "http://127.0.0.1:42003", Viewport{W: 1440, H: 900}, 20001)
		if err != nil {
			t.Fatalf("%s: %v", goos, err)
		}
		for _, want := range []string{"--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"} {
			if !slices.Contains(argv, want) {
				t.Errorf("%s argv missing %q (WebGL pages never load): %q", goos, want, argv)
			}
		}
	}
}
