//go:build e2e && privileged && linux

// Linux privileged helpers for core/e2e/e2e005 (spec 005 acceptance suite, scenarios 1 to 8).
// Spec: specs/005-m1-agent-works-unattended/spec.md ("Acceptance scenarios" 1-8).
package e2e005_test

import (
	"bytes"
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
		t.Fatalf("privileged e2e005 suite requires root (euid 0), got euid %d", os.Geteuid())
	}
}

func exeSuffix() string { return "" }

func endpointFlag() string { return "--socket" }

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
	dir, err := os.MkdirTemp("/tmp", "trellis-e5ep-*")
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
	return fence.UserRange{
		Name: ag.Name,
		UID:  uint32(ag.UID),
		Slot: slot,
	}
}

func userExists(name string) bool {
	_, err := user.Lookup(name)
	return err == nil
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

func osLeftovers(agent, _ string, made []string, uid int) []string {
	var left []string
	sock := filepath.Join(agentRunDir, "agent-"+agent+".sock")
	if _, err := os.Lstat(sock); err == nil {
		left = append(left, "agent socket "+sock)
	}
	for _, d := range made {
		if _, err := os.Stat(d); err == nil {
			left = append(left, "directory "+d+" (created by suite)")
		}
	}
	if uid > 0 {
		ents, _ := os.ReadDir("/proc")
		for _, e := range ents {
			pid, err := strconv.Atoi(e.Name())
			if err != nil {
				continue
			}
			if procUID(pid) == uid {
				cmd, _ := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
				left = append(left, fmt.Sprintf("process %d of agent uid %d: %s", pid, uid, strings.ReplaceAll(string(cmd), "\x00", " ")))
			}
		}
	}
	return left
}

func procUID(pid int) int {
	raw, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
	if err != nil {
		return -1
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if strings.HasPrefix(line, "Uid:") {
			f := strings.Fields(line)
			if len(f) > 1 {
				n, _ := strconv.Atoi(f[1])
				return n
			}
		}
	}
	return -1
}

// execRawSuccessCmd returns an absolute argv slice for exec.raw that exits 0 on Linux.
func execRawSuccessCmd() []string {
	if _, err := os.Stat("/bin/true"); err == nil {
		return []string{"/bin/true"}
	}
	return []string{"/usr/bin/true"}
}

// expectedHelperOSUser returns the OS user name expected in grant_used on Linux.
func expectedHelperOSUser() string { return "root" }

type managedProc struct {
	cmd    *exec.Cmd
	stdout *syncBuf
	stderr *syncBuf
	done   chan error
	once   sync.Once
}

func startManagedProc(t *testing.T, exe string, args []string) *managedProc {
	t.Helper()
	return startManagedCommand(t, exec.Command(exe, args...))
}

func startManagedCommand(t *testing.T, cmd *exec.Cmd) *managedProc {
	t.Helper()
	stdout := &syncBuf{}
	stderr := &syncBuf{}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		t.Fatalf("start %s: %v", cmd.Path, err)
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

func (p *managedProc) kill9() {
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

func containsBytes(haystack, needle []byte) bool {
	return bytes.Contains(haystack, needle)
}
