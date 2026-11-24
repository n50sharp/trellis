//go:build windows

package supervisor

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/ledger"
)

func currentUsername(t *testing.T) string {
	t.Helper()
	u, err := user.Current()
	if err != nil {
		t.Fatalf("user.Current: %v", err)
	}
	return u.Username
}

func readLedgerEvents(t *testing.T, w *ledger.Writer) []ledger.Event {
	t.Helper()
	evs, err := w.Read(1, 0)
	if err != nil {
		t.Fatalf("ledger.Read: %v", err)
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("ledger.Verify: %v", err)
	}
	return evs
}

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

// TestWindowsHelperProcess acts as a deterministic child/grandchild target for
// Windows supervisor tests when TRELLIS_WIN_HELPER_MODE is set.
func TestWindowsHelperProcess(t *testing.T) {
	mode := os.Getenv("TRELLIS_WIN_HELPER_MODE")
	if mode == "" {
		return
	}
	switch mode {
	case "sleep":
		for i := 0; i < 120; i++ {
			time.Sleep(500 * time.Millisecond)
		}
	case "grandchild":
		exe, err := os.Executable()
		if err != nil {
			t.Fatalf("os.Executable: %v", err)
		}
		cmd := exec.Command(exe, "-test.run=^TestWindowsHelperProcess$")
		cmd.Env = append(os.Environ(), "TRELLIS_WIN_HELPER_MODE=sleep")
		if err := cmd.Start(); err != nil {
			t.Fatalf("spawn grandchild: %v", err)
		}
		outFile := os.Getenv("TRELLIS_WIN_HELPER_OUT")
		if outFile != "" {
			payload := fmt.Sprintf("%d,%d\n", os.Getpid(), cmd.Process.Pid)
			if err := os.WriteFile(outFile, []byte(payload), 0o600); err != nil {
				t.Fatalf("write pid file: %v", err)
			}
		}
		for i := 0; i < 120; i++ {
			time.Sleep(500 * time.Millisecond)
		}
	case "io-pipes":
		var pipeArg string
		for _, a := range os.Args[1:] {
			if strings.HasPrefix(a, "--remote-debugging-io-pipes=") {
				pipeArg = strings.TrimPrefix(a, "--remote-debugging-io-pipes=")
				break
			}
		}
		parts := strings.Split(pipeArg, ",")
		if len(parts) != 2 {
			t.Fatalf("missing --remote-debugging-io-pipes=<in>,<out> in %q", os.Args)
		}
		inH, err1 := strconv.ParseUint(parts[0], 10, 64)
		outH, err2 := strconv.ParseUint(parts[1], 10, 64)
		if err1 != nil || err2 != nil || inH == 0 || outH == 0 {
			t.Fatalf("invalid pipe handles %q: %v %v", pipeArg, err1, err2)
		}
		inF := os.NewFile(uintptr(inH), "cdpIn")
		outF := os.NewFile(uintptr(outH), "cdpOut")
		defer inF.Close()
		defer outF.Close()
		buf := make([]byte, 256)
		n, readErr := inF.Read(buf)
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			t.Fatalf("read cdpIn: %v", readErr)
		}
		if _, writeErr := outF.Write(append([]byte("pong:"), buf[:n]...)); writeErr != nil {
			t.Fatalf("write cdpOut: %v", writeErr)
		}
	default:
		t.Fatalf("unknown helper mode %q", mode)
	}
}

