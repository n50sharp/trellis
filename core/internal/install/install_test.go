package install

import (
	"errors"
	"strings"
	"testing"
)

// R33 card 1: user-level install (docs/spec/notes/r33-user-level-services.md). Pure path/unit rendering plus a
// fake Runner, so everything here runs as a normal user on any OS.

func TestParseModeDefaultsToUser(t *testing.T) {
	for in, want := range map[string]Mode{"": ModeUser, "user": ModeUser, "system": ModeSystem, "USER": ModeUser} {
		got, err := ParseMode(in)
		if err != nil || got != want {
			t.Fatalf("ParseMode(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	if _, err := ParseMode("root"); err == nil || !strings.Contains(err.Error(), "--mode") {
		t.Fatalf("ParseMode(root) err = %v, want a plain --mode message", err)
	}
}

func TestLayoutUserLinuxXDG(t *testing.T) {
	l, err := LayoutFor(ModeUser, Env{GOOS: "linux", Home: "/home/ann", XDGDataHome: "/data", XDGConfigHome: "/cfg", XDGRuntimeDir: "/run/user/1000"})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		l.BinDir: "/data/trellis/bin", l.StateDir: "/data/trellis/core", l.ConfigDir: "/cfg/trellis",
		l.PolicyDir: "/cfg/trellis/policy", l.OwnerKeysPath: "/cfg/trellis/owner-keys.json", l.ConfigFile: "/cfg/trellis/core.toml",
		l.UnitDir: "/cfg/systemd/user", l.AuxEndpoint: "/run/user/1000/trellis/aux.sock", l.LogPath: "/data/trellis/logs/boot.log",
		l.Ledger: "/data/trellis/core/ledger.db",
	}
	for got, w := range want {
		if got != w {
			t.Errorf("got %q want %q", got, w)
		}
	}
}

func TestLayoutUserLinuxHomeFallbacks(t *testing.T) {
	l, err := LayoutFor(ModeUser, Env{GOOS: "linux", Home: "/home/ann"})
	if err != nil {
		t.Fatal(err)
	}
	if l.BinDir != "/home/ann/.local/share/trellis/bin" || l.ConfigDir != "/home/ann/.config/trellis" || l.UnitDir != "/home/ann/.config/systemd/user" {
		t.Fatalf("fallback layout wrong: %+v", l)
	}
	if l.AuxEndpoint != "/home/ann/.local/share/trellis/run/aux.sock" {
		t.Fatalf("no XDG_RUNTIME_DIR must fall back under the data dir, got %q", l.AuxEndpoint)
	}
}

func TestLayoutUserNeverTouchesSystemPaths(t *testing.T) {
	for _, e := range []Env{{GOOS: "linux", Home: "/home/ann"}, {GOOS: "windows", Home: `C:\Users\ann`, LocalAppData: `C:\Users\ann\AppData\Local`}} {
		l, err := LayoutFor(ModeUser, e)
		if err != nil {
			t.Fatal(err)
		}
		for _, p := range l.Paths() {
			for _, bad := range []string{"/etc/trellis", "/opt/trellis", "/var/lib/trellis", `ProgramData`, `Program Files`} {
				if strings.Contains(p, bad) {
					t.Errorf("%s user layout path %q is a system path (%s)", e.GOOS, p, bad)
				}
			}
		}
	}
}

func TestLayoutUserWindowsLocalAppData(t *testing.T) {
	l, err := LayoutFor(ModeUser, Env{GOOS: "windows", Home: `C:\Users\ann`, LocalAppData: `C:\Users\ann\AppData\Local`})
	if err != nil {
		t.Fatal(err)
	}
	if l.BinDir != `C:\Users\ann\AppData\Local\Trellis\bin` || l.StateDir != `C:\Users\ann\AppData\Local\Trellis\core` ||
		l.OwnerKeysPath != `C:\Users\ann\AppData\Local\Trellis\config\owner-keys.json` || l.LogPath != `C:\Users\ann\AppData\Local\Trellis\logs\boot.log` {
		t.Fatalf("windows user layout wrong: %+v", l)
	}
	if l.TaskName != "TrellisBoot-User" {
		t.Fatalf("user task name %q must not collide with the TrellisBoot service", l.TaskName)
	}
}

func TestLayoutUserNeedsAHome(t *testing.T) {
	if _, err := LayoutFor(ModeUser, Env{GOOS: "linux"}); err == nil {
		t.Fatal("no home dir must be an error")
	}
	if _, err := LayoutFor(ModeUser, Env{GOOS: "windows"}); err == nil {
		t.Fatal("no LOCALAPPDATA must be an error")
	}
}

func TestLayoutSystemKeepsToday(t *testing.T) {
	l, err := LayoutFor(ModeSystem, Env{GOOS: "linux"})
	if err != nil {
		t.Fatal(err)
	}
	if l.BinDir != "/opt/trellis/bin" || l.StateDir != "/var/lib/trellis/core" || l.PolicyDir != "/etc/trellis/policy" ||
		l.UnitDir != "/lib/systemd/system" || l.OwnerKeysPath != "/etc/trellis/owner-keys.json" || l.AuxEndpoint != "/run/trellis/core/aux.sock" {
		t.Fatalf("linux system layout drifted from today: %+v", l)
	}
	w, err := LayoutFor(ModeSystem, Env{GOOS: "windows", ProgramData: `C:\ProgramData`, ProgramFiles: `C:\Program Files`})
	if err != nil {
		t.Fatal(err)
	}
	if w.BinDir != `C:\Program Files\Trellis\bin` || w.StateDir != `C:\ProgramData\Trellis\core` || w.ServiceName != "TrellisBoot" {
		t.Fatalf("windows system layout drifted from today: %+v", w)
	}
}

func TestSystemdUserUnit(t *testing.T) {
	l, _ := LayoutFor(ModeUser, Env{GOOS: "linux", Home: "/home/ann", XDGRuntimeDir: "/run/user/1000"})
	u := SystemdUnit(l)
	for _, want := range []string{
		"ExecStart=/home/ann/.local/share/trellis/bin/trellis-boot run --bin-dir /home/ann/.local/share/trellis/bin --state-dir /home/ann/.local/share/trellis/core --owner-keys /home/ann/.config/trellis/owner-keys.json",
		"--ledger /home/ann/.local/share/trellis/core/ledger.db", "--policy /home/ann/.config/trellis/policy", "--socket /run/user/1000/trellis/aux.sock",
		"Type=notify", "WatchdogSec=30s", "Restart=always", "WantedBy=default.target",
	} {
		if !strings.Contains(u, want) {
			t.Errorf("user unit missing %q\n%s", want, u)
		}
	}
	for _, bad := range []string{"User=", "Group=", "StateDirectory=", "RuntimeDirectory=", "multi-user.target", "/etc/trellis", "/opt/trellis"} {
		if strings.Contains(u, bad) {
			t.Errorf("user unit must not contain %q (a --user manager cannot use it)\n%s", bad, u)
		}
	}
}

func TestUserServeArgsNameEveryPath(t *testing.T) {
	l, _ := LayoutFor(ModeUser, Env{GOOS: "linux", Home: "/home/ann"})
	got := strings.Join(l.ServeArgs(), " ")
	for _, want := range []string{"--core-config /home/ann/.config/trellis/core.toml", "--homes-dir /home/ann/.local/share/trellis/agents", "--workspaces-dir /home/ann/.local/share/trellis/ws", "--state-dir /home/ann/.local/share/trellis/core"} {
		if !strings.Contains(got, want) {
			t.Errorf("serve args lack %q: %s", want, got)
		}
	}
	s, _ := LayoutFor(ModeSystem, Env{GOOS: "linux"})
	if strings.Contains(strings.Join(s.ServeArgs(), " "), "--core-config") {
		t.Error("system mode keeps the compiled-in defaults")
	}
}

func TestSystemdSystemUnitMatchesPackagedOne(t *testing.T) {
	l, _ := LayoutFor(ModeSystem, Env{GOOS: "linux"})
	u := SystemdUnit(l)
	for _, want := range []string{"User=root", "WantedBy=multi-user.target", "ExecStart=/opt/trellis/bin/trellis-boot run --bin-dir /opt/trellis/bin --state-dir /var/lib/trellis/core", "RuntimeDirectory=trellis/core", "StateDirectory=trellis/core"} {
		if !strings.Contains(u, want) {
			t.Errorf("system unit missing %q\n%s", want, u)
		}
	}
}

func TestWindowsTaskXMLLogonAsUser(t *testing.T) {
	l, _ := LayoutFor(ModeUser, Env{GOOS: "windows", Home: `C:\Users\ann`, LocalAppData: `C:\Users\ann\AppData\Local`})
	x := WindowsTaskXML(l, `ANN-PC\ann`)
	for _, want := range []string{
		"<LogonTrigger>", "<UserId>ANN-PC\\ann</UserId>", "<LogonType>InteractiveToken</LogonType>", "<RunLevel>LeastPrivilege</RunLevel>",
		`<Command>C:\Users\ann\AppData\Local\Trellis\bin\trellis-boot.exe</Command>`, "--bin-dir", "--owner-keys", "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
		"<RestartOnFailure>", "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>", "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
	} {
		if !strings.Contains(x, want) {
			t.Errorf("task xml missing %q\n%s", want, x)
		}
	}
	for _, bad := range []string{"SYSTEM", "HighestAvailable", "S4U", "Password"} {
		if strings.Contains(x, bad) {
			t.Errorf("task xml must not contain %q: no SYSTEM, no elevation, no stored password\n%s", bad, x)
		}
	}
}

func TestWindowsTaskXMLEscapes(t *testing.T) {
	l, _ := LayoutFor(ModeUser, Env{GOOS: "windows", LocalAppData: `C:\Users\a&b\AppData\Local`})
	x := WindowsTaskXML(l, `PC\a&b`)
	if strings.Contains(x, "a&b") || !strings.Contains(x, "a&amp;b") {
		t.Fatalf("xml must escape &:\n%s", x)
	}
}

// fakeRunner records calls and answers from a script.
type fakeRunner struct {
	calls []string
	out   map[string]string
	fail  map[string]error
}

func (f *fakeRunner) Run(name string, args ...string) (string, error) {
	c := name + " " + strings.Join(args, " ")
	f.calls = append(f.calls, c)
	for k, e := range f.fail {
		if strings.HasPrefix(c, k) {
			return "", e
		}
	}
	for k, o := range f.out {
		if strings.HasPrefix(c, k) {
			return o, nil
		}
	}
	return "", nil
}

func TestSystemInstallRunningLinux(t *testing.T) {
	r := &fakeRunner{out: map[string]string{"systemctl is-active trellis-boot.service": "active\n"}}
	err := CheckNoRunningSystemInstall(Env{GOOS: "linux"}, r)
	if err == nil || !errors.Is(err, ErrSystemInstallRunning) {
		t.Fatalf("err = %v, want ErrSystemInstallRunning", err)
	}
	for _, want := range []string{"system", "already running", "--mode system"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("message %q lacks %q", err.Error(), want)
		}
	}
}

