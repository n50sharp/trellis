//go:build privileged && linux

// Privileged Linux test for the helper (run as root in a throwaway container): the real helper child
// process writes outside any workspace as root, and refuses replays, changed arguments and expired grants.
package broker

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

func TestPrivilegedHelperLinux(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root")
	}
	state := t.TempDir()
	s, err := LoadOrCreateNodeKey(state)
	if err != nil {
		t.Fatal(err)
	}
	h := newHelper(t, state)
	if err := h.PublishTrust(NewTrustStore(s)); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join("/etc", "trellis-t043-"+time.Now().Format("150405.000000"))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	target := filepath.Join(dir, "motd")
	n := 0
	grant := func(a Action, ttl time.Duration) Grant {
		n++
		d, _ := a.Digest()
		g, err := s.Sign(Grant{GrantID: "g-priv-" + string(rune('a'+n)), RequestID: "r-priv", ActionDigest: d, NodeID: "n-test",
			Expires: time.Now().Add(ttl).UTC().Format(time.RFC3339Nano), SingleUse: true, Approver: "admin"})
		if err != nil {
			t.Fatal(err)
		}
		return g
	}
	write := Action{Op: OpFSWriteOutside, Binary: "builtin:fs.write_outside", Args: rawJSON(FSWriteArgs{Path: target, Content: "root wrote this\n"})}
	g := grant(write, time.Minute)
	tr, err := h.Run(ctx(), g, write)
	if err != nil || tr.ExitCode != 0 || tr.OSUser != "root" {
		t.Fatalf("approved write: %+v %v", tr, err)
	}
	fi, err := os.Stat(target)
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("written file: %v %v", fi, err)
	}
	os.Remove(target)

	// replay
	if _, err := h.Run(ctx(), g, write); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("replay: %v", err)
	}
	// one argument changed under a fresh grant for the original
	g = grant(write, time.Minute)
	changed := write
	changed.Args = rawJSON(FSWriteArgs{Path: target, Content: "something else\n"})
	if _, err := h.Run(ctx(), g, changed); codeOf(err) != errs.E_FORBIDDEN {
		t.Fatalf("changed arg: %v", err)
	}
	// expired
	g = grant(write, -time.Second)
	if _, err := h.Run(ctx(), g, write); codeOf(err) != errs.E_EXPIRED {
		t.Fatalf("expired: %v", err)
	}
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatal("a refused grant wrote the file")
	}

	// exec.raw runs /bin/true
	sha, err := HashFile("/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	raw := Action{Op: OpExecRaw, Binary: "/bin/true", BinarySHA256: sha, Args: rawJSON(ExecRawArgs{Argv: []string{"/bin/true"}})}
	tr, err = h.Run(ctx(), grant(raw, time.Minute), raw)
	if err != nil || tr.ExitCode != 0 || tr.PID <= 0 || tr.Exe != "/bin/true" || tr.OSUser != "root" {
		t.Fatalf("exec.raw /bin/true: %+v %v", tr, err)
	}
}