func TestWindowsLaunchFixedEnvLookupWatchAndLedger(t *testing.T) {
	t.Setenv("TRELLIS_SECRET_PARENT_CANARY", "must_not_leak")
	w := openTestLedger(t)
	l := NewLauncher(WithLedger(w))

	var stdout syncBuffer
	var stderr syncBuffer
	workDir := t.TempDir()
	spec := Spec{
		Principal: "agent:coder",
		Kind:      KindAgent,
		OSUser:    currentUsername(t),
		Exe:       "cmd.exe",
		Args:      []string{"/c", "set"},
		Env:       []string{"TRELLIS_FIXED=alpha"},
		Dir:       workDir,
		Stdout:    &stdout,
		Stderr:    &stderr,
	}

	launch, err := l.Launch(context.Background(), spec)
	if err != nil {
		t.Fatalf("Launch: %v", err)
	}
	t.Cleanup(func() { _ = l.Signal(launch.ID, SignalKill) })

	if launch.ID == "" || launch.PID <= 0 {
		t.Fatalf("invalid launch record: %+v", launch)
	}
	if launch.StartedAt.IsZero() {
		t.Fatal("StartedAt is zero")
	}

	watchCh, err := l.Watch(launch.ID)
	if err != nil {
		t.Fatalf("Watch(%s): %v", launch.ID, err)
	}

	select {
	case ev, ok := <-watchCh:
		if !ok {
			t.Fatal("watchCh closed without ExitEvent")
		}
		if ev.ExitCode != 0 {
			t.Fatalf("ExitCode = %d, want 0 (stderr=%q)", ev.ExitCode, stderr.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for cmd /c set")
	}

	out := stdout.String()
	if strings.Contains(out, "TRELLIS_SECRET_PARENT_CANARY") {
		t.Fatalf("parent env leaked to child: %q", out)
	}
	if !strings.Contains(out, "TRELLIS_FIXED=alpha") {
		t.Fatalf("fixed env missing in child output: %q", out)
	}

	if _, ok := l.Lookup(launch.PID); ok {
		t.Fatalf("Lookup(%d) = true after exit, want false", launch.PID)
	}

	evs := readLedgerEvents(t, w)
	if len(evs) != 2 {
		t.Fatalf("ledger events = %d, want 2: %+v", len(evs), evs)
	}
	if evs[0].Kind != EventProcLaunched || evs[1].Kind != EventProcExited {
		t.Fatalf("unexpected ledger kinds: %q, %q", evs[0].Kind, evs[1].Kind)
	}
}

func TestWindowsLaunchEmptyOSUserUsesCurrentToken(t *testing.T) {
	var stdout syncBuffer
	handle, pid, _, err := platformLaunch(context.Background(), Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    "",
		Exe:       "cmd.exe",
		Args:      []string{"/c", "echo empty-user-ok"},
		Env:       []string{"TRELLIS_TEST=1"},
		Dir:       t.TempDir(),
		Stdout:    &stdout,
	}, "")
	if err != nil {
		t.Fatalf("platformLaunch(empty OSUser): %v", err)
	}
	defer platformClose(handle)
	if pid <= 0 {
		t.Fatalf("invalid pid %d", pid)
	}
	code, _, waitErr := platformWait(handle)
	if waitErr != nil || code != 0 {
		t.Fatalf("platformWait = (%d, %v), want (0, nil)", code, waitErr)
	}
	if !strings.Contains(stdout.String(), "empty-user-ok") {
		t.Fatalf("stdout = %q, want empty-user-ok", stdout.String())
	}
}

func TestWindowsLaunchExitCode(t *testing.T) {
	t.Parallel()
	l := NewLauncher()
	launch, err := l.Launch(context.Background(), Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    currentUsername(t),
		Exe:       "cmd.exe",
		Args:      []string{"/c", "exit 42"},
	})
	if err != nil {
		t.Fatalf("Launch: %v", err)
	}

	ch, err := l.Watch(launch.ID)
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	select {
	case ev := <-ch:
		if ev.ExitCode != 42 {
			t.Fatalf("ExitCode = %d, want 42", ev.ExitCode)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for cmd /c exit 42")
	}

	got, ok := l.Get(launch.ID)
	if !ok || got.State != StateExited || got.ExitCode == nil || *got.ExitCode != 42 {
		t.Fatalf("Get(%s) = %+v (ok=%v), want StateExited ExitCode=42", launch.ID, got, ok)
	}
}

func TestWindowsKillKillsWholeTree(t *testing.T) {
	t.Parallel()
	l := NewLauncher()
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	pidFile := filepath.Join(t.TempDir(), "pids.txt")

	launch, err := l.Launch(context.Background(), Spec{
		Principal: "agent:tree",
		Kind:      KindAgent,
		OSUser:    currentUsername(t),
		Exe:       "cmd.exe",
		Args:      []string{"/c", selfExe, "-test.run=^TestWindowsHelperProcess$"},
		Env: []string{
			"TRELLIS_WIN_HELPER_MODE=grandchild",
			"TRELLIS_WIN_HELPER_OUT=" + pidFile,
			"SystemRoot=" + os.Getenv("SystemRoot"),
		},
	})
	if err != nil {
		t.Fatalf("Launch: %v", err)
	}
	t.Cleanup(func() { _ = l.Signal(launch.ID, SignalKill) })

	var childPID, grandPID uint32
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		raw, readErr := os.ReadFile(pidFile)
		if readErr == nil {
			parts := strings.Split(strings.TrimSpace(string(raw)), ",")
			if len(parts) == 2 {
				p1, e1 := strconv.ParseUint(parts[0], 10, 32)
				p2, e2 := strconv.ParseUint(parts[1], 10, 32)
				if e1 == nil && e2 == nil && p1 > 0 && p2 > 0 {
					childPID = uint32(p1)
					grandPID = uint32(p2)
					break
				}
			}
		}
		time.Sleep(25 * time.Millisecond)
	}
	if childPID == 0 || grandPID == 0 {
		t.Fatalf("timed out waiting for child/grandchild PIDs in %s", pidFile)
	}

	hChild, err := windows.OpenProcess(windows.SYNCHRONIZE, false, childPID)
	if err != nil {
		t.Fatalf("OpenProcess(child %d): %v", childPID, err)
	}
	defer windows.CloseHandle(hChild)
	hGrand, err := windows.OpenProcess(windows.SYNCHRONIZE, false, grandPID)
	if err != nil {
		t.Fatalf("OpenProcess(grandchild %d): %v", grandPID, err)
	}
	defer windows.CloseHandle(hGrand)

	if st, _ := windows.WaitForSingleObject(hGrand, 0); st != uint32(windows.WAIT_TIMEOUT) {
		t.Fatalf("grandchild %d exited before Kill (status=%d)", grandPID, st)
	}

	watchCh, err := l.Watch(launch.ID)
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	if err := l.Signal(launch.ID, SignalKill); err != nil {
		t.Fatalf("Signal(kill): %v", err)
	}

	select {
	case <-watchCh:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for ExitEvent after SignalKill")
	}

	if st, err := windows.WaitForSingleObject(hChild, 2000); err != nil || st != windows.WAIT_OBJECT_0 {
		t.Fatalf("child %d still alive after Kill (status=%d, err=%v)", childPID, st, err)
	}
	if st, err := windows.WaitForSingleObject(hGrand, 2000); err != nil || st != windows.WAIT_OBJECT_0 {
		t.Fatalf("grandchild %d still alive after Kill (status=%d, err=%v)", grandPID, st, err)
	}
}

