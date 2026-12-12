//go:build windows

// Windows half of package proc: per-agent named pipe with a DACL of the agent SID and
// SYSTEM (api.ListenWithSID), the client SID check and the Job Object membership
// check, IsProcessInJob (docs/spec/05-design.md section 2.1). No wrapper process: ACLs, the Job Object and
// the WFP fence already confine the agent (docs/spec/03-architecture.md K3).
package proc

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/nodeexe"
	"trellis.dev/core/internal/supervisor"
)

// DefaultNodeExe is the pinned Node runtime shipped with the core.
const DefaultNodeExe = nodeexe.Path

const defaultCoreDir = `\\.\pipe`

func agentEndpoint(_ string, agent string) string {
	return `\\.\pipe\trellis-core-agent-` + agent
}

func systemRoot() string {
	if v := strings.TrimSpace(os.Getenv("SystemRoot")); v != "" {
		return v
	}
	return `C:\Windows`
}

func osEnv(ag accounts.Agent) map[string]string {
	root := systemRoot()
	return map[string]string{
		"USERPROFILE": ag.Home,
		"HOME":        ag.Home,
		"SystemRoot":  root,
		"PATH":        filepath.Join(root, "System32") + ";" + root,
		"TEMP":        ag.Home,
		"TMP":         ag.Home,
	}
}

func accountSID(osUser string) (string, error) {
	sid, _, _, err := windows.LookupSID("", osUser)
	if err != nil {
		return "", fmt.Errorf("lookup SID of %s: %w", osUser, err)
	}
	return sid.String(), nil
}

// listenOS opens \\.\pipe\trellis-core-agent-<agent> for the agent SID and SYSTEM only.
// A peer passes only with the agent's SID; the pid check follows in agentPrincipal.
func (s *Service) listenOS(ag accounts.Agent, path string) (api.Listener, func(api.Peer) error, error) {
	sid, err := accountSID(ag.OSUser)
	if err != nil {
		return nil, nil, err
	}
	ln, err := api.ListenWithSID(path, sid)
	if err != nil {
		return nil, nil, err
	}
	return ln, func(p api.Peer) error {
		if !strings.EqualFold(p.SID, sid) {
			return fmt.Errorf("proc: peer SID %s is not agent %s (%s)", p.SID, ag.Name, sid)
		}
		return nil
	}, nil
}

func (s *Service) buildSpec(plan *launchPlan, caps supervisor.Caps) (supervisor.Spec, error) {
	password := ""
	if !s.SameUser {
		var err error
		password, err = s.Accounts.Credential(plan.agent.Name)
		if err != nil {
			var e *errs.Error
			if errors.As(err, &e) {
				return supervisor.Spec{}, err
			}
			return supervisor.Spec{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("proc: agent credential: %v", err))
		}
	}
	return supervisor.Spec{
		Principal: "agent:" + plan.agent.Name,
		Kind:      supervisor.KindAgent,
		OSUser:    plan.agent.OSUser,
		Password:  password,
		SameUser:  s.SameUser,
		Exe:       plan.nodeExe,
		Args:      plan.argv[1:],
		Env:       envList(plan.env),
		Dir:       plan.agent.Workspace,
		Caps:      caps,
		Stdout:    s.Stdout,
		Stderr:    s.Stderr,
	}, nil
}

const stillActive = 259

// peerIsLaunchOS is the Windows pid check (docs/spec/05-design.md section 2.1): the
// client process must belong to the Job Object of a running launch of principal.
func (s *Service) peerIsLaunchOS(pid int, principal string) bool {
	return s.pidInLaunchJob(pid, principal)
}

// procInfoOS: Windows does not walk parents; membership of the launch's Job Object
// (IsProcessInJob) is the check, so the ancestry walk never passes here.
func procInfoOS(int) (ProcInfo, error) {
	return ProcInfo{}, errors.New("proc: Windows checks Job Object membership, not ancestry")
}

var procIsProcessInJob = windows.NewLazySystemDLL("kernel32.dll").NewProc("IsProcessInJob")

// isProcessInJob wraps kernel32!IsProcessInJob (not in x/sys/windows v0.50.0).
func isProcessInJob(process, job windows.Handle) (bool, error) {
	var in int32
	r, _, e := procIsProcessInJob.Call(uintptr(process), uintptr(job), uintptr(unsafe.Pointer(&in)))
	if r == 0 {
		return false, fmt.Errorf("IsProcessInJob: %w", e)
	}
	return in != 0, nil
}

const jobObjectQuery = 0x0004 // JOB_OBJECT_QUERY

// jobMemberOS opens launchPID (pinning the pid), confirms it is still the recorded
// launch, finds the Job Object(s) the supervisor put it in and asks the kernel whether
// clientPID is in every one of them.
func jobMemberOS(clientPID, launchPID int, stillLaunch func() bool) (bool, error) {
	if clientPID <= 0 || launchPID <= 0 {
		return false, errors.New("invalid pid")
	}
	root, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(launchPID))
	if err != nil {
		return false, fmt.Errorf("OpenProcess(launch %d): %w", launchPID, err)
	}
	defer windows.CloseHandle(root)
	if stillLaunch == nil || !stillLaunch() || !processRunning(root) {
		return false, fmt.Errorf("pid %d is no longer the launch", launchPID)
	}
	client, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(clientPID))
	if err != nil {
		return false, fmt.Errorf("OpenProcess(client %d): %w", clientPID, err)
	}
	defer windows.CloseHandle(client)
	if !processRunning(client) {
		return false, fmt.Errorf("pid %d is not running", clientPID)
	}
	jobs, err := launchJobs(root)
	if err != nil {
		return false, err
	}
	defer closeHandles(jobs)
	if len(jobs) == 0 {
		return false, fmt.Errorf("no Job Object of the core holds launch %d", launchPID)
	}
	for _, j := range jobs {
		in, err := isProcessInJob(client, j)
		if err != nil || !in {
			return false, err
		}
	}
	return true, nil
}

