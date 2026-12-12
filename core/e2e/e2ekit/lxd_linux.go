//go:build e2e && linux

// Linux privileged helpers of the shared e2e harness (e2e009 versions; LXD helpers as in e2e008).
package e2ekit

import (
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func RequirePrivileged(t *testing.T) {
	t.Helper()
	// Prototype (owner 24 Nov: no sudo): root-only steps run inside the LXD containers through `lxc exec`, so a
	// member of the lxd group can run the suite with TRELLIS_E2E_NONROOT=1 .
	if os.Geteuid() != 0 && os.Getenv("TRELLIS_E2E_NONROOT") != "1" {
		t.Fatalf("privileged e2e suite requires root (euid 0) or TRELLIS_E2E_NONROOT=1 as an lxd group member, got euid %d", os.Geteuid())
	}
}

func ExeSuffix() string { return "" }

func MakeTempRoot(t *testing.T, prefix string) string {
	t.Helper()
	dir, err := os.MkdirTemp("", prefix)
	if err != nil {
		t.Fatalf("MkdirTemp(%s): %v", prefix, err)
	}
	if err := os.Chmod(dir, 0o755); err != nil {
		_ = os.RemoveAll(dir)
		t.Fatalf("Chmod 0755 %s: %v", dir, err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func LXDEnabled() bool {
	if v := strings.TrimSpace(os.Getenv("TRELLIS_E2E_LXD")); v == "0" {
		return false
	}
	_, err := exec.LookPath("lxc")
	return err == nil
}

func DefaultLXDImages() []string {
	ubuntu := "ubuntu:24.04"
	if exec.Command("lxc", "image", "info", "ubuntu:26.04").Run() == nil {
		ubuntu = "ubuntu:26.04"
	}
	return []string{ubuntu, "images:debian/13"}
}

func LXDBridgeIPv4(t *testing.T) string {
	t.Helper()
	if ifc, err := net.InterfaceByName("lxdbr0"); err == nil && ifc.Flags&net.FlagUp != 0 {
		if addrs, err := ifc.Addrs(); err == nil {
			for _, a := range addrs {
				if ipn, ok := a.(*net.IPNet); ok && ipn.IP.To4() != nil && !ipn.IP.IsLoopback() {
					return ipn.IP.String()
				}
			}
		}
	}
	ifaces, err := net.Interfaces()
	if err != nil {
		t.Fatalf("net.Interfaces: %v", err)
	}
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := ifc.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			if ipn, ok := a.(*net.IPNet); ok && ipn.IP.To4() != nil && !ipn.IP.IsLoopback() {
				return ipn.IP.String()
			}
		}
	}
	return "127.0.0.1"
}

type LXDBox struct {
	Name string
}

func LaunchLXDBox(t *testing.T, image, name string, nesting bool) *LXDBox {
	t.Helper()
	args := []string{"launch", "-q", image, name}
	if nesting {
		args = append(args, "-c", "security.nesting=true")
	}
	if out, err := exec.Command("lxc", args...).CombinedOutput(); err != nil {
		t.Fatalf("lxc %v: %v\n%s", args, err, string(out))
	}
	b := &LXDBox{Name: name}
	t.Cleanup(func() { b.Delete() })

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	for {
		if err := exec.CommandContext(ctx, "lxc", "exec", name, "--", "true").Run(); err == nil {
			break
		}
		if ctx.Err() != nil {
			t.Fatalf("timed out waiting for LXD container %s (%s)", name, image)
		}
		time.Sleep(500 * time.Millisecond)
	}
	// Wait for systemd multi-user or network/IPv4 address on eth0.
	WaitUntil(t, 45*time.Second, "container "+name+" network", func() bool {
		out, err := b.Exec("sh", "-c", "ip -4 -o addr show scope global | awk '{print $4}' | cut -d/ -f1 | head -n1")
		return err == nil && strings.TrimSpace(out) != ""
	})
	return b
}

func (b *LXDBox) Delete() {
	if b == nil || b.Name == "" {
		return
	}
	_ = exec.Command("lxc", "delete", "-f", b.Name).Run()
}

func (b *LXDBox) IPv4(t *testing.T) string {
	t.Helper()
	out := b.MustExec(t, "sh", "-c", "ip -4 -o addr show scope global | awk '{print $4}' | cut -d/ -f1 | head -n1")
	ip := strings.TrimSpace(out)
	if ip == "" {
		t.Fatalf("container %s has no global IPv4 address", b.Name)
	}
	return ip
}

func (b *LXDBox) AddProxyDevice(t *testing.T, devName, listenAddr, connectAddr string) {
	t.Helper()
	args := []string{
		"config", "device", "add", b.Name, devName, "proxy",
		"bind=instance",
		"listen=tcp:" + listenAddr,
		"connect=tcp:" + connectAddr,
	}
	if out, err := exec.Command("lxc", args...).CombinedOutput(); err != nil {
		t.Fatalf("lxc %v: %v\n%s", args, err, string(out))
	}
}

func (b *LXDBox) RemoveDevice(devName string) {
	if b == nil || b.Name == "" {
		return
	}
	_ = exec.Command("lxc", "config", "device", "remove", b.Name, devName).Run()
}

func (b *LXDBox) Exec(args ...string) (string, error) {
	cmdArgs := append([]string{"exec", b.Name, "--"}, args...)
	out, err := exec.Command("lxc", cmdArgs...).CombinedOutput()
	return string(out), err
}

func (b *LXDBox) MustExec(t *testing.T, args ...string) string {
	t.Helper()
	out, err := b.Exec(args...)
	if err != nil {
		t.Fatalf("lxc exec %s %v: %v\n%s", b.Name, args, err, out)
	}
	return out
}

func (b *LXDBox) InstallNodeLibs(t *testing.T) {
	t.Helper()
	if out, err := b.Exec("sh", "-c",
		"if ! ldconfig -p | grep -q libatomic.so.1; then apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libatomic1 >/dev/null; fi"); err != nil {
		t.Fatalf("lxc exec %s install libatomic1: %v\n%s", b.Name, err, out)
	}
}

func (b *LXDBox) PushFile(t *testing.T, src, dst string) {
	t.Helper()
	if out, err := exec.Command("lxc", "file", "push", "-p", "-q", src, b.Name+dst).CombinedOutput(); err != nil {
		t.Fatalf("lxc file push %s -> %s%s: %v\n%s", src, b.Name, dst, err, out)
	}
}

func (b *LXDBox) PushDir(t *testing.T, srcDir, dstDir string) {
	t.Helper()
	tarLocal := filepath.Join(MakeTempRoot(t, "trellis-e9-tar-"), "dir.tar")
	if out, err := exec.Command("tar", "-C", srcDir, "-cf", tarLocal, ".").CombinedOutput(); err != nil {
		t.Fatalf("tar %s: %v\n%s", srcDir, err, string(out))
	}
	b.MustExec(t, "mkdir", "-p", dstDir)
	b.PushFile(t, tarLocal, "/tmp/e9-push.tar")
	b.MustExec(t, "tar", "-C", dstDir, "-xf", "/tmp/e9-push.tar")
	b.MustExec(t, "rm", "-f", "/tmp/e9-push.tar")
}

func (b *LXDBox) PullFile(t *testing.T, src, dst string) {
	t.Helper()
	if out, err := exec.Command("lxc", "file", "pull", "-q", b.Name+src, dst).CombinedOutput(); err != nil {
		t.Fatalf("lxc file pull %s:%s -> %s: %v\n%s", b.Name, src, dst, err, out)
	}
}

func (b *LXDBox) WriteFile(t *testing.T, dst string, data []byte, mode os.FileMode) {
	t.Helper()
	tmp := filepath.Join(MakeTempRoot(t, "trellis-e9-wf-"), "f")
	if err := os.WriteFile(tmp, data, mode); err != nil {
		t.Fatal(err)
	}
	b.MustExec(t, "mkdir", "-p", filepath.Dir(dst))
	b.PushFile(t, tmp, dst)
	b.MustExec(t, "chmod", fmt.Sprintf("%04o", mode), dst)
}

func LogoutContainerTSNet(t *testing.T, box *LXDBox, tmpParent, stateDir, host string) {
	if t != nil {
		t.Helper()
	}
	_, _ = box.Exec("systemctl", "stop", "trellis-boot.service")
	tarLocal := filepath.Join(tmpParent, "ctr-ts-"+RandHex(2)+".tar")
	if _, err := box.Exec("tar", "-C", stateDir, "-cf", "/tmp/e9-ts.tar", "tailnet"); err == nil {
		if exec.Command("lxc", "file", "pull", "-q", box.Name+"/tmp/e9-ts.tar", tarLocal).Run() == nil {
			tmpState := filepath.Join(tmpParent, "ctr-logout-"+RandHex(2))
			_ = os.MkdirAll(tmpState, 0o700)
			if exec.Command("tar", "-C", tmpState, "-xf", tarLocal).Run() == nil {
				LogoutTailnetState(tmpState, host)
			}
		}
	}
}

func (b *LXDBox) Diag() string {
	out, _ := b.Exec("sh", "-c", "journalctl -u trellis-aux --no-pager -n 40 -o cat 2>&1; ls -la /run/trellis/aux 2>&1; journalctl --no-pager -n 30 -o cat -t trellis-agent 2>&1")
	return out
}
