//go:build linux

package priv

import (
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"syscall"
)

// UnixPeer reads the kernel-reported uid of the process on the other end of a unix socket (SO_PEERCRED). It returns the
// uid as a decimal string, which is what Server.OwnerID holds on Linux.
func UnixPeer(c io.ReadWriteCloser) (string, error) {
	var raw syscall.RawConn
	switch v := c.(type) {
	case *net.UnixConn:
		raw, _ = v.SyscallConn()
	case *os.File:
		raw, _ = v.SyscallConn()
	}
	if raw == nil {
		return "", fmt.Errorf("not a unix socket")
	}
	var uc *syscall.Ucred
	var serr error
	if err := raw.Control(func(fd uintptr) { uc, serr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED) }); err != nil {
		return "", err
	}
	if serr != nil {
		return "", serr
	}
	return strconv.Itoa(int(uc.Uid)), nil
}
