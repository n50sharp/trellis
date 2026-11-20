//go:build privileged && linux

// Privileged Linux tests for package fence (docs/spec/01-prd.md E05-S05, docs/spec/03-architecture.md section 3.3).
// Creates user trellis-test-fence, applies nftables inet trellis, verifies outbound 1.1.1.1:443 fails,
// 127.0.0.1:<own range> succeeds, 127.0.0.1:<other range> fails, verifies table excludes root, removes table and user.
package fence

import (
	"bytes"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/user"
	"strconv"
	"syscall"
	"testing"
	"time"
)

func pickLoopbackPortInRange(t *testing.T, start, end int) (net.Listener, int) {
	t.Helper()
	for port := start; port <= end; port++ {
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err == nil {
			return ln, port
		}
	}
	t.Fatalf("no free port in loopback range %d-%d", start, end)
	return nil, 0
}

func TestPrivilegedFenceEnforcement(t *testing.T) {
	if os.Getenv("TRELLIS_PRIV_FENCE_CHILD") == "1" {
		ownAddr := os.Getenv("TRELLIS_OWN_ADDR")
		otherAddr := os.Getenv("TRELLIS_OTHER_ADDR")

		// 1. Outbound 1.1.1.1:443 must fail.
		if conn, err := net.DialTimeout("tcp", "1.1.1.1:443", 500*time.Millisecond); err == nil {
			_ = conn.Close()
			t.Fatal("agent unexpectedly connected to 1.1.1.1:443")
		}

		// 2. Own loopback port range must succeed.
		conn, err := net.DialTimeout("tcp", ownAddr, 1500*time.Millisecond)
		if err != nil {
			t.Fatalf("agent dial own loopback %s failed: %v", ownAddr, err)
		}
		buf := make([]byte, 2)
		if _, err := conn.Read(buf); err != nil {
			_ = conn.Close()
			t.Fatalf("read from own loopback %s: %v", ownAddr, err)
		}
		_ = conn.Close()

		// 3. Other agent loopback port range must fail.
		if conn2, err := net.DialTimeout("tcp", otherAddr, 500*time.Millisecond); err == nil {
			_ = conn2.Close()
			t.Fatalf("agent unexpectedly connected to other range %s", otherAddr)
		}
		return
	}

	if os.Geteuid() != 0 {
		t.Fatalf("privileged test requires root (euid 0), got euid %d", os.Geteuid())
	}

	const testUser = "trellis-test-fence"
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

	ownLn, ownPort := pickLoopbackPortInRange(t, DefaultLoopbackPortBase, DefaultLoopbackPortBase+PortRangeSize-1)
	defer ownLn.Close()
	otherLn, otherPort := pickLoopbackPortInRange(t, DefaultLoopbackPortBase+PortRangeSize, DefaultLoopbackPortBase+2*PortRangeSize-1)
	defer otherLn.Close()

	go func() {
		for {
			c, err := ownLn.Accept()
			if err != nil {
				return
			}
			_, _ = c.Write([]byte("ok"))
			_ = c.Close()
		}
	}()
	go func() {
		for {
			c, err := otherLn.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()

	users := []UserRange{
		{Name: testUser, UID: uid, Slot: 0},
		{Name: "other", UID: uid + 10000, Slot: 1},
	}
	if err := Apply(users); err != nil {
		t.Fatalf("Apply: %v", err)
	}
	t.Cleanup(func() {
		_ = Remove()
	})

	st, err := CheckUsers(users, DefaultLoopbackPortBase)
	if err != nil {
		t.Fatalf("CheckUsers: %v", err)
	}
	if !st.TablePresent || st.Drift {
		t.Fatalf("CheckUsers = %+v, want TablePresent=true Drift=false", st)
	}

	// Verify table ruleset does NOT drop root (uid 0).
	nftBin, err := lookupNFTBin()
	if err != nil {
		t.Fatal(err)
	}
	rawJSON, err := exec.Command(nftBin, "-j", "list", "table", TableFamily, TableName).Output()
	if err != nil {
		t.Fatalf("nft -j list table: %v", err)
	}
	parsed, err := parseNFTJSON(rawJSON)
	if err != nil {
		t.Fatalf("parseNFTJSON: %v", err)
	}
	if _, hasRoot := parsed.UIDs[0]; hasRoot {
		t.Fatalf("table unexpectedly contains rules for uid 0 (root)")
	}
	if !parsed.ChainAccept {
		t.Fatalf("chain output policy is not accept")
	}

	selfExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// Copy test binary to a 0755 temp dir so the unprivileged child can exec it
	// even when the parent binary lives under a 0700 directory like /root.
	tmpDir, err := os.MkdirTemp("", "trellis-test-fence-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(tmpDir) })
	if err := os.Chmod(tmpDir, 0o755); err != nil {
		t.Fatal(err)
	}
	exeBytes, err := os.ReadFile(selfExe)
	if err != nil {
		t.Fatal(err)
	}
	childExe := tmpDir + "/fence.test"
	if err := os.WriteFile(childExe, exeBytes, 0o755); err != nil {
		t.Fatal(err)
	}

	cmd := exec.Command(childExe, "-test.run=^TestPrivilegedFenceEnforcement$")
	cmd.Env = []string{
		"TRELLIS_PRIV_FENCE_CHILD=1",
		fmt.Sprintf("TRELLIS_OWN_ADDR=127.0.0.1:%d", ownPort),
		fmt.Sprintf("TRELLIS_OTHER_ADDR=127.0.0.1:%d", otherPort),
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Credential: &syscall.Credential{Uid: uid, Gid: gid},
	}
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	if err := cmd.Run(); err != nil {
		t.Fatalf("fenced child failed: %v\n%s", err, out.String())
	}

	if err := Remove(); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	stAfter, err := Check()
	if err != nil {
		t.Fatalf("Check after Remove: %v", err)
	}
	if stAfter.TablePresent {
		t.Fatalf("table still present after Remove: %+v", stAfter)
	}
}
