//go:build !windows

package vault

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"

	"trellis.dev/core/internal/errs"
)

// ensureDir creates the core state dir as 0700 (root-owned when the core runs as root).
func ensureDir(dir string) error {
	if _, err := os.Stat(dir); errors.Is(err, os.ErrNotExist) {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return errs.New(errs.EInternal, fmt.Sprintf("vault: mkdir: %v", err))
		}
		_ = os.Chmod(dir, 0o700)
	}
	return nil
}

// lockFile takes an exclusive flock on path, waiting for other holders.
func lockFile(path string) (func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("vault: open lock: %v", err))
	}
	for {
		err = unix.Flock(int(f.Fd()), unix.LOCK_EX)
		if !errors.Is(err, unix.EINTR) {
			break
		}
	}
	if err != nil {
		_ = f.Close()
		return nil, errs.New(errs.EInternal, fmt.Sprintf("vault: lock: %v", err))
	}
	return func() {
		_ = unix.Flock(int(f.Fd()), unix.LOCK_UN)
		_ = f.Close()
	}, nil
}

// writeAtomic writes data as a 0600 temp file, fsyncs, renames over path and fsyncs the dir.
func writeAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".vault-*.tmp")
	if err != nil {
		return err
	}
	done := false
	defer func() {
		if !done {
			_ = os.Remove(tmp.Name())
		}
	}()
	err = tmp.Chmod(0o600)
	if err == nil {
		_, err = tmp.Write(data)
	}
	if err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp.Name(), path)
	}
	if err != nil {
		return err
	}
	done = true
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}

func protectKey(key []byte) ([]byte, error) { return bytes.Clone(key), nil }

func unprotectKey(blob []byte) ([]byte, error) { return blob, nil }

// checkKeyFile refuses a key file that group or others can reach.
func checkKeyFile(path string) error {
	fi, err := os.Stat(path)
	if err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("vault: stat key file: %v", err))
	}
	if fi.Mode().Perm()&0o077 != 0 {
		return errs.New(errs.EInternal, fmt.Sprintf("vault: key file %s has mode %04o, want 0600", path, fi.Mode().Perm()))
	}
	return nil
}
