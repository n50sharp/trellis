//go:build windows

// Windows side of the privileged broker runner:
//   - Fixed Windows command table (sc.exe stop/start, winget.exe, exec.raw .exe check)
//   - Fixed minimal environment (SystemRoot, PATH=C:\Windows\System32 only; no inherited vars)
//   - Atomic fs.write_outside with Lstat + FILE_ATTRIBUTE_REPARSE_POINT rejection on every component
//   - Transcript identity (os_user from process token, resolved exe, child pid)
//
// Specification references:
//   - docs/spec/03-architecture.md K5 (broker: escalation executor and grant verifier)
//   - docs/spec/05-design.md sections 2.1, 2.2, 3.2, 7.3
//   - docs/spec/01-prd.md stories E05-S07, E05-S10
//   - specs/005-m1-agent-works-unattended/plan.md decision 4; spec 005 scenarios 1 to 3
package broker

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/errs"
)

const (
	scExePath          = `C:\Windows\System32\sc.exe`
	wingetExeName      = "winget.exe"
	defaultWinTimeout  = 2 * time.Minute
	defaultMaxOutput   = 256 << 10 // 256 KiB per stream
	defaultServiceWait = 5 * time.Second

	scErrServiceAlreadyRunning   = 1056
	scErrServiceCannotAcceptCtrl = 1061
	scErrServiceNotActive        = 1062
)

// CommandStep is a single executable invocation (binary path + argv without argv[0]).
type CommandStep struct {
	Binary string
	Args   []string
}

// WinCommands holds the Windows command table for typed escalation operations.
// The generic ExecRunner table (platformCommands) is derived from it below.
type WinCommands struct {
	ServiceRestartBin string
	PkgInstallBin     string
	ServiceRestart    func(name string) ([]CommandStep, error)
	PkgInstall        func(name, version string) (CommandStep, error)
	ValidateExecRaw   func(argv []string) error
}

// winCommands returns the fixed Windows command table for typed escalation operations.
//
// Choice for service.restart: C:\Windows\System32\sc.exe (stop then start) rather than
// powershell.exe Restart-Service, because resolve.DefaultCommands() hashes sc.exe on Windows,
// sc.exe has a minimal attack surface with no PowerShell runtime/execution-policy dependency,
// and service names are already restricted to serviceRE.
func winCommands() WinCommands {
	return WinCommands{
		ServiceRestartBin: scExePath,
		PkgInstallBin:     wingetExeName,
		ServiceRestart: func(name string) ([]CommandStep, error) {
			if !serviceRE.MatchString(name) {
				return nil, bad("service name %q must match %s", name, serviceRE)
			}
			return []CommandStep{
				{Binary: scExePath, Args: []string{"stop", name}},
				{Binary: scExePath, Args: []string{"start", name}},
			}, nil
		},
		PkgInstall: func(name, version string) (CommandStep, error) {
			if !pkgRE.MatchString(name) {
				return CommandStep{}, bad("package name %q must match %s", name, pkgRE)
			}
			if version != "" && !versionRE.MatchString(version) {
				return CommandStep{}, bad("package version %q must match %s", version, versionRE)
			}
			args := []string{
				"install", "--id", name, "--exact", "--silent",
				"--accept-package-agreements", "--accept-source-agreements",
				"--disable-interactivity",
			}
			if version != "" {
				args = append(args, "--version", version)
			}
			return CommandStep{Binary: wingetExeName, Args: args}, nil
		},
		ValidateExecRaw: validateWindowsExecRaw,
	}
}

// platformEnv returns the fixed minimal Windows environment for privileged child processes:
// SystemRoot and PATH=C:\Windows\System32 only, with no inherited variables.
func platformEnv() []string {
	root := windowsSystemRoot()
	return []string{
		"SystemRoot=" + root,
		"PATH=" + root + `\System32`,
	}
}

func windowsSystemRoot() string {
	v := strings.TrimSpace(os.Getenv("SystemRoot"))
	if v != "" && !strings.ContainsAny(v, "\x00\r\n=") && filepath.IsAbs(v) && !strings.HasPrefix(v, `\\`) {
		return filepath.Clean(v)
	}
	return `C:\Windows`
}

func validateWindowsExecRaw(argv []string) error {
	if len(argv) == 0 {
		return bad("argv must not be empty")
	}
	exe := argv[0]
	if err := CheckAbsPath("argv[0]", exe); err != nil {
		return err
	}
	if strings.HasPrefix(exe, `\\`) {
		return bad("argv[0] must not be a UNC or device path")
	}
	if !strings.EqualFold(filepath.Ext(exe), ".exe") {
		return bad("argv[0] %q must have a .exe extension on Windows", exe)
	}
	return checkNoReparsePath(exe, true)
}

