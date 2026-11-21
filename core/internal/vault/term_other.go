//go:build !linux && !windows

package vault

import "os"

func noEcho(*os.File) (func(), bool) { return nil, false }
