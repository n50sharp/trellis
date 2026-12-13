//go:build linux

// Linux implementation of package accounts (docs/spec/01-prd.md E05-S01, E05-S02;
// docs/spec/03-architecture.md section 3.3).
package accounts

import (
	"archive/tar"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"

	"trellis.dev/core/internal/errs"
)

const (
	defaultHomesDir      = "/var/lib/trellis/agents"
	defaultWorkspacesDir = "/srv/trellis/ws"
	defaultArchiveDir    = "/var/lib/trellis/archive"
	defaultStateDir      = "/var/lib/trellis/core"

	nologinShell = "/usr/sbin/nologin"
	passwdPath   = "/etc/passwd"
	procDir      = "/proc"
)

func (m *Manager) credentialOS(_ string) (string, error) {
	return "", errs.New(errs.E_UNAVAILABLE, "accounts: agent credentials are only stored on Windows")
}

func (m *Manager) createOS(ctx context.Context, name string) (Agent, error) {
	osUser := OSUserName(name)
	home := m.HomePath(name)
	workspace := m.WorkspacePath(name)

	if _, found, err := lookupPasswdUser(osUser); err != nil {
		return Agent{}, err
	} else if found {
		return Agent{}, errs.New(errs.E_CONFLICT, fmt.Sprintf("accounts: OS user %q already exists", osUser))
	}

	useraddBin, err := lookupSystemBin("useradd", "/usr/sbin/useradd", "/sbin/useradd")
	if err != nil {
		return Agent{}, err
	}
	userdelBin, err := lookupSystemBin("userdel", "/usr/sbin/userdel", "/sbin/userdel")
	if err != nil {
		return Agent{}, err
	}

	cmd := exec.CommandContext(ctx, useraddBin, "-r", "-M", "-s", nologinShell, "-U", "-d", home, osUser)
	if out, err := cmd.CombinedOutput(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 9 {
			return Agent{}, errs.New(errs.E_CONFLICT, fmt.Sprintf("accounts: OS user %q already exists", osUser))
		}
		return Agent{}, fmt.Errorf("accounts: useradd %q: %w (%s)", osUser, err, strings.TrimSpace(string(out)))
	}

	rollbackUser := func() {
		_ = exec.Command(userdelBin, osUser).Run()
	}

	// Verify the new user has no privileged supplementary groups.
	idOut, err := exec.CommandContext(ctx, "id", "-nG", osUser).Output()
	if err != nil {
		rollbackUser()
		return Agent{}, fmt.Errorf("accounts: id -nG %q: %w", osUser, err)
	}
	if err := CheckForbiddenGroups(ParseGroups(string(idOut))); err != nil {
		rollbackUser()
		return Agent{}, err
	}

	uid, gid, err := lookupUIDGID(ctx, osUser)
	if err != nil {
		rollbackUser()
		return Agent{}, err
	}

	if err := ensureParentDirRoot0755(m.cfg.HomesDir); err != nil {
		rollbackUser()
		return Agent{}, err
	}
	if err := ensureParentDirRoot0755(m.cfg.WorkspacesDir); err != nil {
		rollbackUser()
		return Agent{}, err
	}

	if err := verifyAncestorsTraversable(m.cfg.HomesDir); err != nil {
		rollbackUser()
		return Agent{}, err
	}
	if err := verifyAncestorsTraversable(m.cfg.WorkspacesDir); err != nil {
		rollbackUser()
		return Agent{}, err
	}

	if err := createAgentDir0700(home, uid, gid); err != nil {
		rollbackUser()
		return Agent{}, err
	}
	if err := createAgentDir0700(workspace, uid, gid); err != nil {
		_ = os.RemoveAll(home)
		rollbackUser()
		return Agent{}, err
	}

	return Agent{
		Name:      name,
		OSUser:    osUser,
		UID:       uid,
		GID:       gid,
		Home:      home,
		Workspace: workspace,
	}, nil
}

func (m *Manager) listOS(_ context.Context) ([]Agent, error) {
	f, err := os.Open(passwdPath)
	if err != nil {
		return nil, fmt.Errorf("accounts: open %s: %w", passwdPath, err)
	}
	defer f.Close()
	return parsePasswdAgents(f, m.cfg.HomesDir, m.cfg.WorkspacesDir)
}

