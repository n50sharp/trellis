// Tests for trellisd doctor aux, config, and warning-group checks
// (docs/spec/01-prd.md E05-S05, docs/spec/03-architecture.md section 3.3,
// docs/spec/05-design.md section 8).
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/release"
)

type testDoctorReport struct {
	OK     bool          `json:"ok"`
	Checks []doctorCheck `json:"checks"`
	Config *struct {
		Core struct {
			OK bool `json:"ok"`
		} `json:"core"`
		Aux struct {
			OK bool `json:"ok"`
		} `json:"aux"`
	} `json:"config"`
	Aux *struct {
		Reachable  bool `json:"reachable"`
		Ready      bool `json:"ready"`
		Background struct {
			Present bool     `json:"present"`
			State   string   `json:"state"`
			Issues  []string `json:"issues"`
		} `json:"background"`
		Warnings []struct {
			FP        string `json:"fp"`
			Level     string `json:"level"`
			Component string `json:"component"`
			Code      string `json:"code"`
			Count     int    `json:"count"`
		} `json:"warnings"`
	} `json:"aux"`
}

func startFakeAuxSocket(t *testing.T, onConn func(net.Conn)) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("unix domain socket test requires non-windows")
	}
	sockPath := filepath.Join(t.TempDir(), "aux.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatalf("listen unix %s: %v", sockPath, err)
	}

	var (
		mu    sync.Mutex
		conns []net.Conn
		wg    sync.WaitGroup
	)
	done := make(chan struct{})

	t.Cleanup(func() {
		close(done)
		_ = ln.Close()
		mu.Lock()
		for _, c := range conns {
			_ = c.Close()
		}
		mu.Unlock()
		wg.Wait()
	})

	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				select {
				case <-done:
					return
				default:
					return
				}
			}
			mu.Lock()
			conns = append(conns, c)
			mu.Unlock()

			wg.Add(1)
			go func(conn net.Conn) {
				defer wg.Done()
				defer conn.Close()
				onConn(conn)
			}(c)
		}
	}()

	return sockPath
}

func serveAuxJSONRPC(t *testing.T, handler func(method string, params json.RawMessage) any) string {
	t.Helper()
	return startFakeAuxSocket(t, func(conn net.Conn) {
		scanner := bufio.NewScanner(conn)
		scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		for scanner.Scan() {
			var req struct {
				ID     json.RawMessage `json:"id"`
				Method string          `json:"method"`
				Params json.RawMessage `json:"params"`
			}
			if err := json.Unmarshal(scanner.Bytes(), &req); err != nil {
				return
			}
			res := handler(req.Method, req.Params)
			resp := struct {
				JSONRPC string          `json:"jsonrpc"`
				ID      json.RawMessage `json:"id"`
				Result  any             `json:"result"`
			}{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result:  res,
			}
			b, err := json.Marshal(resp)
			if err != nil {
				return
			}
			if _, err := conn.Write(append(b, '\n')); err != nil {
				return
			}
		}
	})
}

func writeDoctorConfigFiles(t *testing.T, coreTOML, auxTOML string) (string, string) {
	t.Helper()
	dir := t.TempDir()
	corePath := filepath.Join(dir, "core.toml")
	auxPath := filepath.Join(dir, "aux.toml")
	if err := os.WriteFile(corePath, []byte(coreTOML), 0o600); err != nil {
		t.Fatalf("write core.toml: %v", err)
	}
	if err := os.WriteFile(auxPath, []byte(auxTOML), 0o600); err != nil {
		t.Fatalf("write aux.toml: %v", err)
	}
	return corePath, auxPath
}

func decodeDoctorReport(t *testing.T, raw []byte) testDoctorReport {
	t.Helper()
	var rep testDoctorReport
	if err := json.Unmarshal(raw, &rep); err != nil {
		t.Fatalf("unmarshal doctor JSON (%q): %v", string(raw), err)
	}
	return rep
}

