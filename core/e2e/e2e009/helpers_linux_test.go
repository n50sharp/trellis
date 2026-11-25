//go:build e2e && privileged && linux

// Linux privileged helpers for core/e2e/e2e009 (spec 009 mission core acceptance suite, scenarios 1 to 6).
// Implements specs/009-missions/spec.md ("Environment"); LXD helpers as in e2e008.
package e2e009_test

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

	"tailscale.com/tsnet"
)

func requirePrivileged(t *testing.T) {
	t.Helper()
	// Prototype (owner 24 Nov: no sudo): root-only steps run inside the LXD containers through `lxc exec`, so a
	// member of the lxd group can run the suite with TRELLIS_E2E_NONROOT=1 (same as e2e008).
	if os.Geteuid() != 0 && os.Getenv("TRELLIS_E2E_NONROOT") != "1" {
		t.Fatalf("privileged e2e009 suite requires root (euid 0) or TRELLIS_E2E_NONROOT=1 as an lxd group member, got euid %d", os.Geteuid())
	}
}

func exeSuffix() string { return "" }

func makeTempRoot(t *testing.T, prefix string) string {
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

func lxdEnabled() bool {
	if v := strings.TrimSpace(os.Getenv("TRELLIS_E2E_LXD")); v == "0" {
		return false
	}
	_, err := exec.LookPath("lxc")
	return err == nil
}

func defaultLXDImages() []string {
	ubuntu := "ubuntu:24.04"
	if exec.Command("lxc", "image", "info", "ubuntu:26.04").Run() == nil {
		ubuntu = "ubuntu:26.04"
	}
	return []string{ubuntu, "images:debian/13"}
}

// lxdBridgeIPv4 returns the host's IPv4 address on lxdbr0 (or the first active non-loopback IPv4).
func lxdBridgeIPv4(t *testing.T) string {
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

type lxdBox struct {
	name string
}

func launchLXDBox(t *testing.T, image, name string, nesting bool) *lxdBox {
	t.Helper()
	args := []string{"launch", "-q", image, name}
	if nesting {
		args = append(args, "-c", "security.nesting=true")
	}
	if out, err := exec.Command("lxc", args...).CombinedOutput(); err != nil {
		t.Fatalf("lxc %v: %v\n%s", args, err, string(out))
	}
	b := &lxdBox{name: name}
	t.Cleanup(func() { b.delete() })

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
	waitUntil(t, 45*time.Second, "container "+name+" network", func() bool {
		out, err := b.exec("sh", "-c", "ip -4 -o addr show scope global | awk '{print $4}' | cut -d/ -f1 | head -n1")
		return err == nil && strings.TrimSpace(out) != ""
	})
	return b
}

func (b *lxdBox) delete() {
	if b == nil || b.name == "" {
		return
	}
	_ = exec.Command("lxc", "delete", "-f", b.name).Run()
}

func (b *lxdBox) ipv4(t *testing.T) string {
	t.Helper()
	out := b.mustExec(t, "sh", "-c", "ip -4 -o addr show scope global | awk '{print $4}' | cut -d/ -f1 | head -n1")
	ip := strings.TrimSpace(out)
	if ip == "" {
		t.Fatalf("container %s has no global IPv4 address", b.name)
	}
	return ip
}

func (b *lxdBox) addProxyDevice(t *testing.T, devName, listenAddr, connectAddr string) {
	t.Helper()
	args := []string{
		"config", "device", "add", b.name, devName, "proxy",
		"bind=instance",
		"listen=tcp:" + listenAddr,
		"connect=tcp:" + connectAddr,
	}
	if out, err := exec.Command("lxc", args...).CombinedOutput(); err != nil {
		t.Fatalf("lxc %v: %v\n%s", args, err, string(out))
	}
}

func (b *lxdBox) removeDevice(devName string) {
	if b == nil || b.name == "" {
		return
	}
	_ = exec.Command("lxc", "config", "device", "remove", b.name, devName).Run()
}

func (b *lxdBox) exec(args ...string) (string, error) {
	cmdArgs := append([]string{"exec", b.name, "--"}, args...)
	out, err := exec.Command("lxc", cmdArgs...).CombinedOutput()
	return string(out), err
}

func (b *lxdBox) mustExec(t *testing.T, args ...string) string {
	t.Helper()
	out, err := b.exec(args...)
	if err != nil {
		t.Fatalf("lxc exec %s %v: %v\n%s", b.name, args, err, out)
	}
	return out
}

// installNodeLibs makes a minimal image able to run the bundled (dynamically linked) node binary.
func (b *lxdBox) installNodeLibs(t *testing.T) {
	t.Helper()
	if out, err := b.exec("sh", "-c",
		"if ! ldconfig -p | grep -q libatomic.so.1; then apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libatomic1 >/dev/null; fi"); err != nil {
		t.Fatalf("lxc exec %s install libatomic1: %v\n%s", b.name, err, out)
	}
}

func (b *lxdBox) pushFile(t *testing.T, src, dst string) {
	t.Helper()
	if out, err := exec.Command("lxc", "file", "push", "-p", "-q", src, b.name+dst).CombinedOutput(); err != nil {
		t.Fatalf("lxc file push %s -> %s%s: %v\n%s", src, b.name, dst, err, out)
	}
}

func (b *lxdBox) pushDir(t *testing.T, srcDir, dstDir string) {
	t.Helper()
	tarLocal := filepath.Join(makeTempRoot(t, "trellis-e9-tar-"), "dir.tar")
	if out, err := exec.Command("tar", "-C", srcDir, "-cf", tarLocal, ".").CombinedOutput(); err != nil {
		t.Fatalf("tar %s: %v\n%s", srcDir, err, string(out))
	}
	b.mustExec(t, "mkdir", "-p", dstDir)
	b.pushFile(t, tarLocal, "/tmp/e9-push.tar")
	b.mustExec(t, "tar", "-C", dstDir, "-xf", "/tmp/e9-push.tar")
	b.mustExec(t, "rm", "-f", "/tmp/e9-push.tar")
}

func (b *lxdBox) pullFile(t *testing.T, src, dst string) {
	t.Helper()
	if out, err := exec.Command("lxc", "file", "pull", "-q", b.name+src, dst).CombinedOutput(); err != nil {
		t.Fatalf("lxc file pull %s:%s -> %s: %v\n%s", b.name, src, dst, err, out)
	}
}

func (b *lxdBox) writeFile(t *testing.T, dst string, data []byte, mode os.FileMode) {
	t.Helper()
	tmp := filepath.Join(makeTempRoot(t, "trellis-e9-wf-"), "f")
	if err := os.WriteFile(tmp, data, mode); err != nil {
		t.Fatal(err)
	}
	b.mustExec(t, "mkdir", "-p", filepath.Dir(dst))
	b.pushFile(t, tmp, dst)
	b.mustExec(t, "chmod", fmt.Sprintf("%04o", mode), dst)
}

func logoutContainerTSNet(t *testing.T, box *lxdBox, tmpParent, stateDir, host string) {
	if t != nil {
		t.Helper()
	}
	_, _ = box.exec("systemctl", "stop", "trellis-boot.service")
	tarLocal := filepath.Join(tmpParent, "ctr-ts-"+randHex(2)+".tar")
	if _, err := box.exec("tar", "-C", stateDir, "-cf", "/tmp/e9-ts.tar", "tailnet"); err == nil {
		if exec.Command("lxc", "file", "pull", "-q", box.name+"/tmp/e9-ts.tar", tarLocal).Run() == nil {
			tmpState := filepath.Join(tmpParent, "ctr-logout-"+randHex(2))
			_ = os.MkdirAll(tmpState, 0o700)
			if exec.Command("tar", "-C", tmpState, "-xf", tarLocal).Run() == nil {
				logoutTailnetState(tmpState, host)
			}
		}
	}
}

func logoutTailnetState(stateDir, hostname string) {
	tsDir := filepath.Join(stateDir, "tailnet")
	if _, err := os.Stat(filepath.Join(tsDir, "tailscaled.state")); err != nil {
		return
	}
	srv := &tsnet.Server{
		Dir:      tsDir,
		Hostname: hostname,
		Logf:     func(string, ...any) {},
		UserLogf: func(string, ...any) {},
	}
	defer func() { _ = srv.Close() }()
	if err := srv.Start(); err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	lc, err := srv.LocalClient()
	if err != nil {
		return
	}
	st, err := lc.StatusWithoutPeers(ctx)
	if err != nil || st.BackendState != "Running" {
		return
	}
	_ = lc.Logout(ctx)
}

// diag returns the aux/agent journals and the aux socket dir of the box, for failure messages.
func (b *lxdBox) diag() string {
	out, _ := b.exec("sh", "-c", "journalctl -u trellis-aux --no-pager -n 40 -o cat 2>&1; ls -la /run/trellis/aux 2>&1; journalctl --no-pager -n 30 -o cat -t trellis-agent 2>&1")
	return out
}
