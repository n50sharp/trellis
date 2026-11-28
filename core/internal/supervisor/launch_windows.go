//go:build windows

// Windows process launch, Job Object containment, identity verification, and
// signal/wait lifecycle for package supervisor.
//
// Implements:
//   - docs/spec/03-architecture.md section 3.4 (Windows specifics: Launch, Sandbox)
//   - docs/spec/05-design.md section 6.3 (Core Go internal/supervisor)
//   - docs/spec/01-prd.md stories E05-S01, E05-S10
//   - docs/spikes/W1-windows-fence.md section 3
package supervisor

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"os/user"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/errs"
)

const defaultCgroupRoot = ""

const (
	logon32LogonService    = 5
	logon32ProviderDefault = 0

	jobObjectCPURateControlEnable  = 0x1
	jobObjectCPURateControlHardCap = 0x4
)

var stopGracePeriod = 2 * time.Second

var (
	modAdvapi32 = windows.NewLazySystemDLL("advapi32.dll")
	modNtdll    = windows.NewLazySystemDLL("ntdll.dll")

	procLogonUserW       = modAdvapi32.NewProc("LogonUserW")
	procNtSuspendProcess = modNtdll.NewProc("NtSuspendProcess")
	procNtResumeProcess  = modNtdll.NewProc("NtResumeProcess")

	// testSpawnWithTokenHook is always nil in production builds. Only privileged tests
	// in *_test.go running outside a LocalSystem service context may install a hook
	// after verifying that production CreateProcessAsUser rejects ERROR_PRIVILEGE_NOT_HELD.
	testSpawnWithTokenHook func(
		token windows.Token,
		app16, cmd16 *uint16,
		flags uint32,
		envPtr, dir16 *uint16,
		pipes *stdPipes,
	) (windows.ProcessInformation, error)
)

type jobObjectCPURateControlInfo struct {
	ControlFlags uint32
	CpuRate      uint32
}

type platformHandle struct {
	mu           sync.Mutex
	pid          uint32
	job          windows.Handle
	process      windows.Handle
	thread       windows.Handle
	creationTime windows.Filetime
	ioWg         sync.WaitGroup
	exitOnce     sync.Once
	exitedCh     chan struct{}
	closed       bool
}

func (h *platformHandle) markExited() {
	h.exitOnce.Do(func() {
		close(h.exitedCh)
	})
}