func findDoctorCheck(rep testDoctorReport, name string) (doctorCheck, bool) {
	for _, c := range rep.Checks {
		if c.Name == name {
			return c, true
		}
	}
	return doctorCheck{}, false
}

const (
	validCoreTOML = "[budget]\ntimezone = \"UTC\"\nagent_daily_usd = 5.0\n"
	validAuxTOML  = "[memory]\nembedder = \"hash\"\n"
)

// doctorConfigCheck runs doctor with --aux-config auxDir and a socket nobody listens on, and returns its config check.
func doctorConfigCheck(t *testing.T, auxDir string) doctorCheck {
	t.Helper()
	corePath := filepath.Join(t.TempDir(), "core.toml")
	if err := os.WriteFile(corePath, []byte(validCoreTOML), 0o600); err != nil {
		t.Fatalf("write core.toml: %v", err)
	}
	var stdout, stderr bytes.Buffer
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	runDoctorWithDeps(ctx, []string{
		"--state-dir", t.TempDir(),
		"--core-config", corePath,
		"--aux-config", auxDir,
		"--aux-socket", filepath.Join(t.TempDir(), "none.sock"),
		"--json",
	}, &stdout, &stderr, baseDoctorDeps())
	cc, ok := findDoctorCheck(decodeDoctorReport(t, stdout.Bytes()), "config")
	if !ok {
		t.Fatalf("no config check (stderr=%q, stdout=%q)", stderr.String(), stdout.String())
	}
	return cc
}

