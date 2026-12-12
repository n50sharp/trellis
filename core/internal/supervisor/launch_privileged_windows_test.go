//go:build windows && privileged

package supervisor

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/testutil/winpriv"

	"trellis.dev/core/internal/errs"
)

var (
	modPrivAdvapi32                = windows.NewLazySystemDLL("advapi32.dll")
	procPrivCreateProcessWithToken = modPrivAdvapi32.NewProc("CreateProcessWithTokenW")
)

func TestPrivilegedWindowsLaunchAsThrowawayUser(t *testing.T) {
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

	sid, err := winpriv.CreateThrowawayUser(username, pw, "Trellis supervisor temporary test account")
	if err != nil {
		t.Fatalf("createThrowawayUser(%s): %v", username, err)
	}
	t.Cleanup(func() {
		if delErr := winpriv.DeleteThrowawayUser(username, sid); delErr != nil {
			t.Errorf("cleanup winpriv.DeleteThrowawayUser(%s): %v", username, delErr)
		}
	})

	workDir := winpriv.PrepareUserAccessibleDir(t, username, sid)

	w := openTestLedger(t)
	l := NewLauncher(WithLedger(w))

	var stdout syncBuffer
	var stderr syncBuffer
	spec := Spec{
		Principal: "agent:" + username,
		Kind:      KindAgent,
		OSUser:    username,
		Password:  pw,
		Exe:       "whoami.exe",
		Env: []string{
			"SystemRoot=" + os.Getenv("SystemRoot"),
			"PATH=" + filepath.Join(os.Getenv("SystemRoot"), "System32"),
		},
		Dir:    workDir,
		Stdout: &stdout,
		Stderr: &stderr,
		Caps: Caps{
			MemBytes: 128 * 1024 * 1024,
			Procs:    8,
		},
	}

	// First try the real production CreateProcessAsUser path (no seclogon fallback).
	launch, err := l.Launch(context.Background(), spec)
	if err != nil {
		// Outside LocalSystem/TrellisBoot, an interactive elevated Administrator lacks
		// SeAssignPrimaryTokenPrivilege and production must reject with E_FORBIDDEN rather
		// than silently falling back to seclogon.
		assertErrCode(t, err, errs.E_FORBIDDEN)
		t.Logf("CreateProcessAsUser rejected without SeAssignPrimaryTokenPrivilege (%v); "+
			"installing _test.go-only CreateProcessWithTokenW hook to verify LogonUser + Job Object + whoami. "+
			"Gap: cross-user CreateProcessAsUser + PROC_THREAD_ATTRIBUTE_HANDLE_LIST requires LocalSystem.", err)

		installTestCreateProcessWithTokenHook(t)
		stdout = syncBuffer{}
		stderr = syncBuffer{}
		launch, err = l.Launch(context.Background(), spec)
		if err != nil {
			t.Fatalf("Launch(%s) with test hook: %v", username, err)
		}
	}
	t.Cleanup(func() { _ = l.Signal(launch.ID, SignalKill) })

	watchCh, err := l.Watch(launch.ID)
	if err != nil {
		t.Fatalf("Watch(%s): %v", launch.ID, err)
	}
	select {
	case ev := <-watchCh:
		if ev.ExitCode != 0 {
			t.Fatalf("whoami exit=%d (stderr=%q)", ev.ExitCode, stderr.String())
		}
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for whoami")
	}

	out := strings.TrimSpace(stdout.String())
	if !strings.Contains(strings.ToLower(out), strings.ToLower(username)) {
		t.Fatalf("whoami output %q does not name %q (stderr=%q)", out, username, stderr.String())
	}

	// Verify password never appears in launch records or ledger events.
	evs := readLedgerEvents(t, w)
	for _, ev := range evs {
		if strings.Contains(string(ev.Payload), pw) {
			t.Fatalf("password leaked into ledger event %s", ev.Kind)
		}
	}

	// Verify parent inheritable handles (e.g. an open exclusive file handle marked
	// HANDLE_FLAG_INHERIT) are not leaked into the child under the active cross-user
	// launch path (CreateProcessAsUser under LocalSystem, or the _test.go hook on Admin).
	t.Run("HandleIsolation", func(t *testing.T) {
		selfExe, err := os.Executable()
		if err != nil {
			t.Fatalf("os.Executable: %v", err)
		}
		stagedExe := filepath.Join(workDir, "supervisor-helper.exe")
		if err := winpriv.CopyTestBinary(selfExe, stagedExe); err != nil {
			t.Fatalf("copyTestBinary: %v", err)
		}

		canaryPath := filepath.Join(t.TempDir(), "inheritable-canary.txt")
		canary16, err := windows.UTF16PtrFromString(canaryPath)
		if err != nil {
			t.Fatalf("UTF16PtrFromString: %v", err)
		}
		sa := windows.SecurityAttributes{
			Length:        uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
			InheritHandle: 1,
		}
		canaryH, err := windows.CreateFile(
			canary16,
			windows.GENERIC_READ|windows.GENERIC_WRITE,
			0, // exclusive; no FILE_SHARE_DELETE so os.Remove fails if child inherits it
			&sa,
			windows.CREATE_ALWAYS,
			windows.FILE_ATTRIBUTE_NORMAL,
			0,
		)
		runtime.KeepAlive(canary16)
		if err != nil {
			t.Fatalf("CreateFile(canary): %v", err)
		}
		defer func() {
			if canaryH != 0 {
				_ = windows.CloseHandle(canaryH)
			}
		}()

		child, err := l.Launch(context.Background(), Spec{
			Principal: "agent:" + username + "-handles",
			Kind:      KindAgent,
			OSUser:    username,
			Password:  pw,
			Exe:       stagedExe,
			Args:      []string{"-test.run=^TestWindowsHelperProcess$"},
			Env: []string{
				"TRELLIS_WIN_HELPER_MODE=sleep",
				"SystemRoot=" + os.Getenv("SystemRoot"),
			},
			Dir: workDir,
		})
		if err != nil {
			t.Fatalf("Launch(HandleIsolation): %v", err)
		}
		watchISO, err := l.Watch(child.ID)
		if err != nil {
			_ = l.Signal(child.ID, SignalKill)
			t.Fatalf("Watch(HandleIsolation): %v", err)
		}
		t.Cleanup(func() {
			_ = l.Signal(child.ID, SignalKill)
			select {
			case <-watchISO:
			case <-time.After(5 * time.Second):
			}
		})

		if _, ok := l.Lookup(child.PID); !ok {
			t.Fatalf("Lookup(%d) = false while child should be running", child.PID)
		}

		_ = windows.CloseHandle(canaryH)
		canaryH = 0

		if err := os.Remove(canaryPath); err != nil {
			t.Fatalf("os.Remove(canary) failed while child alive (handle leaked?): %v", err)
		}
	})
}

