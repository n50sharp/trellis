// T079 (spec 007 design decision 16, scenario 14): the version is baked in through -ldflags, so
// `trellisd version` needs neither git (empty PATH) nor the network (proxies point at a closed loopback port).
package main

import (
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"testing"
)

func TestVersionStartupBakedOffline(t *testing.T) {
	if testing.Short() {
		t.Skip("builds trellisd; skipped with -short")
	}
	goBin := filepath.Join(runtime.GOROOT(), "bin", "go")
	if runtime.GOOS == "windows" {
		goBin += ".exe"
	}
	if _, err := os.Stat(goBin); err != nil {
		p, lerr := exec.LookPath("go")
		if lerr != nil {
			t.Skip("go toolchain not found")
		}
		goBin = p
	}
	tags := ""
	if bi, ok := debug.ReadBuildInfo(); ok {
		for _, s := range bi.Settings {
			if s.Key == "-tags" {
				tags = s.Value
			}
		}
	}

	const ver, commit = "9.8.7-t079", "abc1234"
	exe := filepath.Join(t.TempDir(), "trellisd")
	if runtime.GOOS == "windows" {
		exe += ".exe"
	}
	args := []string{"build", "-trimpath", "-o", exe,
		"-ldflags", "-X trellis.dev/core/internal/version.Version=" + ver + " -X trellis.dev/core/internal/version.Commit=" + commit}
	if tags != "" {
		args = append(args, "-tags", tags)
	}
	build := exec.Command(goBin, append(args, ".")...)
	build.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("go build: %v\n%s", err, out)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	proxy := "http://" + ln.Addr().String()
	ln.Close() // closed: any proxied request would fail

	cmd := exec.Command(exe, "version")
	cmd.Dir = t.TempDir()
	cmd.Env = []string{"PATH=", "HTTP_PROXY=" + proxy, "HTTPS_PROXY=" + proxy, "http_proxy=" + proxy, "https_proxy=" + proxy, "NO_PROXY=", "HOME=" + cmd.Dir}
	if runtime.GOOS == "windows" {
		cmd.Env = append(cmd.Env, "SystemRoot="+os.Getenv("SystemRoot"))
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("trellisd version: %v\n%s", err, out)
	}
	want := "trellisd " + ver + " (" + commit + ") " + runtime.GOOS + "/" + runtime.GOARCH
	if got := strings.TrimSpace(string(out)); got != want {
		t.Fatalf("trellisd version = %q, want %q", got, want)
	}
}
