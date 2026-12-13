//go:build linux

// Linux implementation of package sandbox: bwrap + pure-Go seccomp BPF and
// Landlock fallback (docs/spec/01-prd.md E05-S05, docs/spec/03-architecture.md section 3.3).
package sandbox

import (
	"bytes"
	"encoding/binary"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"unsafe"

	"golang.org/x/sys/unix"

	"trellis.dev/core/internal/errs"
)

var (
	listSystemROPaths = defaultSystemROPaths
	resolveBwrapExe   = defaultBwrapExe
	resolveSelfExe    = os.Executable
)

func defaultBwrapExe() string {
	for _, candidate := range []string{"/usr/bin/bwrap", "/bin/bwrap"} {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	if p, err := exec.LookPath("bwrap"); err == nil {
		return p
	}
	return ""
}

func defaultSystemROPaths() []string {
	var out []string
	seen := make(map[string]struct{})
	addIfExists := func(p string) {
		if _, ok := seen[p]; ok {
			return
		}
		if _, err := os.Lstat(p); err == nil {
			seen[p] = struct{}{}
			out = append(out, p)
		}
	}
	addIfExists("/usr")
	libs, _ := filepath.Glob("/lib*")
	sort.Strings(libs)
	for _, p := range libs {
		addIfExists(p)
	}
	addIfExists("/bin")
	addIfExists("/etc/ssl")
	return out
}

func probeBwrap() (bool, string) {
	bwrapExe := resolveBwrapExe()
	if bwrapExe == "" {
		return false, "bwrap binary not found"
	}
	trueBin := "/usr/bin/true"
	if _, err := os.Stat(trueBin); err != nil {
		if p, err2 := exec.LookPath("true"); err2 == nil {
			trueBin = p
		} else {
			trueBin = "/bin/true"
		}
	}

	args := []string{
		"--unshare-all",
		"--share-net",
		"--die-with-parent",
		"--new-session",
		"--proc", "/proc",
		"--dev", "/dev",
		"--tmpfs", "/tmp",
	}
	for _, p := range listSystemROPaths() {
		args = append(args, "--ro-bind", p, p)
	}
	args = append(args, "--", trueBin)

	var stderr bytes.Buffer
	cmd := exec.Command(bwrapExe, args...)
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return false, msg
	}
	return true, "bwrap unprivileged user namespace works"
}

// LandlockABI returns the supported Linux Landlock ABI version (>= 1), or an error if unsupported.
func LandlockABI() (int, error) {
	r1, _, errno := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, 0, 0, unix.LANDLOCK_CREATE_RULESET_VERSION)
	if errno != 0 {
		return 0, errno
	}
	return int(r1), nil
}

func probeLandlock() (int, string) {
	abi, err := LandlockABI()
	if err != nil {
		return 0, fmt.Sprintf("landlock unavailable: %v", err)
	}
	if abi < 1 {
		return 0, fmt.Sprintf("landlock ABI %d < 1", abi)
	}
	return abi, fmt.Sprintf("landlock ABI v%d supported", abi)
}

func probeOS(mode Mode) Mechanism {
	bwrapOK, bwrapReason := probeBwrap()
	abi, landlockReason := probeLandlock()
	landlockOK := abi >= 1

	mech := Mechanism{
		BwrapOK:        bwrapOK,
		BwrapReason:    bwrapReason,
		LandlockABI:    abi,
		LandlockReason: landlockReason,
	}

	switch mode {
	case ModeBwrap:
		if bwrapOK {
			mech.Name = ModeBwrap
			mech.Reason = fmt.Sprintf("bwrap active (%s)", landlockReason)
		} else {
			mech.Name = ModeNone
			mech.Reason = fmt.Sprintf("bwrap requested and unavailable: %s (%s)", bwrapReason, landlockReason)
		}
	case ModeLandlock:
		if landlockOK {
			mech.Name = ModeLandlock
			mech.Reason = fmt.Sprintf("landlock ABI v%d active (mode=landlock; bwrap: %s)", abi, bwrapReason)
		} else {
			mech.Name = ModeNone
			mech.Reason = fmt.Sprintf("landlock requested and unavailable: %s (bwrap: %s)", landlockReason, bwrapReason)
		}
	default: // ModeAuto
		if bwrapOK {
			mech.Name = ModeBwrap
			mech.Reason = fmt.Sprintf("bwrap active; %s", landlockReason)
		} else if landlockOK {
			mech.Name = ModeLandlock
			mech.Reason = fmt.Sprintf("landlock ABI v%d active; bwrap unavailable: %s", abi, bwrapReason)
		} else {
			mech.Name = ModeNone
			mech.Reason = fmt.Sprintf("no working sandbox: bwrap unavailable (%s); %s", bwrapReason, landlockReason)
		}
	}
	return mech
}

