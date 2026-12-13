package broker

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/errs"
)

func codeOf(err error) string {
	switch e := err.(type) {
	case *errs.Error:
		return e.Code
	case errs.Error:
		return e.Code
	}
	return ""
}

// goldenDigest recomputes the digest by hand from the documented canonical form, independent of Digest.
func goldenDigest(canon string) string {
	s := sha256.Sum256([]byte(canon))
	return "sha256:" + hex.EncodeToString(s[:])
}

func TestDigestGolden(t *testing.T) {
	cases := []struct {
		name  string
		op    Op
		bin   string
		sha   string
		args  any
		cwd   string
		canon string
	}{
		{"pkg", OpPkgInstall, "/usr/bin/apt-get", "sha256:aa", PkgInstallArgs{Name: "jq"}, "/",
			`{"args":{"name":"jq"},"binary":"/usr/bin/apt-get","binary_sha256":"sha256:aa","cwd":"/","op":"pkg.install"}`},
		{"exec", OpExecRaw, "/bin/echo", "sha256:bb", ExecRawArgs{Argv: []string{"/bin/echo", "hi"}}, "",
			`{"args":{"argv":["/bin/echo","hi"]},"binary":"/bin/echo","binary_sha256":"sha256:bb","cwd":"","op":"exec.raw"}`},
		{"write", OpFSWriteOutside, "builtin:fs.write_outside", "", FSWriteArgs{Path: "/etc/motd", Content: "hi\n"}, "",
			`{"args":{"content":"hi\n","path":"/etc/motd"},"binary":"builtin:fs.write_outside","binary_sha256":"","cwd":"","op":"fs.write_outside"}`},
	}
	for _, c := range cases {
		got, err := Digest(c.op, c.bin, c.sha, c.args, c.cwd)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if want := goldenDigest(c.canon); got != want {
			t.Fatalf("%s: digest %s, want %s", c.name, got, want)
		}
	}
	// Fixed literal so a change of the canonical form is caught even if goldenDigest drifts.
	got, _ := Digest(OpPkgInstall, "/usr/bin/apt-get", "sha256:aa", PkgInstallArgs{Name: "jq"}, "/")
	if got != "sha256:"+hexOf(`{"args":{"name":"jq"},"binary":"/usr/bin/apt-get","binary_sha256":"sha256:aa","cwd":"/","op":"pkg.install"}`) {
		t.Fatal("golden literal mismatch")
	}
}

func hexOf(s string) string { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:]) }

func TestDigestChangesWithEveryInput(t *testing.T) {
	base, _ := Digest(OpExecRaw, "/bin/echo", "sha256:bb", ExecRawArgs{Argv: []string{"/bin/echo", "hi"}}, "/tmp")
	variants := map[string]func() (string, error){
		"op": func() (string, error) {
			return Digest(OpPkgInstall, "/bin/echo", "sha256:bb", ExecRawArgs{Argv: []string{"/bin/echo", "hi"}}, "/tmp")
		},
		"bin": func() (string, error) {
			return Digest(OpExecRaw, "/bin/echo2", "sha256:bb", ExecRawArgs{Argv: []string{"/bin/echo", "hi"}}, "/tmp")
		},
		"sha": func() (string, error) {
			return Digest(OpExecRaw, "/bin/echo", "sha256:bc", ExecRawArgs{Argv: []string{"/bin/echo", "hi"}}, "/tmp")
		},
		"arg": func() (string, error) {
			return Digest(OpExecRaw, "/bin/echo", "sha256:bb", ExecRawArgs{Argv: []string{"/bin/echo", "ho"}}, "/tmp")
		},
		"argn": func() (string, error) {
			return Digest(OpExecRaw, "/bin/echo", "sha256:bb", ExecRawArgs{Argv: []string{"/bin/echo", "hi", ""}}, "/tmp")
		},
		"cwd": func() (string, error) {
			return Digest(OpExecRaw, "/bin/echo", "sha256:bb", ExecRawArgs{Argv: []string{"/bin/echo", "hi"}}, "/")
		},
	}
	for name, f := range variants {
		d, err := f()
		if err != nil || d == base {
			t.Fatalf("%s: digest did not change (%v)", name, err)
		}
	}
	// Raw JSON with different key order and spacing digests the same as the typed struct.
	raw, _ := Digest(OpExecRaw, "/bin/echo", "sha256:bb", json.RawMessage(`{ "argv" : ["/bin/echo","hi"] }`), "/tmp")
	if raw != base {
		t.Fatal("canonical JSON: raw args digest differs")
	}
}

func abs(t *testing.T, elem ...string) string {
	t.Helper()
	return filepath.Join(append([]string{t.TempDir()}, elem...)...)
}