func TestWindowsJobMemoryCapAppliedAndHonestFailure(t *testing.T) {
	t.Parallel()
	l := NewLauncher()
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

	const wantMem = int64(128 * 1024 * 1024)
	const wantProcs = int64(16)
	const wantCPU = 50

	launch, err := l.Launch(context.Background(), Spec{
		Principal: "agent:capped",
		Kind:      KindAgent,
		OSUser:    currentUsername(t),
		Exe:       selfExe,
		Args:      []string{"-test.run=^TestWindowsHelperProcess$"},
		Env: []string{
			"TRELLIS_WIN_HELPER_MODE=sleep",
			"SystemRoot=" + os.Getenv("SystemRoot"),
		},
		Caps: Caps{
			MemBytes: wantMem,
			Procs:    wantProcs,
			CPUPct:   wantCPU,
		},
	})
	if err != nil {
		t.Fatalf("Launch: %v", err)
	}
	t.Cleanup(func() { _ = l.Signal(launch.ID, SignalKill) })

	if !launch.Caps.Enforced {
		t.Fatalf("Caps.Enforced = false, want true (caps=%+v)", launch.Caps)
	}
	if launch.Caps.MemBytes != wantMem || launch.Caps.Procs != wantProcs || launch.Caps.CPUPct != wantCPU {
		t.Fatalf("unexpected AppliedCaps = %+v", launch.Caps)
	}

	// Verify the OS Job Object actually holds the requested limits.
	l.mu.Lock()
	rec := l.byID[launch.ID]
	job := rec.handle.job
	l.mu.Unlock()

	var queried windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	var retLen uint32
	if err := windows.QueryInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&queried)),
		uint32(unsafe.Sizeof(queried)),
		&retLen,
	); err != nil {
		t.Fatalf("QueryInformationJobObject: %v", err)
	}
	wantFlags := uint32(windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
		windows.JOB_OBJECT_LIMIT_JOB_MEMORY |
		windows.JOB_OBJECT_LIMIT_ACTIVE_PROCESS)
	if queried.BasicLimitInformation.LimitFlags&wantFlags != wantFlags {
		t.Fatalf("LimitFlags = %#x, want bits %#x", queried.BasicLimitInformation.LimitFlags, wantFlags)
	}
	if int64(queried.JobMemoryLimit) != wantMem {
		t.Fatalf("JobMemoryLimit = %d, want %d", queried.JobMemoryLimit, wantMem)
	}
	if int64(queried.BasicLimitInformation.ActiveProcessLimit) != wantProcs {
		t.Fatalf("ActiveProcessLimit = %d, want %d", queried.BasicLimitInformation.ActiveProcessLimit, wantProcs)
	}

	var queriedCPU jobObjectCPURateControlInfo
	if err := windows.QueryInformationJobObject(
		job,
		windows.JobObjectCpuRateControlInformation,
		uintptr(unsafe.Pointer(&queriedCPU)),
		uint32(unsafe.Sizeof(queriedCPU)),
		&retLen,
	); err != nil {
		t.Fatalf("QueryInformationJobObject(CPU): %v", err)
	}
	wantRate := computeWindowsCPURate(wantCPU, runtime.NumCPU())
	if queriedCPU.CpuRate != wantRate {
		t.Fatalf("CpuRate = %d, want %d (numCPU=%d)", queriedCPU.CpuRate, wantRate, runtime.NumCPU())
	}

	// CPUPct > 100 (e.g. 200 = 2 cores, matching Linux) must be accepted on multi-core hosts.
	multiCoreLaunch, err := l.Launch(context.Background(), Spec{
		Principal: "agent:multicore",
		Kind:      KindAgent,
		OSUser:    currentUsername(t),
		Exe:       "cmd.exe",
		Args:      []string{"/c", "echo ok"},
		Caps:      Caps{CPUPct: 200},
	})
	if err != nil {
		t.Fatalf("Launch with CPUPct=200: %v", err)
	}
	if ch, wErr := l.Watch(multiCoreLaunch.ID); wErr == nil {
		<-ch
	}
	if !multiCoreLaunch.Caps.Enforced {
		t.Fatalf("expected Enforced=true for CPUPct=200, got %+v", multiCoreLaunch.Caps)
	}
	wantMultiCPU := 200
	if runtime.NumCPU() == 1 {
		wantMultiCPU = 100
	}
	if multiCoreLaunch.Caps.CPUPct != wantMultiCPU {
		t.Fatalf("multi-core CPUPct = %d, want %d (numCPU=%d)", multiCoreLaunch.Caps.CPUPct, wantMultiCPU, runtime.NumCPU())
	}

	// Verify rejected cap (Procs > MaxUint32) reports Enforced=false honestly.
	badCapLaunch, err := l.Launch(context.Background(), Spec{
		Principal: "agent:badcap",
		Kind:      KindAgent,
		OSUser:    currentUsername(t),
		Exe:       "cmd.exe",
		Args:      []string{"/c", "echo ok"},
		Caps:      Caps{Procs: math.MaxUint32 + 1},
	})
	if err != nil {
		t.Fatalf("Launch with bad procs cap: %v", err)
	}
	if ch, wErr := l.Watch(badCapLaunch.ID); wErr == nil {
		<-ch
	}
	if badCapLaunch.Caps.Enforced {
		t.Fatalf("expected Enforced=false for overflowing Procs cap, got %+v", badCapLaunch.Caps)
	}
	if badCapLaunch.Caps.Procs != 0 {
		t.Fatalf("expected Procs=0 when rejected, got %+v", badCapLaunch.Caps)
	}
	if !strings.Contains(badCapLaunch.Caps.Note, "caps not enforced") {
		t.Fatalf("expected 'caps not enforced' note, got %q", badCapLaunch.Caps.Note)
	}
}

