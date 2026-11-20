//go:build windows

// Windows stub for package accounts; Windows user/ACL provisioning is implemented in T013
// (docs/spec/01-prd.md E05-S03, docs/spec/03-architecture.md section 3.4).
package accounts

import (
	"archive/tar"
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"trellis.dev/core/internal/errs"
)

const (
	defaultHomesDir      = `C:\ProgramData\Trellis\agents`
	defaultWorkspacesDir = `C:\ProgramData\Trellis\ws`
	defaultArchiveDir    = `C:\ProgramData\Trellis\archive`
)

func (m *Manager) createOS(_ context.Context, _ string) (Agent, error) {
	return Agent{}, errs.New(errs.EUnavailable, "accounts: windows account management is not implemented on this build")
}

func (m *Manager) listOS(_ context.Context) ([]Agent, error) {
	return nil, errs.New(errs.EUnavailable, "accounts: windows account management is not implemented on this build")
}

func (m *Manager) removeOS(_ context.Context, _ string, _ bool) (Agent, string, error) {
	return Agent{}, "", errs.New(errs.EUnavailable, "accounts: windows account management is not implemented on this build")
}

func writeDirToTarOS(tw *tar.Writer, rootDir, prefix string) error {
	if _, err := os.Lstat(rootDir); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("accounts: stat home %q: %w", rootDir, err)
	}

	return filepath.WalkDir(rootDir, func(path string, _ fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		info, err := os.Lstat(path)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(rootDir, path)
		if err != nil {
			return err
		}
		tarName := prefix
		if rel != "." {
			tarName = filepath.ToSlash(filepath.Join(prefix, rel))
		}
		var linkTarget string
		if info.Mode()&os.ModeSymlink != 0 {
			linkTarget, err = os.Readlink(path)
			if err != nil {
				return err
			}
		}
		hdr, err := tar.FileInfoHeader(info, linkTarget)
		if err != nil {
			return err
		}
		hdr.Name = tarName
		if info.IsDir() && !strings.HasSuffix(hdr.Name, "/") {
			hdr.Name += "/"
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		finfo, err := f.Stat()
		if err != nil {
			_ = f.Close()
			return err
		}
		if !os.SameFile(info, finfo) || !finfo.Mode().IsRegular() {
			_ = f.Close()
			return fmt.Errorf("accounts: file %q changed during archival", path)
		}
		_, copyErr := io.CopyN(tw, f, finfo.Size())
		closeErr := f.Close()
		if copyErr != nil {
			return copyErr
		}
		return closeErr
	})
}
