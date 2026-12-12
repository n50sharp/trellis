// Package fsx holds the two small file writers every core package shares (v1.2.0 N1,
// research/v1.2/03-thermo-nuclear.md): replace a file atomically, and create a file only if it is new.
package fsx

import (
	"os"
	"path/filepath"
)

// WriteAtomic replaces path with data: write a temp file in the same dir, sync, chmod to perm, rename over the target.
// On any failure the temp file is removed and the old target is untouched.
func WriteAtomic(path string, data []byte, perm os.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	fail := func(err error) error {
		os.Remove(tmp)
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return fail(err)
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return fail(err)
	}
	if err := f.Close(); err != nil {
		return fail(err)
	}
	if err := os.Chmod(tmp, perm); err != nil {
		return fail(err)
	}
	if err := os.Rename(tmp, path); err != nil {
		return fail(err)
	}
	return nil
}

// CreateExclusive writes data to a new file with mode 0600 and syncs it. It fails with os.ErrExist if the file
// exists; a failed write removes the half-written file.
func CreateExclusive(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	return f.Close()
}
