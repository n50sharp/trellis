//go:build e2e && privileged

// Offline unit tests for core/e2e/e2e008 helpers (run under `scripts/e2e008.sh --dry` with zero root,
// zero tailnet keys, and zero network). Optional browser smoke check runs only when TRELLIS_TEST_CHROME is set.
package e2e008_test

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestUnit_CanvasStreamParserAndPerfStats(t *testing.T) {
	var wire bytes.Buffer
	writeMsg := func(hdr map[string]any, body []byte) {
		if len(body) > 0 {
			hdr["body_len"] = len(body)
		}
		hb, err := json.Marshal(hdr)
		if err != nil {
			t.Fatal(err)
		}
		var lenBuf [4]byte
		binary.BigEndian.PutUint32(lenBuf[:], uint32(len(hb)))
		wire.Write(lenBuf[:])
		wire.Write(hb)
		wire.Write(body)
	}

	writeMsg(map[string]any{"kind": "live.frame", "pane_id": "p-1", "seq": 1, "ts": "2026-11-23T12:00:00Z"}, []byte("jpeg-1"))
	writeMsg(map[string]any{"kind": "live.overlay", "pane_id": "p-1", "seq": 2, "overlay": map[string]any{"item": "action", "event_id": "ev-1"}}, nil)

	sr := newCanvasStreamReader(&wire)
	m1, err := sr.Next()
	if err != nil || m1.Header["kind"] != "live.frame" || string(m1.Body) != "jpeg-1" {
		t.Fatalf("first message = (%+v, %v)", m1, err)
	}
	m2, err := sr.Next()
	if err != nil || m2.Header["kind"] != "live.overlay" || len(m2.Body) != 0 {
		t.Fatalf("second message = (%+v, %v)", m2, err)
	}

	base := time.Unix(1700000000, 0)
	var rec []time.Time
	for sec := 0; sec < 5; sec++ {
		for f := 0; f < 10; f++ {
			rec = append(rec, base.Add(time.Duration(sec)*time.Second+time.Duration(f)*90*time.Millisecond))
		}
	}
	ages := []float64{120, 180, 240, 300, 420}
	st := computeStreamPerfStats(rec, ages, 5*time.Second)
	if st.Frames != 50 || st.MedianFPS != 10 || st.MedianAgeMS != 240 || st.P95AgeMS != 420 {
		t.Fatalf("unexpected perf stats: %+v", st)
	}

	outPath := filepath.Join(t.TempDir(), "docs", "e2e008-linux.txt")
	if err := appendScenario4Metrics(outPath, st); err != nil {
		t.Fatalf("appendScenario4Metrics: %v", err)
	}
	b, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), "median_fps=10.00") || !strings.Contains(string(b), "median_age_ms=240.0") {
		t.Fatalf("unexpected metrics file content: %s", string(b))
	}
}

func TestUnit_StageAuxBundle008IncludesPaneAndCanvasStatic(t *testing.T) {
	nodeExe, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not on PATH")
	}
	auxDir := t.TempDir()
	pkgs := []string{"aux-node", "agent-runtime", "cli", "scheduler", "checkpoints", "aux-sdk", "fleet", "mission", "pane", "canvas", "tools", "skills", "memory", "context"}
	for _, pkg := range pkgs {
		pkgDir := filepath.Join(auxDir, "packages", pkg)
		if err := os.MkdirAll(filepath.Join(pkgDir, "src"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(pkgDir, "package.json"), []byte(`{"name":"@trellis/`+pkg+`","type":"module","main":"./src/index.ts"}`), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(pkgDir, "src", "index.ts"), []byte(`export const ok: boolean = true;`+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(auxDir, "packages", "aux-node", "src", "main.ts"), []byte(`export const main: number = 1;`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(auxDir, "packages", "pane", "src", "pane.ts"), []byte(`export const pane: number = 1;`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(auxDir, "packages", "canvas", "static"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(auxDir, "packages", "canvas", "static", "index.html"), []byte("<!doctype html>\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(auxDir, "packages", "canvas", "static", "app.mjs"), []byte("export {};\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	dst := filepath.Join(t.TempDir(), "bundle")
	priv := mustGenKey(t)
	_, sig := stageAuxBundle008(t, auxDir, dst, "8.0.0-unit", priv, nodeExe)
	if len(sig) == 0 {
		t.Fatal("empty signature")
	}
	for _, rel := range []string{
		"packages/aux-node/src/main.ts",
		"packages/pane/src/pane.ts",
		"packages/canvas/src/index.ts",
		"packages/canvas/static/index.html",
		"packages/canvas/static/app.mjs",
		"node_modules/@trellis/pane/src/index.js",
		"node_modules/@trellis/canvas/src/index.js",
		"node_modules/@trellis/canvas/static/index.html",
	} {
		if _, err := os.Stat(filepath.Join(dst, rel)); err != nil {
			t.Fatalf("staged bundle missing %s: %v", rel, err)
		}
	}
}

func TestUnit_UnsignedLiveNATSDroppedAndCounted(t *testing.T) {
	verifyUnsignedLiveNATSDroppedAndCounted(t)
}

func TestUnit_RedactAndSnapshotRefHelpers(t *testing.T) {
	raw := "curl -fsSL http://ov:4443/get/install.sh && sh /tmp/install.sh t7.eyJhdXRoa2V5Ijoic2VjcmV0In0"
	red := redactInstallLine(raw)
	if strings.Contains(red, "eyJhdXRoa2V5") || !strings.Contains(red, "t7.<REDACTED>") {
		t.Fatalf("redactInstallLine failed: %s", red)
	}
	snap := `<untrusted source="pane">
[e1] searchbox "Search"
[e2] button "Search"
[e3] link "Order #1001 — Widget Pro"
[e4] button "Delete order"
</untrusted>`
	if got := extractSnapshotRef(snap, "searchbox", "Search"); got != "e1" {
		t.Fatalf("extractSnapshotRef searchbox = %q, want e1", got)
	}
	if got := extractSnapshotRef(snap, "button", "Delete order"); got != "e4" {
		t.Fatalf("extractSnapshotRef delete = %q, want e4", got)
	}
	if got := extractPaneID("pane p-01JABC123 open on http://10.0.0.5:8080, lease agent"); got != "p-01JABC123" {
		t.Fatalf("extractPaneID = %q", got)
	}
}

func TestUnit_ChromeSmokeOptional(t *testing.T) {
	bin := strings.TrimSpace(os.Getenv("TRELLIS_TEST_CHROME"))
	if bin == "" {
		t.Skip("TRELLIS_TEST_CHROME not set; skipping real browser check")
	}
	out, err := exec.Command(bin, "--headless", "--no-sandbox", "--version").CombinedOutput()
	if err != nil {
		t.Fatalf("TRELLIS_TEST_CHROME %s --version: %v\n%s", bin, err, string(out))
	}
}