// WrapWithSeccompFD wraps exe under mech and view with an explicit bwrap --seccomp
// descriptor (5 for kind pane so CDP pipes sit on fds 3 and 4; SeccompFD=3 otherwise).
func WrapWithSeccompFD(mech Mechanism, view View, seccompFD int, selfExe, exe string, args []string) (Mechanism, string, []string, error) {
	if seccompFD <= 0 {
		seccompFD = SeccompFD
	}
	if mech.Name == ModeAuto || mech.Name == "" {
		mech = probeOS(ModeAuto)
	}
	exe2, args2, err := wrapOSWithSeccompFD(mech, view, seccompFD, selfExe, exe, args)
	return mech, exe2, args2, err
}

func wrapOS(mech Mechanism, view View, exe string, args []string) (string, []string, error) {
	return wrapOSWithSeccompFD(mech, view, SeccompFD, "", exe, args)
}

func wrapOSWithSeccompFD(mech Mechanism, view View, seccompFD int, selfExe, exe string, args []string) (string, []string, error) {
	if strings.TrimSpace(exe) == "" {
		return "", nil, errs.New(errs.E_BAD_REQUEST, "sandbox: target executable must not be empty")
	}
	if err := ValidateView(view); err != nil {
		return "", nil, err
	}

	switch mech.Name {
	case ModeAuto, "":
		mech = probeOS(ModeAuto)
	}

	switch mech.Name {
	case ModeNone:
		msg := mech.Reason
		if msg == "" {
			msg = "no sandbox mechanism available"
		}
		return "", nil, errs.New(errs.E_UNAVAILABLE, "sandbox: "+msg)

	case ModeBwrap:
		bwrapExe := resolveBwrapExe()
		if bwrapExe == "" {
			return "", nil, errs.New(errs.E_UNAVAILABLE, "sandbox: bwrap binary not found")
		}
		// No --new-session: the agent must stay in the launch's process group so
		// pause/resume/stop reach it (proc.signal). TIOCSTI, the attack --new-session
		// blocks, is denied by the seccomp filter instead.
		outArgs := []string{
			"--unshare-all",
			"--share-net",
			"--die-with-parent",
			"--proc", "/proc",
			"--dev", "/dev",
			"--tmpfs", "/tmp",
		}
		for _, p := range listSystemROPaths() {
			outArgs = append(outArgs, "--ro-bind", p, p)
		}
		for _, ro := range view.ReadOnly {
			clean := filepath.Clean(ro)
			outArgs = append(outArgs, "--ro-bind", clean, clean)
		}
		ws := filepath.Clean(view.Workspace)
		home := filepath.Clean(view.Home)
		outArgs = append(outArgs, "--bind", ws, ws)
		outArgs = append(outArgs, "--bind", home, home)
		if strings.TrimSpace(view.AgentSocket) != "" {
			sock := filepath.Clean(view.AgentSocket)
			outArgs = append(outArgs, "--bind", sock, sock)
		}
		for _, b := range view.Binds {
			clean := filepath.Clean(b)
			outArgs = append(outArgs, "--bind", clean, clean)
		}
		outArgs = append(outArgs, "--seccomp", strconv.Itoa(seccompFD), "--", exe)
		outArgs = append(outArgs, args...)
		return bwrapExe, outArgs, nil

	case ModeLandlock:
		if strings.TrimSpace(selfExe) == "" {
			var err error
			selfExe, err = resolveSelfExe()
			if err != nil {
				return "", nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("sandbox: resolve self executable: %v", err))
			}
		}
		outArgs := []string{
			"sandbox-exec",
			"--landlock",
			"--workspace", filepath.Clean(view.Workspace),
			"--home", filepath.Clean(view.Home),
		}
		for _, ro := range view.ReadOnly {
			outArgs = append(outArgs, "--ro", filepath.Clean(ro))
		}
		if strings.TrimSpace(view.AgentSocket) != "" {
			outArgs = append(outArgs, "--socket", filepath.Clean(view.AgentSocket))
		}
		for _, b := range view.Binds {
			outArgs = append(outArgs, "--bind", filepath.Clean(b))
		}
		outArgs = append(outArgs, "--", exe)
		outArgs = append(outArgs, args...)
		return selfExe, outArgs, nil

	default:
		return "", nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("sandbox: unknown mechanism %q", mech.Name))
	}
}

