//go:build windows

package main

import "golang.org/x/sys/windows"

func isAdmin() bool {
	tok := windows.GetCurrentProcessToken()
	if !tok.IsElevated() {
		return false
	}
	// Pass Token(0) (NULL) so CheckTokenMembership derives an impersonation token
	// from the current process/thread token rather than rejecting a primary token.
	adminSID, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err == nil {
		if ok, err := windows.Token(0).IsMember(adminSID); err == nil && ok {
			return true
		}
	}
	sysSID, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err == nil {
		if ok, err := windows.Token(0).IsMember(sysSID); err == nil && ok {
			return true
		}
	}
	return false
}
