//go:build windows

package vault

import (
	"os"

	"golang.org/x/sys/windows"
)

// noEcho turns console echo off when f is a console and returns the restore func.
func noEcho(f *os.File) (func(), bool) {
	h := windows.Handle(f.Fd())
	var mode uint32
	if windows.GetConsoleMode(h, &mode) != nil {
		return nil, false
	}
	if windows.SetConsoleMode(h, mode&^windows.ENABLE_ECHO_INPUT) != nil {
		return nil, false
	}
	return func() { _ = windows.SetConsoleMode(h, mode) }, true
}
