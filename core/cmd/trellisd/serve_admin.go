// Admin endpoint of `trellisd serve` (docs/spec/05-design.md section 2.1 "Admin CLI";
// specs/005-m1-agent-works-unattended T050). A second listener on the same api.Server whose
// callers resolve to principal `admin`, so `trellis approvals|audit export|budget set` work
// against a real core. The aux endpoint is untouched: the aux (or an agent) can never decide
// an approval, because only root (Linux) or Administrators/SYSTEM (Windows) reach this one.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"trellis.dev/core/internal/api"
)

const (
	defaultAdminSocket = "/run/trellis/core/admin.sock"
	defaultAdminPipe   = `\\.\pipe\trellis-core-admin`
	// adminPipeSID is BUILTIN\Administrators; api.PipeSDDL always adds SYSTEM.
	adminPipeSID = "BA"
)

type adminFlags struct{ socket, pipe *string }

func addAdminFlags(fs *flag.FlagSet) adminFlags {
	return adminFlags{
		socket: fs.String("admin-socket", "", "admin Unix socket, root only (default "+defaultAdminSocket+" when serve runs as root)"),
		pipe:   fs.String("admin-pipe", "", `admin named pipe, Administrators and SYSTEM only (default `+defaultAdminPipe+` when serve runs as Administrator)`),
	}
}

// adminEndpoint picks the admin endpoint: the flag given, else the OS default when serve runs
// as root/Administrator, else none (""). explicit reports that a flag named it.
func adminEndpoint(socket, pipe string) (ep string, explicit bool, err error) {
	socket, pipe = strings.TrimSpace(socket), strings.TrimSpace(pipe)
	switch {
	case socket != "" && pipe != "":
		return "", false, errors.New("give --admin-socket (Linux) or --admin-pipe (Windows), not both")
	case socket != "":
		return socket, true, nil
	case pipe != "":
		return pipe, true, nil
	case !currentIsAdmin():
		return "", false, nil
	case runtime.GOOS == "windows":
		return defaultAdminPipe, false, nil
	default:
		return defaultAdminSocket, false, nil
	}
}

// adminPrincipal resolves callers of the admin endpoint. On Unix only peer uid 0 is admin;
// anyone else is refused with E_FORBIDDEN (api.ErrPeerForbidden) before any method runs.
// Windows peers carry no uid (-1): the pipe DACL already admits only Administrators (an
// elevated token) and SYSTEM.
var adminPrincipalFn = adminPrincipal

func adminPrincipal(p api.Peer) (string, error) {
	if p.UID == 0 || (p.UID < 0 && runtime.GOOS == "windows") {
		return "admin", nil
	}
	return "", fmt.Errorf("%w: admin endpoint: peer uid %d (pid %d) is not root", api.ErrPeerForbidden, p.UID, p.PID)
}

// serveAdmin opens ep and serves it with srv's methods as `admin`. Call it after every
// handler is registered (ServeWith snapshots them). The returned stop closes the listener
// and waits for the server. A default endpoint that cannot be opened is logged and skipped;
// an explicit one is an error.
func serveAdmin(ctx context.Context, srv *api.Server, ep string, explicit bool) (stop func(), err error) {
	if ep == "" {
		return func() {}, nil
	}
	ensureAdminDir(ep)
	ln, err := listenAdmin(ep)
	if err != nil {
		if explicit {
			return nil, fmt.Errorf("listen admin %q: %w", ep, err)
		}
		srv.Logf("admin endpoint %q unavailable: %v", ep, err)
		return func() {}, nil
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		if err := srv.ServeWith(ctx, ln, adminPrincipalFn); err != nil {
			srv.Logf("admin endpoint %q: %v", ep, err)
		}
	}()
	return func() { _ = ln.Close(); <-done }, nil
}

// ensureAdminDir creates the endpoint's directory 0755 before api.Listen can create it 0700.
// The default admin socket shares /run/trellis/core with the agent sockets, and a sandboxed
// agent must be able to traverse that directory; the socket itself stays 0600 and root-only.
func ensureAdminDir(ep string) {
	if runtime.GOOS == "windows" {
		return
	}
	dir := filepath.Dir(ep)
	if dir == "" || dir == "." {
		return
	}
	if _, err := os.Stat(dir); err == nil {
		return // never change the mode of a directory somebody else made
	}
	if os.MkdirAll(dir, 0o755) == nil {
		_ = os.Chmod(dir, 0o755) // MkdirAll honours the umask; the agents need the full mode
	}
}