func wrapCommandOS(mech Mechanism, view View, exe string, args []string) (*exec.Cmd, io.Closer, error) {
	if mech.Name == ModeAuto || mech.Name == "" {
		mech = probeOS(ModeAuto)
	}
	exe2, args2, err := wrapOS(mech, view, exe, args)
	if err != nil {
		return nil, nil, err
	}
	cmd := exec.Command(exe2, args2...)
	if mech.Name == ModeBwrap {
		f, err := SeccompFilterPipe()
		if err != nil {
			return nil, nil, err
		}
		cmd.ExtraFiles = []*os.File{f}
		return cmd, f, nil
	}
	return cmd, nil, nil
}

func expectedAuditArch() (uint32, error) {
	switch runtime.GOARCH {
	case "amd64":
		return unix.AUDIT_ARCH_X86_64, nil
	case "arm64":
		return unix.AUDIT_ARCH_AARCH64, nil
	default:
		return 0, errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("sandbox: seccomp unsupported GOARCH %q", runtime.GOARCH))
	}
}

// SeccompFilters returns the classic BPF seccomp program denying dangerous syscalls:
// ptrace, mount, mount_setattr, kexec_load, kexec_file_load, bpf, keyctl, add_key,
// unshare/clone with CLONE_NEWUSER, and ioctl(TIOCSTI) (terminal input injection,
// which bwrap --new-session used to block).
func SeccompFilters() ([]unix.SockFilter, error) {
	arch, err := expectedAuditArch()
	if err != nil {
		return nil, err
	}

	deniedNRs := []uint32{
		unix.SYS_PTRACE,
		unix.SYS_MOUNT,
		unix.SYS_MOUNT_SETATTR,
		unix.SYS_KEXEC_LOAD,
		unix.SYS_KEXEC_FILE_LOAD,
		unix.SYS_BPF,
		unix.SYS_KEYCTL,
		unix.SYS_ADD_KEY,
	}

	// Layout:
	// [0]  LD arch (offset 4)
	// [1]  JEQ arch -> jt=1 (to [3]), jf=0 (to [2])
	// [2]  RET SECCOMP_RET_KILL
	// [3]  LD nr (offset 0)
	// [4..4+N-1] JEQ deniedNR -> jt to deny_errno
	// [4+N]      JEQ SYS_UNSHARE -> jt to check_userns
	// [4+N+1]    JEQ SYS_CLONE   -> jt to check_userns
	// [4+N+2]    JEQ SYS_IOCTL   -> jt to check_ioctl
	// [4+N+3]    RET SECCOMP_RET_ALLOW
	// check_userns (idx = 4+N+4):
	// [+0] LD args[0] low32 (offset 16)
	// [+1] JSET CLONE_NEWUSER -> jt to deny_errno
	// [+2] RET SECCOMP_RET_ALLOW
	// check_ioctl (idx = 4+N+7):
	// [+0] LD args[1] low32 (offset 24)
	// [+1] JEQ TIOCSTI -> jt to deny_errno
	// [+2] RET SECCOMP_RET_ALLOW
	// deny_errno (idx = 4+N+10):
	// [+0] RET SECCOMP_RET_ERRNO | EPERM
	n := len(deniedNRs)
	checkUsernsIdx := 4 + n + 4
	checkIoctlIdx := 4 + n + 7
	denyErrnoIdx := 4 + n + 10

	insns := make([]unix.SockFilter, 0, denyErrnoIdx+1)
	insns = append(insns,
		unix.SockFilter{Code: unix.BPF_LD | unix.BPF_W | unix.BPF_ABS, K: 4},
		unix.SockFilter{Code: unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K, Jt: 1, Jf: 0, K: arch},
		unix.SockFilter{Code: unix.BPF_RET | unix.BPF_K, K: unix.SECCOMP_RET_KILL},
		unix.SockFilter{Code: unix.BPF_LD | unix.BPF_W | unix.BPF_ABS, K: 0},
	)
	jeqTo := func(nr uint32, target int) {
		cur := len(insns)
		insns = append(insns, unix.SockFilter{
			Code: unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K,
			Jt:   uint8(target - (cur + 1)),
			Jf:   0,
			K:    nr,
		})
	}
	for _, nr := range deniedNRs {
		jeqTo(nr, denyErrnoIdx)
	}
	jeqTo(unix.SYS_UNSHARE, checkUsernsIdx)
	jeqTo(unix.SYS_CLONE, checkUsernsIdx)
	jeqTo(unix.SYS_IOCTL, checkIoctlIdx)
	insns = append(insns,
		unix.SockFilter{Code: unix.BPF_RET | unix.BPF_K, K: unix.SECCOMP_RET_ALLOW},
		// check_userns:
		unix.SockFilter{Code: unix.BPF_LD | unix.BPF_W | unix.BPF_ABS, K: 16},
		unix.SockFilter{Code: unix.BPF_JMP | unix.BPF_JSET | unix.BPF_K, Jt: uint8(denyErrnoIdx - (checkUsernsIdx + 2)), Jf: 0, K: unix.CLONE_NEWUSER},
		unix.SockFilter{Code: unix.BPF_RET | unix.BPF_K, K: unix.SECCOMP_RET_ALLOW},
		// check_ioctl:
		unix.SockFilter{Code: unix.BPF_LD | unix.BPF_W | unix.BPF_ABS, K: 24},
		unix.SockFilter{Code: unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K, Jt: uint8(denyErrnoIdx - (checkIoctlIdx + 2)), Jf: 0, K: unix.TIOCSTI},
		unix.SockFilter{Code: unix.BPF_RET | unix.BPF_K, K: unix.SECCOMP_RET_ALLOW},
		// deny_errno:
		unix.SockFilter{Code: unix.BPF_RET | unix.BPF_K, K: unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM)},
	)
	if len(insns) != denyErrnoIdx+1 {
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("sandbox: seccomp layout has %d instructions, want %d", len(insns), denyErrnoIdx+1))
	}
	return insns, nil
}

