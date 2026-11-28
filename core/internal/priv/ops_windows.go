//go:build windows

package priv

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
)

// SystemOps is the Windows implementation: net.exe and icacls.exe with fixed argument lists, never a shell.
// account.create makes a local non-admin user with a random password that is kept nowhere: launch.as sets a fresh one
// (ResetPassword) for each logon and holds it in memory only.
type SystemOps struct {
	Root     string
	HomesDir string
	OwnerSID string
}

func winRun(ctx context.Context, exe string, args ...string) (string, error) {
	out, err := exec.CommandContext(ctx, exe, args...).CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("%s: %w (%s)", exe, err, strings.TrimSpace(string(out)))
	}
	return string(out), nil
}

func (o SystemOps) CreateAccount(ctx context.Context, name string) (Response, error) {
	if len(name) > 20 {
		return Response{}, fmt.Errorf("account name %q is longer than the 20 characters Windows allows; the core must use accounts.OSUserName", name)
	}
	pw, err := newPassword()
	if err != nil {
		return Response{}, err
	}
	if _, err := winRun(ctx, "net.exe", "user", name, pw, "/add", "/active:yes", "/passwordchg:no", "/expires:never", "/comment:Trellis agent account"); err != nil {
		return Response{}, fmt.Errorf("%s", strings.ReplaceAll(err.Error(), pw, "***"))
	}
	return Response{OK: true}, nil
}

func (o SystemOps) DeleteAccount(ctx context.Context, name string) error {
	out, err := winRun(ctx, "net.exe", "user", name)
	if err != nil {
		return fmt.Errorf("account %s not found", name)
	}
	if !strings.Contains(out, "Trellis agent account") {
		return fmt.Errorf("account %s is not a Trellis agent account", name)
	}
	_, err = winRun(ctx, "net.exe", "user", name, "/delete")
	return err
}

func (o SystemOps) ApplyACL(ctx context.Context, path, account, rights string) error {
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
	perm := "(OI)(CI)(RX)"
	if rights == RightWrite {
		perm = "(OI)(CI)(M)"
	}
	args := []string{realPath, "/grant", account + ":" + perm}
	if o.OwnerSID != "" {
		args = append(args, "/grant", "*"+o.OwnerSID+":(OI)(CI)(F)")
	}
	_, err = winRun(ctx, "icacls.exe", args...)
	return err
}

func newPassword() (string, error) {
	b := make([]byte, 24)
	_, err := rand.Read(b)
	return "Tr1!" + base64.RawURLEncoding.EncodeToString(b), err
}

// ResetPassword gives the agent account a fresh random password and returns it for one LogonUser call. Nothing is stored.
func (o SystemOps) ResetPassword(ctx context.Context, name string) (string, error) {
	pw, err := newPassword()
	if err != nil {
		return "", err
	}
	if _, err := winRun(ctx, "net.exe", "user", name, pw); err != nil {
		return "", fmt.Errorf("%s", strings.ReplaceAll(err.Error(), pw, "***"))
	}
	return pw, nil
}
