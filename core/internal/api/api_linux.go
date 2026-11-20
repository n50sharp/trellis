//go:build linux

// Package api Linux transport: Unix domain socket listener (mode 0600) with
// SO_PEERCRED caller identity (uid, gid, pid) as specified in
// docs/spec/05-design.md section 2.1.
package api

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

type unixListener struct {
	ln        *net.UnixListener
	path      string
	inode     os.FileInfo
	closeOnce sync.Once
	closeErr  error

	// credHook, when set by a test, post-processes every SO_PEERCRED result.
	credHook func(Peer, error) (Peer, error)
}

type unixConn struct {
	*net.UnixConn
	peer Peer
}

func (c *unixConn) Peer() Peer {
	return c.peer
}

// Listen creates a Unix domain socket at endpoint with mode 0600 and extracts
// SO_PEERCRED credentials (uid, gid, pid) for every accepted connection.
func Listen(endpoint string) (Listener, error) {
	path := strings.TrimSpace(endpoint)
	if path == "" {
		return nil, errors.New("api: unix socket path must not be empty")
	}

	dir := filepath.Dir(path)
	if dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, fmt.Errorf("api: create socket dir %q: %w", dir, err)
		}
	}

	if fi, err := os.Lstat(path); err == nil {
		if fi.Mode()&os.ModeSocket == 0 {
			return nil, fmt.Errorf("api: endpoint %q exists and is not a unix socket", path)
		}
		// Never steal a socket that a live server still answers on.
		if c, dialErr := net.DialTimeout("unix", path, 500*time.Millisecond); dialErr == nil {
			_ = c.Close()
			return nil, fmt.Errorf("api: endpoint %q is in use by a running server", path)
		}
	}

	ln, err := bindPrivate(dir, path)
	if err != nil {
		return nil, err
	}

	inode, err := os.Lstat(path)
	if err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("api: stat socket %q: %w", path, err)
	}
	return &unixListener{
		ln:    ln,
		path:  path,
		inode: inode,
	}, nil
}

// maxSunPath is the longest socket path Linux accepts (sizeof(sun_path) - 1).
const maxSunPath = 107

// bindPrivate binds a Unix socket at path that is never reachable with permissions looser
// than 0600. It binds inside a private 0700 directory, sets 0600 and renames the socket into
// place (atomically replacing a stale socket). If the temporary path would exceed the
// sun_path limit, it binds at path directly under umask 0177 instead. The umask is
// process-wide, but it only ever makes concurrently created files more restrictive.
func bindPrivate(dir, path string) (*net.UnixListener, error) {
	tmpDir, err := os.MkdirTemp(dir, ".t")
	if err != nil {
		return nil, fmt.Errorf("api: create private socket dir: %w", err)
	}
	defer os.RemoveAll(tmpDir)
	tmpPath := filepath.Join(tmpDir, "s")

	if len(tmpPath) > maxSunPath {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("api: remove stale unix socket %q: %w", path, err)
		}
		old := unix.Umask(0o177)
		ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
		unix.Umask(old)
		if err != nil {
			return nil, fmt.Errorf("api: listen unix %q: %w", path, err)
		}
		ln.SetUnlinkOnClose(false) // Close unlinks the path itself
		if err := os.Chmod(path, 0o600); err != nil {
			_ = ln.Close()
			return nil, fmt.Errorf("api: chmod 0600 %q: %w", path, err)
		}
		return ln, nil
	}

	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: tmpPath, Net: "unix"})
	if err != nil {
		return nil, fmt.Errorf("api: listen unix %q: %w", path, err)
	}
	// The socket is renamed away from tmpPath, so Close unlinks the final path itself.
	ln.SetUnlinkOnClose(false)
	if err := os.Chmod(tmpPath, 0o600); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("api: chmod 0600 %q: %w", path, err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("api: move socket into place at %q: %w", path, err)
	}
	return ln, nil
}

// Accept returns the next client. Errors are typed for Serve: a closed listener
// returns net.ErrClosed; a failure that concerns only this client (ECONNABORTED,
// EPROTO, SO_PEERCRED unreadable) is wrapped as ErrClientFailed after closing the
// connection; resource exhaustion (EMFILE, ENFILE, ENOBUFS, ENOMEM) and timeouts are
// wrapped as ErrAcceptTemporary so Serve backs off instead of stopping.
func (l *unixListener) Accept() (Conn, error) {
	c, err := l.ln.AcceptUnix()
	if err != nil {
		switch {
		case errors.Is(err, net.ErrClosed):
			return nil, err
		case errors.Is(err, unix.ECONNABORTED), errors.Is(err, unix.EPROTO), errors.Is(err, unix.ECONNRESET):
			return nil, clientFailed(err)
		case errors.Is(err, unix.EMFILE), errors.Is(err, unix.ENFILE),
			errors.Is(err, unix.ENOBUFS), errors.Is(err, unix.ENOMEM), errors.Is(err, unix.EINTR):
			return nil, acceptTemporary(err)
		}
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() {
			return nil, acceptTemporary(err)
		}
		return nil, err
	}

	peer, err := extractUnixPeerCred(c)
	if l.credHook != nil {
		peer, err = l.credHook(peer, err)
	}
	if err != nil {
		_ = c.Close()
		return nil, clientFailed(err)
	}

	return &unixConn{
		UnixConn: c,
		peer:     peer,
	}, nil
}

func (l *unixListener) Close() error {
	l.closeOnce.Do(func() {
		l.closeErr = l.ln.Close()
		// Unlink only if the path still holds our socket (not a successor's).
		if fi, err := os.Lstat(l.path); err == nil && fi.Mode()&os.ModeSocket != 0 && os.SameFile(fi, l.inode) {
			_ = os.Remove(l.path)
		}
	})
	return l.closeErr
}

func (l *unixListener) Addr() string {
	return l.path
}

func extractUnixPeerCred(c *net.UnixConn) (Peer, error) {
	rawConn, err := c.SyscallConn()
	if err != nil {
		return Peer{}, fmt.Errorf("api: syscall conn: %w", err)
	}

	var (
		ucred   *unix.Ucred
		credErr error
	)
	if err := rawConn.Control(func(fd uintptr) {
		ucred, credErr = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
	}); err != nil {
		return Peer{}, fmt.Errorf("api: rawConn.Control: %w", err)
	}
	if credErr != nil {
		return Peer{}, fmt.Errorf("api: getsockopt SO_PEERCRED: %w", credErr)
	}

	return Peer{
		UID: int(ucred.Uid),
		GID: int(ucred.Gid),
		PID: int(ucred.Pid),
	}, nil
}