func TestWindowsCPURateScaling(t *testing.T) {
	t.Parallel()
	cases := []struct {
		cpuPct int
		numCPU int
		want   uint32
	}{
		{cpuPct: 50, numCPU: 1, want: 5000},
		{cpuPct: 50, numCPU: 4, want: 1250},
		{cpuPct: 50, numCPU: 8, want: 625},
		{cpuPct: 50, numCPU: 16, want: 312},
		{cpuPct: 200, numCPU: 1, want: 10000},
		{cpuPct: 200, numCPU: 4, want: 5000},
		{cpuPct: 200, numCPU: 16, want: 1250},
		{cpuPct: 1600, numCPU: 16, want: 10000},
		{cpuPct: 1, numCPU: 128, want: 1},
		{cpuPct: math.MaxInt, numCPU: 16, want: 10000},
	}
	for _, tc := range cases {
		if got := computeWindowsCPURate(tc.cpuPct, tc.numCPU); got != tc.want {
			t.Fatalf("computeWindowsCPURate(%d, %d) = %d, want %d", tc.cpuPct, tc.numCPU, got, tc.want)
		}
	}
}

func TestWindowsHandleIsolation(t *testing.T) {
	t.Parallel()
	l := NewLauncher()
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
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

	launch, err := l.Launch(context.Background(), Spec{
		Principal: "aux:handle-isolation",
		Kind:      KindAux,
		OSUser:    currentUsername(t),
		Exe:       selfExe,
		Args:      []string{"-test.run=^TestWindowsHelperProcess$"},
		Env: []string{
			"TRELLIS_WIN_HELPER_MODE=sleep",
			"SystemRoot=" + os.Getenv("SystemRoot"),
		},
	})
	if err != nil {
		t.Fatalf("Launch: %v", err)
	}
	ch, err := l.Watch(launch.ID)
	if err != nil {
		_ = l.Signal(launch.ID, SignalKill)
		t.Fatalf("Watch: %v", err)
	}
	t.Cleanup(func() {
		_ = l.Signal(launch.ID, SignalKill)
		select {
		case <-ch:
		case <-time.After(5 * time.Second):
		}
	})

	_ = windows.CloseHandle(canaryH)
	canaryH = 0

	if err := os.Remove(canaryPath); err != nil {
		t.Fatalf("os.Remove(canary) failed while child alive (PROC_THREAD_ATTRIBUTE_HANDLE_LIST leaked handle): %v", err)
	}
}