func writeSettings(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

// v1.5.0: the settings file is auxiliary.toml, else aux.toml.
func TestDoctorAuxSettingsName(t *testing.T) {
	const badTOML = "[memory]\nembedder = \"bogus\"\n"

	t.Run("auxiliary.toml is read", func(t *testing.T) {
		dir := t.TempDir()
		writeSettings(t, filepath.Join(dir, "auxiliary.toml"), badTOML)
		cc := doctorConfigCheck(t, dir)
		if cc.OK || !strings.Contains(cc.Detail, filepath.Join(dir, "auxiliary.toml")) {
			t.Fatalf("config check must fail and name auxiliary.toml, got %+v", cc)
		}
	})

	t.Run("aux.toml alone is still read", func(t *testing.T) {
		dir := t.TempDir()
		writeSettings(t, filepath.Join(dir, "aux.toml"), badTOML)
		cc := doctorConfigCheck(t, dir)
		if cc.OK || !strings.Contains(cc.Detail, filepath.Join(dir, "aux.toml")) {
			t.Fatalf("config check must fail and name aux.toml, got %+v", cc)
		}
	})

	t.Run("with both, aux.toml is ignored", func(t *testing.T) {
		dir := t.TempDir()
		writeSettings(t, filepath.Join(dir, "auxiliary.toml"), validAuxTOML)
		writeSettings(t, filepath.Join(dir, "aux.toml"), badTOML)
		cc := doctorConfigCheck(t, dir)
		if !cc.OK || !strings.Contains(cc.Detail, "aux.toml is ignored") {
			t.Fatalf("config check must pass on auxiliary.toml and say aux.toml is ignored, got %+v", cc)
		}
	})
}

// v1.5.0: the Windows default is <ProgramData>\Trellis\auxconf; the old config\aux only when the new one is not there.
func TestDoctorAuxDefaultsWindows(t *testing.T) {
	newMachine := func(t *testing.T) string {
		pd := t.TempDir()
		t.Setenv("ProgramData", pd)
		t.Setenv("TRELLIS_AUX_CONFIG", "")
		return pd
	}

	t.Run("new machine", func(t *testing.T) {
		pd := newMachine(t)
		want := filepath.Join(pd, "Trellis", "auxconf", "auxiliary.toml")
		if got, explicit := resolveAuxConfigPath("", "windows"); got != want || explicit {
			t.Fatalf("got %q explicit=%v, want %q", got, explicit, want)
		}
	})

	t.Run("only the old folder", func(t *testing.T) {
		pd := newMachine(t)
		want := filepath.Join(pd, "Trellis", "config", "aux", "aux.toml")
		writeSettings(t, want, validAuxTOML)
		if got, explicit := resolveAuxConfigPath("", "windows"); got != want || explicit {
			t.Fatalf("got %q explicit=%v, want %q", got, explicit, want)
		}
	})
}

// v1.5.0: doctor's Linux defaults are the release's places (release/slots.go), not fixed aux paths.
func TestDoctorAuxDefaultsLinux(t *testing.T) {
	t.Run("settings file", func(t *testing.T) {
		t.Setenv("TRELLIS_AUX_CONFIG", "")
		dir := release.SystemPlaces("").Settings
		want := filepath.Join(dir, "auxiliary.toml")
		if old := filepath.Join(dir, "aux.toml"); !fileThere(want) && fileThere(old) {
			want = old
		}
		if got, explicit := resolveAuxConfigPath("", "linux"); got != want || explicit {
			t.Fatalf("got %q explicit=%v, want %q", got, explicit, want)
		}
	})

	t.Run("socket", func(t *testing.T) {
		t.Setenv("TRELLIS_AUX_SOCKET", "")
		want := filepath.Join(release.SystemPlaces("").Run, "aux.sock")
		if got, explicit := resolveAuxEndpoint("", "linux"); got != want || explicit {
			t.Fatalf("got %q explicit=%v, want %q", got, explicit, want)
		}
	})
}

func fileThere(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func TestDoctorAux(t *testing.T) {
	t.Run("ready gives ok", func(t *testing.T) {
		sockPath := serveAuxJSONRPC(t, func(method string, _ json.RawMessage) any {
			switch method {
			case "agent.list":
				return map[string]any{
					"agents": []map[string]any{
						{"agent": "overlord", "state": "running", "model": "claude-test", "sessions": 1},
						{"agent": "background", "state": "stopped", "model": "claude-test", "sessions": 0, "status": "sleeping · 0 waiting"},
					},
				}
			case "log.tail":
				return map[string]any{"lines": []any{}, "groups": []any{}}
			default:
				return map[string]any{}
			}
		})
		corePath, auxPath := writeDoctorConfigFiles(t, validCoreTOML, validAuxTOML)

		var stdout, stderr bytes.Buffer
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		code := runDoctorWithDeps(ctx, []string{
			"--state-dir", t.TempDir(),
			"--core-config", corePath,
			"--aux-config", auxPath,
			"--aux-socket", sockPath,
			"--json",
		}, &stdout, &stderr, baseDoctorDeps())

		if code != 0 {
			t.Fatalf("code = %d, want 0 (stderr=%q, stdout=%q)", code, stderr.String(), stdout.String())
		}
		rep := decodeDoctorReport(t, stdout.Bytes())
		if !rep.OK {
			t.Fatalf("expected ok=true, got false (checks=%+v)", rep.Checks)
		}
		if rep.Aux == nil {
			t.Fatalf("expected aux section in JSON, got nil")
		}
		if !rep.Aux.Reachable || !rep.Aux.Ready {
			t.Fatalf("expected aux reachable=true and ready=true, got %+v", rep.Aux)
		}
		if !rep.Aux.Background.Present || rep.Aux.Background.State != "sleeping" {
			t.Fatalf("expected background present=true state=sleeping, got %+v", rep.Aux.Background)
		}
	})

	t.Run("socket that accepts but never answers gives aux not ready and exit 1", func(t *testing.T) {
		block := make(chan struct{})
		sockPath := startFakeAuxSocket(t, func(conn net.Conn) {
			<-block
		})
		t.Cleanup(func() { close(block) })
		corePath, auxPath := writeDoctorConfigFiles(t, validCoreTOML, validAuxTOML)

		deps := baseDoctorDeps()
		deps.auxTimeout = 150 * time.Millisecond

		var stdout, stderr bytes.Buffer
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		code := runDoctorWithDeps(ctx, []string{
			"--state-dir", t.TempDir(),
			"--core-config", corePath,
			"--aux-config", auxPath,
			"--aux-socket", sockPath,
			"--json",
		}, &stdout, &stderr, deps)

		if code != 1 {
			t.Fatalf("code = %d, want 1 (stderr=%q, stdout=%q)", code, stderr.String(), stdout.String())
		}
		rep := decodeDoctorReport(t, stdout.Bytes())
		if rep.OK {
			t.Fatalf("expected ok=false, got true")
		}
		if rep.Aux == nil {
			t.Fatalf("expected aux section in JSON, got nil")
		}
		if !rep.Aux.Reachable || rep.Aux.Ready {
			t.Fatalf("expected aux reachable=true and ready=false, got %+v", rep.Aux)
		}
		hc, ok := findDoctorCheck(rep, "aux_health")
		if !ok || !hc.OK {
			t.Fatalf("expected aux_health check ok=true, got found=%v %+v", ok, hc)
		}
		rc, ok := findDoctorCheck(rep, "aux_ready")
		if !ok || rc.OK || !strings.Contains(strings.ToLower(rc.Detail), "aux not ready") {
			t.Fatalf("expected aux_ready check ok=false containing 'aux not ready', got found=%v %+v", ok, rc)
		}
		if !strings.Contains(strings.ToLower(stderr.String()), "aux not ready") {
			t.Fatalf("expected stderr to mention 'aux not ready', got %q", stderr.String())
		}
	})

	t.Run("agents list without background row is an error", func(t *testing.T) {
		sockPath := serveAuxJSONRPC(t, func(method string, _ json.RawMessage) any {
			switch method {
			case "agent.list":
				return map[string]any{
					"agents": []map[string]any{
						{"agent": "coder", "state": "running", "model": "claude", "sessions": 1},
					},
				}
			case "log.tail":
				return map[string]any{"lines": []any{}, "groups": []any{}}
			default:
				return map[string]any{}
			}
		})
		corePath, auxPath := writeDoctorConfigFiles(t, validCoreTOML, validAuxTOML)

		var stdout, stderr bytes.Buffer
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		code := runDoctorWithDeps(ctx, []string{
			"--state-dir", t.TempDir(),
			"--core-config", corePath,
			"--aux-config", auxPath,
			"--aux-socket", sockPath,
			"--json",
		}, &stdout, &stderr, baseDoctorDeps())

		if code != 1 {
			t.Fatalf("code = %d, want 1 (stderr=%q, stdout=%q)", code, stderr.String(), stdout.String())
		}
		rep := decodeDoctorReport(t, stdout.Bytes())
		if rep.OK {
			t.Fatalf("expected ok=false, got true")
		}
		if rep.Aux == nil {
			t.Fatalf("expected aux section in JSON, got nil")
		}
		if !rep.Aux.Ready {
			t.Fatalf("expected aux.ready=true, got false")
		}
		if rep.Aux.Background.Present {
			t.Fatalf("expected aux.background.present=false, got true (%+v)", rep.Aux.Background)
		}
		ac, ok := findDoctorCheck(rep, "agents")
		if !ok || ac.OK || !strings.Contains(strings.ToLower(ac.Detail), "background") {
			t.Fatalf("expected agents check ok=false mentioning 'background', got found=%v %+v", ok, ac)
		}
	})

	t.Run("background state running and issues", func(t *testing.T) {
		runCase := func(state, status string) (int, testDoctorReport, string) {
			sockPath := serveAuxJSONRPC(t, func(method string, _ json.RawMessage) any {
				switch method {
				case "agent.list":
					return map[string]any{
						"agents": []map[string]any{
							{"agent": "overlord", "state": "running", "model": "claude-test", "sessions": 1},
							{"agent": "background", "state": state, "model": "claude-test", "sessions": 0, "status": status},
						},
					}
				case "log.tail":
					return map[string]any{"lines": []any{}, "groups": []any{}}
				default:
					return map[string]any{}
				}
			})
			corePath, auxPath := writeDoctorConfigFiles(t, validCoreTOML, validAuxTOML)

			var stdout, stderr bytes.Buffer
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			code := runDoctorWithDeps(ctx, []string{
				"--state-dir", t.TempDir(),
				"--core-config", corePath,
				"--aux-config", auxPath,
				"--aux-socket", sockPath,
				"--json",
			}, &stdout, &stderr, baseDoctorDeps())

			if len(stdout.Bytes()) == 0 {
				t.Fatalf("empty stdout (code=%d, stderr=%q)", code, stderr.String())
			}
			return code, decodeDoctorReport(t, stdout.Bytes()), stderr.String()
		}

		code, repRunning, errOut := runCase("running", "working · 1 waiting")
		if code != 0 || !repRunning.OK {
			t.Fatalf("running case: code=%d ok=%v stderr=%q", code, repRunning.OK, errOut)
		}
		if repRunning.Aux == nil || !repRunning.Aux.Background.Present || repRunning.Aux.Background.State != "running" {
			t.Fatalf("expected background state=running, got %+v", repRunning.Aux)
		}

		_, repIssues, _ := runCase("stopped", "sleeping · 0 waiting · curator has not run since 2026-12-09 03:00")
		if repIssues.Aux == nil || !repIssues.Aux.Background.Present || repIssues.Aux.Background.State != "issues" {
			t.Fatalf("expected background state=issues, got %+v", repIssues.Aux)
		}
		if len(repIssues.Aux.Background.Issues) != 1 {
			t.Fatalf("expected 1 background issue, got %+v", repIssues.Aux.Background.Issues)
		}
	})

	t.Run("bad config names file and line", func(t *testing.T) {
		newReadySock := func() string {
			return serveAuxJSONRPC(t, func(method string, _ json.RawMessage) any {
				switch method {
				case "agent.list":
					return map[string]any{
						"agents": []map[string]any{
							{"agent": "overlord", "state": "running", "model": "claude-test", "sessions": 1},
							{"agent": "background", "state": "stopped", "model": "claude-test", "sessions": 0, "status": "sleeping · 0 waiting"},
						},
					}
				case "log.tail":
					return map[string]any{"lines": []any{}, "groups": []any{}}
				default:
					return map[string]any{}
				}
			})
		}

		t.Run("bad core.toml", func(t *testing.T) {
			sockPath := newReadySock()
			badCore := "[budget]\ntimezone = \"UTC\"\nbad_line_without_equals\n"
			corePath, auxPath := writeDoctorConfigFiles(t, badCore, validAuxTOML)

			var stdout, stderr bytes.Buffer
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			code := runDoctorWithDeps(ctx, []string{
				"--state-dir", t.TempDir(),
				"--core-config", corePath,
				"--aux-config", auxPath,
				"--aux-socket", sockPath,
				"--json",
			}, &stdout, &stderr, baseDoctorDeps())

			if code != 1 {
				t.Fatalf("code = %d, want 1 (stderr=%q, stdout=%q)", code, stderr.String(), stdout.String())
			}
			rep := decodeDoctorReport(t, stdout.Bytes())
			if rep.OK {
				t.Fatalf("expected ok=false, got true")
			}
			if rep.Config == nil || rep.Config.Core.OK {
				t.Fatalf("expected config.core.ok=false, got %+v", rep.Config)
			}
			cc, ok := findDoctorCheck(rep, "config")
			if !ok || cc.OK {
				t.Fatalf("expected config check ok=false, got found=%v %+v", ok, cc)
			}
			if !strings.Contains(cc.Detail, "core.toml") || (!strings.Contains(cc.Detail, "line 3") && !strings.Contains(cc.Detail, ":3")) {
				t.Fatalf("config detail %q must contain 'core.toml' and line 3", cc.Detail)
			}
		})

		t.Run("bad aux.toml embedder on line 2", func(t *testing.T) {
			sockPath := newReadySock()
			badAux := "[memory]\nembedder = \"bogus\"\n"
			corePath, auxPath := writeDoctorConfigFiles(t, validCoreTOML, badAux)

			var stdout, stderr bytes.Buffer
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			code := runDoctorWithDeps(ctx, []string{
				"--state-dir", t.TempDir(),
				"--core-config", corePath,
				"--aux-config", auxPath,
				"--aux-socket", sockPath,
				"--json",
			}, &stdout, &stderr, baseDoctorDeps())

			if code != 1 {
				t.Fatalf("code = %d, want 1 (stderr=%q, stdout=%q)", code, stderr.String(), stdout.String())
			}
			rep := decodeDoctorReport(t, stdout.Bytes())
			if rep.OK {
				t.Fatalf("expected ok=false, got true")
			}
			if rep.Config == nil || rep.Config.Aux.OK {
				t.Fatalf("expected config.aux.ok=false, got %+v", rep.Config)
			}
			cc, ok := findDoctorCheck(rep, "config")
			if !ok || cc.OK {
				t.Fatalf("expected config check ok=false, got found=%v %+v", ok, cc)
			}
			if !strings.Contains(cc.Detail, "aux.toml") || (!strings.Contains(cc.Detail, "line 2") && !strings.Contains(cc.Detail, ":2")) {
				t.Fatalf("config detail %q must contain 'aux.toml' and line 2", cc.Detail)
			}
		})

		t.Run("bad aux.toml syntax on line 3", func(t *testing.T) {
			sockPath := newReadySock()
			badAux := "[memory]\nembedder = \"hash\"\nbad_line_without_equals\n"
			corePath, auxPath := writeDoctorConfigFiles(t, validCoreTOML, badAux)

			var stdout, stderr bytes.Buffer
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			code := runDoctorWithDeps(ctx, []string{
				"--state-dir", t.TempDir(),
				"--core-config", corePath,
				"--aux-config", auxPath,
				"--aux-socket", sockPath,
				"--json",
			}, &stdout, &stderr, baseDoctorDeps())

			if code != 1 {
				t.Fatalf("code = %d, want 1 (stderr=%q, stdout=%q)", code, stderr.String(), stdout.String())
			}
			rep := decodeDoctorReport(t, stdout.Bytes())
			if rep.OK {
				t.Fatalf("expected ok=false, got true")
			}
			if rep.Config == nil || rep.Config.Aux.OK {
				t.Fatalf("expected config.aux.ok=false, got %+v", rep.Config)
			}
			cc, ok := findDoctorCheck(rep, "config")
			if !ok || cc.OK {
				t.Fatalf("expected config check ok=false, got found=%v %+v", ok, cc)
			}
			if !strings.Contains(cc.Detail, "aux.toml") || (!strings.Contains(cc.Detail, "line 3") && !strings.Contains(cc.Detail, ":3")) {
				t.Fatalf("config detail %q must contain 'aux.toml' and line 3", cc.Detail)
			}
		})
	})

	t.Run("json holds all checks and top 5 warning groups", func(t *testing.T) {
		counts := []int{2, 40, 5, 19, 1, 8, 3}
		groups := make([]map[string]any, 0, len(counts))
		for i, n := range counts {
			groups = append(groups, map[string]any{
				"fp":        fmt.Sprintf("fp-%d", i),
				"level":     "warn",
				"component": "fleet",
				"code":      fmt.Sprintf("E_WARN_%d", i),
				"count":     n,
				"first_at":  "2026-12-10T01:00:00Z",
				"last_at":   "2026-12-10T02:00:00Z",
				"sample": map[string]any{
					"ts":    "2026-12-10T02:00:00Z",
					"level": "warn",
					"msg":   fmt.Sprintf("fleet.warn_%d", i),
				},
			})
		}

		sockPath := serveAuxJSONRPC(t, func(method string, params json.RawMessage) any {
			switch method {
			case "agent.list":
				return map[string]any{
					"agents": []map[string]any{
						{"agent": "overlord", "state": "running", "model": "claude-test", "sessions": 1},
						{"agent": "background", "state": "stopped", "model": "claude-test", "sessions": 0, "status": "sleeping · 0 waiting"},
					},
				}
			case "log.tail":
				var p struct {
					Grouped bool `json:"grouped"`
				}
				_ = json.Unmarshal(params, &p)
				if !p.Grouped {
					t.Errorf("expected log.tail grouped=true, got params=%s", string(params))
				}
				return map[string]any{"lines": []any{}, "groups": groups}
			default:
				return map[string]any{}
			}
		})
		corePath, auxPath := writeDoctorConfigFiles(t, validCoreTOML, validAuxTOML)

		var stdout, stderr bytes.Buffer
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		code := runDoctorWithDeps(ctx, []string{
			"--state-dir", t.TempDir(),
			"--core-config", corePath,
			"--aux-config", auxPath,
			"--aux-socket", sockPath,
			"--json",
		}, &stdout, &stderr, baseDoctorDeps())

		if code != 0 {
			t.Fatalf("code = %d, want 0 (stderr=%q, stdout=%q)", code, stderr.String(), stdout.String())
		}
		rep := decodeDoctorReport(t, stdout.Bytes())
		if !rep.OK {
			t.Fatalf("expected ok=true, got false (checks=%+v)", rep.Checks)
		}
		if rep.Aux == nil {
			t.Fatalf("expected aux section in JSON, got nil")
		}
		wantCounts := []int{40, 19, 8, 5, 3}
		if len(rep.Aux.Warnings) != len(wantCounts) {
			t.Fatalf("len(aux.warnings) = %d, want %d (%+v)", len(rep.Aux.Warnings), len(wantCounts), rep.Aux.Warnings)
		}
		for i, want := range wantCounts {
			if rep.Aux.Warnings[i].Count != want {
				t.Fatalf("aux.warnings[%d].count = %d, want %d (all=%+v)", i, rep.Aux.Warnings[i].Count, want, rep.Aux.Warnings)
			}
		}

		wantChecks := []string{"disk", "loopback", "clock", "config", "aux_health", "aux_ready", "agents", "warnings"}
		for _, name := range wantChecks {
			if _, ok := findDoctorCheck(rep, name); !ok {
				t.Fatalf("missing check %q in checks=%+v", name, rep.Checks)
			}
		}
	})

	t.Run("log.tail method not found still exits 0 with warnings ok", func(t *testing.T) {
		sockPath := startFakeAuxSocket(t, func(conn net.Conn) {
			scanner := bufio.NewScanner(conn)
			scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
			for scanner.Scan() {
				var req struct {
					ID     json.RawMessage `json:"id"`
					Method string          `json:"method"`
				}
				if err := json.Unmarshal(scanner.Bytes(), &req); err != nil {
					return
				}
				var payload any
				if req.Method == "log.tail" {
					payload = struct {
						JSONRPC string          `json:"jsonrpc"`
						ID      json.RawMessage `json:"id"`
						Error   map[string]any  `json:"error"`
					}{
						JSONRPC: "2.0",
						ID:      req.ID,
						Error: map[string]any{
							"code":    -32601,
							"message": "Method not found",
						},
					}
				} else {
					payload = struct {
						JSONRPC string          `json:"jsonrpc"`
						ID      json.RawMessage `json:"id"`
						Result  any             `json:"result"`
					}{
						JSONRPC: "2.0",
						ID:      req.ID,
						Result: map[string]any{
							"agents": []map[string]any{
								{"agent": "overlord", "state": "running", "model": "claude-test", "sessions": 1},
								{"agent": "background", "state": "stopped", "model": "claude-test", "sessions": 0, "status": "sleeping · 0 waiting"},
							},
						},
					}
				}
				b, err := json.Marshal(payload)
				if err != nil {
					return
				}
				if _, err := conn.Write(append(b, '\n')); err != nil {
					return
				}
			}
		})
		corePath, auxPath := writeDoctorConfigFiles(t, validCoreTOML, validAuxTOML)

		var stdout, stderr bytes.Buffer
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		code := runDoctorWithDeps(ctx, []string{
			"--state-dir", t.TempDir(),
			"--core-config", corePath,
			"--aux-config", auxPath,
			"--aux-socket", sockPath,
			"--json",
		}, &stdout, &stderr, baseDoctorDeps())

		if code != 0 {
			t.Fatalf("code = %d, want 0 (stderr=%q, stdout=%q)", code, stderr.String(), stdout.String())
		}
		rep := decodeDoctorReport(t, stdout.Bytes())
		if !rep.OK {
			t.Fatalf("expected ok=true, got false (checks=%+v)", rep.Checks)
		}
		wc, ok := findDoctorCheck(rep, "warnings")
		if !ok || !wc.OK {
			t.Fatalf("expected warnings check ok=true, got found=%v %+v", ok, wc)
		}
	})

	t.Run("aux-config directory resolves aux.toml and names file and line on error", func(t *testing.T) {
		sockPath := serveAuxJSONRPC(t, func(method string, _ json.RawMessage) any {
			switch method {
			case "agent.list":
				return map[string]any{
					"agents": []map[string]any{
						{"agent": "overlord", "state": "running", "model": "claude-test", "sessions": 1},
						{"agent": "background", "state": "stopped", "model": "claude-test", "sessions": 0, "status": "sleeping · 0 waiting"},
					},
				}
			case "log.tail":
				return map[string]any{"lines": []any{}, "groups": []any{}}
			default:
				return map[string]any{}
			}
		})
		coreDir := t.TempDir()
		corePath := filepath.Join(coreDir, "core.toml")
		if err := os.WriteFile(corePath, []byte(validCoreTOML), 0o600); err != nil {
			t.Fatalf("write core.toml: %v", err)
		}
		auxDir := t.TempDir()
		auxFile := filepath.Join(auxDir, "aux.toml")
		if err := os.WriteFile(auxFile, []byte("[memory]\nembedder = \"bogus\"\n"), 0o600); err != nil {
			t.Fatalf("write aux.toml: %v", err)
		}

		var stdout, stderr bytes.Buffer
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		code := runDoctorWithDeps(ctx, []string{
			"--state-dir", t.TempDir(),
			"--core-config", corePath,
			"--aux-config", auxDir,
			"--aux-socket", sockPath,
			"--json",
		}, &stdout, &stderr, baseDoctorDeps())

		if code != 1 {
			t.Fatalf("code = %d, want 1 (stderr=%q, stdout=%q)", code, stderr.String(), stdout.String())
		}
		rep := decodeDoctorReport(t, stdout.Bytes())
		if rep.OK {
			t.Fatalf("expected ok=false, got true")
		}
		if rep.Config == nil || rep.Config.Aux.OK {
			t.Fatalf("expected config.aux.ok=false, got %+v", rep.Config)
		}
		cc, ok := findDoctorCheck(rep, "config")
		if !ok || cc.OK {
			t.Fatalf("expected config check ok=false, got found=%v %+v", ok, cc)
		}
		if !strings.Contains(cc.Detail, auxFile) || (!strings.Contains(cc.Detail, "line 2") && !strings.Contains(cc.Detail, ":2")) {
			t.Fatalf("config detail %q must contain %q and line 2", cc.Detail, auxFile)
		}
	})
}