// SeccompBPF returns the compiled seccomp filter encoded as raw struct sock_filter bytes.
func SeccompBPF() ([]byte, error) {
	insns, err := SeccompFilters()
	if err != nil {
		return nil, err
	}
	buf := make([]byte, len(insns)*8)
	for i, in := range insns {
		off := i * 8
		binary.LittleEndian.PutUint16(buf[off:off+2], in.Code)
		buf[off+2] = in.Jt
		buf[off+3] = in.Jf
		binary.LittleEndian.PutUint32(buf[off+4:off+8], in.K)
	}
	return buf, nil
}

// SeccompFilterPipe returns a readable pipe file containing the compiled seccomp BPF bytes
// suitable for passing to bwrap --seccomp 3 via cmd.ExtraFiles.
func SeccompFilterPipe() (*os.File, error) {
	raw, err := SeccompBPF()
	if err != nil {
		return nil, err
	}
	r, w, err := os.Pipe()
	if err != nil {
		return nil, fmt.Errorf("sandbox: seccomp pipe: %w", err)
	}
	if _, err := w.Write(raw); err != nil {
		_ = r.Close()
		_ = w.Close()
		return nil, fmt.Errorf("sandbox: write seccomp bpf: %w", err)
	}
	if err := w.Close(); err != nil {
		_ = r.Close()
		return nil, fmt.Errorf("sandbox: close seccomp pipe writer: %w", err)
	}
	return r, nil
}

