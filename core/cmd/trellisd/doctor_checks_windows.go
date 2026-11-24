//go:build windows

package main

import (
	"errors"
	"fmt"
	"syscall"

	"golang.org/x/sys/windows"
)

func diskFreeOS(path string) (uint64, error) {
	p16, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	var freeAvail, total, totalFree uint64
	err = windows.GetDiskFreeSpaceEx(p16, &freeAvail, &total, &totalFree)
	return freeAvail, err
}

func loopbackFixOS(err error, exePath string) string {
	var errno syscall.Errno
	if errors.As(err, &errno) && errno == windows.WSAEACCES {
		return fmt.Sprintf(win10013FixFmt, exePath)
	}
	return plainLoopbackFix
}
