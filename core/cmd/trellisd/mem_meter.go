// v1.2.0 M0a (R206 "reduce the overall memory requirement"): the 'mem' line. trellisd writes one info
// line at start and every 5 minutes so every later memory card has a number to compare with: the Go
// heap against the process size, the idempotency cache, and the subscriber counts. The aux processes
// write the same line shape (proc, rss_mb, heap_mb, sys_mb, cpu_pct) from their own side.
// It reads counters only: no owner text, no secret, nothing on the request path (R200).
package main

import (
	"context"
	"fmt"
	"os"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"time"
)

// memMeterEvery is the gap between 'mem' lines.
const memMeterEvery = 5 * time.Minute

// memSources are the live counters the meter reads. A nil func reads as 0.
type memSources struct {
	CacheStats func() (entries int, bytes int64) // api.Server.CacheStats
	LiveSubs   func() int                        // live.Service.SubscriberCount
	FleetSubs  func() int                        // fleetd.Runtime.SubscriberCount
}

const mib = 1 << 20

// linuxClockTicks is USER_HZ, fixed at 100 on every Linux the core runs on.
const linuxClockTicks = 100

var memProcStart = time.Now()

// startMemMeter writes one 'mem' line now, then one every `every` until ctx ends or stop is called.
// stop cancels the meter itself and waits for the goroutine to exit, so a deferred stop never blocks.
func startMemMeter(ctx context.Context, logf func(string, ...any), src memSources, every time.Duration) (stop func()) {
	prevCPU, prevAt := time.Duration(0), memProcStart
	emit := func() {
		cpu := processCPUTime()
		now := time.Now()
		pct := 0.0
		if wall := now.Sub(prevAt); wall > 0 && cpu >= prevCPU {
			pct = float64(cpu-prevCPU) / float64(wall) * 100
		}
		prevCPU, prevAt = cpu, now
		logf("%s", memLine(src, pct))
	}
	emit()
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		t := time.NewTicker(every)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				emit()
			}
		}
	}()
	return func() { cancel(); <-done }
}

// memLine renders the line. cpuPct is the process CPU over the window since the last line.
func memLine(src memSources, cpuPct float64) string {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	var entries int
	var bytes int64
	if src.CacheStats != nil {
		entries, bytes = src.CacheStats()
	}
	var liveSubs, fleetSubs int
	if src.LiveSubs != nil {
		liveSubs = src.LiveSubs()
	}
	if src.FleetSubs != nil {
		fleetSubs = src.FleetSubs()
	}
	limit := debug.SetMemoryLimit(-1) // read-back only: -1 changes nothing
	limitMB := int64(0)
	if limit > 0 && limit < 1<<62 { // math.MaxInt64 means no limit; shown as 0
		limitMB = limit / mib
	}
	var b strings.Builder
	b.WriteString("mem proc=trellisd")
	kv := func(k string, v any) { fmt.Fprintf(&b, " %s=%v", k, v) }
	kv("rss_mb", processRSSBytes()/mib)
	kv("heap_mb", ms.HeapInuse/mib)
	kv("sys_mb", ms.Sys/mib)
	kv("cpu_pct", strconv.FormatFloat(cpuPct, 'f', 1, 64))
	kv("heap_inuse_mb", ms.HeapInuse/mib)
	kv("heap_sys_mb", ms.HeapSys/mib)
	kv("heap_released_mb", ms.HeapReleased/mib)
	kv("next_gc_mb", ms.NextGC/mib)
	kv("num_gc", ms.NumGC)
	kv("goroutines", runtime.NumGoroutine())
	kv("gomemlimit_mb", limitMB)
	kv("idem_entries", entries)
	kv("idem_bytes", bytes)
	kv("live_subs", liveSubs)
	kv("fleet_subs", fleetSubs)
	return b.String()
}

// processRSSBytes is the resident size from /proc (Linux); 0 where /proc is absent.
func processRSSBytes() uint64 {
	raw, err := os.ReadFile("/proc/self/status")
	if err != nil {
		return 0
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if rest, ok := strings.CutPrefix(line, "VmRSS:"); ok {
			f := strings.Fields(rest)
			if len(f) > 0 {
				kb, _ := strconv.ParseUint(f[0], 10, 64)
				return kb * 1024
			}
		}
	}
	return 0
}

// processCPUTime is user+system CPU time from /proc/self/stat (Linux); 0 where /proc is absent.
func processCPUTime() time.Duration {
	raw, err := os.ReadFile("/proc/self/stat")
	if err != nil {
		return 0
	}
	s := string(raw)
	i := strings.LastIndexByte(s, ')') // the command name may hold spaces
	if i < 0 {
		return 0
	}
	f := strings.Fields(s[i+1:]) // f[0] is state (field 3); utime and stime are fields 14 and 15
	if len(f) < 13 {
		return 0
	}
	ut, _ := strconv.ParseUint(f[11], 10, 64)
	st, _ := strconv.ParseUint(f[12], 10, 64)
	return time.Duration(ut+st) * time.Second / linuxClockTicks
}
