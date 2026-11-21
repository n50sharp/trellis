//go:build privileged && linux

package vault

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
)

// E19-S01: the vault file and the data key are root 0600; a normal user cannot open them.
func TestPrivilegedVaultFilesUnreadableByNormalUser(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("privileged test requires root")
	}
	base, err := os.MkdirTemp("", "trellis-test-vault-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	// Traversable dirs, so the denial comes from the files' own modes.
	dir := filepath.Join(base, "core")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(base, 0o755); err != nil {
		t.Fatal(err)
	}
	v, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := v.Put(ScopeNode, "anthropic", []byte("sk-priv-test"), "admin"); err != nil {
		t.Fatal(err)
	}

	b := make([]byte, 3)
	_, _ = rand.Read(b)
	name := "trellis-test-v" + hex.EncodeToString(b)
	_ = exec.Command("userdel", name).Run()
	if out, err := exec.Command("useradd", "-r", "-M", "-s", "/usr/sbin/nologin", "-U", name).CombinedOutput(); err != nil {
		t.Fatalf("useradd %s: %v (%s)", name, err, out)
	}
	t.Cleanup(func() { _ = exec.Command("userdel", name).Run() })
	u, err := user.Lookup(name)
	if err != nil {
		t.Fatal(err)
	}
	uid, _ := strconv.Atoi(u.Uid)
	gid, _ := strconv.Atoi(u.Gid)

	for _, f := range []string{KeyFile, FileName} {
		p := filepath.Join(dir, f)
		fi, err := os.Stat(p)
		if err != nil {
			t.Fatal(err)
		}
		st := fi.Sys().(*syscall.Stat_t)
		if fi.Mode().Perm() != 0o600 || st.Uid != 0 {
			t.Fatalf("%s: mode %04o uid %d, want 0600 root", f, fi.Mode().Perm(), st.Uid)
		}
		cmd := exec.Command("/bin/cat", p)
		cmd.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: uint32(uid), Gid: uint32(gid)}}
		out, err := cmd.CombinedOutput()
		if err == nil || !strings.Contains(string(out), "Permission denied") {
			t.Fatalf("%s readable by %s: err=%v out=%q", f, name, err, out)
		}
	}
}
