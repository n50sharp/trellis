package priv

import (
	"fmt"
	"path/filepath"
)

// SocketPath is the Linux socket of owner uid: /run/trellis-priv/<uid>.sock (owned by the owner, mode 0600).
func SocketPath(uid int) string {
	return filepath.Join("/run/trellis-priv", fmt.Sprintf("%d.sock", uid))
}

// PipeName is the Windows named pipe of the owner's SID (the pipe ACL allows only that SID).
func PipeName(sid string) string { return `\\.\pipe\trellis-priv-` + sid }
