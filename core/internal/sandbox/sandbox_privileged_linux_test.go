//go:build privileged && linux

// Privileged Linux tests for package sandbox (docs/spec/01-prd.md E05-S05).
// Creates a non-root user prefixed with "trellis-test-", runs a sandboxed child
// verifying workspace writability and denial of /root and /etc/shadow, and cleans up.
package sandbox

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"
	"testing"
)

func TestPrivilegedSandboxChild(t *testing.T) {
	if childMode := os.Getenv("TRELLIS_PRIV_SANDBOX_CHILD"); childMode != "" {
		ws := os.Getenv("TRELLIS_WS")
		home := os.Getenv("TRELLIS_HOME")
		if childMode == "landlock" {
			if err := ApplyLandlock(View{Workspace: ws, Home: home}); err != nil {
				t.Fatalf("ApplyLandlock: %v", err)
			}
		}
		if err := os.WriteFile(filepath.Join(ws, "ws.txt"), []byte("ok\n"), 0o600); err != nil {
			t.Fatalf("write workspace: %v", err)
		}
		if err := os.WriteFile(filepath.Join(home, "home.txt"), []byte("ok\n"), 0o600); err != nil {
			t.Fatalf("write home: %v", err)
		}
		if _, err := os.ReadDir("/root"); err == nil {
			t.Fatal("unexpectedly listed /root")
		}
		if _, err := os.ReadFile("/etc/shadow"); err == nil {
			t.Fatal("unexpectedly read /etc/shadow")
		}
		return
	}

	if os.Geteuid() != 0 {
		t.Fatalf("privileged test requires root (euid 0), got euid %d", os.Geteuid())
	}

	const testUser = "trellis-test-sbx"
	_ = exec.Command("userdel", "-r", testUser).Run()
	if out, err := exec.Command("useradd", "-r", "-M", "-s", "/usr/sbin/nologin", "-U", testUser).CombinedOutput(); err != nil {
		t.Fatalf("useradd %s: %v (%s)", testUser, err, string(out))
	}
	t.Cleanup(func() {
		_ = exec.Command("userdel", testUser).Run()
	})

	u, err := user.Lookup(testUser)
	if err != nil {
		t.Fatalf("lookup %s: %v", testUser, err)
	}
	uid64, _ := strconv.ParseUint(u.Uid, 10, 32)
	gid64, _ := strconv.ParseUint(u.Gid, 10, 32)
	uid, gid := uint32(uid64), uint32(gid64)

	tempRoot, err := os.MkdirTemp("", "trellis-test-sbx-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(tempRoot) })
	if err := os.Chmod(tempRoot, 0o755); err != nil {
		t.Fatal(err)
	}

	ws := filepath.Join(tempRoot, "ws")
	home := filepath.Join(tempRoot, "home")
	binDir := filepath.Join(tempRoot, "bin")
	for _, d := range []string{ws, home, binDir} {
		if err := os.Mkdir(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, d := range []string{ws, home} {
		if err := os.Chmod(d, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.Chown(d, int(uid), int(gid)); err != nil {
			t.Fatal(err)
		}
	}

	selfExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	exeData, err := os.ReadFile(selfExe)
	if err != nil {
		t.Fatal(err)
	}
	testBin := filepath.Join(binDir, "sandbox.test")
	if err := os.WriteFile(testBin, exeData, 0o755); err != nil {
		t.Fatal(err)
	}

	mech := Probe()
	if mech.Name == ModeNone {
		t.Fatalf("no working sandbox mechanism: %s", mech.Reason)
	}

	runMode := func(m Mechanism) {
		t.Helper()
		view := View{Workspace: ws, Home: home, ReadOnly: []string{binDir}}
		var cmd *exec.Cmd
		if m.Name == ModeBwrap {
			var closer interface{ Close() error }
			cmd, closer, err = WrapCommand(m, view, testBin, []string{"-test.run=^TestPrivilegedSandboxChild$"})
			if err != nil {
				t.Fatalf("WrapCommand(%s): %v", m.Name, err)
			}
			if closer != nil {
				defer closer.Close()
			}
		} else {
			cmd = exec.Command(testBin, "-test.run=^TestPrivilegedSandboxChild$")
		}
		cmd.Env = []string{
			fmt.Sprintf("TRELLIS_PRIV_SANDBOX_CHILD=%s", m.Name),
			"TRELLIS_WS=" + ws,
			"TRELLIS_HOME=" + home,
		}
		cmd.SysProcAttr = &syscall.SysProcAttr{
			Credential: &syscall.Credential{Uid: uid, Gid: gid},
		}
		var out bytes.Buffer
		cmd.Stdout = &out
		cmd.Stderr = &out
		if err := cmd.Run(); err != nil {
			t.Fatalf("%s child failed: %v\n%s", m.Name, err, out.String())
		}
	}

	runMode(mech)
	if mech.Name == ModeBwrap && mech.LandlockABI >= 1 {
		runMode(Mechanism{Name: ModeLandlock})
	}
}
