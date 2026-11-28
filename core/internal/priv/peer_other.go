//go:build !linux && !windows

package priv

import (
	"errors"
	"io"
)

func UnixPeer(io.ReadWriteCloser) (string, error) { return "", errors.New("unsupported OS") }
