//go:build windows

package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	logon32LogonService    = 5
	logon32ProviderDefault = 0
	createNoWindow         = 0x08000000

	jobMemoryLimitBytes = 256 * 1024 * 1024 // 256 MiB
	jobMaxProcesses     = 32
)

var (
	modKernel32 = windows.NewLazySystemDLL("kernel32.dll")

	procLogonUserW             = modAdvapi32.NewProc("LogonUserW")
	procCreateProcessWithToken = modAdvapi32.NewProc("CreateProcessWithTokenW")
	procIsProcessInJob         = modKernel32.NewProc("IsProcessInJob")
)

func logonServiceUser(username, password string) (windows.Token, error) {
	u16, err := windows.UTF16PtrFromString(username)
	if err != nil {
		return 0, err
	}
	dom16, err := windows.UTF16PtrFromString(".")
	if err != nil {
		return 0, err
	}
	p16, err := windows.UTF16PtrFromString(password)
	if err != nil {
		return 0, err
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
		return 0, fmt.Errorf("LogonUserW(%s, LOGON32_LOGON_SERVICE): %w", username, callErr)
	}
	return tok, nil
}

func createContainmentJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, fmt.Errorf("CreateJobObject: %w", err)
	}

	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
		windows.JOB_OBJECT_LIMIT_JOB_MEMORY |
		windows.JOB_OBJECT_LIMIT_ACTIVE_PROCESS
	info.BasicLimitInformation.ActiveProcessLimit = jobMaxProcesses
	info.JobMemoryLimit = jobMemoryLimitBytes

	_, err = windows.SetInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	)
	if err != nil {
		_ = windows.CloseHandle(job)
		return 0, fmt.Errorf("SetInformationJobObject: %w", err)
	}
	return job, nil
}

// prepareStagingDir creates a directory under %ProgramData%\trellis-test-w1
// readable/writable by the test user, SYSTEM, and Administrators so child output
// files (and an executable copy if the caller's path denies the test user) work reliably.
func prepareStagingDir(sid *windows.SID) (string, error) {
	base := os.Getenv("ProgramData")
	if base == "" {
		base = `C:\ProgramData`
	}
	dir := filepath.Join(base, testUserName)
	_ = os.RemoveAll(dir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("MkdirAll(%s): %w", dir, err)
	}

	sddl := fmt.Sprintf("D:P(A;OICI;GA;;;SY)(A;OICI;GA;;;BA)(A;OICI;GA;;;%s)", sid.String())
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		_ = os.RemoveAll(dir)
		return "", fmt.Errorf("SecurityDescriptorFromString(staging): %w", err)
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		_ = os.RemoveAll(dir)
		return "", fmt.Errorf("extract DACL for %s: %v", dir, err)
	}
	err = windows.SetNamedSecurityInfo(
		dir,
		windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		nil,
		nil,
		dacl,
		nil,
	)
	runtime.KeepAlive(sd)
	if err != nil {
		_ = os.RemoveAll(dir)
		return "", fmt.Errorf("SetNamedSecurityInfo(%s): %w", dir, err)
	}
	return dir, nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

type childLaunch struct {
	pid          uint32
	exitCode     uint32
	launchMethod string
	jobSummary   string
	job          windows.Handle
	process      windows.Handle
	thread       windows.Handle
}

// startChildInJob creates a fresh Job Object per child and launches exePath as token inside it.
// A fresh Job Object is required when CreateProcessWithTokenW falls back to seclogon: seclogon
// wraps each spawned process in its own internal job object, and Windows nested jobs reject
// AssignProcessToJobObject with ERROR_ACCESS_DENIED unless the target job is empty or already
// in that exact nested hierarchy.
func startChildInJob(token windows.Token, exePath, workDir string, args []string) (*childLaunch, error) {
	job, err := createContainmentJob()
	if err != nil {
		return nil, err
	}

	launchRes, err := spawnSuspendedAsToken(token, exePath, workDir, args)
	if err != nil && errors.Is(err, windows.ERROR_ACCESS_DENIED) && workDir != "" {
		// If the caller's exe lives under C:\Users\<admin>\... (denied to trellis-test-w1),
		// stage a copy inside the ACL-prepared staging dir and retry.
		stagedExe := filepath.Join(workDir, filepath.Base(exePath))
		if copyErr := copyFile(exePath, stagedExe); copyErr == nil {
			launchRes, err = spawnSuspendedAsToken(token, stagedExe, workDir, args)
		}
	}
	if err != nil {
		_ = windows.CloseHandle(job)
		return nil, err
	}
	launchRes.job = job

	cleanupProc := true
	defer func() {
		if cleanupProc {
			_ = windows.TerminateProcess(launchRes.process, 1)
			_ = windows.CloseHandle(launchRes.thread)
			_ = windows.CloseHandle(launchRes.process)
			_ = windows.CloseHandle(launchRes.job)
		}
	}()

	if err := windows.AssignProcessToJobObject(job, launchRes.process); err != nil {
		return nil, fmt.Errorf("AssignProcessToJobObject: %w", err)
	}

	var inJob int32
	r1, _, callErr := procIsProcessInJob.Call(
		uintptr(launchRes.process),
		uintptr(job),
		uintptr(unsafe.Pointer(&inJob)),
	)
	if r1 == 0 {
		return nil, fmt.Errorf("IsProcessInJob: %w", callErr)
	}
	if inJob == 0 {
		return nil, errors.New("IsProcessInJob reported false after AssignProcessToJobObject")
	}

	var queried windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	var retLen uint32
	if err := windows.QueryInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&queried)),
		uint32(unsafe.Sizeof(queried)),
		&retLen,
	); err != nil {
		return nil, fmt.Errorf("QueryInformationJobObject: %w", err)
	}
	wantFlags := uint32(windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
		windows.JOB_OBJECT_LIMIT_JOB_MEMORY |
		windows.JOB_OBJECT_LIMIT_ACTIVE_PROCESS)
	if queried.BasicLimitInformation.LimitFlags&wantFlags != wantFlags ||
		queried.JobMemoryLimit != jobMemoryLimitBytes ||
		queried.BasicLimitInformation.ActiveProcessLimit != jobMaxProcesses {
		return nil, fmt.Errorf("Job Object limits mismatch: flags=%#x mem=%d procs=%d",
			queried.BasicLimitInformation.LimitFlags,
			queried.JobMemoryLimit,
			queried.BasicLimitInformation.ActiveProcessLimit)
	}
	launchRes.jobSummary = fmt.Sprintf("fresh_job=true in_job=true flags=%#x mem_mib=%d max_procs=%d",
		queried.BasicLimitInformation.LimitFlags,
		queried.JobMemoryLimit/(1024*1024),
		queried.BasicLimitInformation.ActiveProcessLimit)

	if _, err := windows.ResumeThread(launchRes.thread); err != nil {
		return nil, fmt.Errorf("ResumeThread: %w", err)
	}
	cleanupProc = false
	return launchRes, nil
}

