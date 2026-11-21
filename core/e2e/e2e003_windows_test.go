//go:build e2e && privileged && windows

// Windows half of the spec-003 acceptance suite (specs/003-m1-agent-thinks/spec.md scenarios 1, 2 and
// "Success criteria": the hosts file, the agent launch command line, leftovers). The agent environment is
// checked through the agent's own shell (`set`), which prints the environment the core passed at launch.
package e2e_test

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/accounts"
)

func e3HostsPath() string {
	root := os.Getenv("SystemRoot")
	if root == "" {
		root = `C:\Windows`
	}
	return filepath.Join(root, "System32", "drivers", "etc", "hosts")
}

// e3FlushDNS drops the DNS client cache so a hosts edit applies at once.
func e3FlushDNS() { _ = exec.Command("ipconfig", "/flushdns").Run() }

// e3GiveToAgent: files the test writes into the workspace inherit its ACL (agent SID full access).
func e3GiveToAgent(*testing.T, string, accounts.Agent) {}

func e3UserExists(name string) bool {
	_, _, _, err := windows.LookupSID("", name)
	return err == nil
}

// e3PrepareCoreRunDir: Windows agent endpoints are named pipes; nothing on disk.
func e3PrepareCoreRunDir(*testing.T, *e3Leftovers) {}

// e3OSLeftovers: the agent's core pipe must be gone.
func e3OSLeftovers(agent, _ string, _ []string, _ int) []string {
	pipe := `\\.\pipe\trellis-core-agent-` + agent
	f, err := os.OpenFile(pipe, os.O_RDWR, 0)
	if err == nil {
		_ = f.Close()
		return []string{"agent pipe " + pipe}
	}
	if errors.Is(err, windows.ERROR_PIPE_BUSY) || errors.Is(err, os.ErrPermission) {
		return []string{fmt.Sprintf("agent pipe %s still exists (%v)", pipe, err)}
	}
	return nil
}

const processCommandLineInformation = 60 // PROCESSINFOCLASS ProcessCommandLineInformation

// e3AgentProcessLeaks reads the command line of the agent launch (NtQueryInformationProcess); its
// environment is checked through its own shell by the caller.
func e3AgentProcessLeaks(t *testing.T, launchPID int, _ string, secrets map[string]string) (int, []string, string) {
	t.Helper()
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(launchPID))
	if err != nil {
		t.Fatalf("OpenProcess(agent launch %d): %v", launchPID, err)
	}
	defer windows.CloseHandle(h)
	buf := make([]byte, 64<<10)
	var n uint32
	if err := windows.NtQueryInformationProcess(h, processCommandLineInformation, unsafe.Pointer(&buf[0]), uint32(len(buf)), &n); err != nil {
		t.Fatalf("NtQueryInformationProcess(ProcessCommandLineInformation, pid %d): %v", launchPID, err)
	}
	cmd := (*windows.NTUnicodeString)(unsafe.Pointer(&buf[0])).String()
	var leaks []string
	if hit := containsSecret([]byte(cmd), secrets); len(hit) > 0 {
		leaks = append(leaks, fmt.Sprintf("pid %d command line: %v", launchPID, hit))
	}
	return 1, leaks, "Windows: launch command line read; environment checked through the agent's own shell (set)"
}
