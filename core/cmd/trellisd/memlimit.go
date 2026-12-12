// v1.2.0 M2 (R206 "reduce the overall memory requirement"): a soft memory limit for trellisd.
// With GOGC=100 and no limit the Go runtime may hold up to twice the live heap before it collects.
// At serve start we set a soft limit of 1 GiB (or [core] memory_limit_mb in the core config), unless
// the owner already set GOMEMLIMIT, which always wins. A soft limit never kills the process: above it
// the runtime only collects more often. GOGC stays 100. The 'mem' line shows the result as gomemlimit_mb.
package main

import (
	"fmt"
	"os"
	"runtime/debug"
	"strconv"
	"strings"
)

// defaultMemLimitBytes is the limit when neither GOMEMLIMIT nor memory_limit_mb is set.
const defaultMemLimitBytes int64 = 1 << 30

// applyMemoryLimit sets the soft limit through set (debug.SetMemoryLimit in serve) and returns the
// limit it chose. envValue is the GOMEMLIMIT variable: when it is not empty nothing is changed and
// applied is false. cfgMB of 0 or below means the default.
func applyMemoryLimit(envValue string, cfgMB int, set func(int64) int64) (limit int64, applied bool) {
	if strings.TrimSpace(envValue) != "" {
		return 0, false
	}
	limit = defaultMemLimitBytes
	if cfgMB > 0 {
		limit = int64(cfgMB) << 20
	}
	set(limit)
	return limit, true
}

// parseMemoryLimitMB reads memory_limit_mb from the [core] table of the core config. Other tables
// are ignored (each reader of that file takes its own). A negative value reads as 0 (use the default).
func parseMemoryLimitMB(data []byte) (int, error) {
	sec := ""
	for i, raw := range strings.Split(string(data), "\n") {
		if idx := strings.IndexByte(raw, '#'); idx >= 0 && !strings.Contains(raw[:idx], `"`) {
			raw = raw[:idx]
		}
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			sec = strings.TrimSpace(line[1 : len(line)-1])
			continue
		}
		if sec != "core" {
			continue
		}
		k, v, _ := strings.Cut(line, "=")
		if strings.TrimSpace(k) != "memory_limit_mb" {
			continue
		}
		n, err := strconv.Atoi(strings.TrimSpace(v))
		if err != nil {
			return 0, fmt.Errorf("core config line %d: memory_limit_mb wants a whole number of MiB, got %q", i+1, strings.TrimSpace(v))
		}
		if n < 0 {
			n = 0
		}
		return n, nil
	}
	return 0, nil
}

// loadMemoryLimitMB reads the core config file; a missing file means no override (0).
func loadMemoryLimitMB(path string) (int, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("read core config %q: %w", path, err)
	}
	return parseMemoryLimitMB(data)
}

// setServeMemoryLimit is what runServe calls once at start. A bad config value is reported and the
// default is used: a typo in an optional tuning key must not stop the core.
func setServeMemoryLimit(configPath string, logf func(format string, a ...any)) {
	mb, err := loadMemoryLimitMB(configPath)
	if err != nil {
		logf("memory limit: %v; using the default", err)
		mb = 0
	}
	if limit, applied := applyMemoryLimit(os.Getenv("GOMEMLIMIT"), mb, debug.SetMemoryLimit); applied {
		logf("memory limit: soft limit %d MiB (GOGC unchanged)", limit>>20)
	}
}
