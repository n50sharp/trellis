//go:build windows

package accounts

import "golang.org/x/sys/windows"

// runningPrivileged: LocalSystem or an elevated admin token can create local accounts.
func runningPrivileged() bool {
	return isCurrentProcessSystem() || windows.GetCurrentProcessToken().IsElevated()
}