// ApplySeccomp sets PR_SET_NO_NEW_PRIVS and loads the seccomp BPF filter onto the calling process.
func ApplySeccomp() error {
	insns, err := SeccompFilters()
	if err != nil {
		return err
	}
	if err := unix.Prctl(unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0); err != nil {
		return fmt.Errorf("sandbox: PR_SET_NO_NEW_PRIVS: %w", err)
	}
	prog := unix.SockFprog{
		Len:    uint16(len(insns)),
		Filter: &insns[0],
	}
	if err := unix.Prctl(unix.PR_SET_SECCOMP, unix.SECCOMP_MODE_FILTER, uintptr(unsafe.Pointer(&prog)), 0, 0); err != nil {
		return fmt.Errorf("sandbox: PR_SET_SECCOMP: %w", err)
	}
	return nil
}

// ApplyLandlock restricts the current process to view using Landlock syscalls and seccomp.
func ApplyLandlock(view View) error {
	if err := ValidateView(view); err != nil {
		return err
	}
	abi, err := LandlockABI()
	if err != nil || abi < 1 {
		return errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("sandbox: landlock unavailable: %v", err))
	}

	handledFS := uint64(unix.LANDLOCK_ACCESS_FS_EXECUTE |
		unix.LANDLOCK_ACCESS_FS_WRITE_FILE |
		unix.LANDLOCK_ACCESS_FS_READ_FILE |
		unix.LANDLOCK_ACCESS_FS_READ_DIR |
		unix.LANDLOCK_ACCESS_FS_REMOVE_DIR |
		unix.LANDLOCK_ACCESS_FS_REMOVE_FILE |
		unix.LANDLOCK_ACCESS_FS_MAKE_CHAR |
		unix.LANDLOCK_ACCESS_FS_MAKE_DIR |
		unix.LANDLOCK_ACCESS_FS_MAKE_REG |
		unix.LANDLOCK_ACCESS_FS_MAKE_SOCK |
		unix.LANDLOCK_ACCESS_FS_MAKE_FIFO |
		unix.LANDLOCK_ACCESS_FS_MAKE_BLOCK |
		unix.LANDLOCK_ACCESS_FS_MAKE_SYM)
	if abi >= 2 {
		handledFS |= unix.LANDLOCK_ACCESS_FS_REFER
	}
	if abi >= 3 {
		handledFS |= unix.LANDLOCK_ACCESS_FS_TRUNCATE
	}

	attr := unix.LandlockRulesetAttr{Handled_access_fs: handledFS}
	r1, _, errno := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, uintptr(unsafe.Pointer(&attr)), unsafe.Sizeof(attr), 0)
	if errno != 0 {
		return fmt.Errorf("sandbox: landlock_create_ruleset: %w", errno)
	}
	rulesetFD := int(r1)
	defer func() { _ = unix.Close(rulesetFD) }()

	addRule := func(path string, rw bool, required bool) error {
		info, statErr := os.Stat(path)
		if statErr != nil {
			if !required && os.IsNotExist(statErr) {
				return nil
			}
			return fmt.Errorf("sandbox: stat %q: %w", path, statErr)
		}
		fd, openErr := unix.Open(path, unix.O_PATH|unix.O_CLOEXEC, 0)
		if openErr != nil {
			if !required && errors.Is(openErr, unix.ENOENT) {
				return nil
			}
			return fmt.Errorf("sandbox: open %q: %w", path, openErr)
		}
		defer func() { _ = unix.Close(fd) }()

		var allowed uint64
		if info.IsDir() {
			if rw {
				allowed = handledFS
			} else {
				allowed = uint64(unix.LANDLOCK_ACCESS_FS_EXECUTE|unix.LANDLOCK_ACCESS_FS_READ_FILE|unix.LANDLOCK_ACCESS_FS_READ_DIR) & handledFS
			}
		} else {
			if rw {
				allowed = uint64(unix.LANDLOCK_ACCESS_FS_EXECUTE|unix.LANDLOCK_ACCESS_FS_READ_FILE|unix.LANDLOCK_ACCESS_FS_WRITE_FILE|unix.LANDLOCK_ACCESS_FS_TRUNCATE) & handledFS
			} else {
				allowed = uint64(unix.LANDLOCK_ACCESS_FS_EXECUTE|unix.LANDLOCK_ACCESS_FS_READ_FILE) & handledFS
			}
		}

		pb := unix.LandlockPathBeneathAttr{
			Allowed_access: allowed,
			Parent_fd:      int32(fd),
		}
		if _, _, addErr := unix.Syscall6(
			unix.SYS_LANDLOCK_ADD_RULE,
			uintptr(rulesetFD),
			unix.LANDLOCK_RULE_PATH_BENEATH,
			uintptr(unsafe.Pointer(&pb)),
			0, 0, 0,
		); addErr != 0 {
			return fmt.Errorf("sandbox: landlock_add_rule %q: %w", path, addErr)
		}
		return nil
	}

	if err := addRule(view.Workspace, true, true); err != nil {
		return err
	}
	if err := addRule(view.Home, true, true); err != nil {
		return err
	}
	if strings.TrimSpace(view.AgentSocket) != "" {
		if err := addRule(view.AgentSocket, true, true); err != nil {
			return err
		}
	}
	for _, b := range view.Binds {
		if err := addRule(b, true, true); err != nil {
			return err
		}
	}
	for _, sysPath := range listSystemROPaths() {
		if err := addRule(sysPath, false, false); err != nil {
			return err
		}
	}
	for _, opt := range []string{"/etc/ld.so.cache", "/etc/localtime", "/dev/urandom", "/dev/zero"} {
		if err := addRule(opt, false, false); err != nil {
			return err
		}
	}
	if err := addRule("/dev/null", true, false); err != nil {
		return err
	}
	for _, ro := range view.ReadOnly {
		if err := addRule(ro, false, true); err != nil {
			return err
		}
	}

	if err := unix.Prctl(unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0); err != nil {
		return fmt.Errorf("sandbox: PR_SET_NO_NEW_PRIVS: %w", err)
	}
	if _, _, restrictErr := unix.Syscall(unix.SYS_LANDLOCK_RESTRICT_SELF, uintptr(rulesetFD), 0, 0); restrictErr != 0 {
		return fmt.Errorf("sandbox: landlock_restrict_self: %w", restrictErr)
	}
	return ApplySeccomp()
}