// installTestCreateProcessWithTokenHook installs a test-only CreateProcessWithTokenW
// shim for privileged test runs executed from an interactive elevated Administrator shell
// (which lacks SeAssignPrimaryTokenPrivilege). Production builds never set this hook.
func installTestCreateProcessWithTokenHook(t *testing.T) {
	t.Helper()
	prev := testSpawnWithTokenHook
	testSpawnWithTokenHook = func(
		token windows.Token,
		app16, cmd16 *uint16,
		flags uint32,
		envPtr, dir16 *uint16,
		pipes *stdPipes,
	) (windows.ProcessInformation, error) {
		plainSI := windows.StartupInfo{
			Cb:        uint32(unsafe.Sizeof(windows.StartupInfo{})),
			Flags:     windows.STARTF_USESTDHANDLES,
			StdInput:  pipes.stdIn,
			StdOutput: pipes.stdOut,
			StdErr:    pipes.stdErr,
		}
		var pi windows.ProcessInformation
		r1, _, callErr := procPrivCreateProcessWithToken.Call(
			uintptr(token),
			0,
			uintptr(unsafe.Pointer(app16)),
			uintptr(unsafe.Pointer(cmd16)),
			uintptr(flags),
			uintptr(unsafe.Pointer(envPtr)),
			uintptr(unsafe.Pointer(dir16)),
			uintptr(unsafe.Pointer(&plainSI)),
			uintptr(unsafe.Pointer(&pi)),
		)
		runtime.KeepAlive(&plainSI)
		if r1 == 0 {
			return windows.ProcessInformation{}, callErr
		}
		return pi, nil
	}
	t.Cleanup(func() {
		testSpawnWithTokenHook = prev
	})
}
