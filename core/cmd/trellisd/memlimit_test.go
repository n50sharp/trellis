package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"testing"

	"trellis.dev/core/internal/budget"
)

// The soft memory limit set at serve start.

func TestApplyMemoryLimit(t *testing.T) {
	cases := []struct {
		name      string
		env       string
		cfgMB     int
		wantSet   bool
		wantBytes int64
	}{
		{"no env, no config: 1 GiB", "", 0, true, 1 << 30},
		{"env set: left alone", "512MiB", 0, false, 0},
		{"env set beats config", "512MiB", 4096, false, 0},
		{"config 2048: 2 GiB", "", 2048, true, 2 << 30},
		{"negative config: default", "", -5, true, 1 << 30},
		{"zero config: default", "", 0, true, 1 << 30},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var got int64
			called := false
			bytes, applied := applyMemoryLimit(c.env, c.cfgMB, func(n int64) int64 { called = true; got = n; return 0 })
			if applied != c.wantSet || called != c.wantSet {
				t.Fatalf("applied=%v called=%v, want %v", applied, called, c.wantSet)
			}
			if c.wantSet && (bytes != c.wantBytes || got != c.wantBytes) {
				t.Fatalf("limit = %d (set %d), want %d", bytes, got, c.wantBytes)
			}
		})
	}
}

func TestApplyMemoryLimitRealRuntime(t *testing.T) {
	prev := debug.SetMemoryLimit(-1)
	defer debug.SetMemoryLimit(prev)
	if _, applied := applyMemoryLimit("", 0, debug.SetMemoryLimit); !applied {
		t.Fatal("not applied")
	}
	if got := debug.SetMemoryLimit(-1); got != 1<<30 {
		t.Fatalf("runtime limit = %d, want %d", got, 1<<30)
	}
}

func TestParseMemoryLimitMB(t *testing.T) {
	cases := []struct {
		name    string
		in      string
		want    int
		wantErr bool
	}{
		{"missing section", "[budget]\nagent_daily_usd = 5\n", 0, false},
		{"set", "[core]\nmemory_limit_mb = 2048  # two gig\n", 2048, false},
		{"other section ignored", "[pane]\nmemory_limit_mb = 9\n[core]\n", 0, false},
		{"zero", "[core]\nmemory_limit_mb = 0\n", 0, false},
		{"negative reads as 0", "[core]\nmemory_limit_mb = -3\n", 0, false},
		{"not a number", "[core]\nmemory_limit_mb = lots\n", 0, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := memoryLimitMB(budget.ParseCore([]byte(c.in)))
			if (err != nil) != c.wantErr || got != c.want {
				t.Fatalf("got %d, err %v; want %d, err=%v", got, err, c.want, c.wantErr)
			}
		})
	}
}

func TestLoadMemoryLimitMB(t *testing.T) {
	dir := t.TempDir()
	load := func(p string) (int, error) {
		c, err := loadCoreConfig(p, t.Logf)
		return c.MemoryMB, err
	}
	if mb, err := load(filepath.Join(dir, "none.toml")); mb != 0 || err != nil {
		t.Fatalf("missing file: %d, %v", mb, err)
	}
	p := filepath.Join(dir, "core.toml")
	if err := os.WriteFile(p, []byte("[core]\nmemory_limit_mb = 2048\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if mb, err := load(p); mb != 2048 || err != nil {
		t.Fatalf("file: %d, %v", mb, err)
	}
}

func TestLoadCoreConfigBadMemoryLimitOnlyLogged(t *testing.T) {
	p := writeCoreTOML(t, "[core]\nmemory_limit_mb = lots\n")
	var logs []string
	c, err := loadCoreConfig(p, func(format string, a ...any) { logs = append(logs, fmt.Sprintf(format, a...)) })
	if err != nil || c.MemoryMB != 0 {
		t.Fatalf("got %d, %v; want 0, nil", c.MemoryMB, err)
	}
	for _, l := range logs {
		if strings.HasPrefix(l, "memory limit:") {
			return
		}
	}
	t.Fatalf("not logged: %q", logs)
}