func (m *Manager) removeOS(ctx context.Context, name string, archive bool) (Agent, string, bool, error) {
	osUser := OSUserName(name)
	ag, found, err := lookupPasswdUser(osUser)
	if err != nil {
		return Agent{}, "", false, err
	}
	if !found {
		return Agent{}, "", false, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("accounts: agent %q (%s) not found", name, osUser))
	}
	ag.Name = name
	ag.Home = m.HomePath(name)
	ag.Workspace = m.WorkspacePath(name)

	if pid, running, err := findRunningProcessForUID(procDir, ag.UID); err != nil {
		return Agent{}, "", false, err
	} else if running {
		return Agent{}, "", false, errs.New(errs.E_CONFLICT, fmt.Sprintf("accounts: agent %q (%s, uid %d) has running process pid %d; stop agent processes before removal", name, osUser, ag.UID, pid))
	}

	userdelBin, err := lookupSystemBin("userdel", "/usr/sbin/userdel", "/sbin/userdel")
	if err != nil {
		return Agent{}, "", false, err
	}

	var archivePath string
	if archive {
		if err := ensureParentDirRoot0755(m.cfg.ArchiveDir); err != nil {
			return Agent{}, "", false, err
		}
		archivePath, err = archiveHomeDir(ag.Home, m.cfg.ArchiveDir, name, m.cfg.Now().UTC())
		if err != nil {
			return Agent{}, "", false, err
		}
	}

	if out, err := exec.CommandContext(ctx, userdelBin, osUser).CombinedOutput(); err != nil {
		if archivePath != "" {
			_ = os.Remove(archivePath)
		}
		return Agent{}, "", false, fmt.Errorf("accounts: userdel %q: %w (%s)", osUser, err, strings.TrimSpace(string(out)))
	}

	var cleanupErrs []error
	if err := os.RemoveAll(ag.Home); err != nil {
		cleanupErrs = append(cleanupErrs, fmt.Errorf("accounts: remove home %q: %w", ag.Home, err))
	}
	if err := os.RemoveAll(ag.Workspace); err != nil {
		cleanupErrs = append(cleanupErrs, fmt.Errorf("accounts: remove workspace %q: %w", ag.Workspace, err))
	}

	return ag, archivePath, true, errors.Join(cleanupErrs...)
}

func lookupSystemBin(name string, fallbacks ...string) (string, error) {
	if p, err := exec.LookPath(name); err == nil {
		return p, nil
	}
	for _, p := range fallbacks {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p, nil
		}
	}
	return "", errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("accounts: %s binary not found", name))
}

func lookupPasswdUser(osUser string) (Agent, bool, error) {
	data, err := os.ReadFile(passwdPath)
	if err != nil {
		return Agent{}, false, fmt.Errorf("accounts: read %s: %w", passwdPath, err)
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Split(line, ":")
		if len(fields) < 7 || fields[0] != osUser {
			continue
		}
		uid, err := strconv.Atoi(fields[2])
		if err != nil {
			return Agent{}, false, fmt.Errorf("accounts: parse uid for %q: %w", osUser, err)
		}
		gid, err := strconv.Atoi(fields[3])
		if err != nil {
			return Agent{}, false, fmt.Errorf("accounts: parse gid for %q: %w", osUser, err)
		}
		return Agent{
			OSUser: osUser,
			UID:    uid,
			GID:    gid,
			Home:   fields[5],
		}, true, nil
	}
	return Agent{}, false, nil
}

func lookupUIDGID(ctx context.Context, osUser string) (int, int, error) {
	uOut, err := exec.CommandContext(ctx, "id", "-u", osUser).Output()
	if err != nil {
		return 0, 0, fmt.Errorf("accounts: id -u %q: %w", osUser, err)
	}
	gOut, err := exec.CommandContext(ctx, "id", "-g", osUser).Output()
	if err != nil {
		return 0, 0, fmt.Errorf("accounts: id -g %q: %w", osUser, err)
	}
	uid, err := strconv.Atoi(strings.TrimSpace(string(uOut)))
	if err != nil {
		return 0, 0, fmt.Errorf("accounts: parse uid %q: %w", string(uOut), err)
	}
	gid, err := strconv.Atoi(strings.TrimSpace(string(gOut)))
	if err != nil {
		return 0, 0, fmt.Errorf("accounts: parse gid %q: %w", string(gOut), err)
	}
	return uid, gid, nil
}

