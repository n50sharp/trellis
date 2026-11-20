//go:build e2e && privileged && linux

// Linux privileged helpers for specs/002-m1-one-node end-to-end acceptance tests.
package e2e_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/supervisor"
)

type serviceAccount struct {
	Name     string
	Password string
	UID      int
	GID      int
	SID      string
	Home     string
}

func requirePrivileged(t *testing.T) {
	t.Helper()
	if os.Geteuid() != 0 {
		t.Fatalf("privileged e2e suite requires root (euid 0), got euid %d", os.Geteuid())
	}
}

func makeTempRoot(t *testing.T, prefix string) string {
	t.Helper()
	dir, err := os.MkdirTemp("", prefix)
	if err != nil {
		t.Fatalf("MkdirTemp(%s): %v", prefix, err)
	}
	if err := os.Chmod(dir, 0o755); err != nil {
		_ = os.RemoveAll(dir)
		t.Fatalf("Chmod 0755 %s: %v", dir, err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func exeSuffix() string { return "" }

func endpointFor(t *testing.T, _, name string) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "trellis-e2e-*")
	if err != nil {
		t.Fatalf("MkdirTemp /tmp: %v", err)
	}
	if err := os.Chmod(dir, 0o755); err != nil {
		_ = os.RemoveAll(dir)
		t.Fatalf("Chmod 0755 %s: %v", dir, err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return filepath.Join(dir, name+".sock")
}

func endpointFlag() string { return "--socket" }

func dialEndpoint(ep string) (io.ReadWriteCloser, error) {
	return net.DialTimeout("unix", ep, 2*time.Second)
}

func listenForPrincipal(_ *testing.T, ep string, svc serviceAccount) (api.Listener, error) {
	ln, err := api.Listen(ep)
	if err != nil {
		return nil, err
	}
	if err := os.Chown(ep, svc.UID, svc.GID); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("chown socket %s to %d:%d: %w", ep, svc.UID, svc.GID, err)
	}
	return ln, nil
}

func listenForAgent(_ *testing.T, ep string, ag accounts.Agent) (api.Listener, error) {
	ln, err := api.Listen(ep)
	if err != nil {
		return nil, err
	}
	if err := os.Chown(ep, ag.UID, ag.GID); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("chown agent socket %s to %d:%d: %w", ep, ag.UID, ag.GID, err)
	}
	return ln, nil
}

func ensureServiceUser(t *testing.T, rootDir string) serviceAccount {
	t.Helper()
	const svcName = "trellis-svc"
	svcHome := filepath.Join(rootDir, "trellis-svc-home")
	if u, err := user.Lookup(svcName); err == nil {
		uid, _ := strconv.Atoi(u.Uid)
		gid, _ := strconv.Atoi(u.Gid)
		prepareDirForUser(t, svcHome, serviceAccount{UID: uid, GID: gid})
		return serviceAccount{Name: svcName, UID: uid, GID: gid, Home: svcHome}
	}

	if out, err := exec.Command("useradd", "-r", "-M", "-s", "/usr/sbin/nologin", "-U", "-d", svcHome, svcName).CombinedOutput(); err != nil {
		t.Fatalf("useradd %s: %v (%s)", svcName, err, string(out))
	}
	t.Cleanup(func() {
		_ = exec.Command("userdel", svcName).Run()
	})

	u, err := user.Lookup(svcName)
	if err != nil {
		t.Fatalf("user.Lookup(%s): %v", svcName, err)
	}
	uid, _ := strconv.Atoi(u.Uid)
	gid, _ := strconv.Atoi(u.Gid)
	if err := os.MkdirAll(svcHome, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chown(svcHome, uid, gid); err != nil {
		t.Fatal(err)
	}
	return serviceAccount{Name: svcName, UID: uid, GID: gid, Home: svcHome}
}

func prepareDirForUser(t *testing.T, dir string, svc serviceAccount) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("MkdirAll %s: %v", dir, err)
	}
	if err := os.Chown(dir, svc.UID, svc.GID); err != nil {
		t.Fatalf("Chown %s: %v", dir, err)
	}
}

