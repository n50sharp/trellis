//go:build linux

package boot

import (
	"errors"
	"golang.org/x/sys/unix"
	"os"
	"os/exec"
	"strings"
	"syscall"
)

const (
	coreExeName = "trellisd"
	ServiceName = "TrellisBoot"
)

var errWinOnly = errors.New("Windows only; use systemd unit trellis-boot.service on Linux")

func swapCore(corePath, nextPath, lkgPath string, nextBytes []byte) error {
	tmp := corePath + ".verified.tmp"
	if err := os.WriteFile(tmp, nextBytes, 0755); err != nil {
		return err
	}
	_ = os.Chmod(tmp, 0755)
	if _, err := os.Stat(corePath); err == nil {
		if err := os.Rename(corePath, lkgPath); err != nil {
			_ = os.Remove(tmp)
			return err
		}
	}
	if err := os.Rename(tmp, corePath); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	_ = os.Remove(nextPath)
	return nil
}
func restoreCore(corePath, lkgPath string) error { return os.Rename(lkgPath, corePath) }
func prepareCoreCmd(_ *exec.Cmd)                 {}
func signalTerm(cmd *exec.Cmd) {
	if cmd.Process != nil {
		_ = cmd.Process.Signal(syscall.SIGTERM)
	}
}
func sdNotify(sock, state string) error {
	if sock == "" || (!strings.HasPrefix(sock, "/") && !strings.HasPrefix(sock, "@")) {
		return nil
	}
	fd, err := unix.Socket(unix.AF_UNIX, unix.SOCK_DGRAM|unix.SOCK_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	return unix.Sendto(fd, []byte(state), 0, &unix.SockaddrUnix{Name: sock})
}
func IsWindowsService() (bool, error)                { return false, nil }
func RunService(string, Config) error                { return errWinOnly }
func InstallService(string, string, ...string) error { return errWinOnly }
func UninstallService(string) error                  { return errWinOnly }