// ensureParentDirRoot0755 creates dir and any missing intermediate directories,
// setting each newly created component (and dir itself) to root:root 0755.
func ensureParentDirRoot0755(dir string) error {
	clean := filepath.Clean(dir)
	var missing []string
	cur := clean
	for {
		if _, err := os.Stat(cur); err == nil {
			break
		} else if !os.IsNotExist(err) {
			return fmt.Errorf("accounts: stat parent %q: %w", cur, err)
		}
		missing = append(missing, cur)
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		cur = parent
	}
	for i := len(missing) - 1; i >= 0; i-- {
		p := missing[i]
		err := os.Mkdir(p, 0o755)
		if err != nil {
			if os.IsExist(err) {
				continue
			}
			return fmt.Errorf("accounts: mkdir %q: %w", p, err)
		}
		if err := setRoot0755(p); err != nil {
			return err
		}
	}
	return nil
}

func setRoot0755(p string) error {
	if err := os.Chmod(p, 0o755); err != nil {
		return fmt.Errorf("accounts: chmod 0755 %q: %w", p, err)
	}
	if os.Geteuid() == 0 {
		if err := os.Chown(p, 0, 0); err != nil {
			return fmt.Errorf("accounts: chown 0:0 %q: %w", p, err)
		}
	}
	return nil
}

