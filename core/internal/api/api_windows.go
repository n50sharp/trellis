//go:build windows

// Package api Windows transport: Named pipe listener via golang.org/x/sys/windows
// (CreateNamedPipe with a DACL for one SID + SYSTEM, GetNamedPipeClientProcessId,
// and client token SID) as specified in docs/spec/05-design.md section 2.1.
package api

import (
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"
	"strings"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	pipePrefix              = `\\.\pipe\`
	pipeBufferSize          = 64 * 1024
	pipeRejectRemoteClients = 0x00000008 // PIPE_REJECT_REMOTE_CLIENTS
)

var (
	modAdvapi32                    = windows.NewLazySystemDLL("advapi32.dll")
	procImpersonateNamedPipeClient = modAdvapi32.NewProc("ImpersonateNamedPipeClient")
)

type pipeListener struct {
	path    string
	sddl    string
	sd      *windows.SECURITY_DESCRIPTOR
	closeEv windows.Handle // manual-reset event signalled by Close to wake Accept

	mu         sync.Mutex
	nextHandle windows.Handle
	closed     bool
	accepting  sync.WaitGroup
}

type pipeConn struct {
	file   *os.File
	handle windows.Handle
	peer   Peer // PID from GetNamedPipeClientProcessId; SID filled by ResolvePeer
	once   sync.Once
}

// pipeConn must resolve its SID before ServeConn handles a request (fail closed).
var _ peerResolver = (*pipeConn)(nil)

func (c *pipeConn) Read(p []byte) (int, error) {
	return c.file.Read(p)
}

func (c *pipeConn) Write(p []byte) (int, error) {
	return c.file.Write(p)
}

func (c *pipeConn) Close() error {
	var err error
	c.once.Do(func() {
		_ = windows.DisconnectNamedPipe(c.handle)
		err = c.file.Close()
	})
	return err
}

func (c *pipeConn) Peer() Peer {
	return c.peer
}

// ResolvePeer completes the client identity once ServeConn has read the first
// request bytes. It reads the SID from the pipe itself (ImpersonateNamedPipeClient
// needs data read from the pipe first), so it works even if the client process has
// already exited. Only if impersonation is refused (for example a client that set
// SECURITY_ANONYMOUS) does it fall back to the process token via OpenProcess(pid).
func (c *pipeConn) ResolvePeer() (Peer, error) {
	sid, impErr := impersonatedPipeClientSID(c.handle)
	if impErr == nil && sid != "" {
		c.peer.SID = sid
		return c.peer, nil
	}
	sid, err := processTokenSID(uint32(c.peer.PID))
	if err != nil {
		return Peer{}, fmt.Errorf("api: client token SID (impersonation: %v): %w", impErr, err)
	}
	c.peer.SID = sid
	return c.peer, nil
}

// Listen creates a Windows named pipe at endpoint (prepending \\.\pipe\ if needed)
// secured with a DACL permitting only the current user's SID and SYSTEM.
func Listen(endpoint string) (Listener, error) {
	return ListenWithSID(endpoint, "")
}

// ListenWithSID creates a Windows named pipe at endpoint secured with a DACL
// permitting only allowedSID (or the current process token user SID when empty) and SYSTEM.
func ListenWithSID(endpoint, allowedSID string) (Listener, error) {
	name := strings.TrimSpace(endpoint)
	if name == "" {
		return nil, errors.New("api: named pipe endpoint must not be empty")
	}
	if !strings.HasPrefix(strings.ToLower(name), strings.ToLower(pipePrefix)) {
		name = pipePrefix + strings.TrimLeft(name, `\/`)
	}

	sid := strings.TrimSpace(allowedSID)
	if sid == "" {
		var err error
		sid, err = currentProcessUserSID()
		if err != nil {
			return nil, fmt.Errorf("api: query process token user SID: %w", err)
		}
	}

	// Protected DACL granting Generic All (GA) only to SYSTEM (SY) and the target principal SID.
	sddl := fmt.Sprintf("D:P(A;;GA;;;SY)(A;;GA;;;%s)", sid)
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return nil, fmt.Errorf("api: build pipe security descriptor (%s): %w", sddl, err)
	}

	// FILE_FLAG_FIRST_PIPE_INSTANCE makes creation fail if another process already owns
	// this pipe name, so a squatter cannot impersonate the core endpoint.
	firstHandle, err := createPipeInstance(name, sd, true)
	if err != nil {
		return nil, err
	}
	closeEv, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		_ = windows.CloseHandle(firstHandle)
		return nil, fmt.Errorf("api: CreateEvent: %w", err)
	}

	return &pipeListener{
		path:       name,
		sddl:       sddl,
		sd:         sd,
		closeEv:    closeEv,
		nextHandle: firstHandle,
	}, nil
}

// createPipeInstance creates one overlapped pipe instance. Overlapped handles let Accept
// wait for a client and for Close at the same time, and os.NewFile registers them with
// the Go runtime poller so a concurrent Close cancels pending reads cleanly.
func createPipeInstance(path string, sd *windows.SECURITY_DESCRIPTOR, first bool) (windows.Handle, error) {
	pathUTF16, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return windows.InvalidHandle, fmt.Errorf("api: utf16 pipe path %q: %w", path, err)
	}

	sa := windows.SecurityAttributes{
		Length:             uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
		SecurityDescriptor: sd,
		InheritHandle:      0,
	}

	openMode := uint32(windows.PIPE_ACCESS_DUPLEX | windows.FILE_FLAG_OVERLAPPED)
	if first {
		openMode |= windows.FILE_FLAG_FIRST_PIPE_INSTANCE
	}
	pipeMode := uint32(windows.PIPE_TYPE_BYTE | windows.PIPE_READMODE_BYTE | windows.PIPE_WAIT | pipeRejectRemoteClients)

	h, err := windows.CreateNamedPipe(
		pathUTF16,
		openMode,
		pipeMode,
		windows.PIPE_UNLIMITED_INSTANCES,
		pipeBufferSize,
		pipeBufferSize,
		0,
		&sa,
	)
	if err != nil {
		return windows.InvalidHandle, fmt.Errorf("api: CreateNamedPipe %q: %w", path, err)
	}
	return h, nil
}

// Accept returns the next client. Errors are typed for Serve: io.ErrClosedPipe
// once the listener is closed; ErrClientFailed when only this client failed (it
// connected and left at once, ERROR_NO_DATA, or GetNamedPipeClientProcessId
// failed), after closing that pipe instance; ErrAcceptTemporary when a new pipe
// instance or wait could not be set up, so Serve backs off instead of stopping.
func (l *pipeListener) Accept() (Conn, error) {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return nil, io.ErrClosedPipe
	}
	l.accepting.Add(1)
	defer l.accepting.Done()
	h := l.nextHandle
	l.nextHandle = windows.InvalidHandle
	l.mu.Unlock()

	if h == windows.InvalidHandle {
		var err error
		if h, err = createPipeInstance(l.path, l.sd, false); err != nil {
			return nil, acceptTemporary(err)
		}
	}

	if err := l.connect(h); err != nil {
		_ = windows.DisconnectNamedPipe(h)
		_ = windows.CloseHandle(h)
		return nil, err
	}

	// Prepare the next pipe instance so subsequent clients can connect immediately.
	l.mu.Lock()
	if !l.closed && l.nextHandle == windows.InvalidHandle {
		if nextH, nextErr := createPipeInstance(l.path, l.sd, false); nextErr == nil {
			l.nextHandle = nextH
		}
	}
	l.mu.Unlock()

	// The PID is recorded by the pipe at connect time, so this works even if the
	// client has already exited. The SID is resolved by ResolvePeer after the
	// first read (see pipeConn.ResolvePeer); ServeConn handles no request before.
	var clientPID uint32
	if err := windows.GetNamedPipeClientProcessId(h, &clientPID); err != nil {
		_ = windows.DisconnectNamedPipe(h)
		_ = windows.CloseHandle(h)
		return nil, clientFailed(fmt.Errorf("api: GetNamedPipeClientProcessId: %w", err))
	}

	f := os.NewFile(uintptr(h), l.path)
	if f == nil {
		_ = windows.DisconnectNamedPipe(h)
		_ = windows.CloseHandle(h)
		return nil, clientFailed(errors.New("api: os.NewFile returned nil for named pipe handle"))
	}

	return &pipeConn{
		file:   f,
		handle: h,
		peer:   Peer{UID: -1, GID: -1, PID: int(clientPID)},
	}, nil
}

// connect waits for a client on h. It returns io.ErrClosedPipe once Close is
// called, ErrClientFailed when this one client's connect failed (it connected and
// closed before ConnectNamedPipe, ERROR_NO_DATA, or the pipe broke), and
// ErrAcceptTemporary when the wait itself could not be set up.
func (l *pipeListener) connect(h windows.Handle) error {
	ev, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		return acceptTemporary(fmt.Errorf("api: CreateEvent: %w", err))
	}
	defer windows.CloseHandle(ev)

	ov := windows.Overlapped{HEvent: ev}
	err = windows.ConnectNamedPipe(h, &ov)
	switch {
	case err == nil, errors.Is(err, windows.ERROR_PIPE_CONNECTED):
		// ERROR_PIPE_CONNECTED: the client connected between CreateNamedPipe and
		// ConnectNamedPipe; the instance is connected and usable.
		return nil
	case !errors.Is(err, windows.ERROR_IO_PENDING):
		// ERROR_NO_DATA: the client connected and already closed its end.
		return clientFailed(fmt.Errorf("api: ConnectNamedPipe %q: %w", l.path, err))
	}

	idx, err := windows.WaitForMultipleObjects([]windows.Handle{ev, l.closeEv}, false, windows.INFINITE)
	if err != nil {
		_ = windows.CancelIoEx(h, &ov)
		var n uint32
		_ = windows.GetOverlappedResult(h, &ov, &n, true)
		return acceptTemporary(fmt.Errorf("api: wait for pipe client: %w", err))
	}
	if idx == windows.WAIT_OBJECT_0+1 {
		_ = windows.CancelIoEx(h, &ov)
		var n uint32
		_ = windows.GetOverlappedResult(h, &ov, &n, true) // wait for the cancel to finish with ov
		return io.ErrClosedPipe
	}
	var n uint32
	if err := windows.GetOverlappedResult(h, &ov, &n, false); err != nil && !errors.Is(err, windows.ERROR_PIPE_CONNECTED) {
		return clientFailed(fmt.Errorf("api: ConnectNamedPipe %q: %w", l.path, err))
	}
	return nil
}

func (l *pipeListener) Close() error {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return nil
	}
	l.closed = true
	h := l.nextHandle
	l.nextHandle = windows.InvalidHandle
	l.mu.Unlock()

	_ = windows.SetEvent(l.closeEv)
	l.accepting.Wait() // every Accept has seen the close event and stopped using it
	_ = windows.CloseHandle(l.closeEv)
	if h != windows.InvalidHandle && h != 0 {
		_ = windows.CloseHandle(h)
	}
	return nil
}

func (l *pipeListener) Addr() string {
	return l.path
}

func currentProcessUserSID() (string, error) {
	tok := windows.GetCurrentProcessToken()
	tu, err := tok.GetTokenUser()
	if err != nil {
		return "", err
	}
	return tu.User.Sid.String(), nil
}

// processTokenSID reads the user SID of a live client process. It is only the
// fallback when pipe impersonation is refused: it fails once the client has
// exited, and then only that connection is rejected.
func processTokenSID(clientPID uint32) (string, error) {
	procHandle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, clientPID)
	if err != nil {
		return "", fmt.Errorf("api: OpenProcess(%d): %w", clientPID, err)
	}
	defer windows.CloseHandle(procHandle)

	var tok windows.Token
	if err := windows.OpenProcessToken(procHandle, windows.TOKEN_QUERY, &tok); err != nil {
		return "", fmt.Errorf("api: OpenProcessToken(%d): %w", clientPID, err)
	}
	defer tok.Close()

	tu, err := tok.GetTokenUser()
	if err != nil {
		return "", fmt.Errorf("api: GetTokenUser(%d): %w", clientPID, err)
	}
	return tu.User.Sid.String(), nil
}

func impersonatedPipeClientSID(pipeHandle windows.Handle) (string, error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	r1, _, callErr := procImpersonateNamedPipeClient.Call(uintptr(pipeHandle))
	if r1 == 0 {
		return "", callErr
	}
	defer func() {
		_ = windows.RevertToSelf()
	}()

	var threadTok windows.Token
	if err := windows.OpenThreadToken(windows.CurrentThread(), windows.TOKEN_QUERY, true, &threadTok); err != nil {
		return "", err
	}
	defer threadTok.Close()

	tu, err := threadTok.GetTokenUser()
	if err != nil {
		return "", err
	}
	return tu.User.Sid.String(), nil
}
