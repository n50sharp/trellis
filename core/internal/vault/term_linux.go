//go:build linux

package vault

import (
	"os"

	"golang.org/x/sys/unix"
)

// noEcho turns terminal echo off when f is a terminal and returns the restore func.
func noEcho(f *os.File) (func(), bool) {
	fd := int(f.Fd())
	t, err := unix.IoctlGetTermios(fd, unix.TCGETS)
	if err != nil {
		return nil, false
	}
	old := *t
	t.Lflag &^= unix.ECHO
	if err := unix.IoctlSetTermios(fd, unix.TCSETS, t); err != nil {
		return nil, false
	}
	return func() { _ = unix.IoctlSetTermios(fd, unix.TCSETS, &old) }, true
}