func TestWindowsExtraFilesHandleInheritanceAndPlaceholder(t *testing.T) {
	t.Parallel()
	l := NewLauncher()
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

	inR, inW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer inR.Close()
	defer inW.Close()

	outR, outW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer outR.Close()
	defer outW.Close()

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
		0,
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

	launch, err := l.Launch(context.Background(), Spec{
		Principal: "agent:pane-win",
		Kind:      KindAgent,
		OSUser:    currentUsername(t),
		Exe:       selfExe,
		Args: []string{
			"-test.run=^TestWindowsHelperProcess$",
			"--",
			"--remote-debugging-io-pipes=" + ExtraHandlesPlaceholder,
		},
		Env: []string{
			"TRELLIS_WIN_HELPER_MODE=io-pipes",
			"SystemRoot=" + os.Getenv("SystemRoot"),
		},
		ExtraFiles: []*os.File{inR, outW},
	})
	if err != nil {
		t.Fatalf("Launch: %v", err)
	}
	if !strings.HasPrefix(launch.ID, "p-") {
		t.Fatalf("pane launch ID = %q, want p-* prefix", launch.ID)
	}
	ch, err := l.Watch(launch.ID)
	if err != nil {
		_ = l.Signal(launch.ID, SignalKill)
		t.Fatalf("Watch: %v", err)
	}
	t.Cleanup(func() { _ = l.Signal(launch.ID, SignalKill) })

	_ = windows.CloseHandle(canaryH)
	canaryH = 0
	if err := os.Remove(canaryPath); err != nil {
		t.Fatalf("os.Remove(canary) failed while child alive (PROC_THREAD_ATTRIBUTE_HANDLE_LIST leaked handle): %v", err)
	}

	if _, err := inW.Write([]byte("ping\n")); err != nil {
		t.Fatalf("write inW: %v", err)
	}
	_ = inW.Close()

	got, err := io.ReadAll(outR)
	if err != nil {
		t.Fatalf("ReadAll(outR): %v", err)
	}
	if string(got) != "pong:ping\n" {
		t.Fatalf("pipe echo = %q, want %q", string(got), "pong:ping\n")
	}

	select {
	case ev := <-ch:
		if ev.ExitCode != 0 {
			t.Fatalf("helper ExitCode = %d, want 0", ev.ExitCode)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for helper exit")
	}
}

func TestWindowsIdentityVerificationAndTamper(t *testing.T) {
	t.Parallel()
	l := NewLauncher()
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

	launch, err := l.Launch(context.Background(), Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    currentUsername(t),
		Exe:       selfExe,
		Args:      []string{"-test.run=^TestWindowsHelperProcess$"},
		Env: []string{
			"TRELLIS_WIN_HELPER_MODE=sleep",
			"SystemRoot=" + os.Getenv("SystemRoot"),
		},
	})
	if err != nil {
		t.Fatalf("Launch: %v", err)
	}
	t.Cleanup(func() { _ = l.Signal(launch.ID, SignalKill) })

	if got, ok := l.Lookup(launch.PID); !ok || got.ID != launch.ID {
		t.Fatalf("Lookup(%d) = (%+v, %v), want launch %s", launch.PID, got, ok, launch.ID)
	}

	l.mu.Lock()
	rec := l.byID[launch.ID]
	origCT := rec.handle.creationTime
	rec.handle.creationTime.LowDateTime++
	l.mu.Unlock()

	if _, ok := l.Lookup(launch.PID); ok {
		t.Fatal("Lookup succeeded with mismatched creationTime, want false")
	}

	l.mu.Lock()
	rec.handle.creationTime = origCT
	l.mu.Unlock()

	if _, ok := l.Lookup(launch.PID); !ok {
		t.Fatal("Lookup failed after restoring creationTime")
	}
}