func TestSystemInstallNotRunningLinux(t *testing.T) {
	r := &fakeRunner{fail: map[string]error{"systemctl is-active": errors.New("exit status 3")}}
	if err := CheckNoRunningSystemInstall(Env{GOOS: "linux"}, r); err != nil {
		t.Fatalf("inactive system unit must not block: %v", err)
	}
	if err := CheckNoRunningSystemInstall(Env{GOOS: "linux"}, &fakeRunner{fail: map[string]error{"systemctl": errors.New("not found")}}); err != nil {
		t.Fatalf("no systemctl must not block: %v", err)
	}
}

func TestSystemInstallRunningWindows(t *testing.T) {
	r := &fakeRunner{out: map[string]string{"sc.exe query TrellisBoot": "SERVICE_NAME: TrellisBoot\n        STATE              : 4  RUNNING\n"}}
	if err := CheckNoRunningSystemInstall(Env{GOOS: "windows"}, r); !errors.Is(err, ErrSystemInstallRunning) {
		t.Fatalf("err = %v", err)
	}
	stopped := &fakeRunner{out: map[string]string{"sc.exe query TrellisBoot": "STATE              : 1  STOPPED\n"}}
	if err := CheckNoRunningSystemInstall(Env{GOOS: "windows"}, stopped); err != nil {
		t.Fatalf("stopped service must not block: %v", err)
	}
	missing := &fakeRunner{fail: map[string]error{"sc.exe": errors.New("exit status 1060")}}
	if err := CheckNoRunningSystemInstall(Env{GOOS: "windows"}, missing); err != nil {
		t.Fatalf("no service must not block: %v", err)
	}
}