func platformLaunch(_ context.Context, spec Spec, _ string) (*platformHandle, int, AppliedCaps, error) {
	exePath, err := exec.LookPath(spec.Exe)
	if err != nil {
		return nil, 0, AppliedCaps{}, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("supervisor: resolve exe %q: %v", spec.Exe, err))
	}

	envBlock, err := buildWindowsEnvBlock(spec.Env)
	if err != nil {
		return nil, 0, AppliedCaps{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: invalid env: %v", err))
	}

	useCurrent, err := isCurrentWindowsUser(spec.OSUser)
	if spec.SameUser {
		useCurrent, err = true, nil
	}
	if err != nil {
		return nil, 0, AppliedCaps{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: resolve current user: %v", err))
	}

	var userTok windows.Token
	if !useCurrent {
		if spec.Password == "" {
			return nil, 0, AppliedCaps{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: no logon password for os_user %q; the caller must set Spec.Password (agent credential)", spec.OSUser))
		}
		userTok, err = logonServiceUser(spec.OSUser, spec.Password)
		if err != nil {
			return nil, 0, AppliedCaps{}, err
		}
		defer func() { _ = userTok.Close() }()
	}

	pipes, err := prepareStdHandles(spec.Stdout, spec.Stderr, spec.ExtraFiles)
	if err != nil {
		var e *errs.Error
		if errors.As(err, &e) {
			return nil, 0, AppliedCaps{}, err
		}
		return nil, 0, AppliedCaps{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: prepare stdio: %v", err))
	}

	launchArgs, err := ResolveExtraHandleArgs(spec.Args, pipes.extraHandleUintptrs())
	if err != nil {
		pipes.closeChildHandles()
		pipes.closeParentReaders()
		return nil, 0, AppliedCaps{}, err
	}

	pi, err := spawnSuspended(useCurrent, userTok, exePath, launchArgs, spec.Dir, envBlock, pipes)
	runtime.KeepAlive(spec.ExtraFiles)
	pipes.closeChildHandles()
	if err != nil {
		pipes.closeParentReaders()
		var e *errs.Error
		if errors.As(err, &e) {
			return nil, 0, AppliedCaps{}, err
		}
		return nil, 0, AppliedCaps{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: start %q: %v", spec.Exe, err))
	}
	pipes.closeExtraFiles()

	cleanupOnErr := true
	var job windows.Handle
	defer func() {
		if cleanupOnErr {
			_ = windows.TerminateProcess(pi.Process, 1)
			if job != 0 {
				_ = windows.CloseHandle(job)
			}
			_ = windows.CloseHandle(pi.Thread)
			_ = windows.CloseHandle(pi.Process)
			pipes.closeParentReaders()
			pipes.waitIO()
		}
	}()

	job, appliedCaps, err := createAndConfigureJob(spec.Caps)
	if err != nil {
		return nil, 0, AppliedCaps{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: create job object: %v", err))
	}
	if err := windows.AssignProcessToJobObject(job, pi.Process); err != nil {
		return nil, 0, AppliedCaps{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: AssignProcessToJobObject: %v", err))
	}

	var ct, et, kt, ut windows.Filetime
	if err := windows.GetProcessTimes(pi.Process, &ct, &et, &kt, &ut); err != nil {
		return nil, 0, AppliedCaps{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: GetProcessTimes: %v", err))
	}

	if _, err := windows.ResumeThread(pi.Thread); err != nil {
		return nil, 0, AppliedCaps{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: ResumeThread: %v", err))
	}

	cleanupOnErr = false
	h := &platformHandle{
		pid:          pi.ProcessId,
		job:          job,
		process:      pi.Process,
		thread:       pi.Thread,
		creationTime: ct,
		exitedCh:     make(chan struct{}),
	}
	pipes.startCopy(&h.ioWg)
	return h, int(pi.ProcessId), appliedCaps, nil
}

func isCurrentWindowsUser(osUser string) (bool, error) {
	trimmed := strings.TrimSpace(osUser)
	if trimmed == "" {
		return true, nil
	}

	curTok, err := windows.OpenCurrentProcessToken()
	if err == nil {
		defer func() { _ = curTok.Close() }()
		curTU, tuErr := curTok.GetTokenUser()
		targetSID, _, _, sidErr := windows.LookupSID("", trimmed)
		if tuErr == nil && sidErr == nil && curTU != nil && curTU.User.Sid != nil && targetSID != nil {
			return windows.EqualSid(curTU.User.Sid, targetSID), nil
		}
	}

	cur, err := user.Current()
	if err != nil {
		return false, err
	}
	if strings.EqualFold(cur.Username, trimmed) {
		return true, nil
	}
	if !strings.Contains(trimmed, `\`) {
		_, curBare := splitWinDomainUser(cur.Username)
		if strings.EqualFold(curBare, trimmed) {
			return true, nil
		}
	}
	return false, nil
}

func splitWinDomainUser(osUser string) (domain, username string) {
	if i := strings.IndexByte(osUser, '\\'); i >= 0 {
		dom := osUser[:i]
		if dom == "" {
			dom = "."
		}
		return dom, osUser[i+1:]
	}
	return ".", osUser
}

func logonServiceUser(osUser, password string) (windows.Token, error) {
	dom, uname := splitWinDomainUser(osUser)
	u16, err := windows.UTF16PtrFromString(uname)
	if err != nil {
		return 0, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: invalid os_user %q: %v", osUser, err))
	}
	dom16, err := windows.UTF16PtrFromString(dom)
	if err != nil {
		return 0, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: invalid os_user domain %q: %v", dom, err))
	}
	p16, err := windows.UTF16PtrFromString(password)
	if err != nil {
		return 0, errs.New(errs.E_BAD_REQUEST, "supervisor: invalid password")
	}

	var tok windows.Token
	r1, _, callErr := procLogonUserW.Call(
		uintptr(unsafe.Pointer(u16)),
		uintptr(unsafe.Pointer(dom16)),
		uintptr(unsafe.Pointer(p16)),
		logon32LogonService,
		logon32ProviderDefault,
		uintptr(unsafe.Pointer(&tok)),
	)
	runtime.KeepAlive(u16)
	runtime.KeepAlive(dom16)
	runtime.KeepAlive(p16)
	if r1 == 0 {
		if errors.Is(callErr, windows.ERROR_NO_SUCH_USER) || errors.Is(callErr, windows.ERROR_NONE_MAPPED) {
			return 0, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("supervisor: logon os_user %q: %v", osUser, callErr))
		}
		return 0, errs.New(errs.E_UNAUTHENTICATED, fmt.Sprintf("supervisor: logon os_user %q: %v", osUser, callErr))
	}
	return tok, nil
}

func buildWindowsEnvBlock(env []string) ([]uint16, error) {
	if len(env) == 0 {
		return []uint16{0, 0}, nil
	}
	sorted := slices.Clone(env)
	slices.SortFunc(sorted, func(a, b string) int {
		ka := a
		if i := strings.IndexByte(a, '='); i >= 0 {
			ka = a[:i]
		}
		kb := b
		if i := strings.IndexByte(b, '='); i >= 0 {
			kb = b[:i]
		}
		return strings.Compare(strings.ToUpper(ka), strings.ToUpper(kb))
	})

	length := 1
	for _, s := range sorted {
		if strings.IndexByte(s, 0) >= 0 {
			return nil, errors.New("env entry contains NUL byte")
		}
		length += len(s) + 1
	}

	block := make([]uint16, 0, length)
	for _, s := range sorted {
		for _, r := range s {
			block = utf16.AppendRune(block, r)
		}
		block = append(block, 0)
	}
	block = append(block, 0)
	return block, nil
}

type stdPipes struct {
	stdIn        windows.Handle
	stdOut       windows.Handle
	stdErr       windows.Handle
	extraHandles []windows.Handle
	extraFiles   []*os.File
	toClose      []windows.Handle

	stdoutR *os.File
	stdoutW *os.File
	stderrR *os.File
	stderrW *os.File
	stdout  io.Writer
	stderr  io.Writer
}

func openNulHandle(access uint32) (windows.Handle, error) {
	p16, err := windows.UTF16PtrFromString("NUL")
	if err != nil {
		return 0, err
	}
	sa := windows.SecurityAttributes{
		Length:        uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
		InheritHandle: 1,
	}
	h, err := windows.CreateFile(
		p16,
		access,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE,
		&sa,
		windows.OPEN_EXISTING,
		windows.FILE_ATTRIBUTE_NORMAL,
		0,
	)
	runtime.KeepAlive(p16)
	if err != nil {
		return 0, err
	}
	return h, nil
}

func sameWriter(a, b io.Writer) bool {
	if a == nil || b == nil {
		return false
	}
	ta := reflect.TypeOf(a)
	tb := reflect.TypeOf(b)
	if ta != tb || !ta.Comparable() {
		return false
	}
	return a == b
}

func prepareStdHandles(stdout, stderr io.Writer, extraFiles []*os.File) (*stdPipes, error) {
	p := &stdPipes{stdout: stdout, stderr: stderr}
	cleanup := func() {
		p.closeChildHandles()
		p.closeParentReaders()
	}

	inH, err := openNulHandle(windows.GENERIC_READ)
	if err != nil {
		return nil, err
	}
	p.stdIn = inH
	p.toClose = append(p.toClose, inH)

	if stdout != nil {
		r, w, pipeErr := os.Pipe()
		if pipeErr != nil {
			cleanup()
			return nil, pipeErr
		}
		p.stdoutR = r
		p.stdoutW = w
		h := windows.Handle(w.Fd())
		if setErr := windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); setErr != nil {
			cleanup()
			return nil, setErr
		}
		p.stdOut = h
	} else {
		outH, nulErr := openNulHandle(windows.GENERIC_WRITE)
		if nulErr != nil {
			cleanup()
			return nil, nulErr
		}
		p.stdOut = outH
		p.toClose = append(p.toClose, outH)
	}

	if stderr != nil {
		if sameWriter(stdout, stderr) && p.stdoutW != nil {
			p.stdErr = p.stdOut
		} else {
			r, w, pipeErr := os.Pipe()
			if pipeErr != nil {
				cleanup()
				return nil, pipeErr
			}
			p.stderrR = r
			p.stderrW = w
			h := windows.Handle(w.Fd())
			if setErr := windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); setErr != nil {
				cleanup()
				return nil, setErr
			}
			p.stdErr = h
		}
	} else {
		errH, nulErr := openNulHandle(windows.GENERIC_WRITE)
		if nulErr != nil {
			cleanup()
			return nil, nulErr
		}
		p.stdErr = errH
		p.toClose = append(p.toClose, errH)
	}

	for i, f := range extraFiles {
		if f == nil {
			cleanup()
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: extra file[%d] is nil", i))
		}
		h := windows.Handle(f.Fd())
		if h == 0 || h == windows.InvalidHandle {
			cleanup()
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: extra file[%d] has invalid handle", i))
		}
		if setErr := windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); setErr != nil {
			cleanup()
			return nil, setErr
		}
		p.extraHandles = append(p.extraHandles, h)
		p.extraFiles = append(p.extraFiles, f)
	}

	return p, nil
}

func (p *stdPipes) extraHandleUintptrs() []uintptr {
	if len(p.extraHandles) == 0 {
		return nil
	}
	out := make([]uintptr, len(p.extraHandles))
	for i, h := range p.extraHandles {
		out[i] = uintptr(h)
	}
	return out
}

func (p *stdPipes) closeExtraFiles() {
	for _, f := range p.extraFiles {
		if f != nil {
			_ = f.Close()
		}
	}
	p.extraFiles = nil
}

func (p *stdPipes) inheritableHandles() []windows.Handle {
	handles := make([]windows.Handle, 0, 3+len(p.extraHandles))
	add := func(h windows.Handle) {
		if h == 0 || h == windows.InvalidHandle {
			return
		}
		for _, existing := range handles {
			if existing == h {
				return
			}
		}
		handles = append(handles, h)
	}
	add(p.stdIn)
	add(p.stdOut)
	add(p.stdErr)
	for _, h := range p.extraHandles {
		add(h)
	}
	return handles
}

func (p *stdPipes) closeChildHandles() {
	for _, h := range p.toClose {
		if h != 0 {
			_ = windows.CloseHandle(h)
		}
	}
	p.toClose = nil
	if p.stdoutW != nil {
		_ = p.stdoutW.Close()
		p.stdoutW = nil
	}
	if p.stderrW != nil {
		_ = p.stderrW.Close()
		p.stderrW = nil
	}
}

func (p *stdPipes) closeParentReaders() {
	if p.stdoutR != nil {
		_ = p.stdoutR.Close()
		p.stdoutR = nil
	}
	if p.stderrR != nil {
		_ = p.stderrR.Close()
		p.stderrR = nil
	}
}

func (p *stdPipes) startCopy(wg *sync.WaitGroup) {
	if p.stdoutR != nil && p.stdout != nil {
		r := p.stdoutR
		dst := p.stdout
		p.stdoutR = nil
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = io.Copy(dst, r)
			_ = r.Close()
		}()
	}
	if p.stderrR != nil && p.stderr != nil {
		r := p.stderrR
		dst := p.stderr
		p.stderrR = nil
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = io.Copy(dst, r)
			_ = r.Close()
		}()
	}
}

func (p *stdPipes) waitIO() {}

func quoteWindowsCmdLine(exe string, args []string) string {
	all := make([]string, 0, 1+len(args))
	all = append(all, windows.EscapeArg(exe))
	for _, a := range args {
		all = append(all, windows.EscapeArg(a))
	}
	return strings.Join(all, " ")
}

func spawnSuspended(useCurrent bool, token windows.Token, exePath string, args []string, dir string, envBlock []uint16, pipes *stdPipes) (windows.ProcessInformation, error) {
	cmdLine := quoteWindowsCmdLine(exePath, args)
	app16, err := windows.UTF16PtrFromString(exePath)
	if err != nil {
		return windows.ProcessInformation{}, err
	}
	cmd16, err := windows.UTF16PtrFromString(cmdLine)
	if err != nil {
		return windows.ProcessInformation{}, err
	}
	var dir16 *uint16
	if dir != "" {
		dir16, err = windows.UTF16PtrFromString(dir)
		if err != nil {
			return windows.ProcessInformation{}, err
		}
	}

	attrList, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		return windows.ProcessInformation{}, err
	}
	defer attrList.Delete()

	handles := pipes.inheritableHandles()
	if len(handles) > 0 {
		if err := attrList.Update(
			windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
			unsafe.Pointer(&handles[0]),
			uintptr(len(handles))*unsafe.Sizeof(handles[0]),
		); err != nil {
			return windows.ProcessInformation{}, err
		}
	}

	si := windows.StartupInfoEx{
		StartupInfo: windows.StartupInfo{
			Cb:        uint32(unsafe.Sizeof(windows.StartupInfoEx{})),
			Flags:     windows.STARTF_USESTDHANDLES,
			StdInput:  pipes.stdIn,
			StdOutput: pipes.stdOut,
			StdErr:    pipes.stdErr,
		},
		ProcThreadAttributeList: attrList.List(),
	}
	flags := uint32(windows.CREATE_SUSPENDED | windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_UNICODE_ENVIRONMENT)

	var envPtr *uint16
	if len(envBlock) > 0 {
		envPtr = &envBlock[0]
	}

	var pi windows.ProcessInformation
	if useCurrent {
		err = windows.CreateProcess(app16, cmd16, nil, nil, true, flags|windows.EXTENDED_STARTUPINFO_PRESENT, envPtr, dir16, &si.StartupInfo, &pi)
	} else {
		err = windows.CreateProcessAsUser(token, app16, cmd16, nil, nil, true, flags|windows.EXTENDED_STARTUPINFO_PRESENT, envPtr, dir16, &si.StartupInfo, &pi)
		if err != nil && errors.Is(err, windows.ERROR_PRIVILEGE_NOT_HELD) {
			if testSpawnWithTokenHook != nil {
				pi, err = testSpawnWithTokenHook(token, app16, cmd16, flags, envPtr, dir16, pipes)
			} else {
				err = errs.New(errs.E_FORBIDDEN, fmt.Sprintf(
					"supervisor: start %q: CreateProcessAsUser requires SeAssignPrimaryTokenPrivilege (LocalSystem service context; seclogon fallback disabled): %v",
					exePath, err,
				))
			}
		}
	}

	runtime.KeepAlive(handles)
	runtime.KeepAlive(envBlock)
	runtime.KeepAlive(app16)
	runtime.KeepAlive(cmd16)
	runtime.KeepAlive(dir16)
	if err != nil {
		return windows.ProcessInformation{}, err
	}
	return pi, nil
}

func createAndConfigureJob(caps Caps) (windows.Handle, AppliedCaps, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, AppliedCaps{}, err
	}

	var baseInfo windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	baseInfo.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&baseInfo)),
		uint32(unsafe.Sizeof(baseInfo)),
	); err != nil {
		_ = windows.CloseHandle(job)
		return 0, AppliedCaps{}, fmt.Errorf("SetInformationJobObject(KILL_ON_JOB_CLOSE): %w", err)
	}

	if !caps.anyRequested() {
		return job, AppliedCaps{Enforced: false, Note: "no caps requested"}, nil
	}

	var (
		applied AppliedCaps
		errsOut []string
	)

	if caps.MemBytes > 0 || caps.Procs > 0 {
		ext := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
		ext.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE

		validExt := true
		if caps.MemBytes > 0 {
			if uint64(caps.MemBytes) > uint64(^uintptr(0)) {
				errsOut = append(errsOut, fmt.Sprintf("mem_bytes %d overflows uintptr", caps.MemBytes))
				validExt = false
			} else {
				ext.BasicLimitInformation.LimitFlags |= windows.JOB_OBJECT_LIMIT_JOB_MEMORY
				ext.JobMemoryLimit = uintptr(caps.MemBytes)
			}
		}
		if caps.Procs > 0 {
			if caps.Procs > math.MaxUint32 {
				errsOut = append(errsOut, fmt.Sprintf("procs %d overflows uint32", caps.Procs))
				validExt = false
			} else {
				ext.BasicLimitInformation.LimitFlags |= windows.JOB_OBJECT_LIMIT_ACTIVE_PROCESS
				ext.BasicLimitInformation.ActiveProcessLimit = uint32(caps.Procs)
			}
		}

		if validExt {
			if _, setErr := windows.SetInformationJobObject(
				job,
				windows.JobObjectExtendedLimitInformation,
				uintptr(unsafe.Pointer(&ext)),
				uint32(unsafe.Sizeof(ext)),
			); setErr != nil {
				errsOut = append(errsOut, fmt.Sprintf("extended limits: %v", setErr))
			} else {
				var queried windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
				var retLen uint32
				if qErr := windows.QueryInformationJobObject(
					job,
					windows.JobObjectExtendedLimitInformation,
					uintptr(unsafe.Pointer(&queried)),
					uint32(unsafe.Sizeof(queried)),
					&retLen,
				); qErr != nil {
					errsOut = append(errsOut, fmt.Sprintf("query extended limits: %v", qErr))
				} else {
					if caps.MemBytes > 0 {
						if queried.BasicLimitInformation.LimitFlags&windows.JOB_OBJECT_LIMIT_JOB_MEMORY != 0 &&
							queried.JobMemoryLimit == uintptr(caps.MemBytes) {
							applied.MemBytes = int64(queried.JobMemoryLimit)
						} else {
							errsOut = append(errsOut, "job memory limit not accepted")
						}
					}
					if caps.Procs > 0 {
						if queried.BasicLimitInformation.LimitFlags&windows.JOB_OBJECT_LIMIT_ACTIVE_PROCESS != 0 &&
							queried.BasicLimitInformation.ActiveProcessLimit == uint32(caps.Procs) {
							applied.Procs = int64(queried.BasicLimitInformation.ActiveProcessLimit)
						} else {
							errsOut = append(errsOut, "active process limit not accepted")
						}
					}
				}
			}
		}
	}

	if caps.CPUPct > 0 {
		numCPU := runtime.NumCPU()
		if numCPU < 1 {
			numCPU = 1
		}
		cpuRate := computeWindowsCPURate(caps.CPUPct, numCPU)
		cpuInfo := jobObjectCPURateControlInfo{
			ControlFlags: jobObjectCPURateControlEnable | jobObjectCPURateControlHardCap,
			CpuRate:      cpuRate,
		}
		if _, setErr := windows.SetInformationJobObject(
			job,
			windows.JobObjectCpuRateControlInformation,
			uintptr(unsafe.Pointer(&cpuInfo)),
			uint32(unsafe.Sizeof(cpuInfo)),
		); setErr != nil {
			errsOut = append(errsOut, fmt.Sprintf("cpu rate cap: %v", setErr))
		} else {
			var queriedCPU jobObjectCPURateControlInfo
			var retLen uint32
			if qErr := windows.QueryInformationJobObject(
				job,
				windows.JobObjectCpuRateControlInformation,
				uintptr(unsafe.Pointer(&queriedCPU)),
				uint32(unsafe.Sizeof(queriedCPU)),
				&retLen,
			); qErr != nil {
				errsOut = append(errsOut, fmt.Sprintf("query cpu rate cap: %v", qErr))
			} else if queriedCPU.ControlFlags&(jobObjectCPURateControlEnable|jobObjectCPURateControlHardCap) ==
				(jobObjectCPURateControlEnable|jobObjectCPURateControlHardCap) &&
				queriedCPU.CpuRate == cpuRate {
				applied.CPUPct = int(math.Round(float64(queriedCPU.CpuRate) * float64(numCPU) / 100.0))
			} else {
				errsOut = append(errsOut, "cpu rate cap not accepted")
			}
		}
	}

	if len(errsOut) > 0 {
		applied.Enforced = false
		applied.Note = "caps not enforced: " + strings.Join(errsOut, "; ")
		return job, applied, nil
	}

	applied.Enforced = true
	return job, applied, nil
}

// computeWindowsCPURate converts Caps.CPUPct (percentage of one core, matching Linux
// cgroup v2 cpu.max) into Windows JOBOBJECT_CPU_RATE_CONTROL_INFORMATION.CpuRate
// (1/100ths of 1% across all logical processors), clamped to [1, 10000].
func computeWindowsCPURate(cpuPct, numCPU int) uint32 {
	if numCPU < 1 {
		numCPU = 1
	}
	if cpuPct <= 0 {
		return 0
	}
	if int64(cpuPct) > 100*int64(numCPU) {
		return 10000
	}
	rate := int64(cpuPct) * 100 / int64(numCPU)
	if rate < 1 {
		return 1
	}
	if rate > 10000 {
		return 10000
	}
	return uint32(rate)
}

func platformVerifyIdentity(h *platformHandle) bool {
	if h == nil || h.pid == 0 {
		return false
	}

	h.mu.Lock()
	defer h.mu.Unlock()

	if h.closed || h.process == 0 || h.creationTime == (windows.Filetime{}) {
		return false
	}
	if st, err := windows.WaitForSingleObject(h.process, 0); err != nil || st != uint32(windows.WAIT_TIMEOUT) {
		return false
	}
	gotPID, err := windows.GetProcessId(h.process)
	if err != nil || gotPID != h.pid {
		return false
	}

	var ct, et, kt, ut windows.Filetime
	if err := windows.GetProcessTimes(h.process, &ct, &et, &kt, &ut); err != nil {
		return false
	}
	if ct != h.creationTime || et != (windows.Filetime{}) {
		return false
	}

	// Cross-check the OS PID's creation time when accessible to detect any PID mismatch.
	if probe, openErr := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, h.pid); openErr == nil {
		var pCT, pET, pKT, pUT windows.Filetime
		timesErr := windows.GetProcessTimes(probe, &pCT, &pET, &pKT, &pUT)
		_ = windows.CloseHandle(probe)
		if timesErr != nil || pCT != h.creationTime {
			return false
		}
	} else if !errors.Is(openErr, windows.ERROR_ACCESS_DENIED) {
		return false
	}

	return true
}

func platformSignal(h *platformHandle, sig Signal) error {
	if h == nil {
		return errs.New(errs.E_NOT_FOUND, "supervisor: process handle missing")
	}

	h.mu.Lock()
	defer h.mu.Unlock()

	if h.closed || h.process == 0 {
		return errs.New(errs.E_CONFLICT, "supervisor: process already exited")
	}
	if st, err := windows.WaitForSingleObject(h.process, 0); err == nil && st == windows.WAIT_OBJECT_0 {
		return errs.New(errs.E_CONFLICT, "supervisor: process already exited")
	}

	switch sig {
	case SignalKill:
		return terminateHandleLocked(h)
	case SignalStop:
		if err := windows.GenerateConsoleCtrlEvent(windows.CTRL_BREAK_EVENT, h.pid); err != nil {
			// Headless services have no attached console; escalate directly to job termination.
			return terminateHandleLocked(h)
		}
		exitedCh := h.exitedCh
		go func() {
			t := time.NewTimer(stopGracePeriod)
			defer t.Stop()
			select {
			case <-exitedCh:
				return
			case <-t.C:
				h.mu.Lock()
				if !h.closed && h.process != 0 {
					_ = terminateHandleLocked(h)
				}
				h.mu.Unlock()
			}
		}()
		return nil
	case SignalPause:
		if err := ntSuspendResume(procNtSuspendProcess, h.process, "NtSuspendProcess"); err != nil {
			return err
		}
		return nil
	case SignalResume:
		if err := ntSuspendResume(procNtResumeProcess, h.process, "NtResumeProcess"); err != nil {
			return err
		}
		return nil
	default:
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: invalid signal %q", sig))
	}
}

func terminateHandleLocked(h *platformHandle) error {
	if h.job != 0 {
		if err := windows.TerminateJobObject(h.job, 1); err == nil {
			return nil
		}
	}
	if h.process != 0 {
		if err := windows.TerminateProcess(h.process, 1); err != nil {
			if st, waitErr := windows.WaitForSingleObject(h.process, 0); waitErr == nil && st == windows.WAIT_OBJECT_0 {
				return errs.New(errs.E_CONFLICT, "supervisor: process already exited")
			}
			return errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: terminate pid %d: %v", h.pid, err))
		}
		return nil
	}
	return errs.New(errs.E_CONFLICT, "supervisor: process already exited")
}

func ntSuspendResume(proc *windows.LazyProc, process windows.Handle, op string) error {
	r0, _, _ := proc.Call(uintptr(process))
	if r0 != 0 {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: %s: ntstatus=0x%08x", op, uint32(r0)))
	}
	return nil
}

func platformWait(h *platformHandle) (int, string, error) {
	if h == nil || h.process == 0 {
		return -1, "", errs.New(errs.E_INTERNAL, "supervisor: nil process handle")
	}

	st, err := windows.WaitForSingleObject(h.process, windows.INFINITE)
	h.markExited()
	if err != nil {
		h.ioWg.Wait()
		return -1, "", err
	}
	if st != windows.WAIT_OBJECT_0 {
		h.ioWg.Wait()
		return -1, "", fmt.Errorf("supervisor: WaitForSingleObject status=%d", st)
	}

	var code uint32
	if err := windows.GetExitCodeProcess(h.process, &code); err != nil {
		h.ioWg.Wait()
		return -1, "", err
	}
	h.ioWg.Wait()

	if code != 0 {
		return int(code), "", fmt.Errorf("exit status %d", code)
	}
	return 0, "", nil
}

func platformClose(h *platformHandle) {
	if h == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()

	if h.closed {
		return
	}
	h.closed = true
	h.markExited()

	if h.job != 0 {
		_ = windows.CloseHandle(h.job)
		h.job = 0
	}
	if h.thread != 0 {
		_ = windows.CloseHandle(h.thread)
		h.thread = 0
	}
	if h.process != 0 {
		_ = windows.CloseHandle(h.process)
		h.process = 0
	}
}