func prepareAuxBundlePermissions(t *testing.T, rootDir string, _ serviceAccount) {
	t.Helper()
	err := filepath.WalkDir(rootDir, func(p string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return os.Chmod(p, 0o755)
		}
		return os.Chmod(p, 0o644)
	})
	if err != nil {
		t.Fatalf("chmod aux bundle %s: %v", rootDir, err)
	}
}

func prepareExecutableForAgent(t *testing.T, dstDir, srcExe string, _ accounts.Agent) string {
	t.Helper()
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dstDir, 0o755); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(dstDir, "trellis-e2e-child.test")
	copyBinaryFile(t, srcExe, dst, 0o755)
	return dst
}

func verifyAgentOSAccount(t *testing.T, ag accounts.Agent) {
	t.Helper()
	u, err := user.Lookup(ag.OSUser)
	if err != nil {
		t.Fatalf("user.Lookup(%s): %v", ag.OSUser, err)
	}
	uid, err := strconv.Atoi(u.Uid)
	if err != nil || uid <= 0 {
		t.Fatalf("unexpected uid %q for %s", u.Uid, ag.OSUser)
	}
	gid, err := strconv.Atoi(u.Gid)
	if err != nil {
		t.Fatalf("unexpected gid %q for %s", u.Gid, ag.OSUser)
	}
	idOut, err := exec.Command("id", "-nG", ag.OSUser).Output()
	if err != nil {
		t.Fatalf("id -nG %s: %v", ag.OSUser, err)
	}
	if err := accounts.CheckForbiddenGroups(accounts.ParseGroups(string(idOut))); err != nil {
		t.Fatalf("agent user %s in forbidden groups: %v", ag.OSUser, err)
	}
	assertLinuxDirOwnerMode(t, ag.Home, 0o700, uid, gid)
	assertLinuxDirOwnerMode(t, ag.Workspace, 0o700, uid, gid)
}

func assertLinuxDirOwnerMode(t *testing.T, path string, wantMode os.FileMode, wantUID, wantGID int) {
	t.Helper()
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat %q: %v", path, err)
	}
	if !fi.IsDir() {
		t.Fatalf("%q is not a directory", path)
	}
	if got := fi.Mode().Perm(); got != wantMode {
		t.Fatalf("%q mode = %04o, want %04o", path, got, wantMode)
	}
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		t.Fatalf("%q missing *syscall.Stat_t", path)
	}
	if int(st.Uid) != wantUID || int(st.Gid) != wantGID {
		t.Fatalf("%q owner = %d:%d, want %d:%d", path, st.Uid, st.Gid, wantUID, wantGID)
	}
}

func verifyUserRemoved(t *testing.T, osUser string) {
	t.Helper()
	if _, err := user.Lookup(osUser); err == nil {
		t.Fatalf("OS user %s still exists after removal", osUser)
	}
}

func verifyProcessRunsAs(t *testing.T, pid int, osUser string, _ serviceAccount) {
	t.Helper()
	u, err := user.Lookup(osUser)
	if err != nil {
		t.Fatalf("user.Lookup(%s): %v", osUser, err)
	}
	raw, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
	if err != nil {
		t.Fatalf("read /proc/%d/status: %v", pid, err)
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if strings.HasPrefix(line, "Uid:") {
			fields := strings.Fields(line)
			if len(fields) < 5 {
				t.Fatalf("unexpected Uid line %q", line)
			}
			for i := 1; i <= 4; i++ {
				if fields[i] != u.Uid {
					t.Fatalf("pid %d Uid[%d]=%q, want %q (%s)", pid, i, fields[i], u.Uid, osUser)
				}
			}
			return
		}
	}
	t.Fatalf("/proc/%d/status missing Uid line", pid)
}

func verifyPeerIdentity(peer api.Peer, launch *supervisor.Launch, svc serviceAccount, ag *accounts.Agent) error {
	if peer.PID != launch.PID {
		return fmt.Errorf("peer.PID=%d != launch.PID=%d", peer.PID, launch.PID)
	}
	if ag != nil {
		if peer.UID != ag.UID {
			return fmt.Errorf("peer.UID=%d != agent UID=%d", peer.UID, ag.UID)
		}
		return nil
	}
	if peer.UID != svc.UID {
		return fmt.Errorf("peer.UID=%d != svc UID=%d", peer.UID, svc.UID)
	}
	return nil
}

