//go:build windows

package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/errs"
)

type windowsFileLock struct {
	f *os.File
}

func (l *windowsFileLock) Close() error {
	if l == nil || l.f == nil {
		return nil
	}
	var ol windows.Overlapped
	_ = windows.UnlockFileEx(windows.Handle(l.f.Fd()), 0, 1, 0, &ol)
	err := l.f.Close()
	l.f = nil
	return err
}

func acquireLedgerLock(ledgerPath string) (io.Closer, error) {
	lockPath := filepath.Clean(ledgerPath) + ".lock"
	f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open ledger lock %q: %w", lockPath, err)
	}
	var ol windows.Overlapped
	err = windows.LockFileEx(
		windows.Handle(f.Fd()),
		windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY,
		0, 1, 0, &ol,
	)
	if err != nil {
		_ = f.Close()
		if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
			return nil, errs.New(errs.E_CONFLICT, fmt.Sprintf("ledger %q is held by a running trellisd serve; stop trellisd serve before running ctl", ledgerPath))
		}
		return nil, fmt.Errorf("lock %q: %w", lockPath, err)
	}
	return &windowsFileLock{f: f}, nil
}
