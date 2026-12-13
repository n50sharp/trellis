//go:build !windows

package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"

	"trellis.dev/core/internal/errs"
)

type unixFileLock struct {
	f *os.File
}

func (l *unixFileLock) Close() error {
	if l == nil || l.f == nil {
		return nil
	}
	_ = unix.Flock(int(l.f.Fd()), unix.LOCK_UN)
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
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		_ = f.Close()
		if errors.Is(err, unix.EWOULDBLOCK) || errors.Is(err, unix.EAGAIN) {
			return nil, errs.New(errs.E_CONFLICT, fmt.Sprintf("ledger %q is held by a running trellisd serve; stop trellisd serve before running ctl", ledgerPath))
		}
		return nil, fmt.Errorf("lock %q: %w", lockPath, err)
	}
	return &unixFileLock{f: f}, nil
}
