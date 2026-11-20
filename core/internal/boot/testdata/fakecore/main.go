// Command fakecore is a test helper binary built by boot package tests.
package main

import (
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var (
	defaultMode = "ok"
	versionStr  = "0.1.0"
)

func main() {
	if len(os.Args) >= 2 && os.Args[1] == "version" {
		fmt.Printf("trellisd %s (test) %s/%s\n", versionStr, runtime.GOOS, runtime.GOARCH)
		return
	}
	// Install the stop handler before logging "started" so a test that stops the core right
	// after seeing the log line never races the default SIGTERM action.
	sigCh = make(chan os.Signal, 2)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	mode := defaultMode
	if m := os.Getenv("FAKECORE_MODE"); m != "" {
		mode = m
	}
	if logPath := os.Getenv("FAKECORE_LOG"); logPath != "" {
		_ = os.MkdirAll(filepath.Dir(logPath), 0755)
		if f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600); err == nil {
			_, _ = fmt.Fprintf(f, "%s %s %s\n", versionStr, mode, strings.Join(os.Args[1:], " "))
			_ = f.Close()
		}
	}
	switch mode {
	case "exit1":
		os.Exit(1)
	case "slow-ready":
		waitStop(5 * time.Second)
		os.Exit(1)
	case "exit-after-ready":
		fmt.Fprintln(os.Stdout, "READY=1")
		time.Sleep(25 * time.Millisecond)
		os.Exit(1)
	case "crash-once":
		fmt.Fprintln(os.Stdout, "READY=1")
		if flagFile := os.Getenv("FAKECORE_ONCE_FILE"); flagFile != "" {
			if _, err := os.Stat(flagFile); os.IsNotExist(err) {
				_ = os.WriteFile(flagFile, []byte("1"), 0600)
				ms, _ := strconv.Atoi(os.Getenv("FAKECORE_CRASH_DELAY_MS"))
				if ms <= 0 {
					ms = 150
				}
				time.Sleep(time.Duration(ms) * time.Millisecond)
				os.Exit(1)
			}
		}
		runHealthy()
	default:
		fmt.Fprintln(os.Stdout, "READY=1")
		runHealthy()
	}
}

func runHealthy() {
	if ms, err := strconv.Atoi(os.Getenv("FAKECORE_WATCHDOG_MS")); err == nil && ms > 0 {
		go func() {
			for range time.Tick(time.Duration(ms) * time.Millisecond) {
				fmt.Fprintln(os.Stdout, "WATCHDOG=1")
			}
		}()
	}
	waitStop(30 * time.Second)
}

var sigCh chan os.Signal

func waitStop(maxWait time.Duration) {
	select {
	case <-sigCh:
		if stopLog := os.Getenv("FAKECORE_STOP_LOG"); stopLog != "" {
			if f, err := os.OpenFile(stopLog, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600); err == nil {
				_, _ = fmt.Fprintf(f, "%s stopped\n", versionStr)
				_ = f.Close()
			}
		}
	case <-time.After(maxWait):
	}
}
