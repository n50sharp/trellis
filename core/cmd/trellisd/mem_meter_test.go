// v1.2.0 M0a (R206): the 'mem' line trellisd writes at start and every 5 minutes.
package main

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type memLines struct {
	mu    sync.Mutex
	lines []string
}

func (m *memLines) logf(format string, args ...any) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.lines = append(m.lines, strings.TrimSpace(fmt.Sprintf(format, args...)))
}

func (m *memLines) snapshot() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string(nil), m.lines...)
}

func parseMemLine(t *testing.T, line string) map[string]string {
	t.Helper()
	f := strings.Fields(line)
	if len(f) == 0 || f[0] != "mem" {
		t.Fatalf("line does not start with 'mem': %q", line)
	}
	kv := map[string]string{}
	for _, p := range f[1:] {
		k, v, ok := strings.Cut(p, "=")
		if !ok {
			t.Fatalf("field %q is not key=value in %q", p, line)
		}
		kv[k] = v
	}
	return kv
}

func TestMemMeterWritesOneLineAtStartWithEveryField(t *testing.T) {
	var out memLines
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stop := startMemMeter(ctx, out.logf, memSources{
		CacheStats: func() (int, int64) { return 3, 1234 },
		LiveSubs:   func() int { return 2 },
		FleetSubs:  func() int { return 5 },
	}, time.Hour)
	defer stop()

	lines := out.snapshot()
	if len(lines) != 1 {
		t.Fatalf("lines at start = %d, want 1: %q", len(lines), lines)
	}
	kv := parseMemLine(t, lines[0])
	for _, k := range []string{"proc", "rss_mb", "heap_mb", "sys_mb", "cpu_pct", "heap_inuse_mb", "heap_sys_mb",
		"heap_released_mb", "next_gc_mb", "num_gc", "goroutines", "gomemlimit_mb", "idem_entries", "idem_bytes",
		"live_subs", "fleet_subs"} {
		v, ok := kv[k]
		if !ok {
			t.Fatalf("field %s missing in %q", k, lines[0])
		}
		if k == "proc" {
			if v != "trellisd" {
				t.Fatalf("proc = %q, want trellisd", v)
			}
			continue
		}
		f, err := strconv.ParseFloat(v, 64)
		if err != nil || f < 0 {
			t.Fatalf("field %s = %q, want a number >= 0", k, v)
		}
	}
	if kv["idem_entries"] != "3" || kv["idem_bytes"] != "1234" || kv["live_subs"] != "2" || kv["fleet_subs"] != "5" {
		t.Fatalf("source counts not carried into the line: %q", lines[0])
	}
}

func TestMemMeterTicksAndStopsWithContext(t *testing.T) {
	var out memLines
	ctx, cancel := context.WithCancel(context.Background())
	stop := startMemMeter(ctx, out.logf, memSources{}, 20*time.Millisecond)
	deadline := time.Now().Add(3 * time.Second)
	for len(out.snapshot()) < 3 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if n := len(out.snapshot()); n < 3 {
		t.Fatalf("lines after ticks = %d, want >= 3", n)
	}
	cancel()
	stop() // returns once the goroutine has exited
	n := len(out.snapshot())
	time.Sleep(80 * time.Millisecond)
	if got := len(out.snapshot()); got != n {
		t.Fatalf("meter kept writing after shutdown: %d -> %d lines", n, got)
	}
}