func (c *childLaunch) waitAndClose(timeoutMs uint32) (uint32, error) {
	defer func() {
		_ = windows.CloseHandle(c.thread)
		_ = windows.CloseHandle(c.process)
		if c.job != 0 {
			_ = windows.CloseHandle(c.job)
			c.job = 0
		}
	}()

	st, err := windows.WaitForSingleObject(c.process, timeoutMs)
	if err != nil {
		_ = windows.TerminateProcess(c.process, 1)
		return 1, fmt.Errorf("WaitForSingleObject: %w", err)
	}
	if st != windows.WAIT_OBJECT_0 {
		_ = windows.TerminateProcess(c.process, 1)
		return 1, fmt.Errorf("child process timed out (wait status %d)", st)
	}
	var code uint32
	if err := windows.GetExitCodeProcess(c.process, &code); err != nil {
		return 1, fmt.Errorf("GetExitCodeProcess: %w", err)
	}
	c.exitCode = code
	return code, nil
}

func spawnSuspendedAsToken(token windows.Token, exePath, workDir string, args []string) (*childLaunch, error) {
	cmdLine := quoteWindowsCmdLine(exePath, args)
	app16, err := windows.UTF16PtrFromString(exePath)
	if err != nil {
		return nil, err
	}
	cmd16, err := windows.UTF16PtrFromString(cmdLine)
	if err != nil {
		return nil, err
	}
	var dir16 *uint16
	if workDir != "" {
		dir16, err = windows.UTF16PtrFromString(workDir)
		if err != nil {
			return nil, err
		}
	}

	var si windows.StartupInfo
	si.Cb = uint32(unsafe.Sizeof(si))
	var pi windows.ProcessInformation
	flags := uint32(windows.CREATE_SUSPENDED | createNoWindow)

	// Prefer CreateProcessAsUser (works when running as LocalSystem or with SeAssignPrimaryTokenPrivilege).
	// Interactive elevated Administrators have SeImpersonatePrivilege instead, so fall back to CreateProcessWithTokenW on ERROR_PRIVILEGE_NOT_HELD.
	method := "CreateProcessAsUser"
	err = windows.CreateProcessAsUser(token, app16, cmd16, nil, nil, false, flags, nil, dir16, &si, &pi)
	if err != nil && errors.Is(err, windows.ERROR_PRIVILEGE_NOT_HELD) {
		method = "CreateProcessWithTokenW"
		r1, _, callErr := procCreateProcessWithToken.Call(
			uintptr(token),
			0,
			uintptr(unsafe.Pointer(app16)),
			uintptr(unsafe.Pointer(cmd16)),
			uintptr(flags),
			0,
			uintptr(unsafe.Pointer(dir16)),
			uintptr(unsafe.Pointer(&si)),
			uintptr(unsafe.Pointer(&pi)),
		)
		if r1 == 0 {
			err = callErr
		} else {
			err = nil
		}
	}
	runtime.KeepAlive(app16)
	runtime.KeepAlive(cmd16)
	runtime.KeepAlive(dir16)
	if err != nil {
		return nil, fmt.Errorf("%s(%s): %w", method, exePath, err)
	}

	return &childLaunch{
		pid:          pi.ProcessId,
		launchMethod: method,
		process:      pi.Process,
		thread:       pi.Thread,
	}, nil
}

func quoteWindowsCmdLine(exe string, args []string) string {
	all := make([]string, 0, 1+len(args))
	all = append(all, windows.EscapeArg(exe))
	for _, a := range args {
		all = append(all, windows.EscapeArg(a))
	}
	return strings.Join(all, " ")
}