func TestApplyUserLinuxWritesUnitAndEnables(t *testing.T) {
	dir := t.TempDir()
	l, _ := LayoutFor(ModeUser, Env{GOOS: "linux", Home: dir, XDGRuntimeDir: dir + "/run"})
	r := &fakeRunner{fail: map[string]error{"systemctl is-active": errors.New("inactive")}}
	if err := Apply(Env{GOOS: "linux", Home: dir}, l, ApplyOptions{Runner: r}); err != nil {
		t.Fatal(err)
	}
	b, err := readFile(l.UnitDir + "/trellis-boot.service")
	if err != nil || !strings.Contains(b, "WantedBy=default.target") {
		t.Fatalf("unit not written: %v %q", err, b)
	}
	joined := strings.Join(r.calls, "\n")
	for _, want := range []string{"systemctl --user daemon-reload", "systemctl --user enable --now trellis-boot.service"} {
		if !strings.Contains(joined, want) {
			t.Errorf("missing call %q in\n%s", want, joined)
		}
	}
	if strings.Contains(joined, "sudo") || strings.Contains(joined, "loginctl") {
		t.Errorf("install must not need admin or enable lingering by itself:\n%s", joined)
	}
}

func TestApplyRefusesBesideRunningSystemInstall(t *testing.T) {
	dir := t.TempDir()
	l, _ := LayoutFor(ModeUser, Env{GOOS: "linux", Home: dir})
	r := &fakeRunner{out: map[string]string{"systemctl is-active trellis-boot.service": "active\n"}}
	err := Apply(Env{GOOS: "linux", Home: dir}, l, ApplyOptions{Runner: r})
	if !errors.Is(err, ErrSystemInstallRunning) {
		t.Fatalf("err = %v", err)
	}
	if _, e := readFile(l.UnitDir + "/trellis-boot.service"); e == nil {
		t.Fatal("a refused install must write nothing")
	}
	for _, c := range r.calls {
		if strings.Contains(c, "enable") || strings.Contains(c, "daemon-reload") {
			t.Fatalf("a refused install must not touch systemd: %s", c)
		}
	}
}