type stringSliceFlag []string

func (s *stringSliceFlag) String() string { return strings.Join(*s, ",") }
func (s *stringSliceFlag) Set(v string) error {
	*s = append(*s, v)
	return nil
}

// ExecLandlock parses `sandbox-exec --landlock ... -- <exe> [args...]`, applies
// the Landlock + seccomp sandbox, and replaces the process with the target executable.
// `sandbox-exec --bwrap-seccomp -- <bwrap> [args...]` (WrapExec) instead creates the
// seccomp filter pipe and replaces the process with bwrap reading it.
func ExecLandlock(args []string) error {
	if len(args) > 0 && args[0] == BwrapSeccompFlag {
		return execBwrapSeccomp(args[1:])
	}
	fs := flag.NewFlagSet("sandbox-exec", flag.ContinueOnError)
	fs.SetOutput(io.Discard)

	var (
		landlock  bool
		workspace string
		home      string
		sock      string
		roList    stringSliceFlag
	)
	fs.BoolVar(&landlock, "landlock", false, "apply Landlock filesystem ruleset")
	fs.StringVar(&workspace, "workspace", "", "read-write workspace directory")
	fs.StringVar(&home, "home", "", "read-write agent home directory")
	fs.StringVar(&sock, "socket", "", "agent broker socket path")
	fs.Var(&roList, "ro", "read-only path (repeatable)")
	var bindList stringSliceFlag
	fs.Var(&bindList, "bind", "extra read-write path (repeatable)")

	if err := fs.Parse(args); err != nil {
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("sandbox-exec: %v", err))
	}
	if !landlock {
		return errs.New(errs.E_BAD_REQUEST, "sandbox-exec: --landlock is required")
	}
	rest := fs.Args()
	if len(rest) == 0 {
		return errs.New(errs.E_BAD_REQUEST, "sandbox-exec: missing target command after --")
	}

	targetExe := rest[0]
	if !strings.Contains(targetExe, "/") {
		resolved, err := exec.LookPath(targetExe)
		if err != nil {
			return fmt.Errorf("sandbox-exec: resolve %q: %w", targetExe, err)
		}
		targetExe = resolved
	}

	view := View{
		Workspace:   workspace,
		Home:        home,
		ReadOnly:    roList,
		AgentSocket: sock,
		Binds:       bindList,
	}
	if err := ApplyLandlock(view); err != nil {
		return err
	}
	return unix.Exec(targetExe, append([]string{targetExe}, rest[1:]...), os.Environ())
}

