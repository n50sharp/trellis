//go:build linux

// Tests Linux sd_notify NOTIFY_SOCKET datagram support in package boot.
package boot_test

import (
	"context"
	"fmt"
	"net"
	"os"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/boot"
)

func TestLinuxSDNotifyReadyAndWatchdog(t *testing.T) {
	dir := t.TempDir()
	// Use an abstract Unix socket so the path stays well under Linux's 108-byte sun_path limit.
	sockPath := fmt.Sprintf("@trellis-test-notify-%d-%d", os.Getpid(), time.Now().UnixNano())
	conn, err := net.ListenUnixgram("unixgram", &net.UnixAddr{Name: sockPath, Net: "unixgram"})
	if err != nil {
		t.Fatalf("ListenUnixgram: %v", err)
	}
	defer conn.Close()

	t.Setenv("FAKECORE_WATCHDOG_MS", "35")
	copyFile(t, testBins.okV1, dir+"/"+coreName(), 0755)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	errCh := make(chan error, 1)
	go func() {
		errCh <- boot.Run(boot.Config{
			Ctx:          ctx,
			BinDir:       dir,
			StateDir:     dir,
			NotifySocket: sockPath,
			ReadyTimeout: 500 * time.Millisecond,
			BackoffMin:   20 * time.Millisecond,
			BackoffMax:   80 * time.Millisecond,
		})
	}()

	_ = conn.SetReadDeadline(time.Now().Add(1500 * time.Millisecond))
	var gotReady, gotWatchdog bool
	buf := make([]byte, 256)
	for !(gotReady && gotWatchdog) {
		n, err := conn.Read(buf)
		if err != nil {
			cancel()
			t.Fatalf("conn.Read (gotReady=%v, gotWatchdog=%v): %v", gotReady, gotWatchdog, err)
		}
		switch strings.TrimSpace(string(buf[:n])) {
		case "READY=1":
			gotReady = true
		case "WATCHDOG=1":
			gotWatchdog = true
		}
	}

	cancel()
	if err := <-errCh; err != nil {
		t.Fatalf("boot.Run: %v", err)
	}
}

func TestLinuxWatchdogFedDuringSlowReadyAndBackoff(t *testing.T) {
	dir := t.TempDir()
	sockPath := fmt.Sprintf("@trellis-test-wd-%d-%d", os.Getpid(), time.Now().UnixNano())
	conn, err := net.ListenUnixgram("unixgram", &net.UnixAddr{Name: sockPath, Net: "unixgram"})
	if err != nil {
		t.Fatalf("ListenUnixgram: %v", err)
	}
	defer conn.Close()

	// Use slowReadyV2 which never prints READY or WATCHDOG, so all WATCHDOG=1
	// datagrams must come from the shim's own loop during readiness wait & backoff.
	copyFile(t, testBins.slowReadyV2, dir+"/"+coreName(), 0755)
	t.Setenv("WATCHDOG_USEC", "60000") // 60 ms -> 30 ms heartbeat

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	errCh := make(chan error, 1)
	go func() {
		errCh <- boot.Run(boot.Config{
			Ctx:             ctx,
			BinDir:          dir,
			StateDir:        dir,
			NotifySocket:    sockPath,
			ReadyTimeout:    140 * time.Millisecond,
			MaxFailedStarts: 3,
			BackoffMin:      80 * time.Millisecond,
			BackoffMax:      80 * time.Millisecond,
			StopGrace:       200 * time.Millisecond,
		})
	}()

	_ = conn.SetReadDeadline(time.Now().Add(1500 * time.Millisecond))
	watchdogs := 0
	buf := make([]byte, 256)
	for watchdogs < 4 {
		n, err := conn.Read(buf)
		if err != nil {
			cancel()
			t.Fatalf("conn.Read after %d watchdogs: %v", watchdogs, err)
		}
		if strings.TrimSpace(string(buf[:n])) == "WATCHDOG=1" {
			watchdogs++
		}
	}

	cancel()
	if err := <-errCh; err != nil {
		t.Fatalf("boot.Run: %v", err)
	}
}
