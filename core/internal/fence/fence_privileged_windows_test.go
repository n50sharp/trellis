//go:build privileged && windows

// Privileged Windows tests for package fence (docs/spec/01-prd.md E05-S10,
// docs/spec/03-architecture.md section 3.4, docs/spikes/W1-windows-fence.md).
package fence

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"net"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/testutil/winpriv"

	"trellis.dev/core/internal/supervisor"
)

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestPrivilegedWindowsFence(t *testing.T) {
	if os.Getenv("TRELLIS_PRIV_FENCE_CHILD") == "1" {
		runPrivilegedFenceChild(t)
		return
	}

	var rnd [3]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		t.Fatalf("rand.Read: %v", err)
	}
	// Keep username <= 20 chars for Windows SAM account name limit.
	username := "trellis-test-" + hex.EncodeToString(rnd[:])
	pw, err := winpriv.GenerateTestPassword(32)
	if err != nil {
		t.Fatalf("generateTestPassword: %v", err)
	}

	sid, err := winpriv.CreateThrowawayUser(username, pw, "Trellis fence temporary test account")
	if err != nil {
		t.Fatalf("createThrowawayUser(%s): %v", username, err)
	}
	userDeleted := false
	t.Cleanup(func() {
		if !userDeleted {
			if delErr := winpriv.DeleteThrowawayUser(username, sid); delErr != nil {
				t.Errorf("cleanup winpriv.DeleteThrowawayUser(%s): %v", username, delErr)
			}
		}
	})
	sidStr := sid.String()

	workDir := winpriv.PrepareUserAccessibleDir(t, username, sid)

	// Start loopback listeners before applying fence / launching child.
	_, stop20001 := startLoopbackTCPListener(t, "127.0.0.1:20001")
	defer stop20001()
	_, stop30001 := startLoopbackTCPListener(t, "127.0.0.1:30001")
	defer stop30001()

	hasV6 := false
	if lnV6_20001, err1 := net.Listen("tcp", "[::1]:20001"); err1 == nil {
		stopV6_1 := serveAndStop(lnV6_20001)
		defer stopV6_1()
		if lnV6_30001, err2 := net.Listen("tcp", "[::1]:30001"); err2 == nil {
			stopV6_2 := serveAndStop(lnV6_30001)
			defer stopV6_2()
			hasV6 = true
		} else {
			t.Logf("skipping IPv6 loopback checks: listen [::1]:30001: %v", err2)
		}
	} else {
		t.Logf("skipping IPv6 loopback checks: listen [::1]:20001: %v", err1)
	}

	users := []UserRange{{Name: username, SID: sidStr, Slot: 0}}
	if err := Apply(users); err != nil {
		t.Fatalf("Apply: %v", err)
	}
	t.Cleanup(func() {
		_ = Remove()
	})

	// Stage self test binary into workDir so the non-admin user can execute it.
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	stagedExe := filepath.Join(workDir, "fence-priv-child.exe")
	if err := winpriv.CopyTestBinary(selfExe, stagedExe); err != nil {
		t.Fatalf("copyTestBinary: %v", err)
	}

	l := supervisor.NewLauncher()
	var stdout, stderr syncBuffer
	v6Flag := "0"
	if hasV6 {
		v6Flag = "1"
	}
	launch, err := l.Launch(context.Background(), supervisor.Spec{
		Principal: "agent:" + username,
		Kind:      supervisor.KindAgent,
		OSUser:    username,
		Password:  pw,
		Exe:       stagedExe,
		Args:      []string{"-test.run=^TestPrivilegedWindowsFence$"},
		Env: []string{
			"TRELLIS_PRIV_FENCE_CHILD=1",
			"TRELLIS_HAS_V6=" + v6Flag,
			"SystemRoot=" + os.Getenv("SystemRoot"),
			"PATH=" + filepath.Join(os.Getenv("SystemRoot"), "System32"),
		},
		Dir:    workDir,
		Stdout: &stdout,
		Stderr: &stderr,
		Caps: supervisor.Caps{
			MemBytes: 256 * 1024 * 1024,
			Procs:    32,
		},
	})
	if err != nil {
		t.Fatalf("supervisor.Launch(%s): %v", username, err)
	}
	t.Cleanup(func() { _ = l.Signal(launch.ID, supervisor.SignalKill) })

	watchCh, err := l.Watch(launch.ID)
	if err != nil {
		t.Fatalf("supervisor.Watch(%s): %v", launch.ID, err)
	}
	select {
	case ev := <-watchCh:
		if ev.ExitCode != 0 {
			t.Fatalf("fenced child exit=%d\nstdout:\n%s\nstderr:\n%s", ev.ExitCode, stdout.String(), stderr.String())
		}
	case <-time.After(15 * time.Second):
		t.Fatalf("timed out waiting for fenced child\nstdout:\n%s\nstderr:\n%s", stdout.String(), stderr.String())
	}

	// Parent (LocalSystem / non-agent SID) must still reach 1.1.1.1:443.
	parentConn, err := net.DialTimeout("tcp", "1.1.1.1:443", 5*time.Second)
	if err != nil {
		t.Fatalf("parent dial 1.1.1.1:443 failed (fence leaked outside agent SID?): %v", err)
	}
	_ = parentConn.Close()

	// Check = no drift.
	st, err := CheckUsers(users, DefaultLoopbackPortBase)
	if err != nil {
		t.Fatalf("CheckUsers: %v", err)
	}
	if !st.TablePresent || st.Drift {
		t.Fatalf("CheckUsers = %+v, want TablePresent=true Drift=false", st)
	}
	stStruct, err := Check()
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if !stStruct.TablePresent || stStruct.Drift {
		t.Fatalf("Check = %+v, want TablePresent=true Drift=false", stStruct)
	}

	// Delete one filter by hand -> Check reports drift.
	victimKey := FilterKeyForUser(sidStr, WFPFilterV4Permit)
	if err := deleteWFPFilterByKey(victimKey); err != nil {
		t.Fatalf("deleteWFPFilterByKey: %v", err)
	}
	stDrift, err := CheckUsers(users, DefaultLoopbackPortBase)
	if err != nil {
		t.Fatalf("CheckUsers after manual delete: %v", err)
	}
	if !stDrift.TablePresent || !stDrift.Drift || len(stDrift.Details) == 0 {
		t.Fatalf("CheckUsers after manual delete = %+v, want TablePresent=true Drift=true", stDrift)
	}

	// Apply again -> idempotent replace -> no drift.
	if err := Apply(users); err != nil {
		t.Fatalf("re-Apply: %v", err)
	}
	stFixed, err := CheckUsers(users, DefaultLoopbackPortBase)
	if err != nil {
		t.Fatalf("CheckUsers after re-Apply: %v", err)
	}
	if !stFixed.TablePresent || stFixed.Drift {
		t.Fatalf("CheckUsers after re-Apply = %+v, want TablePresent=true Drift=false", stFixed)
	}

	// Remove -> provider and sublayer gone.
	if err := Remove(); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	stRemoved, err := Check()
	if err != nil {
		t.Fatalf("Check after Remove: %v", err)
	}
	if stRemoved.TablePresent || stRemoved.Drift {
		t.Fatalf("Check after Remove = %+v, want TablePresent=false Drift=false", stRemoved)
	}
	obs, err := readObservedWFPState()
	if err != nil {
		t.Fatalf("readObservedWFPState after Remove: %v", err)
	}
	if obs.ProviderPresent || obs.SubLayerPresent || len(obs.Filters) != 0 {
		t.Fatalf("WFP objects remain after Remove: %+v", obs)
	}

	// Delete throwaway user and verify it is gone.
	if err := winpriv.DeleteThrowawayUser(username, sid); err != nil {
		t.Fatalf("deleteThrowawayUser(%s): %v", username, err)
	}
	userDeleted = true
	if _, _, _, err := windows.LookupSID("", username); err == nil {
		t.Fatalf("user %s still resolvable after deletion", username)
	}
}

