//go:build e2e && privileged && linux

// Linux privileged helpers for core/e2e/e2e007 (spec 007 acceptance suite, scenarios 1 to 14).
// Implements specs/007-m2-join-and-trust/spec.md ("Environment", "Scenarios" 1-14).
package e2e007_test

import (
	"context"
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
	"trellis.dev/core/internal/fence"
)

const agentRunDir = "/run/trellis/core"

func requirePrivileged(t *testing.T) {
	t.Helper()
	if os.Geteuid() != 0 {
		t.Fatalf("privileged e2e007 suite requires root (euid 0), got euid %d", os.Geteuid())
	}
}

func exeSuffix() string { return "" }

func endpointFlag() string { return "--socket" }

func adminEndpointFlag() string { return "--admin-socket" }

func hostsFilePath() string { return "/etc/hosts" }

func flushDNS() {}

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

func endpointFor(t *testing.T, _, name string) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "trellis-e7ep-*")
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

func dialEndpoint(ep string) (io.ReadWriteCloser, error) {
	return net.DialTimeout("unix", ep, 2*time.Second)
}

type managedProc struct {
	cmd    *exec.Cmd
	stdout *syncBuf
	stderr *syncBuf
	done   chan error
	once   sync.Once
}

func startManagedProc(t *testing.T, exe string, args []string) *managedProc {
	if t != nil {
		t.Helper()
	}
	return startManagedCommand(t, exec.Command(exe, args...))
}

func startManagedCommandErr(cmd *exec.Cmd) (*managedProc, error) {
	stdout := &syncBuf{}
	stderr := &syncBuf{}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start %s: %w", cmd.Path, err)
	}
	done := make(chan error, 1)
	go func() {
		done <- cmd.Wait()
	}()
	return &managedProc{cmd: cmd, stdout: stdout, stderr: stderr, done: done}, nil
}

func startManagedCommand(t *testing.T, cmd *exec.Cmd) *managedProc {
	if t != nil {
		t.Helper()
	}
	p, err := startManagedCommandErr(cmd)
	if err != nil {
		if t != nil {
			t.Fatal(err)
		}
		panic(err)
	}
	if t != nil {
		t.Cleanup(func() { p.stop() })
	}
	return p
}

