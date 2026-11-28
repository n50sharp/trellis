package install

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func userLayout(t *testing.T, goos string) Layout {
	t.Helper()
	e := Env{GOOS: goos, Home: "/home/u", XDGRuntimeDir: "/run/user/1000", LocalAppData: `C:\Users\u\AppData\Local`, UserName: `PC\u`}
	l, err := LayoutFor(ModeUser, e)
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func TestUserInstallRendersNoHelperFiles(t *testing.T) {
	// A plain user install (no --isolation) has no helper artefact: not in the unit, not in the task, not in the layout paths.
	for _, goos := range []string{"linux", "windows"} {
		l := userLayout(t, goos)
		all := SystemdUnit(l) + WindowsTaskXML(l, `PC\u`) + strings.Join(l.BootArgs(), " ") + strings.Join(l.Paths(), " ")
		if strings.Contains(strings.ToLower(all), "trellis-priv") || strings.Contains(all, "TrellisPriv") {
			t.Fatalf("%s: helper leaked into the plain user install", goos)
		}
	}
}

func TestSpecForNeedsUserLayoutAndSaneOwner(t *testing.T) {
	sys, _ := LayoutFor(ModeSystem, Env{GOOS: "linux"})
	if _, err := SpecFor(sys, 1000, 1000, ""); err == nil {
		t.Fatal("system layout accepted")
	}
	l := userLayout(t, "linux")
	if _, err := SpecFor(l, 0, 0, ""); err == nil {
		t.Fatal("root owner accepted")
	}
	w := userLayout(t, "windows")
	if _, err := SpecFor(w, 0, 0, "not-a-sid"); err == nil {
		t.Fatal("bad SID accepted")
	}
	if _, err := SpecFor(w, 0, 0, "S-1-5-21-1-2-3-1001"); err != nil {
		t.Fatal(err)
	}
}

func TestSystemdIsolationUnits(t *testing.T) {
	l := userLayout(t, "linux")
	s, err := SpecFor(l, 1000, 1000, "")
	if err != nil {
		t.Fatal(err)
	}
	sock := SystemdSocketUnit(s)
	for _, w := range []string{"ListenStream=/run/trellis-priv/1000.sock", "SocketUser=1000", "SocketMode=0600", "Accept=yes"} {
		if !strings.Contains(sock, w) {
			t.Errorf("socket unit lacks %q:\n%s", w, sock)
		}
	}
	svc := SystemdServiceUnit(s)
	for _, w := range []string{"User=root", "StandardInput=socket", "ExecStart=" + LinuxPrivExe + " serve --stdio --owner-uid 1000", "--root /home/u/.local/share/trellis", "--homes-dir /home/u/.local/share/trellis/agents"} {
		if !strings.Contains(svc, w) {
			t.Errorf("service unit lacks %q:\n%s", w, svc)
		}
	}
	if strings.Contains(svc, "/home/u/.local/share/trellis/bin") {
		t.Error("root unit must run the root-owned copy, never a user-writable binary")
	}
}

func TestWindowsIsolationService(t *testing.T) {
	l := userLayout(t, "windows")
	s, err := SpecFor(l, 0, 0, "S-1-5-21-1-2-3-1001")
	if err != nil {
		t.Fatal(err)
	}
	bp := WindowsPrivBinPath(s)
	for _, w := range []string{`"` + WindowsPrivExe + `"`, `"--owner-sid" "S-1-5-21-1-2-3-1001"`, `"--root"`} {
		if !strings.Contains(bp, w) {
			t.Errorf("binPath lacks %q: %s", w, bp)
		}
	}
	r := &fakeRunner{}
	dir := t.TempDir()
	src := filepath.Join(dir, "src.exe")
	os.WriteFile(src, []byte("x"), 0o755)
	if err := ApplyIsolation(s, src, ApplyOptions{Runner: r, ExeDirOverride: dir + "/exe"}); err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(r.calls, "\n")
	if !strings.Contains(joined, "sc.exe create TrellisPriv binPath=") || !strings.Contains(joined, "obj= LocalSystem") || !strings.Contains(joined, "sc.exe start TrellisPriv") {
		t.Fatalf("calls:\n%s", joined)
	}
}

func TestApplyIsolationLinuxWritesUnitsAndRootCopy(t *testing.T) {
	l := userLayout(t, "linux")
	s, _ := SpecFor(l, 1000, 1000, "")
	dir := t.TempDir()
	src := filepath.Join(dir, "trellis-priv")
	os.WriteFile(src, []byte("binary"), 0o700)
	units, exes := filepath.Join(dir, "units"), filepath.Join(dir, "libexec")
	os.MkdirAll(units, 0o755)
	r := &fakeRunner{}
	if err := ApplyIsolation(s, src, ApplyOptions{Runner: r, UnitDirOverride: units, ExeDirOverride: exes}); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{filepath.Join(units, "trellis-priv-1000.socket"), filepath.Join(units, "trellis-priv-1000@.service"), filepath.Join(exes, "trellis-priv")} {
		if _, err := os.Stat(f); err != nil {
			t.Errorf("missing %s: %v", f, err)
		}
	}
	if got := strings.Join(r.calls, "|"); got != "systemctl daemon-reload|systemctl enable --now trellis-priv-1000.socket" {
		t.Fatalf("calls = %s", got)
	}
	if err := RemoveIsolation(s, ApplyOptions{Runner: r, UnitDirOverride: units, ExeDirOverride: exes}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(units, "trellis-priv-1000.socket")); !os.IsNotExist(err) {
		t.Fatal("socket unit not removed")
	}
}

func TestApplyIsolationDryRunWritesNothing(t *testing.T) {
	l := userLayout(t, "linux")
	s, _ := SpecFor(l, 1000, 1000, "")
	dir := t.TempDir()
	r := &fakeRunner{}
	if err := ApplyIsolation(s, "/nonexistent", ApplyOptions{Runner: r, DryRun: true, UnitDirOverride: dir, ExeDirOverride: dir}); err != nil {
		t.Fatal(err)
	}
	if ents, _ := os.ReadDir(dir); len(ents) != 0 || len(r.calls) != 0 {
		t.Fatal("dry run wrote or ran something")
	}
	if len(IsolationFiles(s)) != 3 {
		t.Fatal("IsolationFiles")
	}
}
