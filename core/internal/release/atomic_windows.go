//go:build windows

package release

import (
	"fmt"

	"golang.org/x/sys/windows"
)

func atomicReplaceFile(tmpPath, dstPath string) error {
	fromPtr, err := windows.UTF16PtrFromString(tmpPath)
	if err != nil {
		return fmt.Errorf("release: utf16 source %q: %w", tmpPath, err)
	}
	toPtr, err := windows.UTF16PtrFromString(dstPath)
	if err != nil {
		return fmt.Errorf("release: utf16 target %q: %w", dstPath, err)
	}
	const flags = windows.MOVEFILE_REPLACE_EXISTING | windows.MOVEFILE_WRITE_THROUGH
	if err := windows.MoveFileEx(fromPtr, toPtr, flags); err != nil {
		return fmt.Errorf("release: MoveFileEx %q -> %q: %w", tmpPath, dstPath, err)
	}
	return nil
}