func (p *managedProc) stop() {
	if p == nil {
		return
	}
	p.once.Do(func() {
		if p.cmd.Process != nil {
			_ = p.cmd.Process.Signal(syscall.SIGTERM)
		}
		select {
		case <-p.done:
			return
		case <-time.After(6 * time.Second):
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

func (p *managedProc) kill9() {
	if p == nil {
		return
	}
	p.once.Do(func() {
		if p.cmd.Process != nil {
			_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGKILL)
		}
		select {
		case <-p.done:
		case <-time.After(5 * time.Second):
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

// ---------------------------------------------------------------------------------------------------------
// Unprivileged OS user file-access check (Scenario 5)

// assertAgentCannotReadSecrets proves an unprivileged agent OS user fails with EACCES when opening
// fleetd/node.key and fleetd/cred.json under stateDir.
func assertAgentCannotReadSecrets(t *testing.T, env e7Env, mn *fleetNode) {
	t.Helper()
	agName := "e7perm" + randHex(2)
	common := []string{
		"--ledger", mn.ledgerPath,
		"--state-dir", mn.stateDir,
		"--homes-dir", mn.homesDir,
		"--workspaces-dir", mn.wsDir,
		"--archive-dir", mn.archiveDir,
	}
	t.Cleanup(func() {
		// ctl needs the ledger exclusively, so the serving node is stopped first.
		mn.stop()
		_, _, _ = mn.cli(append(append([]string{"ctl", "agent", "remove", "--no-archive"}, common...), agName)...)
	})
	// `trellisd ctl` refuses a ledger that a running serve holds: stop the node, create the agent, bring it back.
	mn.stop()
	mn.mustCLI(t, append(append([]string{"ctl", "agent", "create"}, common...), agName)...)
	mn.start(t)
	waitUntil(t, 60*time.Second, "minion link back up after agent create", func() bool {
		return mn.fleetStatus(t).Link == "up"
	})
	u, err := user.Lookup(accounts.OSUserName(agName))
	if err != nil {
		t.Fatalf("lookup agent OS user: %v", err)
	}
	uid, _ := strconv.Atoi(u.Uid)
	gid, _ := strconv.Atoi(u.Gid)

	for _, rel := range []string{"fleetd/node.key", "fleetd/cred.json"} {
		target := filepath.Join(mn.stateDir, rel)
		if _, err := os.Stat(target); err != nil {
			t.Fatalf("expected %s to exist before EACCES check: %v", target, err)
		}
		cmd := exec.Command("/bin/sh", "-c", "cat \"$1\" >/dev/null", "sh", target)
		cmd.SysProcAttr = &syscall.SysProcAttr{
			Credential: &syscall.Credential{Uid: uint32(uid), Gid: uint32(gid)},
		}
		out, err := cmd.CombinedOutput()
		if err == nil {
			t.Fatalf("unprivileged agent user %s unexpectedly read %s", u.Username, target)
		}
		if !strings.Contains(strings.ToLower(string(out)), "permission denied") &&
			!strings.Contains(strings.ToLower(err.Error()), "exit status") {
			t.Fatalf("unexpected error reading %s as agent user: %v (%s)", target, err, string(out))
		}
	}
}

// ---------------------------------------------------------------------------------------------------------
// Aux / e2e005-style Linux helpers (Scenarios 12 & 13)

func giveToAgent(t *testing.T, p string, ag accounts.Agent) {
	t.Helper()
	err := filepath.WalkDir(p, func(cur string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if err := os.Chown(cur, ag.UID, ag.GID); err != nil {
			return err
		}
		if d.IsDir() {
			return os.Chmod(cur, 0o755)
		}
		return os.Chmod(cur, 0o644)
	})
	if err != nil {
		t.Fatalf("giveToAgent(%s -> %s): %v", p, ag.OSUser, err)
	}
}

func prepareAuxBundlePermissions(t *testing.T, rootDir string) {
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

func agentUserRange(_ *testing.T, ag accounts.Agent, slot int) fence.UserRange {
	return fence.UserRange{Name: ag.Name, UID: uint32(ag.UID), Slot: slot}
}

func prepareCoreRunDir(t *testing.T, madeRunDirs *[]string) {
	t.Helper()
	for _, d := range []string{filepath.Dir(agentRunDir), agentRunDir} {
		if _, err := os.Stat(d); os.IsNotExist(err) {
			*madeRunDirs = append(*madeRunDirs, d)
		}
	}
	t.Cleanup(func() {
		for i := len(*madeRunDirs) - 1; i >= 0; i-- {
			_ = os.Remove((*madeRunDirs)[i])
		}
	})
}

func expectedHelperOSUser() string { return "root" }

func firstNonLoopbackIPv4(t *testing.T) string {
	t.Helper()
	ifaces, err := net.Interfaces()
	if err != nil {
		t.Fatalf("net.Interfaces: %v", err)
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			if ipn, ok := a.(*net.IPNet); ok && ipn.IP.To4() != nil && !ipn.IP.IsLoopback() {
				return ipn.IP.String()
			}
		}
	}
	return "127.0.0.1"
}

// ---------------------------------------------------------------------------------------------------------
// LXD container helpers (Scenario 1 & Linux minion tests)

type lxdBox struct {
	name string
}

func lxdEnabled() bool {
	if v := strings.TrimSpace(os.Getenv("TRELLIS_E2E_LXD")); v == "0" {
		return false
	}
	_, err := exec.LookPath("lxc")
	return err == nil
}

func defaultLXDImages() []string {
	ubuntu := "ubuntu:24.04"
	if exec.Command("lxc", "image", "info", "ubuntu:26.04").Run() == nil {
		ubuntu = "ubuntu:26.04"
	}
	return []string{ubuntu, "images:debian/13"}
}

func launchLXDBox(t *testing.T, image, name string) *lxdBox {
	t.Helper()
	if out, err := exec.Command("lxc", "launch", "-q", image, name).CombinedOutput(); err != nil {
		t.Fatalf("lxc launch %s %s: %v\n%s", image, name, err, string(out))
	}
	b := &lxdBox{name: name}
	t.Cleanup(func() { b.delete() })

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	for {
		if err := exec.CommandContext(ctx, "lxc", "exec", name, "--", "true").Run(); err == nil {
			break
		}
		if ctx.Err() != nil {
			t.Fatalf("timed out waiting for LXD container %s (%s)", name, image)
		}
		time.Sleep(500 * time.Millisecond)
	}
	return b
}

func (b *lxdBox) delete() {
	if b == nil || b.name == "" {
		return
	}
	_ = exec.Command("lxc", "delete", "-f", b.name).Run()
}

func (b *lxdBox) restart(t *testing.T) {
	t.Helper()
	if out, err := exec.Command("lxc", "restart", b.name).CombinedOutput(); err != nil {
		t.Fatalf("lxc restart %s: %v\n%s", b.name, err, string(out))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	for {
		if err := exec.CommandContext(ctx, "lxc", "exec", b.name, "--", "systemctl", "is-system-running", "--wait").Run(); err == nil {
			return
		}
		// degraded or running both accept exec once systemd finishes boot.
		if out, _ := exec.CommandContext(ctx, "lxc", "exec", b.name, "--", "systemctl", "is-active", "trellis-boot.service").CombinedOutput(); strings.TrimSpace(string(out)) == "active" {
			return
		}
		if ctx.Err() != nil {
			t.Fatalf("timed out waiting for rebooted LXD container %s", b.name)
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func (b *lxdBox) addProxyDevice(t *testing.T, devName, listenAddr, connectAddr string) {
	t.Helper()
	args := []string{
		"config", "device", "add", b.name, devName, "proxy",
		"bind=instance",
		"listen=tcp:" + listenAddr,
		"connect=tcp:" + connectAddr,
	}
	if out, err := exec.Command("lxc", args...).CombinedOutput(); err != nil {
		t.Fatalf("lxc %v: %v\n%s", args, err, string(out))
	}
}

func (b *lxdBox) removeDevice(devName string) {
	if b == nil || b.name == "" {
		return
	}
	_ = exec.Command("lxc", "config", "device", "remove", b.name, devName).Run()
}

func (b *lxdBox) pullFile(t *testing.T, src, dst string) {
	t.Helper()
	if out, err := exec.Command("lxc", "file", "pull", "-q", b.name+src, dst).CombinedOutput(); err != nil {
		t.Fatalf("lxc file pull %s:%s -> %s: %v\n%s", b.name, src, dst, err, string(out))
	}
}

func (b *lxdBox) exec(args ...string) (string, error) {
	cmdArgs := append([]string{"exec", b.name, "--"}, args...)
	out, err := exec.Command("lxc", cmdArgs...).CombinedOutput()
	return string(out), err
}

func (b *lxdBox) mustExec(t *testing.T, args ...string) string {
	t.Helper()
	out, err := b.exec(args...)
	if err != nil {
		t.Fatalf("lxc exec %s %v: %v\n%s", b.name, args, err, out)
	}
	return out
}

func extractTar(tarPath, dstDir string) error {
	return exec.Command("tar", "-C", dstDir, "-xf", tarPath).Run()
}

// osProcPaused reports whether pid is job-control stopped (SIGSTOP): proc.signal pause has no separate launch
// state (the launch stays "running"), so the OS process state is the observable effect.
func osProcPaused(pid int) bool {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return false
	}
	s := string(b)
	i := strings.LastIndexByte(s, ')')
	return i >= 0 && i+2 < len(s) && s[i+2] == 'T'
}

// pushFile copies a host file into the container (dst is the absolute path inside it).
func (b *lxdBox) pushFile(t *testing.T, src, dst string) {
	t.Helper()
	if out, err := exec.Command("lxc", "file", "push", "-q", src, b.name+dst).CombinedOutput(); err != nil {
		t.Fatalf("lxc file push %s -> %s%s: %v\n%s", src, b.name, dst, err, out)
	}
}
