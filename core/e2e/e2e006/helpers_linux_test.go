//go:build e2e && privileged && linux

// Linux privileged helpers for core/e2e/e2e006 (spec 006 acceptance suite, scenarios 1 to 11).
// Implements specs/006-m2-the-fleet/spec.md ("Scenarios" 1-11, "Design decisions" 1-8).
package e2e006_test

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func requirePrivileged(t *testing.T) {
	t.Helper()
	if os.Geteuid() != 0 {
		t.Fatalf("privileged e2e006 suite requires root (euid 0), got euid %d", os.Geteuid())
	}
}

func exeSuffix() string { return "" }

func endpointFlag() string { return "--socket" }

func adminEndpointFlag() string { return "--admin-socket" }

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
	dir, err := os.MkdirTemp("/tmp", "trellis-e6ep-*")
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
// LXD container helpers (used when TRELLIS_E2E_LXD=1 on Linux)

type lxdBox struct {
	name string
}

func lxdEnabled() bool {
	if strings.TrimSpace(os.Getenv("TRELLIS_E2E_LXD")) != "1" {
		return false
	}
	_, err := exec.LookPath("lxc")
	return err == nil
}

func launchLXDBox(t *testing.T, name string) *lxdBox {
	t.Helper()
	image := strings.TrimSpace(os.Getenv("TRELLIS_E2E_LXD_IMAGE"))
	if image == "" {
		image = "ubuntu:24.04"
	}
	if out, err := exec.Command("lxc", "launch", "-q", image, name).CombinedOutput(); err != nil {
		t.Fatalf("lxc launch %s %s: %v\n%s", image, name, err, string(out))
	}
	b := &lxdBox{name: name}
	t.Cleanup(func() { b.delete() })

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	for {
		if err := exec.CommandContext(ctx, "lxc", "exec", name, "--", "true").Run(); err == nil {
			break
		}
		if ctx.Err() != nil {
			t.Fatalf("timed out waiting for LXD container %s", name)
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

func (b *lxdBox) stopForce(t *testing.T) {
	t.Helper()
	if out, err := exec.Command("lxc", "stop", "--force", b.name).CombinedOutput(); err != nil {
		t.Fatalf("lxc stop --force %s: %v\n%s", b.name, err, string(out))
	}
}

func (b *lxdBox) start(t *testing.T) {
	t.Helper()
	if out, err := exec.Command("lxc", "start", b.name).CombinedOutput(); err != nil {
		t.Fatalf("lxc start %s: %v\n%s", b.name, err, string(out))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	for {
		if err := exec.CommandContext(ctx, "lxc", "exec", b.name, "--", "true").Run(); err == nil {
			return
		}
		if ctx.Err() != nil {
			t.Fatalf("timed out waiting for restarted LXD container %s", b.name)
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func (b *lxdBox) pushFile(t *testing.T, src, dst string, mode os.FileMode) {
	t.Helper()
	dir := filepath.ToSlash(filepath.Dir(dst))
	if out, err := exec.Command("lxc", "exec", b.name, "--", "mkdir", "-p", dir).CombinedOutput(); err != nil {
		t.Fatalf("lxc mkdir %s:%s: %v\n%s", b.name, dir, err, string(out))
	}
	if out, err := exec.Command("lxc", "file", "push", "-q", src, b.name+dst).CombinedOutput(); err != nil {
		t.Fatalf("lxc file push %s -> %s:%s: %v\n%s", src, b.name, dst, err, string(out))
	}
	if out, err := exec.Command("lxc", "exec", b.name, "--", "chmod", strconv.FormatUint(uint64(mode), 8), dst).CombinedOutput(); err != nil {
		t.Fatalf("lxc chmod %s:%s: %v\n%s", b.name, dst, err, string(out))
	}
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

func (b *lxdBox) startDaemon(t *testing.T, logPath string, args ...string) {
	t.Helper()
	// Start detached inside container via nohup; writes pid to <logPath>.pid.
	var quoted []string
	for _, a := range args {
		quoted = append(quoted, shellQuote(a))
	}
	script := fmt.Sprintf("nohup %s >%s 2>&1 </dev/null & echo $! >%s.pid",
		strings.Join(quoted, " "), shellQuote(logPath), shellQuote(logPath))
	b.mustExec(t, "sh", "-c", script)
}

func (b *lxdBox) stopDaemon(logPath string) {
	_, _ = b.exec("sh", "-c", fmt.Sprintf("if [ -f %s.pid ]; then kill -TERM $(cat %s.pid) 2>/dev/null || true; fi",
		shellQuote(logPath), shellQuote(logPath)))
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := b.exec("sh", "-c", fmt.Sprintf("[ -f %s.pid ] && kill -0 $(cat %s.pid) 2>/dev/null",
			shellQuote(logPath), shellQuote(logPath))); err != nil {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	_, _ = b.exec("sh", "-c", fmt.Sprintf("if [ -f %s.pid ]; then kill -KILL $(cat %s.pid) 2>/dev/null || true; fi",
		shellQuote(logPath), shellQuote(logPath)))
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
