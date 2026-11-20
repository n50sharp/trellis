//go:build windows

package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	pipeBufferSize          = 64 * 1024
	pipeRejectRemoteClients = 0x00000008
)

var procImpersonateNamedPipeClient = modAdvapi32.NewProc("ImpersonateNamedPipeClient")

func pipeDACLSDDL(sid string) string {
	return fmt.Sprintf("D:P(A;;GA;;;SY)(A;;GA;;;%s)", sid)
}

func runPipeDACLCheck(pipePath, expectedSID string, spawnClient func(pipePath string) (uint32, error)) (string, error) {
	sd, err := windows.SecurityDescriptorFromString(pipeDACLSDDL(expectedSID))
	if err != nil {
		return "", fmt.Errorf("SecurityDescriptorFromString(pipe): %w", err)
	}
	pathUTF16, err := windows.UTF16PtrFromString(pipePath)
	if err != nil {
		return "", err
	}
	sa := windows.SecurityAttributes{
		Length:             uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
		SecurityDescriptor: sd,
		InheritHandle:      0,
	}
	openMode := uint32(windows.PIPE_ACCESS_DUPLEX | windows.FILE_FLAG_OVERLAPPED | windows.FILE_FLAG_FIRST_PIPE_INSTANCE)
	pipeMode := uint32(windows.PIPE_TYPE_BYTE | windows.PIPE_READMODE_BYTE | windows.PIPE_WAIT | pipeRejectRemoteClients)

	h, err := windows.CreateNamedPipe(pathUTF16, openMode, pipeMode, 1, pipeBufferSize, pipeBufferSize, 0, &sa)
	runtime.KeepAlive(sd)
	if err != nil {
		return "", fmt.Errorf("CreateNamedPipe(%s): %w", pipePath, err)
	}

	var f *os.File
	pipeClosed := false
	closePipe := func() {
		if !pipeClosed {
			pipeClosed = true
			_ = windows.DisconnectNamedPipe(h)
			if f != nil {
				_ = f.Close()
			} else {
				_ = windows.CloseHandle(h)
			}
		}
	}
	defer closePipe()

	// Negative check: an unpermitted caller (current Administrator if not SYSTEM) must be denied.
	negNote := "skipped (running as SYSTEM)"
	curSID, sidErr := currentProcessUserSID()
	if sidErr == nil && curSID != "S-1-5-18" && curSID != expectedSID {
		negHandle, negErr := windows.CreateFile(
			pathUTF16,
			windows.GENERIC_READ|windows.GENERIC_WRITE,
			0,
			nil,
			windows.OPEN_EXISTING,
			0,
			0,
		)
		if negErr == nil {
			_ = windows.CloseHandle(negHandle)
			return "", fmt.Errorf("negative DACL check failed: current user (%s) unexpectedly opened %s", curSID, pipePath)
		}
		if !errors.Is(negErr, windows.ERROR_ACCESS_DENIED) {
			return "", fmt.Errorf("negative DACL check expected ERROR_ACCESS_DENIED for %s, got: %w", curSID, negErr)
		}
		negNote = fmt.Sprintf("non-permitted SID %s denied (ERROR_ACCESS_DENIED)", curSID)
	}

	// Start async ConnectNamedPipe before launching the child client.
	ev, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		return "", fmt.Errorf("CreateEvent: %w", err)
	}
	defer windows.CloseHandle(ev)

	ov := windows.Overlapped{HEvent: ev}
	connErr := windows.ConnectNamedPipe(h, &ov)
	pending := false
	switch {
	case connErr == nil, errors.Is(connErr, windows.ERROR_PIPE_CONNECTED):
	case errors.Is(connErr, windows.ERROR_IO_PENDING):
		pending = true
	default:
		return "", fmt.Errorf("ConnectNamedPipe: %w", connErr)
	}

	childPID, err := spawnClient(pipePath)
	if err != nil {
		if pending {
			_ = windows.CancelIoEx(h, &ov)
			var n uint32
			_ = windows.GetOverlappedResult(h, &ov, &n, true)
		}
		return "", err
	}

	if pending {
		w, wErr := windows.WaitForSingleObject(ev, 10000)
		if wErr != nil || w != windows.WAIT_OBJECT_0 {
			_ = windows.CancelIoEx(h, &ov)
			var n uint32
			_ = windows.GetOverlappedResult(h, &ov, &n, true)
			return "", fmt.Errorf("WaitForSingleObject(ConnectNamedPipe) status=%d err=%v", w, wErr)
		}
		var n uint32
		if err := windows.GetOverlappedResult(h, &ov, &n, false); err != nil && !errors.Is(err, windows.ERROR_PIPE_CONNECTED) {
			return "", fmt.Errorf("GetOverlappedResult(ConnectNamedPipe): %w", err)
		}
	}

	var gotPID uint32
	if err := windows.GetNamedPipeClientProcessId(h, &gotPID); err != nil {
		return "", fmt.Errorf("GetNamedPipeClientProcessId: %w", err)
	}
	if gotPID != childPID {
		return "", fmt.Errorf("GetNamedPipeClientProcessId = %d, want child pid %d", gotPID, childPID)
	}

	// Read client's ping so ImpersonateNamedPipeClient has pipe data and can resolve client token SID.
	f = os.NewFile(uintptr(h), pipePath)
	if f == nil {
		return "", errors.New("os.NewFile returned nil for pipe handle")
	}
	line, err := bufio.NewReader(f).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", fmt.Errorf("read from pipe client: %w", err)
	}
	if strings.TrimSpace(line) != "ping" {
		return "", fmt.Errorf("unexpected pipe client message %q", line)
	}

	gotSID, err := impersonatedPipeClientSID(h)
	if err != nil {
		return "", fmt.Errorf("resolve client token SID: %w", err)
	}
	if gotSID != expectedSID {
		return "", fmt.Errorf("pipe client token SID = %s, want %s", gotSID, expectedSID)
	}

	if _, err := io.WriteString(f, "pong\n"); err != nil {
		return "", fmt.Errorf("write pong to pipe: %w", err)
	}

	closePipe()

	// Verify pipe no longer exists after server handle is closed.
	deadline := time.Now().Add(2 * time.Second)
	for {
		chk, chkErr := windows.CreateFile(pathUTF16, windows.GENERIC_READ, 0, nil, windows.OPEN_EXISTING, 0, 0)
		if chkErr != nil {
			break
		}
		_ = windows.CloseHandle(chk)
		if time.Now().After(deadline) {
			return "", fmt.Errorf("pipe %s still open after server handle closed", pipePath)
		}
		time.Sleep(50 * time.Millisecond)
	}

	return fmt.Sprintf("pipe=%s dacl=%s %s pid=%d sid=%s", pipePath, pipeDACLSDDL(expectedSID), negNote, gotPID, gotSID), nil
}

func currentProcessUserSID() (string, error) {
	tok := windows.GetCurrentProcessToken()
	tu, err := tok.GetTokenUser()
	if err != nil {
		return "", err
	}
	return tu.User.Sid.String(), nil
}

func impersonatedPipeClientSID(pipeHandle windows.Handle) (string, error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	r1, _, callErr := procImpersonateNamedPipeClient.Call(uintptr(pipeHandle))
	if r1 == 0 {
		return "", fmt.Errorf("ImpersonateNamedPipeClient: %w", callErr)
	}
	defer func() {
		_ = windows.RevertToSelf()
	}()

	var threadTok windows.Token
	if err := windows.OpenThreadToken(windows.CurrentThread(), windows.TOKEN_QUERY, true, &threadTok); err != nil {
		return "", fmt.Errorf("OpenThreadToken: %w", err)
	}
	defer threadTok.Close()

	tu, err := threadTok.GetTokenUser()
	if err != nil {
		return "", fmt.Errorf("GetTokenUser: %w", err)
	}
	return tu.User.Sid.String(), nil
}
