//go:build linux

package priv

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// SystemOps is the real Linux implementation: useradd, userdel and setfacl with fixed argument lists, never a shell.
type SystemOps struct {
	Root     string // owner's Trellis state dir (acl.apply is limited to it)
	HomesDir string // agent homes live at HomesDir/<name without the trellis-a- prefix>
	OwnerUID int    // keeps access to what the agents write
	Passwd   string // /etc/passwd, overridable in tests
}

var forbiddenGroups = map[string]bool{"sudo": true, "adm": true, "docker": true, "lxd": true, "wheel": true, "admin": true}

func (o SystemOps) passwd() string {
	if o.Passwd != "" {
		return o.Passwd
	}
	return "/etc/passwd"
}

func (o SystemOps) lookup(name string) (uid, gid int, shell string, found bool) {
	f, err := os.Open(o.passwd())
	if err != nil {
		return 0, 0, "", false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		p := strings.Split(sc.Text(), ":")
		if len(p) >= 7 && p[0] == name {
			uid, _ = strconv.Atoi(p[2])
			gid, _ = strconv.Atoi(p[3])
			return uid, gid, p[6], true
		}
	}
	return 0, 0, "", false
}

func run(ctx context.Context, bin string, args ...string) (string, error) {
	out, err := exec.CommandContext(ctx, bin, args...).CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("%s: %w (%s)", filepath.Base(bin), err, strings.TrimSpace(string(out)))
	}
	return string(out), nil
}

func sysBin(name string) (string, error) {
	for _, d := range []string{"/usr/sbin", "/sbin", "/usr/bin", "/bin"} {
		if p := filepath.Join(d, name); fileExists(p) {
			return p, nil
		}
	}
	return "", fmt.Errorf("%s not found", name)
}

func fileExists(p string) bool { _, err := os.Stat(p); return err == nil }

func (o SystemOps) CreateAccount(ctx context.Context, name string) (Response, error) {
	if _, _, _, found := o.lookup(name); found {
		return Response{}, fmt.Errorf("account %s already exists", name)
	}
	useradd, err := sysBin("useradd")
	if err != nil {
		return Response{}, err
	}
	home := filepath.Join(o.HomesDir, strings.TrimPrefix(name, "trellis-a-"))
	if _, err := run(ctx, useradd, "-r", "-M", "-s", "/usr/sbin/nologin", "-U", "-d", home, name); err != nil {
		return Response{}, err
	}
	rollback := func() {
		if userdel, e := sysBin("userdel"); e == nil {
			_, _ = run(context.WithoutCancel(ctx), userdel, name)
		}
	}
	if idb, e := sysBin("id"); e == nil {
		out, ierr := run(ctx, idb, "-nG", name)
		if ierr != nil {
			rollback()
			return Response{}, ierr
		}
		for _, g := range strings.Fields(out) {
			if forbiddenGroups[g] {
				rollback()
				return Response{}, fmt.Errorf("new account is in forbidden group %q", g)
			}
		}
	}
	uid, gid, _, found := o.lookup(name)
	if !found {
		rollback()
		return Response{}, fmt.Errorf("account %s not found after useradd", name)
	}
	return Response{OK: true, UID: uid, GID: gid}, nil
}

func (o SystemOps) DeleteAccount(ctx context.Context, name string) error {
	_, _, shell, found := o.lookup(name)
	if !found {
		return fmt.Errorf("account %s not found", name)
	}
	if !strings.HasSuffix(shell, "/nologin") {
		return fmt.Errorf("account %s is not a Trellis agent account (shell %s)", name, shell)
	}
	userdel, err := sysBin("userdel")
	if err != nil {
		return err
	}
	_, err = run(ctx, userdel, name)
	return err
}

func (o SystemOps) ApplyACL(ctx context.Context, path, account, rights string) error {
	if _, _, _, found := o.lookup(account); !found {
		return fmt.Errorf("account %s not found", account)
	}
	// The request path was checked lexically; the real path must be inside the real root too (symlinks).
	realRoot, err := filepath.EvalSymlinks(o.Root)
	if err != nil {
		return fmt.Errorf("state dir: %w", err)
	}
	realPath, err := filepath.EvalSymlinks(path)
	if err != nil {
		return fmt.Errorf("path: %w", err)
	}
	if err := PathUnder(realRoot, realPath); err != nil {
		return err
	}
	perm := "r-X"
	if rights == RightWrite {
		perm = "rwX"
	}
	spec := fmt.Sprintf("u:%s:%s,u:%d:rwX", account, perm, o.OwnerUID)
	if fi, err := os.Stat(realPath); err == nil && fi.IsDir() {
		spec += fmt.Sprintf(",d:u:%s:%s,d:u:%d:rwX", account, perm, o.OwnerUID)
	}
	setfacl, err := sysBin("setfacl")
	if err != nil {
		return err
	}
	_, err = run(ctx, setfacl, "-m", spec, "--", realPath)
	return err
}