func processRunning(h windows.Handle) bool {
	var code uint32
	return windows.GetExitCodeProcess(h, &code) == nil && code == stillActive
}

func closeHandles(hs []windows.Handle) {
	for _, h := range hs {
		_ = windows.CloseHandle(h)
	}
}

// launchJobs returns duplicated JOB_OBJECT_QUERY handles of every Job Object in this
// process's handle table that holds root but not the core itself: the supervisor's
// per-launch job (the supervisor keeps its handle private, so it is found by asking the
// kernel). Jobs that also hold the core (a job the service runs in) are not the
// launch's job and are skipped.
func launchJobs(root windows.Handle) ([]windows.Handle, error) {
	return launchJobsAccess(root, jobObjectQuery)
}

// launchJobsAccess is launchJobs with the access the duplicates get (always including
// JOB_OBJECT_QUERY).
func launchJobsAccess(root windows.Handle, access uint32) ([]windows.Handle, error) {
	access |= jobObjectQuery
	typeIdx, err := jobTypeIndex()
	if err != nil {
		return nil, err
	}
	entries, err := ownHandles()
	if err != nil {
		return nil, err
	}
	self := windows.CurrentProcess()
	var out []windows.Handle
	for _, e := range entries {
		if e.ObjectTypeIndex != typeIdx || e.GrantedAccess&access != access {
			continue
		}
		// Duplicate first: the duplicate keeps the object alive and cannot be recycled
		// into another object while we test it.
		var dup windows.Handle
		if err := windows.DuplicateHandle(self, windows.Handle(e.HandleValue), self, &dup, access, false, 0); err != nil {
			continue
		}
		inRoot, err1 := isProcessInJob(root, dup)
		inSelf, err2 := isProcessInJob(self, dup)
		if err1 == nil && err2 == nil && inRoot && !inSelf {
			out = append(out, dup)
			continue
		}
		_ = windows.CloseHandle(dup)
	}
	return out, nil
}

// handleEntry is PROCESS_HANDLE_TABLE_ENTRY_INFO (ProcessHandleInformation, Windows 8+).
type handleEntry struct {
	HandleValue      uintptr
	HandleCount      uintptr
	PointerCount     uintptr
	GrantedAccess    uint32
	ObjectTypeIndex  uint32
	HandleAttributes uint32
	Reserved         uint32
}

// ownHandles snapshots this process's handle table.
func ownHandles() ([]handleEntry, error) {
	const header = 2 * unsafe.Sizeof(uintptr(0)) // NumberOfHandles, Reserved
	size := uint32(64 << 10)
	for range 10 {
		buf := make([]uint64, (size+7)/8) // 8-byte aligned
		var ret uint32
		err := windows.NtQueryInformationProcess(windows.CurrentProcess(), windows.ProcessHandleInformation,
			unsafe.Pointer(&buf[0]), uint32(len(buf)*8), &ret)
		if err == windows.STATUS_INFO_LENGTH_MISMATCH || err == windows.STATUS_BUFFER_TOO_SMALL {
			size = max(ret+4096, size*2)
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("NtQueryInformationProcess(ProcessHandleInformation): %w", err)
		}
		n := *(*uintptr)(unsafe.Pointer(&buf[0]))
		if uintptr(len(buf)*8) < header+n*unsafe.Sizeof(handleEntry{}) {
			return nil, errors.New("handle snapshot truncated")
		}
		first := (*handleEntry)(unsafe.Add(unsafe.Pointer(&buf[0]), header))
		return append([]handleEntry(nil), unsafe.Slice(first, n)...), nil
	}
	return nil, errors.New("handle snapshot keeps growing")
}

var (
	jobTypeOnce sync.Once
	jobTypeIdx  uint32
	jobTypeErr  error
)

// jobTypeIndex learns the kernel's object type index for Job Objects from a throwaway
// job of our own.
func jobTypeIndex() (uint32, error) {
	jobTypeOnce.Do(func() {
		j, err := windows.CreateJobObject(nil, nil)
		if err != nil {
			jobTypeErr = fmt.Errorf("CreateJobObject: %w", err)
			return
		}
		defer windows.CloseHandle(j)
		entries, err := ownHandles()
		if err != nil {
			jobTypeErr = err
			return
		}
		for _, e := range entries {
			if windows.Handle(e.HandleValue) == j {
				jobTypeIdx = e.ObjectTypeIndex
				return
			}
		}
		jobTypeErr = errors.New("job type index not found in handle snapshot")
	})
	return jobTypeIdx, jobTypeErr
}

// paneCredential is the agent user's logon password for a pane launch (the browser runs as that user).
func (s *Service) paneCredential(plan *launchPlan) (string, error) {
	password, err := s.Accounts.Credential(plan.agent.Name)
	if err != nil {
		var e *errs.Error
		if errors.As(err, &e) {
			return "", err
		}
		return "", errs.New(errs.E_INTERNAL, fmt.Sprintf("proc: agent credential: %v", err))
	}
	return password, nil
}