func serviceEnv(nodeExe string, svc serviceAccount, endpoint string) []string {
	return []string{
		"PATH=" + filepath.Dir(nodeExe) + ":/usr/local/bin:/usr/bin:/bin",
		"HOME=" + svc.Home,
		"TRELLIS_CORE_SOCKET=" + endpoint,
	}
}

func agentEnv(extra ...string) []string {
	env := []string{
		"PATH=/usr/local/bin:/usr/bin:/bin",
	}
	return append(env, extra...)
}

func agentCredential(_ *accounts.Manager, _ string) (string, error) {
	return "", nil
}

func agentUserRange(t *testing.T, ag accounts.Agent, slot int) userFenceTarget {
	t.Helper()
	return userFenceTarget{
		Name: ag.Name,
		UID:  uint32(ag.UID),
		Slot: slot,
	}
}

func isExpectedWriteDenial(err error) bool {
	return errors.Is(err, syscall.EACCES) ||
		errors.Is(err, syscall.EPERM) ||
		errors.Is(err, syscall.EROFS) ||
		errors.Is(err, syscall.ENOENT)
}

func isKnownOutsideGap(_ string) bool { return false }

func outsidePathForOS(e accounts.OutsidePathEntry) string { return e.Linux }

func hardlinkTargetPath() string { return "/etc/shadow" }

type managedProc struct {
	cmd    *exec.Cmd
	stdout *syncBuf
	stderr *syncBuf
	done   chan error
	once   sync.Once
}

func startManagedProc(t *testing.T, exe string, args []string) *managedProc {
	t.Helper()
	cmd := exec.Command(exe, args...)
	stdout := &syncBuf{}
	stderr := &syncBuf{}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		t.Fatalf("start %s: %v", exe, err)
	}
	done := make(chan error, 1)
	go func() {
		done <- cmd.Wait()
	}()
	p := &managedProc{cmd: cmd, stdout: stdout, stderr: stderr, done: done}
	t.Cleanup(func() { p.stop() })
	return p
}

func (p *managedProc) stop() {
	p.once.Do(func() {
		if p.cmd.Process != nil {
			_ = p.cmd.Process.Signal(syscall.SIGTERM)
		}
		select {
		case <-p.done:
			return
		case <-time.After(5 * time.Second):
		}
		if p.cmd.Process != nil {
			_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGKILL)
		}
		select {
		case <-p.done:
		case <-time.After(3 * time.Second):
		}
	})
}

func (p *managedProc) stdoutString() string { return p.stdout.String() }
func (p *managedProc) stderrString() string { return p.stderr.String() }

func (p *managedProc) waitExit(timeout time.Duration) (error, bool) {
	select {
	case err := <-p.done:
		return err, true
	case <-time.After(timeout):
		return nil, false
	}
}

func runChildAsAgent(ctx context.Context, l *supervisor.Launcher, exePath string, ag accounts.Agent, _ string, workDir string, env []string) (string, int, error) {
	if l == nil {
		l = supervisor.NewLauncher()
	}
	var stdout, stderr syncBuf
	launch, err := l.Launch(ctx, supervisor.Spec{
		Principal: "agent:" + ag.Name,
		Kind:      supervisor.KindAgent,
		OSUser:    ag.OSUser,
		Exe:       exePath,
		Args:      []string{"-test.run=^TestE2EChild$"},
		Env:       env,
		Dir:       workDir,
		Stdout:    &stdout,
		Stderr:    &stderr,
	})
	if err != nil {
		return "", -1, err
	}
	ch, err := l.Watch(launch.ID)
	if err != nil {
		_ = l.Signal(launch.ID, supervisor.SignalKill)
		return "", -1, err
	}
	select {
	case ev := <-ch:
		return stdout.String() + "\n" + stderr.String(), ev.ExitCode, ev.Err
	case <-ctx.Done():
		_ = l.Signal(launch.ID, supervisor.SignalKill)
		<-ch
		return stdout.String() + "\n" + stderr.String(), -1, ctx.Err()
	}
}
