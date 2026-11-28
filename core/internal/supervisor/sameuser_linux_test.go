//go:build linux

// Same-user launch (R33 card 2): no OS user named, no syscall.Credential, runs unprivileged.
package supervisor

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestSameUserLaunchWithoutOSUser(t *testing.T) {
	l := NewLauncher(WithSameUser(), WithCgroupRoot(filepath.Join(t.TempDir(), "missing")))
	var out syncBuffer
	launch, err := l.Launch(context.Background(), Spec{
		Principal: "agent:coder",
		Kind:      KindAgent,
		Exe:       "/bin/sh",
		Args:      []string{"-c", "id -u; exit 0"},
		Env:       []string{"PATH=/bin:/usr/bin"},
		Dir:       t.TempDir(),
		Stdout:    &out,
	})
	if err != nil {
		t.Fatalf("Launch: %v", err)
	}
	if launch.OSUser == "" {
		t.Fatal("launch record must name the same user")
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) && !strings.Contains(out.String(), "\n") {
		time.Sleep(20 * time.Millisecond)
	}
	if got := strings.TrimSpace(out.String()); got != strconv.Itoa(os.Getuid()) {
		t.Fatalf("child uid = %q, want %d", got, os.Getuid())
	}
}

func TestBuildLinuxCmdSameUserHasNoCredential(t *testing.T) {
	cmd := buildLinuxCmd(Spec{Exe: "/bin/true", SameUser: true}, nil, 1, 1, true, -1)
	if cmd.SysProcAttr.Credential != nil {
		t.Fatal("same-user launch must not set syscall.Credential")
	}
	if !cmd.SysProcAttr.Setpgid {
		t.Fatal("Setpgid must stay")
	}
}
