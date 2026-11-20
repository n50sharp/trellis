//go:build windows

// Spike W2 Windows entrypoint: runs the fixed-path self-replace and LKG restore
// spike under C:\ProgramData\trellis-test-w2 using golang.org/x/sys/windows.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"golang.org/x/sys/windows"
)

func main() {
	os.Exit(runWindowsCLI(os.Args[1:]))
}

func runWindowsCLI(args []string) int {
	if len(args) > 0 {
		switch args[0] {
		case "version":
			fmt.Println(resolvedVersion())
			return 0
		case "fail-fast":
			return 1
		case "serve-fake":
			return runServeFake(args[1:], resolvedVersion(), FailFast == "true")
		case "run":
			args = args[1:]
		}
	}

	fs := flag.NewFlagSet("w2-selfreplace", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	nextExe := fs.String("next", "", "path to staged trellisd.next binary built with a different -X main.Version")
	badNextExe := fs.String("bad-next", "", "optional path to a bad binary built with -X main.FailFast=true")
	baseDir := fs.String("base-dir", defaultWindowsBaseDir, "base directory for temporary spike workspace")
	hbInterval := fs.Duration("heartbeat-interval", defaultHeartbeatInterval, "serve-fake heartbeat interval")
	keep := fs.Bool("keep", false, "keep temporary directory on exit (for debugging)")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	if *nextExe == "" {
		fmt.Fprintln(os.Stderr, "w2-selfreplace: -next <path-to-v2.exe> is required")
		fs.Usage()
		return 2
	}

	selfExe, err := os.Executable()
	if err != nil {
		fmt.Fprintf(os.Stderr, "os.Executable: %v\n", err)
		return 1
	}

	ops := newLocalOps()
	ops.renameFn = windowsMoveFileReplace
	ops.copyFn = func(src, dst string) error {
		return copyExecutableFile(windowsMoveFileReplace, src, dst)
	}

	cfg := SpikeConfig{
		SelfExe:           selfExe,
		NextExe:           *nextExe,
		BadNextExe:        *badNextExe,
		BaseDir:           *baseDir,
		HeartbeatInterval: *hbInterval,
		HeartbeatTimeout:  defaultHeartbeatTimeout,
		RetryPolicy:       defaultRetryPolicy(),
		KeepTemp:          *keep,
	}

	report, runErr := runSpike(context.Background(), cfg, ops)
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(report)

	if runErr != nil {
		fmt.Fprintf(os.Stderr, "w2-selfreplace failed: %v\n", runErr)
		return 1
	}
	if !report.Passed || !report.CleanupOK {
		return 1
	}
	return 0
}

func windowsMoveFileReplace(src, dst string) error {
	from, err := windows.UTF16PtrFromString(src)
	if err != nil {
		return err
	}
	to, err := windows.UTF16PtrFromString(dst)
	if err != nil {
		return err
	}
	return windows.MoveFileEx(from, to, windows.MOVEFILE_REPLACE_EXISTING)
}