// TokenSource returns the OS account name from the current process token
// (for example "NT AUTHORITY\\SYSTEM" when the helper runs as LocalSystem).
type TokenSource interface {
	CurrentUser() (string, error)
}

type windowsTokenSource struct{}

func (windowsTokenSource) CurrentUser() (string, error) {
	tok := windows.GetCurrentProcessToken()
	tu, err := tok.GetTokenUser()
	if err != nil {
		return "", fmt.Errorf("GetTokenUser: %w", err)
	}
	if tu == nil || tu.User.Sid == nil {
		return "", errors.New("process token has no user SID")
	}
	account, domain, _, err := tu.User.Sid.LookupAccount("")
	if err != nil {
		return tu.User.Sid.String(), nil
	}
	if domain != "" {
		return domain + `\` + account, nil
	}
	return account, nil
}

// ExecFunc executes a single CommandStep with fixed env, optional cwd, and stdout/stderr sinks.
type ExecFunc func(ctx context.Context, step CommandStep, env []string, cwd string, stdout, stderr io.Writer) (pid int, exitCode int, err error)

// WindowsRunner executes verified escalation grants on Windows using the fixed command table
// and clean environment.
type WindowsRunner struct {
	Trust       *TrustStore
	NodeID      string
	Used        *UsedGrants
	DenyRoots   []string
	Commands    WinCommands
	Env         []string
	Tokens      TokenSource
	Exec        ExecFunc
	Timeout     time.Duration
	MaxOutput   int
	ServiceWait time.Duration
	Now         func() time.Time
	SelfExe     string
}

// Run re-verifies g against Trust and Action, re-resolves the binary, runs the typed operation
// with a fixed environment and handle-isolated child process, and returns the Transcript.
func (r *WindowsRunner) Run(ctx context.Context, g Grant, a Action) (Transcript, error) {
	if r.Trust == nil || r.NodeID == "" {
		return Transcript{}, errs.New(errs.E_INTERNAL, "broker: runner trust store and node id are required")
	}
	nowFn := r.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	now := nowFn()

	digest, err := a.Digest()
	if err != nil {
		return Transcript{}, err
	}
	if err := r.Trust.Verify(g, r.NodeID, digest, now); err != nil {
		return Transcript{}, err
	}
	if err := CheckCwd(a.Cwd); err != nil {
		return Transcript{}, err
	}
	if a.Cwd != "" {
		if strings.HasPrefix(a.Cwd, `\\`) {
			return Transcript{}, bad("cwd must not be a UNC or device path")
		}
		if err := checkNoReparsePath(a.Cwd, true); err != nil {
			return Transcript{}, err
		}
	}

	typed, err := ParseArgs(a.Op, a.Args)
	if err != nil {
		return Transcript{}, err
	}
	bin, sha, err := FileResolver{Commands: DefaultCommands()}.Resolve(a.Op, typed)
	if err != nil {
		return Transcript{}, err
	}
	if bin != a.Binary || sha != a.BinarySHA256 {
		return Transcript{}, errs.New(errs.E_CONFLICT, "broker: binary changed before helper run")
	}

	cmds := r.commands()
	env := r.env()
	tokSrc := r.Tokens
	if tokSrc == nil {
		tokSrc = windowsTokenSource{}
	}
	osUser, err := tokSrc.CurrentUser()
	if err != nil || strings.TrimSpace(osUser) == "" {
		if err == nil {
			err = errors.New("empty account name")
		}
		return Transcript{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("broker: resolve process token user: %v", err))
	}
	execFn := r.Exec
	if execFn == nil {
		execFn = defaultWinExec
	}
	if r.Used != nil {
		if err := r.Used.Consume(g, now); err != nil {
			return Transcript{ExitCode: -1}, err
		}
	}

	timeout := r.Timeout
	if timeout <= 0 {
		timeout = defaultWinTimeout
	}
	runCtx := ctx
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		var cancel context.CancelFunc
		runCtx, cancel = context.WithTimeout(ctx, timeout)
		defer cancel()
	}

	maxOut := r.MaxOutput
	if maxOut <= 0 {
		maxOut = defaultMaxOutput
	}
	outBuf := newCappedBuffer(maxOut)
	errBuf := newCappedBuffer(maxOut)

	started := nowFn()
	var (
		pid      int
		exe      string
		exitCode int
	)

	switch v := typed.(type) {
	case FSWriteArgs:
		exe = r.selfExe()
		for _, root := range r.DenyRoots {
			if root != "" && under(v.Path, filepath.Clean(root)) {
				err := errs.New(errs.E_FORBIDDEN, "broker runner: "+v.Path+" is inside an agent workspace or home ("+root+"); that is not an escalation")
				return Transcript{
					OSUser: osUser, PID: os.Getpid(), Exe: exe, ExitCode: -1,
					Stderr: []byte(err.Error() + "\n"), Started: started, Finished: nowFn(),
				}, err
			}
		}
		if err := writeOutsideAtomicWindows(v.Path, []byte(v.Content)); err != nil {
			return Transcript{ExitCode: -1}, err
		}
		pid = os.Getpid()
		exitCode = 0

	case ServiceRestartArgs:
		if err := checkNoReparsePath(bin, true); err != nil {
			return Transcript{}, err
		}
		steps, err := cmds.ServiceRestart(v.Name)
		if err != nil {
			return Transcript{}, err
		}
		if len(steps) != 2 {
			return Transcript{}, errs.New(errs.E_INTERNAL, "broker: service.restart requires stop and start steps")
		}
		pid, exitCode, err = execServiceRestartSteps(runCtx, execFn, steps, env, a.Cwd, outBuf, errBuf, r.serviceWait())
		exe = steps[1].Binary
		if err != nil {
			return Transcript{
				OSUser: osUser, PID: pid, Exe: exe, ExitCode: -1,
				Stdout: outBuf.Bytes(), Stderr: errBuf.Bytes(),
				Started: started, Finished: nowFn(),
			}, err
		}

	case PkgInstallArgs:
		step, err := cmds.PkgInstall(v.Name, v.Version)
		if err != nil {
			return Transcript{}, err
		}
		step = resolveStepBinary(step)
		exe = step.Binary
		pid, exitCode, err = execFn(runCtx, step, env, a.Cwd, outBuf, errBuf)
		if err != nil {
			return Transcript{
				OSUser: osUser, PID: pid, Exe: exe, ExitCode: -1,
				Stdout: outBuf.Bytes(), Stderr: errBuf.Bytes(),
				Started: started, Finished: nowFn(),
			}, err
		}

	case ExecRawArgs:
		if err := cmds.ValidateExecRaw(v.Argv); err != nil {
			return Transcript{}, err
		}
		step := CommandStep{Binary: v.Argv[0], Args: v.Argv[1:]}
		exe = step.Binary
		pid, exitCode, err = execFn(runCtx, step, env, a.Cwd, outBuf, errBuf)
		if err != nil {
			return Transcript{
				OSUser: osUser, PID: pid, Exe: exe, ExitCode: -1,
				Stdout: outBuf.Bytes(), Stderr: errBuf.Bytes(),
				Started: started, Finished: nowFn(),
			}, err
		}

	default:
		return Transcript{}, bad("unsupported op %q", a.Op)
	}

	return Transcript{
		OSUser:   osUser,
		PID:      pid,
		Exe:      exe,
		ExitCode: exitCode,
		Stdout:   outBuf.Bytes(),
		Stderr:   errBuf.Bytes(),
		Started:  started,
		Finished: nowFn(),
	}, nil
}

func (r *WindowsRunner) commands() WinCommands {
	def := winCommands()
	c := r.Commands
	if c.ServiceRestartBin == "" {
		c.ServiceRestartBin = def.ServiceRestartBin
	}
	if c.PkgInstallBin == "" {
		c.PkgInstallBin = def.PkgInstallBin
	}
	if c.ServiceRestart == nil {
		c.ServiceRestart = def.ServiceRestart
	}
	if c.PkgInstall == nil {
		c.PkgInstall = def.PkgInstall
	}
	if c.ValidateExecRaw == nil {
		c.ValidateExecRaw = def.ValidateExecRaw
	}
	return c
}

func (r *WindowsRunner) env() []string {
	if len(r.Env) > 0 {
		return append([]string(nil), r.Env...)
	}
	return platformEnv()
}

func (r *WindowsRunner) serviceWait() time.Duration {
	if r.ServiceWait > 0 {
		return r.ServiceWait
	}
	return defaultServiceWait
}

func (r *WindowsRunner) selfExe() string {
	if r.SelfExe != "" {
		return r.SelfExe
	}
	if self, err := os.Executable(); err == nil {
		return self
	}
	return "trellisd.exe"
}

func execServiceRestartSteps(ctx context.Context, execFn ExecFunc, steps []CommandStep, env []string, cwd string, stdout, stderr io.Writer, maxWait time.Duration) (int, int, error) {
	stopStep, startStep := steps[0], steps[1]
	pid, exitCode, err := execFn(ctx, stopStep, env, cwd, stdout, stderr)
	if err != nil {
		return pid, -1, err
	}
	if exitCode != 0 && exitCode != scErrServiceNotActive {
		return pid, exitCode, nil
	}

	deadline := time.Now().Add(maxWait)
	for {
		pid, exitCode, err = execFn(ctx, startStep, env, cwd, stdout, stderr)
		if err != nil {
			return pid, -1, err
		}
		if exitCode != scErrServiceCannotAcceptCtrl && exitCode != scErrServiceAlreadyRunning {
			return pid, exitCode, nil
		}
		if time.Now().After(deadline) {
			return pid, exitCode, nil
		}
		t := time.NewTimer(100 * time.Millisecond)
		select {
		case <-ctx.Done():
			t.Stop()
			return pid, -1, ctx.Err()
		case <-t.C:
		}
	}
}

func resolveStepBinary(step CommandStep) CommandStep {
	if strings.EqualFold(step.Binary, wingetExeName) {
		if resolved, err := resolveWingetExe(); err == nil {
			step.Binary = resolved
		}
	}
	return step
}

func resolveWingetExe() (string, error) {
	sysCandidate := filepath.Join(windowsSystemRoot(), "System32", wingetExeName)
	if fi, err := os.Stat(sysCandidate); err == nil && fi.Mode().IsRegular() {
		return sysCandidate, nil
	}
	if p, err := exec.LookPath(wingetExeName); err == nil {
		return p, nil
	}
	if pf := os.Getenv("ProgramFiles"); pf != "" {
		matches, _ := filepath.Glob(filepath.Join(pf, "WindowsApps", "Microsoft.DesktopAppInstaller_*", wingetExeName))
		for _, m := range matches {
			if fi, err := os.Stat(m); err == nil && fi.Mode().IsRegular() {
				return m, nil
			}
		}
	}
	return "", os.ErrNotExist
}

// defaultWinExec launches step with an explicit minimal environment and handle isolation
// (Go stdlib uses PROC_THREAD_ATTRIBUTE_HANDLE_LIST for stdio handles when setting up pipes,
// preventing core/helper handle leakage into the child process).
func defaultWinExec(ctx context.Context, step CommandStep, env []string, cwd string, stdout, stderr io.Writer) (int, int, error) {
	cmd := exec.CommandContext(ctx, step.Binary, step.Args...)
	cmd.Env = env
	if cwd != "" {
		cmd.Dir = cwd
	}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_UNICODE_ENVIRONMENT,
	}
	if err := cmd.Start(); err != nil {
		return 0, -1, err
	}
	pid := cmd.Process.Pid
	waitErr := cmd.Wait()
	if waitErr == nil {
		return pid, 0, nil
	}
	var ee *exec.ExitError
	if errors.As(waitErr, &ee) {
		return pid, ee.ExitCode(), nil
	}
	return pid, -1, waitErr
}

// writeOutsideAtomicWindows writes data to path atomically via temp file + Sync + Rename,
// rejecting UNC paths and any symlink or NTFS reparse point/junction along the path.
func writeOutsideAtomicWindows(path string, data []byte) error {
	if err := CheckAbsPath("path", path); err != nil {
		return err
	}
	if strings.HasPrefix(path, `\\`) {
		return bad("path must not be a UNC or device path")
	}
	if err := checkNoReparsePath(path, false); err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := verifyRealDirHandle(dir); err != nil {
		return err
	}

	tmp, err := os.CreateTemp(dir, ".trellis-write-*")
	if err != nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("broker: create temp in %s: %v", dir, err))
	}
	tmpName := tmp.Name()
	_, werr := tmp.Write(data)
	if werr == nil {
		werr = tmp.Sync()
	}
	if cerr := tmp.Close(); werr == nil {
		werr = cerr
	}
	if werr == nil {
		// Re-check target right before rename so a symlink/junction swap is rejected.
		if err := checkLeafNotReparseOrDir(path); err != nil {
			werr = err
		} else {
			werr = os.Rename(tmpName, path)
		}
	}
	if werr != nil {
		_ = os.Remove(tmpName)
		var e *errs.Error
		if errors.As(werr, &e) {
			return werr
		}
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("broker: write %s: %v", path, werr))
	}
	return nil
}

// checkNoReparsePath walks every path component from volume root to target using os.Lstat
// and Windows file attributes to reject symlinks, junctions, and other reparse points.
// When mustExist is false, the final component may be absent.
func checkNoReparsePath(path string, mustExist bool) error {
	clean := filepath.Clean(path)
	vol := filepath.VolumeName(clean)
	rest := strings.TrimPrefix(clean, vol)
	parts := strings.FieldsFunc(rest, func(r rune) bool { return r == '\\' || r == '/' })
	if vol == "" || len(parts) == 0 {
		return bad("invalid absolute path %q", path)
	}

	cur := vol + `\`
	for i, part := range parts {
		cur = filepath.Join(cur, part)
		isLast := i == len(parts)-1
		info, err := os.Lstat(cur)
		if err != nil {
			if os.IsNotExist(err) && !isLast {
				return errs.New(errs.E_NOT_FOUND, fmt.Sprintf("broker: parent directory %q does not exist", cur))
			}
			if os.IsNotExist(err) && isLast && !mustExist {
				return nil
			}
			return errs.New(errs.E_NOT_FOUND, fmt.Sprintf("broker: lstat %q: %v", cur, err))
		}
		if isReparseOrSymlinkWin(cur, info.Mode()) {
			return errs.New(errs.E_FORBIDDEN, fmt.Sprintf("broker: path component %q is a symlink or reparse point", cur))
		}
		if !isLast && !info.IsDir() {
			return bad("parent component %q is not a directory", cur)
		}
		if isLast && info.IsDir() {
			return bad("target %q is a directory", cur)
		}
	}
	return nil
}

func checkLeafNotReparseOrDir(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("broker: lstat %q: %v", path, err))
	}
	if isReparseOrSymlinkWin(path, info.Mode()) {
		return errs.New(errs.E_FORBIDDEN, fmt.Sprintf("broker: target %q is a symlink or reparse point", path))
	}
	if info.IsDir() {
		return bad("target %q is a directory", path)
	}
	return nil
}

func isReparseOrSymlinkWin(path string, mode fs.FileMode) bool {
	if mode&os.ModeSymlink != 0 {
		return true
	}
	p16, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return true // fail closed
	}
	attrs, err := windows.GetFileAttributes(p16)
	if err != nil {
		return true // fail closed
	}
	return attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

func verifyRealDirHandle(dir string) error {
	p16, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return err
	}
	h, err := windows.CreateFile(
		p16,
		windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil,
		windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT,
		0,
	)
	if err != nil {
		return errs.New(errs.E_NOT_FOUND, fmt.Sprintf("broker: open parent %q: %v", dir, err))
	}
	defer windows.CloseHandle(h)

	var fi windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &fi); err != nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("broker: stat parent %q: %v", dir, err))
	}
	if fi.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return errs.New(errs.E_FORBIDDEN, fmt.Sprintf("broker: parent %q is a reparse point", dir))
	}
	if fi.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 {
		return bad("parent %q is not a directory", dir)
	}
	return nil
}

type cappedBuffer struct {
	mu  sync.Mutex
	max int
	buf bytes.Buffer
}

func newCappedBuffer(max int) *cappedBuffer {
	return &cappedBuffer{max: max}
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	rem := b.max - b.buf.Len()
	if rem > 0 {
		if len(p) > rem {
			b.buf.Write(p[:rem])
		} else {
			b.buf.Write(p)
		}
	}
	return len(p), nil
}

func (b *cappedBuffer) Bytes() []byte {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]byte(nil), b.buf.Bytes()...)
}

// platformCommands is the generic ExecRunner table on Windows, built from the fixed winCommands:
// service.restart runs sc.exe stop then start is handled by WindowsRunner; the generic table only
// carries the binaries so ExecRunner.Verify can resolve and hash them, and refuses ops it cannot run.
func platformCommands() Commands {
	w := winCommands()
	unavailable := func(any) ([]string, error) {
		return nil, errs.New(errs.E_UNAVAILABLE, "this op runs through WindowsRunner on Windows")
	}
	return Commands{
		OpFSWriteOutside: {Timeout: 10 * time.Second},
		OpServiceRestart: {Path: w.ServiceRestartBin, Timeout: 90 * time.Second, Argv: unavailable},
		OpPkgInstall:     {Path: w.PkgInstallBin, Timeout: 300 * time.Second, Argv: unavailable},
		OpExecRaw:        {},
	}
}

func platformRunner(trust *TrustStore, nodeID string, deny []string, used *UsedGrants) Runner {
	return &WindowsRunner{Trust: trust, NodeID: nodeID, DenyRoots: deny, Used: used}
}
