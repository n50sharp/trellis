//go:build linux

// Linux implementation of package accounts (docs/spec/01-prd.md E05-S01, E05-S02;
// docs/spec/03-architecture.md section 3.3).
package accounts

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"trellis.dev/core/internal/errs"
)

const (
	defaultHomesDir      = "/var/lib/trellis/agents"
	defaultWorkspacesDir = "/srv/trellis/ws"
	defaultArchiveDir    = "/var/lib/trellis/archive"

	nologinShell = "/usr/sbin/nologin"
	passwdPath   = "/etc/passwd"
)

func (m *Manager) createOS(ctx context.Context, name string) (Agent, error) {
	osUser := OSUserName(name)
	home := m.HomePath(name)
	workspace := m.WorkspacePath(name)

	if _, found, err := lookupPasswdUser(osUser); err != nil {
		return Agent{}, err
	} else if found {
		return Agent{}, errs.New(errs.EConflict, fmt.Sprintf("accounts: OS user %q already exists", osUser))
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
			return Agent{}, errs.New(errs.EConflict, fmt.Sprintf("accounts: OS user %q already exists", osUser))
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

func (m *Manager) removeOS(ctx context.Context, name string, archive bool) (Agent, string, error) {
	osUser := OSUserName(name)
	ag, found, err := lookupPasswdUser(osUser)
	if err != nil {
		return Agent{}, "", err
	}
	if !found {
		return Agent{}, "", errs.New(errs.ENotFound, fmt.Sprintf("accounts: agent %q (%s) not found", name, osUser))
	}
	ag.Name = name
	ag.Home = m.HomePath(name)
	ag.Workspace = m.WorkspacePath(name)

	userdelBin, err := lookupSystemBin("userdel", "/usr/sbin/userdel", "/sbin/userdel")
	if err != nil {
		return Agent{}, "", err
	}

	var archivePath string
	if archive {
		if err := ensureParentDirRoot0755(m.cfg.ArchiveDir); err != nil {
			return Agent{}, "", err
		}
		archivePath, err = archiveHomeDir(ag.Home, m.cfg.ArchiveDir, name, m.cfg.Now().UTC())
		if err != nil {
			return Agent{}, "", err
		}
	}

	if out, err := exec.CommandContext(ctx, userdelBin, osUser).CombinedOutput(); err != nil {
		return Agent{}, "", fmt.Errorf("accounts: userdel %q: %w (%s)", osUser, err, strings.TrimSpace(string(out)))
	}

	if err := os.RemoveAll(ag.Home); err != nil {
		return Agent{}, "", fmt.Errorf("accounts: remove home %q: %w", ag.Home, err)
	}
	if err := os.RemoveAll(ag.Workspace); err != nil {
		return Agent{}, "", fmt.Errorf("accounts: remove workspace %q: %w", ag.Workspace, err)
	}

	return ag, archivePath, nil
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
	return "", errs.New(errs.EUnavailable, fmt.Sprintf("accounts: %s binary not found", name))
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
		if err := os.Mkdir(p, 0o755); err != nil && !os.IsExist(err) {
			return fmt.Errorf("accounts: mkdir %q: %w", p, err)
		}
		if err := setRoot0755(p); err != nil {
			return err
		}
	}
	return setRoot0755(clean)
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

func createAgentDir0700(dir string, uid, gid int) error {
	if err := os.Mkdir(dir, 0o700); err != nil {
		if !os.IsExist(err) {
			return fmt.Errorf("accounts: mkdir %q: %w", dir, err)
		}
		return errs.New(errs.EConflict, fmt.Sprintf("accounts: directory %q already exists", dir))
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