func TestApplyUserWindowsRegistersTaskFromXML(t *testing.T) {
	dir := t.TempDir()
	e := Env{GOOS: "windows", LocalAppData: dir, UserName: `PC\ann`}
	l, _ := LayoutFor(ModeUser, e)
	r := &fakeRunner{fail: map[string]error{"sc.exe query": errors.New("1060")}}
	if err := Apply(e, l, ApplyOptions{Runner: r}); err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(r.calls, "\n")
	if !strings.Contains(joined, "schtasks.exe /Create /TN TrellisBoot-User /XML") || !strings.Contains(joined, "/F") {
		t.Fatalf("task not registered from XML:\n%s", joined)
	}
	if !strings.Contains(joined, "schtasks.exe /Run /TN TrellisBoot-User") {
		t.Fatalf("task not started now:\n%s", joined)
	}
	if strings.Contains(joined, "/RU") || strings.Contains(joined, "SYSTEM") || strings.Contains(joined, "sc.exe create") {
		t.Fatalf("user install must not use a service, /RU or SYSTEM:\n%s", joined)
	}
}

func TestApplyDryRunWritesNothing(t *testing.T) {
	dir := t.TempDir()
	l, _ := LayoutFor(ModeUser, Env{GOOS: "linux", Home: dir})
	r := &fakeRunner{fail: map[string]error{"systemctl is-active": errors.New("inactive")}}
	if err := Apply(Env{GOOS: "linux", Home: dir}, l, ApplyOptions{Runner: r, DryRun: true}); err != nil {
		t.Fatal(err)
	}
	if _, e := readFile(l.UnitDir + "/trellis-boot.service"); e == nil {
		t.Fatal("dry run wrote a unit")
	}
}

func TestRemoveUserLinux(t *testing.T) {
	dir := t.TempDir()
	e := Env{GOOS: "linux", Home: dir}
	l, _ := LayoutFor(ModeUser, e)
	r := &fakeRunner{fail: map[string]error{"systemctl is-active": errors.New("inactive")}}
	if err := Apply(e, l, ApplyOptions{Runner: r}); err != nil {
		t.Fatal(err)
	}
	r2 := &fakeRunner{}
	if err := Remove(e, l, r2); err != nil {
		t.Fatal(err)
	}
	if _, err := readFile(l.UnitDir + "/trellis-boot.service"); err == nil {
		t.Fatal("unit still there")
	}
	if !strings.Contains(strings.Join(r2.calls, "\n"), "systemctl --user disable --now trellis-boot.service") {
		t.Fatalf("calls: %v", r2.calls)
	}
}

func TestLingerHint(t *testing.T) {
	h := LingerHint("ann")
	if !strings.Contains(h, "sudo loginctl enable-linger ann") || !strings.Contains(h, "boot") {
		t.Fatalf("hint %q", h)
	}
}