func TestParseArgsValidation(t *testing.T) {
	good := abs(t, "x.conf")
	j := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
	ok := []struct {
		op  Op
		raw json.RawMessage
	}{
		{OpFSWriteOutside, j(FSWriteArgs{Path: good, Content: "a"})},
		{OpServiceRestart, j(ServiceRestartArgs{Name: "nginx.service"})},
		{OpServiceRestart, j(ServiceRestartArgs{Name: "getty@tty1.service"})},
		{OpPkgInstall, j(PkgInstallArgs{Name: "libc6-dev", Version: "2.39-0ubuntu8"})},
		{OpPkgInstall, j(PkgInstallArgs{Name: "Git.Git"})},
		{OpExecRaw, j(ExecRawArgs{Argv: []string{good, "--flag", "a b; rm -rf /"}})},
	}
	for i, c := range ok {
		if _, err := ParseArgs(c.op, c.raw); err != nil {
			t.Fatalf("ok case %d (%s): %v", i, c.op, err)
		}
	}
	dotdot := string(filepath.Separator) + filepath.Join("a", "b") + string(filepath.Separator) + ".." + string(filepath.Separator) + "c"
	if filepath.IsAbs(dotdot) == false {
		dotdot = good + string(filepath.Separator) + ".." + string(filepath.Separator) + "c"
	}
	badCases := []struct {
		name string
		op   Op
		raw  json.RawMessage
	}{
		{"unknown op", Op("net.open_port"), j(map[string]string{})},
		{"empty args", OpPkgInstall, nil},
		{"unknown field", OpPkgInstall, json.RawMessage(`{"name":"jq","flags":"-y"}`)},
		{"relative path", OpFSWriteOutside, j(FSWriteArgs{Path: "etc/motd"})},
		{"dotdot", OpFSWriteOutside, j(FSWriteArgs{Path: dotdot})},
		{"unclean", OpFSWriteOutside, j(FSWriteArgs{Path: good + string(filepath.Separator)})},
		{"nul", OpFSWriteOutside, j(FSWriteArgs{Path: good + "\x00x"})},
		{"too big", OpFSWriteOutside, j(FSWriteArgs{Path: good, Content: strings.Repeat("a", MaxContentBytes+1)})},
		{"svc shell", OpServiceRestart, j(ServiceRestartArgs{Name: "nginx; reboot"})},
		{"svc dash", OpServiceRestart, j(ServiceRestartArgs{Name: "-nginx"})},
		{"pkg space", OpPkgInstall, j(PkgInstallArgs{Name: "jq curl"})},
		{"pkg flag", OpPkgInstall, j(PkgInstallArgs{Name: "--allow-unauthenticated"})},
		{"pkg ver", OpPkgInstall, j(PkgInstallArgs{Name: "jq", Version: "1 2"})},
		{"argv empty", OpExecRaw, j(ExecRawArgs{})},
		{"argv rel", OpExecRaw, j(ExecRawArgs{Argv: []string{"sh", "-c", "x"}})},
		{"argv string", OpExecRaw, json.RawMessage(`{"argv":"/bin/sh -c x"}`)},
		{"argv many", OpExecRaw, j(ExecRawArgs{Argv: append([]string{good}, make([]string, MaxArgv)...)})},
		{"argv nul", OpExecRaw, j(ExecRawArgs{Argv: []string{good, "a\x00b"}})},
	}
	for _, c := range badCases {
		if _, err := ParseArgs(c.op, c.raw); err == nil || codeOf(err) != errs.E_BAD_REQUEST {
			t.Fatalf("%s: want E_BAD_REQUEST, got %v", c.name, err)
		}
	}
	if err := CheckCwd("rel"); err == nil {
		t.Fatal("relative cwd accepted")
	}
	if err := CheckCwd(""); err != nil {
		t.Fatal(err)
	}
}

func TestFileResolver(t *testing.T) {
	bin := abs(t, "tool")
	if err := os.WriteFile(bin, []byte("binary"), 0o700); err != nil {
		t.Fatal(err)
	}
	r := FileResolver{Commands: map[Op]string{OpServiceRestart: bin}}
	b, sha, err := r.Resolve(OpServiceRestart, ServiceRestartArgs{Name: "x"})
	if err != nil || b != bin || sha != "sha256:"+hexOf("binary") {
		t.Fatalf("resolve: %s %s %v", b, sha, err)
	}
	b, sha, err = r.Resolve(OpExecRaw, ExecRawArgs{Argv: []string{bin}})
	if err != nil || b != bin || sha == "" {
		t.Fatalf("exec resolve: %s %s %v", b, sha, err)
	}
	if b, sha, _ = r.Resolve(OpFSWriteOutside, FSWriteArgs{}); b != "builtin:fs.write_outside" || sha != "" {
		t.Fatalf("builtin: %s %s", b, sha)
	}
	if _, _, err = r.Resolve(OpExecRaw, ExecRawArgs{Argv: []string{bin + "-missing"}}); codeOf(err) != errs.E_NOT_FOUND {
		t.Fatalf("missing binary: %v", err)
	}
	if _, _, err = r.Resolve(OpExecRaw, ExecRawArgs{Argv: []string{filepath.Dir(bin)}}); err == nil {
		t.Fatal("directory accepted as binary")
	}
}