func TestWindowsSignalStopGraceAndTerminate(t *testing.T) {
	t.Parallel()
	l := NewLauncher()
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

	launch, err := l.Launch(context.Background(), Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    currentUsername(t),
		Exe:       selfExe,
		Args:      []string{"-test.run=^TestWindowsHelperProcess$"},
		Env: []string{
			"TRELLIS_WIN_HELPER_MODE=sleep",
			"SystemRoot=" + os.Getenv("SystemRoot"),
		},
	})
	if err != nil {
		t.Fatalf("Launch: %v", err)
	}
	t.Cleanup(func() { _ = l.Signal(launch.ID, SignalKill) })

	ch, err := l.Watch(launch.ID)
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	if err := l.Signal(launch.ID, SignalStop); err != nil {
		t.Fatalf("Signal(stop): %v", err)
	}
	select {
	case <-ch:
	case <-time.After(stopGracePeriod + 3*time.Second):
		t.Fatal("timed out waiting for SignalStop termination")
	}
	if _, ok := l.Lookup(launch.PID); ok {
		t.Fatalf("Lookup(%d) = true after SignalStop", launch.PID)
	}
}

func TestWindowsKeeperRestart(t *testing.T) {
	t.Parallel()
	w := openTestLedger(t)
	clk := NewFakeClock(time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC))
	launcher := NewLauncher(WithLedger(w), WithClock(clk))

	restartedCh := make(chan RestartEvent, 8)
	keeper, err := NewKeeper(KeeperConfig{
		Launcher:          launcher,
		Ledger:            w,
		Clock:             clk,
		HeartbeatInterval: 5 * time.Second,
		MissedBeatLimit:   3,
		InitialBackoff:    1 * time.Second,
		MaxBackoff:        60 * time.Second,
		CrashWindow:       2 * time.Minute,
		CrashThreshold:    5,
		OnRestart: func(ev RestartEvent) {
			restartedCh <- ev
		},
	})
	if err != nil {
		t.Fatalf("NewKeeper: %v", err)
	}
	t.Cleanup(func() { _ = keeper.StopAll(context.Background()) })

	initial, err := keeper.Start(context.Background(), Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    currentUsername(t),
		Exe:       "cmd.exe",
		Args:      []string{"/c", "exit 1"},
	})
	if err != nil {
		t.Fatalf("Keeper.Start: %v", err)
	}

	for i, d := range []time.Duration{1 * time.Second, 2 * time.Second} {
		if !clk.WaitForTimerDuration(d, 5*time.Second) {
			t.Fatalf("step %d: timed out waiting for backoff %v", i, d)
		}
		clk.Advance(d)
		select {
		case ev := <-restartedCh:
			if ev.Backoff != d {
				t.Fatalf("restart %d backoff = %v, want %v", i+1, ev.Backoff, d)
			}
			if ev.NewLaunch.ID == initial.ID {
				t.Fatalf("restart %d reused initial launch ID %s", i+1, initial.ID)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("step %d: timed out waiting for restart", i)
		}
	}

	evs := readLedgerEvents(t, w)
	restarts := 0
	for _, ev := range evs {
		if ev.Kind == EventProcRestarted {
			restarts++
		}
	}
	if restarts < 2 {
		t.Fatalf("proc.restarted count = %d, want >= 2", restarts)
	}
}

// A non-current OSUser with no Password must be rejected loudly, not reach LogonUserW.
func TestWindowsOtherUserWithoutPasswordRejected(t *testing.T) {
	t.Parallel()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	_, _, _, err = platformLaunch(context.Background(), Spec{
		Principal: "agent:nopw", Kind: KindAgent, OSUser: `.\trellis-a-nopw-nonexistent`, Exe: exe,
	}, "")
	if err == nil || !strings.Contains(err.Error(), "no logon password") {
		t.Fatalf("want no-logon-password error, got %v", err)
	}
}
