//go:build linux

package supervisor

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"

	"trellis.dev/core/internal/errs"
)

const defaultCgroupRoot = "/sys/fs/cgroup/trellis-agents.slice"

type platformHandle struct {
	cmd       *exec.Cmd
	pid       int
	pidfd     int
	startTime uint64
}

func platformLaunch(_ context.Context, spec Spec, cgroupRoot string) (*platformHandle, int, AppliedCaps, error) {
	var uid, gid uint32
	if spec.SameUser {
		uid, gid = uint32(os.Getuid()), uint32(os.Getgid())
	} else {
		u, err := user.Lookup(spec.OSUser)
		if err != nil {
			return nil, 0, AppliedCaps{}, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("supervisor: lookup os_user %q: %v", spec.OSUser, err))
		}
		uid64, err := strconv.ParseUint(u.Uid, 10, 32)
		if err != nil {
			return nil, 0, AppliedCaps{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: invalid uid %q: %v", u.Uid, err))
		}
		gid64, err := strconv.ParseUint(u.Gid, 10, 32)
		if err != nil {
			return nil, 0, AppliedCaps{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: invalid gid %q: %v", u.Gid, err))
		}
		uid, gid = uint32(uid64), uint32(gid64)
	}
	var err error

	// Fixed environment: never inherit os.Environ().
	fixedEnv := make([]string, len(spec.Env))
	copy(fixedEnv, spec.Env)

	// Unprivileged self-launch cannot call setgroups(0, nil) (EPERM); root always drops groups.
	noSetGroups := os.Geteuid() != 0 && uid == uint32(os.Getuid()) && gid == uint32(os.Getgid())

	plan := prepareCgroupCaps(cgroupRoot, spec.Principal, spec.Caps)
	defer plan.closeFD()

	cmd := buildLinuxCmd(spec, fixedEnv, uid, gid, noSetGroups, plan.fd)
	err = cmd.Start()
	usedCgroupFD := plan.fd >= 0
	plan.closeFD()
	if err != nil && usedCgroupFD && isCgroupPlacementErr(err) {
		// Atomic clone3(CLONE_INTO_CGROUP) was rejected (e.g. unprivileged/container policy);
		// launch without CgroupFD and record explicitly that caps are not enforced.
		fallbackCmd := buildLinuxCmd(spec, fixedEnv, uid, gid, noSetGroups, -1)
		if err2 := fallbackCmd.Start(); err2 == nil {
			cmd = fallbackCmd
			plan.applied = AppliedCaps{
				Enforced:   false,
				CgroupPath: plan.dir,
				Note:       fmt.Sprintf("caps not enforced: clone3 cgroup: %v", err),
			}
			plan.errsOut = nil
			err = nil
		} else {
			err = err2
		}
	}
	if err != nil {
		return nil, 0, AppliedCaps{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: start %q: %v", spec.Exe, err))
	}

	pid := cmd.Process.Pid
	pidfd, pidfdErr := unix.PidfdOpen(pid, 0)
	if pidfdErr != nil {
		pidfd = -1
	}
	startTime, _, _ := readProcStat(pid)

	applied := finalizeCgroupCaps(&plan, pid)

	return &platformHandle{
		cmd:       cmd,
		pid:       pid,
		pidfd:     pidfd,
		startTime: startTime,
	}, pid, applied, nil
}

func buildLinuxCmd(spec Spec, fixedEnv []string, uid, gid uint32, noSetGroups bool, cgroupFD int) *exec.Cmd {
	cmd := exec.Command(spec.Exe, spec.Args...)
	cmd.Dir = spec.Dir
	cmd.Env = fixedEnv
	cmd.Stdout = spec.Stdout
	cmd.Stderr = spec.Stderr
	cmd.ExtraFiles = spec.ExtraFiles
	sys := &syscall.SysProcAttr{
		Setpgid:   true,
		Pdeathsig: syscall.SIGKILL,
	}
	if !spec.SameUser {
		sys.Credential = &syscall.Credential{Uid: uid, Gid: gid, NoSetGroups: noSetGroups}
	}
	if cgroupFD >= 0 {
		sys.UseCgroupFD = true
		sys.CgroupFD = cgroupFD
	}
	cmd.SysProcAttr = sys
	return cmd
}

func sanitizeCgroupComponent(s string) string {
	s = strings.ReplaceAll(s, "/", "_")
	s = strings.ReplaceAll(s, "..", "_")
	if s == "" || s == "." {
		return "unknown"
	}
	return s
}

type cgroupPlan struct {
	dir             string
	fd              int
	isCG2           bool
	attachPostStart bool
	applied         AppliedCaps
	errsOut         []string
}

func (p *cgroupPlan) closeFD() {
	if p.fd >= 0 {
		_ = unix.Close(p.fd)
		p.fd = -1
	}
}

func isCgroup2FS(path string) bool {
	var st unix.Statfs_t
	if err := unix.Statfs(path, &st); err != nil {
		return false
	}
	return st.Type == unix.CGROUP2_SUPER_MAGIC
}

func isCgroupPlacementErr(err error) bool {
	return errors.Is(err, unix.EACCES) ||
		errors.Is(err, unix.EPERM) ||
		errors.Is(err, unix.EINVAL) ||
		errors.Is(err, unix.ENOSYS) ||
		errors.Is(err, unix.ENODEV) ||
		errors.Is(err, unix.EOPNOTSUPP) ||
		errors.Is(err, unix.EBADF) ||
		errors.Is(err, unix.EROFS)
}

func prepareCgroupCaps(root, principal string, caps Caps) cgroupPlan {
	if !caps.anyRequested() {
		return cgroupPlan{fd: -1, applied: AppliedCaps{Enforced: false, Note: "no caps requested"}}
	}
	if strings.TrimSpace(root) == "" {
		root = defaultCgroupRoot
	}

	cgDir := filepath.Join(root, sanitizeCgroupComponent(principal))
	if err := os.MkdirAll(cgDir, 0o755); err != nil {
		return cgroupPlan{
			fd: -1,
			applied: AppliedCaps{
				Enforced: false,
				Note:     fmt.Sprintf("caps not enforced: mkdir %s: %v", cgDir, err),
			},
		}
	}

	isCG2 := isCgroup2FS(cgDir)
	if !isCG2 {
		// Never fail open: files written on a non-cgroup2 filesystem enforce nothing.
		_ = os.Remove(cgDir)
		return cgroupPlan{fd: -1, applied: AppliedCaps{
			Enforced: false,
			Note:     fmt.Sprintf("caps not enforced: %s is not cgroup2fs", root),
		}}
	}
	// Best-effort enable controllers on root if running on real cgroupfs.
	if isCG2 {
		if _, err := os.Stat(filepath.Join(root, "cgroup.subtree_control")); err == nil {
			_ = os.WriteFile(filepath.Join(root, "cgroup.subtree_control"), []byte("+memory +pids +cpu"), 0o644)
		}
	}

	var (
		applied AppliedCaps
		errsOut []string
	)
	if caps.MemBytes > 0 {
		if err := os.WriteFile(filepath.Join(cgDir, "memory.max"), []byte(strconv.FormatInt(caps.MemBytes, 10)), 0o644); err != nil {
			errsOut = append(errsOut, fmt.Sprintf("memory.max: %v", err))
		} else {
			applied.MemBytes = caps.MemBytes
		}
	}
	if caps.Procs > 0 {
		if err := os.WriteFile(filepath.Join(cgDir, "pids.max"), []byte(strconv.FormatInt(caps.Procs, 10)), 0o644); err != nil {
			errsOut = append(errsOut, fmt.Sprintf("pids.max: %v", err))
		} else {
			applied.Procs = caps.Procs
		}
	}
	if caps.CPUPct > 0 {
		// cgroup v2 cpu.max format: "$MAX $PERIOD" in microseconds (100ms period).
		const period = 100000
		quota := int64(caps.CPUPct) * 1000
		val := fmt.Sprintf("%d %d", quota, period)
		if err := os.WriteFile(filepath.Join(cgDir, "cpu.max"), []byte(val), 0o644); err != nil {
			errsOut = append(errsOut, fmt.Sprintf("cpu.max: %v", err))
		} else {
			applied.CPUPct = caps.CPUPct
		}
	}

	// Verify cgroup.procs is writable before spawning into it.
	procsFile, err := os.OpenFile(filepath.Join(cgDir, "cgroup.procs"), os.O_WRONLY, 0)
	if err != nil {
		return cgroupPlan{
			dir:   cgDir,
			fd:    -1,
			isCG2: true,
			applied: AppliedCaps{
				Enforced:   false,
				CgroupPath: cgDir,
				Note:       fmt.Sprintf("caps not enforced: cgroup.procs: %v", err),
			},
		}
	}
	_ = procsFile.Close()

	fd, err := unix.Open(cgDir, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return cgroupPlan{
			dir:   cgDir,
			fd:    -1,
			isCG2: true,
			applied: AppliedCaps{
				Enforced:   false,
				CgroupPath: cgDir,
				Note:       fmt.Sprintf("caps not enforced: open cgroup: %v", err),
			},
		}
	}

	return cgroupPlan{
		dir:     cgDir,
		fd:      fd,
		isCG2:   true,
		applied: applied,
		errsOut: errsOut,
	}
}

func finalizeCgroupCaps(plan *cgroupPlan, pid int) AppliedCaps {
	if plan.applied.Note != "" {
		return plan.applied
	}
	if plan.attachPostStart {
		if err := os.WriteFile(filepath.Join(plan.dir, "cgroup.procs"), []byte(strconv.Itoa(pid)), 0o644); err != nil {
			return AppliedCaps{
				Enforced:   false,
				CgroupPath: plan.dir,
				Note:       fmt.Sprintf("caps not enforced: cgroup.procs: %v", err),
			}
		}
	}
	plan.applied.CgroupPath = plan.dir
	if len(plan.errsOut) > 0 {
		plan.applied.Enforced = false
		plan.applied.Note = "caps not enforced: " + strings.Join(plan.errsOut, "; ")
		return plan.applied
	}
	plan.applied.Enforced = true
	return plan.applied
}

func platformVerifyIdentity(h *platformHandle) bool {
	if h == nil || h.pid <= 0 {
		return false
	}
	if h.pidfd < 0 {
		return false
	}
	if err := unix.PidfdSendSignal(h.pidfd, 0, nil, 0); err != nil {
		return false
	}
	startTime, state, err := readProcStat(h.pid)
	if err != nil || state == "Z" || state == "X" {
		return false
	}
	if h.startTime == 0 || startTime != h.startTime {
		return false
	}
	return true
}

func platformSignal(h *platformHandle, sig Signal) error {
	if h == nil || h.pid <= 0 {
		return errs.New(errs.E_NOT_FOUND, "supervisor: process handle missing")
	}
	var osSig unix.Signal
	switch sig {
	case SignalPause:
		osSig = unix.SIGSTOP
	case SignalResume:
		osSig = unix.SIGCONT
	case SignalStop:
		osSig = unix.SIGTERM
	case SignalKill:
		osSig = unix.SIGKILL
	default:
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: invalid signal %q", sig))
	}

	if h.pidfd >= 0 {
		if err := unix.PidfdSendSignal(h.pidfd, osSig, nil, 0); err != nil {
			if errors.Is(err, unix.ESRCH) {
				return errs.New(errs.E_CONFLICT, "supervisor: process already exited")
			}
			return errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: pidfd_send_signal(%d, %s): %v", h.pid, sig, err))
		}
		// Propagate to the child's process group (created by Setpgid: true) while pidfd guarantees pid is ours.
		if pgid, err := unix.Getpgid(h.pid); err == nil && pgid == h.pid {
			_ = unix.Kill(-h.pid, osSig)
		}
		return nil
	}

	if err := unix.Kill(h.pid, osSig); err != nil {
		if errors.Is(err, unix.ESRCH) {
			return errs.New(errs.E_CONFLICT, "supervisor: process already exited")
		}
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: kill(%d, %s): %v", h.pid, sig, err))
	}
	return nil
}

func platformWait(h *platformHandle) (exitCode int, sigName string, err error) {
	if h == nil || h.cmd == nil {
		return -1, "", errs.New(errs.E_INTERNAL, "supervisor: nil command handle")
	}
	err = h.cmd.Wait()
	if err == nil {
		return 0, "", nil
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		ws := exitErr.Sys().(syscall.WaitStatus)
		if ws.Signaled() {
			return 128 + int(ws.Signal()), ws.Signal().String(), err
		}
		return ws.ExitStatus(), "", err
	}
	return -1, "", err
}

func platformClose(h *platformHandle) {
	if h != nil && h.pidfd >= 0 {
		_ = unix.Close(h.pidfd)
		h.pidfd = -1
	}
}

// readProcStat parses /proc/<pid>/stat for field 22 (starttime) and field 3 (state).
// Field 2 (comm) is enclosed in parentheses and may contain spaces or ')', so we locate
// the last ')' before splitting the remaining fields.
func readProcStat(pid int) (startTime uint64, state string, err error) {
	raw, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "stat"))
	if err != nil {
		return 0, "", err
	}
	rp := bytes.LastIndexByte(raw, ')')
	if rp < 0 || rp+2 >= len(raw) {
		return 0, "", fmt.Errorf("malformed /proc/%d/stat", pid)
	}
	fields := strings.Fields(string(raw[rp+2:]))
	// fields[0] is field 3 (state), so field 22 (starttime) is index 22-3 = 19.
	if len(fields) <= 19 {
		return 0, "", fmt.Errorf("short /proc/%d/stat (%d fields)", pid, len(fields))
	}
	st, err := strconv.ParseUint(fields[19], 10, 64)
	if err != nil {
		return 0, "", fmt.Errorf("parse starttime in /proc/%d/stat: %w", pid, err)
	}
	return st, fields[0], nil
}