// verifyAncestorsTraversable checks that dir and every ancestor up to "/" grants
// search (execute) permission to non-root users, so agent homes/workspaces are reachable.
func verifyAncestorsTraversable(dir string) error {
	cur := filepath.Clean(dir)
	for {
		fi, err := os.Stat(cur)
		if err != nil {
			return fmt.Errorf("accounts: stat ancestor %q: %w", cur, err)
		}
		if !fi.IsDir() {
			return fmt.Errorf("accounts: ancestor %q is not a directory", cur)
		}
		if fi.Mode().Perm()&0o001 == 0 {
			return errs.New(errs.E_FORBIDDEN, fmt.Sprintf("accounts: parent directory %q has mode %04o and blocks traversal to agent directory", cur, fi.Mode().Perm()))
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		cur = parent
	}
	return nil
}

func createAgentDir0700(dir string, uid, gid int) error {
	if err := os.Mkdir(dir, 0o700); err != nil {
		if !os.IsExist(err) {
			return fmt.Errorf("accounts: mkdir %q: %w", dir, err)
		}
		return errs.New(errs.E_CONFLICT, fmt.Sprintf("accounts: directory %q already exists", dir))
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		_ = os.RemoveAll(dir)
		return fmt.Errorf("accounts: chmod 0700 %q: %w", dir, err)
	}
	if os.Geteuid() == 0 {
		if err := os.Chown(dir, uid, gid); err != nil {
			_ = os.RemoveAll(dir)
			return fmt.Errorf("accounts: chown %d:%d %q: %w", uid, gid, dir, err)
		}
	}
	return nil
}

func findRunningProcessForUID(procRoot string, targetUID int) (int, bool, error) {
	if targetUID <= 0 {
		return 0, false, fmt.Errorf("accounts: refusing to scan processes for non-positive uid %d", targetUID)
	}
	entries, err := os.ReadDir(procRoot)
	if err != nil {
		return 0, false, fmt.Errorf("accounts: read %s: %w", procRoot, err)
	}
	for _, ent := range entries {
		if !ent.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(ent.Name())
		if err != nil || pid <= 0 {
			continue
		}
		data, err := os.ReadFile(filepath.Join(procRoot, ent.Name(), "status"))
		if err != nil {
			// Process may have exited between ReadDir and ReadFile.
			continue
		}
		if parseProcStatusHasUID(string(data), targetUID) {
			return pid, true, nil
		}
	}
	return 0, false, nil
}

func parseProcStatusHasUID(statusText string, targetUID int) bool {
	for _, line := range strings.Split(statusText, "\n") {
		if !strings.HasPrefix(line, "Uid:") {
			continue
		}
		fields := strings.Fields(strings.TrimPrefix(line, "Uid:"))
		for _, f := range fields {
			uid, err := strconv.Atoi(f)
			if err == nil && uid == targetUID {
				return true
			}
		}
		return false
	}
	return false
}

// writeDirToTarOS archives rootDir into tw using O_NOFOLLOW + openat directory traversal
// and Fstat-vs-Lstat verification so an attacker cannot swap files or subdirectories for symlinks.
func writeDirToTarOS(tw *tar.Writer, rootDir, prefix string) error {
	rootInfo, err := os.Lstat(rootDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("accounts: stat home %q: %w", rootDir, err)
	}
	if rootInfo.Mode()&os.ModeSymlink != 0 || !rootInfo.IsDir() {
		return fmt.Errorf("accounts: home %q is not a real directory", rootDir)
	}

	rootFD, err := unix.Open(rootDir, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return fmt.Errorf("accounts: open home dir %q: %w", rootDir, err)
	}
	rootFile := os.NewFile(uintptr(rootFD), rootDir)
	defer rootFile.Close()

	fInfo, err := rootFile.Stat()
	if err != nil {
		return fmt.Errorf("accounts: fstat home %q: %w", rootDir, err)
	}
	if !os.SameFile(rootInfo, fInfo) || !fInfo.IsDir() {
		return fmt.Errorf("accounts: home %q changed during open", rootDir)
	}

	return writeOpenDirToTar(tw, rootFile, rootDir, fInfo, prefix)
}

func writeOpenDirToTar(tw *tar.Writer, dirFile *os.File, dirPath string, dirInfo os.FileInfo, tarDirName string) error {
	hdr, err := tar.FileInfoHeader(dirInfo, "")
	if err != nil {
		return err
	}
	hdr.Name = tarDirName
	if !strings.HasSuffix(hdr.Name, "/") {
		hdr.Name += "/"
	}
	if err := tw.WriteHeader(hdr); err != nil {
		return err
	}

	names, err := dirFile.Readdirnames(-1)
	if err != nil {
		return fmt.Errorf("accounts: readdir %q: %w", dirPath, err)
	}
	sort.Strings(names)

	dirFD := int(dirFile.Fd())
	for _, name := range names {
		if name == "." || name == ".." {
			continue
		}
		entryPath := filepath.Join(dirPath, name)
		tarName := filepath.ToSlash(filepath.Join(tarDirName, name))

		linfo, err := os.Lstat(entryPath)
		if err != nil {
			return err
		}

		if linfo.Mode()&os.ModeSymlink != 0 {
			target, err := readlinkAt(dirFD, name)
			if err != nil {
				return err
			}
			shdr, err := tar.FileInfoHeader(linfo, target)
			if err != nil {
				return err
			}
			shdr.Name = tarName
			if err := tw.WriteHeader(shdr); err != nil {
				return err
			}
			continue
		}

		if linfo.IsDir() {
			subFD, err := unix.Openat(dirFD, name, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
			if err != nil {
				return fmt.Errorf("accounts: open subdir %q: %w", entryPath, err)
			}
			subFile := os.NewFile(uintptr(subFD), entryPath)
			subInfo, statErr := subFile.Stat()
			if statErr != nil {
				_ = subFile.Close()
				return statErr
			}
			if !os.SameFile(linfo, subInfo) || !subInfo.IsDir() {
				_ = subFile.Close()
				return fmt.Errorf("accounts: directory %q changed during archival", entryPath)
			}
			err = writeOpenDirToTar(tw, subFile, entryPath, subInfo, tarName)
			closeErr := subFile.Close()
			if err != nil {
				return err
			}
			if closeErr != nil {
				return closeErr
			}
			continue
		}

		if !linfo.Mode().IsRegular() {
			fhdr, err := tar.FileInfoHeader(linfo, "")
			if err != nil {
				return err
			}
			fhdr.Name = tarName
			if err := tw.WriteHeader(fhdr); err != nil {
				return err
			}
			continue
		}

		fFD, err := unix.Openat(dirFD, name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
		if err != nil {
			return fmt.Errorf("accounts: open file %q (O_NOFOLLOW): %w", entryPath, err)
		}
		f := os.NewFile(uintptr(fFD), entryPath)
		finfo, statErr := f.Stat()
		if statErr != nil {
			_ = f.Close()
			return statErr
		}
		if !os.SameFile(linfo, finfo) || !finfo.Mode().IsRegular() {
			_ = f.Close()
			return fmt.Errorf("accounts: file %q changed or became non-regular during archival", entryPath)
		}

		fhdr, err := tar.FileInfoHeader(finfo, "")
		if err != nil {
			_ = f.Close()
			return err
		}
		fhdr.Name = tarName
		if err := tw.WriteHeader(fhdr); err != nil {
			_ = f.Close()
			return err
		}
		_, copyErr := io.CopyN(tw, f, finfo.Size())
		closeErr := f.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}

func readlinkAt(dirFD int, name string) (string, error) {
	for size := 256; size <= 65536; size *= 2 {
		buf := make([]byte, size)
		n, err := unix.Readlinkat(dirFD, name, buf)
		if err != nil {
			return "", err
		}
		if n < size {
			return string(buf[:n]), nil
		}
	}
	return "", fmt.Errorf("accounts: symlink target too long for %q", name)
}

// osUserName on Linux is the prefix and the name (the 32-character user name limit is not shortened).
func osUserName(name string) string { return OSUserPrefix + name }