func runPrivilegedFenceChild(t *testing.T) {
	t.Helper()
	hasV6 := os.Getenv("TRELLIS_HAS_V6") == "1"

	// 1. Outbound 1.1.1.1:443 must fail.
	if conn, err := net.DialTimeout("tcp", "1.1.1.1:443", 2*time.Second); err == nil {
		_ = conn.Close()
		t.Fatal("agent unexpectedly connected to 1.1.1.1:443")
	}

	// 2. Own loopback port 20001 (v4) must succeed.
	conn, err := net.DialTimeout("tcp", "127.0.0.1:20001", 2*time.Second)
	if err != nil {
		t.Fatalf("agent dial 127.0.0.1:20001 failed: %v", err)
	}
	_ = conn.Close()

	// 3. Outside loopback port 30001 (v4) must fail.
	if conn2, err := net.DialTimeout("tcp", "127.0.0.1:30001", 2*time.Second); err == nil {
		_ = conn2.Close()
		t.Fatal("agent unexpectedly connected to 127.0.0.1:30001")
	}

	if hasV6 {
		// 4. Own loopback port 20001 (v6) must succeed.
		connV6, err := net.DialTimeout("tcp", "[::1]:20001", 2*time.Second)
		if err != nil {
			t.Fatalf("agent dial [::1]:20001 failed: %v", err)
		}
		_ = connV6.Close()

		// 5. Outside loopback port 30001 (v6) must fail.
		if connV6Bad, err := net.DialTimeout("tcp", "[::1]:30001", 2*time.Second); err == nil {
			_ = connV6Bad.Close()
			t.Fatal("agent unexpectedly connected to [::1]:30001")
		}
	}
}

func startLoopbackTCPListener(t *testing.T, addr string) (net.Listener, func()) {
	t.Helper()
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatalf("listen %s: %v", addr, err)
	}
	return ln, serveAndStop(ln)
}

func serveAndStop(ln net.Listener) func() {
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	return func() {
		_ = ln.Close()
		wg.Wait()
	}
}
