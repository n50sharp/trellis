// A soft memory limit for trellisd.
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

	"trellis.dev/core/internal/budget"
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

// memoryLimitMB reads memory_limit_mb from the [core] table of the core config. Other keys are ignored.
// A negative value reads as 0 (use the default).
func memoryLimitMB(doc budget.CoreDoc) (int, error) {
	for _, e := range doc.Table("core") {
		if e.Key != "memory_limit_mb" {
			continue
		}
		n, err := strconv.Atoi(e.Raw)
		if err != nil {
			return 0, fmt.Errorf("core config line %d: memory_limit_mb wants a whole number of MiB, got %q", e.Line, e.Raw)
		}
		return max(n, 0), nil
	}
	return 0, nil
}

// setServeMemoryLimit is what runServe calls once at start.
func setServeMemoryLimit(cfgMB int, logf func(format string, a ...any)) {
	if limit, applied := applyMemoryLimit(os.Getenv("GOMEMLIMIT"), cfgMB, debug.SetMemoryLimit); applied {
		logf("memory limit: soft limit %d MiB (GOGC unchanged)", limit>>20)
	}
}
