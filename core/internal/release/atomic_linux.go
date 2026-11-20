//go:build linux

package release

import (
	"fmt"
	"os"
	"path/filepath"
)

func atomicReplaceFile(tmpPath, dstPath string) error {
	if err := os.Rename(tmpPath, dstPath); err != nil {
		return fmt.Errorf("release: rename %q -> %q: %w", tmpPath, dstPath, err)
	}
	dir, err := os.Open(filepath.Dir(dstPath))
	if err != nil {
		return fmt.Errorf("release: open dir for sync: %w", err)
	}
	defer dir.Close()
	if err := dir.Sync(); err != nil {
		return fmt.Errorf("release: fsync dir: %w", err)
	}
	return nil
}
