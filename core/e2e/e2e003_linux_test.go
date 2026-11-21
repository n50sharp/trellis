//go:build e2e && privileged && linux

// Linux half of the spec-003 acceptance suite (specs/003-m1-agent-thinks/spec.md scenarios 1, 2 and
// "Success criteria": /etc/hosts, /proc environ and cmdline of the agent launch, leftovers).
package e2e_test

import (
	"bytes"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"trellis.dev/core/internal/accounts"
)

// e3AgentRunDir is where `trellisd serve` opens per-agent sockets (core/internal/proc, Linux default).
const e3AgentRunDir = "/run/trellis/core"

func e3HostsPath() string { return "/etc/hosts" }

func e3FlushDNS() {}

// e3GiveToAgent makes a file the test wrote into the agent workspace the agent's own.
func e3GiveToAgent(t *testing.T, p string, ag accounts.Agent) {
	t.Helper()
	if err := os.Chown(p, ag.UID, ag.GID); err != nil {
		t.Fatalf("chown %s to %s: %v", p, ag.OSUser, err)
	}
	if err := os.Chmod(p, 0o644); err != nil {
		t.Fatal(err)
	}
}

func e3UserExists(name string) bool {
	_, err := user.Lookup(name)
	return err == nil
}

// e3PrepareCoreRunDir records the core run directories the suite will create, and removes them (when empty)
// at cleanup, after the core has stopped.
func e3PrepareCoreRunDir(t *testing.T, l *e3Leftovers) {
	t.Helper()
	for _, d := range []string{filepath.Dir(e3AgentRunDir), e3AgentRunDir} {
		if _, err := os.Stat(d); os.IsNotExist(err) {
			l.madeRunDirs = append(l.madeRunDirs, d)
		}
	}
	t.Cleanup(func() {
		for i := len(l.madeRunDirs) - 1; i >= 0; i-- {
			_ = os.Remove(l.madeRunDirs[i])
		}
	})
}

// e3OSLeftovers: the agent socket, run directories the suite made, and any process of the (deleted) agent uid.
func e3OSLeftovers(agent, _ string, made []string, uid int) []string {
	var left []string
	sock := filepath.Join(e3AgentRunDir, "agent-"+agent+".sock")
	if _, err := os.Lstat(sock); err == nil {
		left = append(left, "agent socket "+sock)
	}
	for _, d := range made {
		if _, err := os.Stat(d); err == nil {
			left = append(left, "directory "+d+" (created by the suite)")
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

func procPPID(pid int) int {
	raw, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return -1
	}
	rp := bytes.LastIndexByte(raw, ')')
	if rp < 0 || rp+2 >= len(raw) {
		return -1
	}
	f := strings.Fields(string(raw[rp+2:]))
	if len(f) < 2 {
		return -1
	}
	n, _ := strconv.Atoi(f[1])
	return n
}

// e3AgentProcessLeaks reads /proc/<pid>/environ and cmdline of the agent launch and every descendant (the
// sandbox wrapper, bwrap, node and its children) and reports any secret value in them.
func e3AgentProcessLeaks(t *testing.T, launchPID int, agent string, secrets map[string]string) (int, []string, string) {
	t.Helper()
	ents, err := os.ReadDir("/proc")
	if err != nil {
		t.Fatalf("read /proc: %v", err)
	}
	parent := map[int]int{}
	for _, e := range ents {
		if pid, err := strconv.Atoi(e.Name()); err == nil {
			parent[pid] = procPPID(pid)
		}
	}
	inTree := func(pid int) bool {
		for i := 0; i < 64 && pid > 0; i++ {
			if pid == launchPID {
				return true
			}
			pid = parent[pid]
		}
		return false
	}
	var checked int
	var leaks []string
	sawAgentEnv := false
	for pid := range parent {
		if !inTree(pid) {
			continue
		}
		env, errE := os.ReadFile(fmt.Sprintf("/proc/%d/environ", pid))
		cmd, errC := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
		if errE != nil && errC != nil {
			continue // exited meanwhile
		}
		checked++
		if bytes.Contains(env, []byte("TRELLIS_AGENT="+agent+"\x00")) {
			sawAgentEnv = true
		}
		if hit := containsSecret(env, secrets); len(hit) > 0 {
			leaks = append(leaks, fmt.Sprintf("pid %d environ: %v", pid, hit))
		}
		if hit := containsSecret(cmd, secrets); len(hit) > 0 {
			leaks = append(leaks, fmt.Sprintf("pid %d cmdline: %v", pid, hit))
		}
	}
	if checked == 0 || !sawAgentEnv {
		t.Fatalf("could not read the agent launch's processes under /proc (launch pid %d, %d processes read, TRELLIS_AGENT=%s seen: %v); the env check would be empty",
			launchPID, checked, agent, sawAgentEnv)
	}
	return checked, leaks, "Linux /proc environ and cmdline of the launch tree; TRELLIS_AGENT seen"
}
