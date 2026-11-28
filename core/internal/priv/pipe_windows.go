//go:build windows

package priv

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"runtime"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

// OwnerSIDOf returns the SID string of the user running this process (the owner, when called by the user-level core).
func OwnerSIDOf() (string, error) {
	t := windows.GetCurrentProcessToken()
	u, err := t.GetTokenUser()
	if err != nil {
		return "", err
	}
	return u.User.Sid.String(), nil
}

// PipeDialer opens the helper's named pipe.
func PipeDialer(name string) Dialer {
	return func(ctx context.Context) (io.ReadWriteCloser, error) {
		return os.OpenFile(name, os.O_RDWR, 0)
	}
}

// pipeFile is a connected pipe instance. It keeps the handle so the peer SID can be read.
type pipeFile struct {
	*os.File
	h windows.Handle
}

var procImpersonate = windows.NewLazySystemDLL("advapi32.dll").NewProc("ImpersonateNamedPipeClient")

// PipePeer returns the SID string of the process on the other end of a pipe from PipeListener, by impersonating it for
// the length of one token query. It is the second lock behind the pipe ACL.
func PipePeer(c io.ReadWriteCloser) (string, error) {
	pf, ok := c.(*pipeFile)
	if !ok {
		return "", fmt.Errorf("not a helper pipe")
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if r, _, e := procImpersonate.Call(uintptr(pf.h)); r == 0 {
		return "", fmt.Errorf("ImpersonateNamedPipeClient: %v", e)
	}
	defer windows.RevertToSelf()
	var tok windows.Token
	if err := windows.OpenThreadToken(windows.CurrentThread(), windows.TOKEN_QUERY, true, &tok); err != nil {
		return "", err
	}
	defer tok.Close()
	u, err := tok.GetTokenUser()
	if err != nil {
		return "", err
	}
	return u.User.Sid.String(), nil
}

// PipeListener serves a named pipe whose ACL grants access to the owner SID and SYSTEM only.
type PipeListener struct {
	name string
	sa   *windows.SecurityAttributes
	mu   sync.Mutex
	done bool
	cur  windows.Handle
}

// ListenPipe creates the listener; the pipe instance is created on Accept.
func ListenPipe(name, ownerSID string) (*PipeListener, error) {
	sd, err := windows.SecurityDescriptorFromString(fmt.Sprintf("D:P(A;;GA;;;%s)(A;;GA;;;SY)", ownerSID))
	if err != nil {
		return nil, fmt.Errorf("pipe ACL: %w", err)
	}
	sa := &windows.SecurityAttributes{SecurityDescriptor: sd}
	sa.Length = uint32(unsafe.Sizeof(*sa))
	return &PipeListener{name: name, sa: sa}, nil
}

func (l *PipeListener) Accept() (net.Conn, error) { return nil, fmt.Errorf("use AcceptPipe") }
func (l *PipeListener) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.done = true
	if l.cur != 0 {
		_ = windows.CloseHandle(l.cur)
	}
	return nil
}
func (l *PipeListener) Addr() net.Addr { return pipeAddr(l.name) }

type pipeAddr string

func (a pipeAddr) Network() string { return "pipe" }
func (a pipeAddr) String() string  { return string(a) }

// AcceptPipe waits for one client and returns the connected instance.
func (l *PipeListener) AcceptPipe() (io.ReadWriteCloser, error) {
	name, err := windows.UTF16PtrFromString(l.name)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateNamedPipe(name,
		windows.PIPE_ACCESS_DUPLEX,
		windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS,
		windows.PIPE_UNLIMITED_INSTANCES, 4096, 4096, 0, l.sa)
	if err != nil {
		return nil, fmt.Errorf("CreateNamedPipe: %w", err)
	}
	l.mu.Lock()
	if l.done {
		l.mu.Unlock()
		_ = windows.CloseHandle(h)
		return nil, net.ErrClosed
	}
	l.cur = h
	l.mu.Unlock()
	if err := windows.ConnectNamedPipe(h, nil); err != nil && err != windows.ERROR_PIPE_CONNECTED {
		_ = windows.CloseHandle(h)
		return nil, err
	}
	l.mu.Lock()
	l.cur = 0
	l.mu.Unlock()
	return &pipeFile{File: os.NewFile(uintptr(h), l.name), h: h}, nil
}

// ServePipe accepts clients until ctx ends and hands each to s.Handle.
func (s *Server) ServePipe(ctx context.Context, l *PipeListener) error {
	go func() { <-ctx.Done(); _ = l.Close() }()
	for {
		c, err := l.AcceptPipe()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		go s.Handle(ctx, c)
	}
}