// execBwrapSeccomp runs `<bwrap> [args...]` with the seccomp filter on a pipe whose
// descriptor replaces the value of the first `--seccomp` option. The pipe is made with
// raw syscalls (never registered with the Go poller) and gets a free descriptor number,
// so no descriptor the Go runtime holds is overwritten before exec.
func execBwrapSeccomp(args []string) error {
	if len(args) > 0 && args[0] == "--" {
		args = args[1:]
	}
	if len(args) == 0 || !filepath.IsAbs(args[0]) {
		return errs.New(errs.E_BAD_REQUEST, "sandbox-exec: --bwrap-seccomp needs an absolute bwrap path after --")
	}
	seccompAt := -1
	for i := 1; i < len(args)-1; i++ {
		if args[i] == "--" {
			break
		}
		if args[i] == "--seccomp" {
			seccompAt = i + 1
			break
		}
	}
	if seccompAt < 0 {
		return errs.New(errs.E_BAD_REQUEST, "sandbox-exec: --bwrap-seccomp: bwrap arguments carry no --seccomp option")
	}
	raw, err := SeccompBPF()
	if err != nil {
		return err
	}
	var p [2]int
	if err := unix.Pipe2(p[:], unix.O_CLOEXEC); err != nil {
		return fmt.Errorf("sandbox-exec: seccomp pipe: %w", err)
	}
	for off := 0; off < len(raw); {
		n, err := unix.Write(p[1], raw[off:])
		if err != nil {
			_ = unix.Close(p[0])
			_ = unix.Close(p[1])
			return fmt.Errorf("sandbox-exec: write seccomp bpf: %w", err)
		}
		off += n
	}
	_ = unix.Close(p[1])
	// Clear FD_CLOEXEC on the read end only: it must survive exec into bwrap.
	if _, err := unix.FcntlInt(uintptr(p[0]), unix.F_SETFD, 0); err != nil {
		_ = unix.Close(p[0])
		return fmt.Errorf("sandbox-exec: seccomp fd: %w", err)
	}
	argv := append([]string(nil), args...)
	argv[seccompAt] = strconv.Itoa(p[0])
	err = unix.Exec(argv[0], argv, os.Environ())
	_ = unix.Close(p[0])
	return fmt.Errorf("sandbox-exec: exec %s: %w", argv[0], err)
}
