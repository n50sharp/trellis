//go:build linux

package accounts

import "os"

func runningPrivileged() bool { return os.Geteuid() == 0 }
