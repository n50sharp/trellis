package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/supervisor"
	"trellis.dev/core/internal/telemetry"
)

var ctlTestPipeSeq atomic.Uint64

func testCtlEndpoint(t *testing.T) (flagName string, ep string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		return "--pipe", fmt.Sprintf(`\\.\pipe\trellis-test-ctl-%d-%d`, os.Getpid(), ctlTestPipeSeq.Add(1))
	}
	dir, err := os.MkdirTemp("/tmp", "tr-ctl-*")
	if err != nil {
		dir, err = os.MkdirTemp("", "tr-ctl-*")
		if err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return "--socket", filepath.Join(dir, "core.sock")
}

func buildTestAuxBundle(t *testing.T, dir, version string, priv ed25519.PrivateKey) (string, []byte) {
	t.Helper()
	bDir := filepath.Join(dir, "bundle-"+version)
	if err := os.MkdirAll(bDir, 0o755); err != nil {
		t.Fatal(err)
	}
	payload := []byte("console.log('" + version + "');\n")
	if err := os.WriteFile(filepath.Join(bDir, "aux.js"), payload, 0o644); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(payload)
	mBytes, err := json.Marshal(release.Manifest{
		V:       1,
		Kind:    release.BundleKindAux,
		Version: version,
		Files: []release.ManifestFile{{
			Path:   "aux.js",
			SHA256: "sha256:" + hex.EncodeToString(sum[:]),
			Size:   int64(len(payload)),
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bDir, release.ManifestFileName), mBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	sig, err := envelope.SignArtifact(envelope.ArtifactSig{
		V:       1,
		Kind:    release.BundleKindAux,
		Name:    "trellis-aux",
		Version: version,
		Expires: time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339),
	}, mBytes, "k1", priv)
	if err != nil {
		t.Fatal(err)
	}
	sigBytes, err := json.Marshal(sig)
	if err != nil {
		t.Fatal(err)
	}
	return bDir, sigBytes
}

func TestCtlOpsWithAuxStopped(t *testing.T) {
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })

	tmp := t.TempDir()
	stateDir := filepath.Join(tmp, "core")
	releaseRoot := filepath.Join(tmp, "releases")
	blobsDir := filepath.Join(stateDir, "blobs")
	ledgerPath := filepath.Join(stateDir, "ledger.db")
	homesDir := filepath.Join(tmp, "agents")
	wsDir := filepath.Join(tmp, "ws")
	archiveDir := filepath.Join(tmp, "archive")

	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}

	// Prepare release root with two slots: slot a active/LKG (v1.0.0), slot b in probation (v1.1.0).
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	wSetup, err := ledger.Open(ledgerPath, "n-ctl01")
	if err != nil {
		t.Fatal(err)
	}
	rmgr, err := release.NewManager(release.Config{
		Root:              releaseRoot,
		Ledger:            wSetup,
		PinnedKey:         pub,
		PinnedKeyID:       "k1",
		ProbationDuration: time.Millisecond,
	})
	if err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	b1, s1 := buildTestAuxBundle(t, tmp, "1.0.0", priv)
	if err := rmgr.Stage(b1, s1); err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	if err := rmgr.Activate(); err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	time.Sleep(5 * time.Millisecond)
	if err := rmgr.Healthy(); err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	b2, s2 := buildTestAuxBundle(t, tmp, "1.1.0", priv)
	if err := rmgr.Stage(b2, s2); err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	if err := rmgr.Activate(); err != nil {
		_ = wSetup.Close()
		t.Fatal(err)
	}
	if err := wSetup.Close(); err != nil {
		t.Fatal(err)
	}

	// 1. Offline ctl status (core socket down -> "core": "unreachable").
	epFlag, ep := testCtlEndpoint(t)
	var out, errBuf bytes.Buffer
	code := run([]string{
		"ctl", "status",
		"--release-root", releaseRoot,
		"--state-dir", stateDir,
		"--homes-dir", homesDir,
		"--workspaces-dir", wsDir,
		"--archive-dir", archiveDir,
		epFlag, ep,
	}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("offline ctl status code=%d stderr=%q", code, errBuf.String())
	}
	var offlineSt struct {
		Core    string        `json:"core"`
		Release release.State `json:"release"`
		Stop    stop.Status   `json:"stop"`
	}
	if err := json.Unmarshal(out.Bytes(), &offlineSt); err != nil {
		t.Fatalf("unmarshal offline ctl status %q: %v", out.String(), err)
	}
	if offlineSt.Core != "unreachable" || offlineSt.Release.Current != release.SlotB {
		t.Fatalf("offline ctl status = %+v", offlineSt)
	}

	// 2. ctl rollback (while core stopped, ledger free) flips current back to slot a.
	out.Reset()
	errBuf.Reset()
	code = run([]string{
		"ctl", "rollback",
		"--release-root", releaseRoot,
		"--state-dir", stateDir,
	}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("ctl rollback code=%d stderr=%q", code, errBuf.String())
	}
	stAfterRB, err := release.ReadStatus(releaseRoot)
	if err != nil {
		t.Fatal(err)
	}
	if stAfterRB.Current != release.SlotA || stAfterRB.Slots.B.Status != release.SlotQuarantined {
		t.Fatalf("release after rollback = %+v", stAfterRB)
	}

	// 3. ctl stop --kill-inflight writes stop.json directly (no core API, no aux).
	out.Reset()
	errBuf.Reset()
	code = run([]string{"ctl", "stop", "--state-dir", stateDir, "--kill-inflight"}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("ctl stop code=%d stderr=%q", code, errBuf.String())
	}
	stopStore, err := stop.NewStore(stop.Config{StateDir: stateDir})
	if err != nil {
		t.Fatal(err)
	}
	if err := stopStore.Guard(); err == nil {
		t.Fatal("stopStore.Guard() = nil after ctl stop")
	}

	// 4. supervisor.Launcher with Gate=stopStore.Guard returns E_STOPPED before starting anything.
	launcher := supervisor.NewLauncher()
	launcher.Gate = stopStore.Guard
	_, lErr := launcher.Launch(context.Background(), supervisor.Spec{
		Principal: "agent:coder",
		Kind:      supervisor.KindAgent,
		OSUser:    "nobody",
		Exe:       "/nonexistent/binary",
	})
	var eErr *errs.Error
	if !errors.As(lErr, &eErr) || eErr.Code != errs.E_STOPPED {
		t.Fatalf("Launcher.Launch while stopped = %v, want E_STOPPED", lErr)
	}

	// 5. ctl stop --clear removes stop.json directly.
	out.Reset()
	errBuf.Reset()
	code = run([]string{"ctl", "stop", "--state-dir", stateDir, "--clear"}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("ctl stop --clear code=%d stderr=%q", code, errBuf.String())
	}
	if err := stopStore.Guard(); err != nil {
		t.Fatalf("stopStore.Guard() after --clear = %v", err)
	}

	// 6. Start an in-process core API (no aux) on temp socket/pipe, then test ctl status & ctl flight-recorder.
	wCore, err := ledger.Open(ledgerPath, "n-ctl01")
	if err != nil {
		t.Fatal(err)
	}
	defer wCore.Close()

	rec := telemetry.NewRecorder(telemetry.Config{})
	rec.Record("core", "in-process core ready")
	rec.Record("aux", "last aux stderr line")

	bs, err := blob.New(blobsDir)
	if err != nil {
		t.Fatal(err)
	}

	srv := &api.Server{
		Ledger:    wCore,
		Stop:      stopStore,
		Recorder:  rec,
		Blobs:     bs,
		Principal: func(api.Peer) (string, error) { return "admin", nil },
		NodeID:    "n-ctl01",
	}
	ln, err := api.Listen(ep)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	srvDone := make(chan error, 1)
	go func() { srvDone <- srv.Serve(ctx, ln) }()
	defer func() {
		cancel()
		_ = ln.Close()
		<-srvDone
	}()

	// Online ctl status returns ledger_head from core API.
	out.Reset()
	errBuf.Reset()
	code = run([]string{
		"ctl", "status",
		"--release-root", releaseRoot,
		"--state-dir", stateDir,
		"--homes-dir", homesDir,
		"--workspaces-dir", wsDir,
		"--archive-dir", archiveDir,
		epFlag, ep,
	}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("online ctl status code=%d stderr=%q", code, errBuf.String())
	}
	var onlineSt struct {
		Core       string                `json:"core"`
		LedgerHead *api.LedgerHeadResult `json:"ledger_head"`
		Agents     []any                 `json:"agents"`
	}
	if err := json.Unmarshal(out.Bytes(), &onlineSt); err != nil {
		t.Fatalf("unmarshal online ctl status %q: %v", out.String(), err)
	}
	if onlineSt.LedgerHead == nil || onlineSt.LedgerHead.Seq == 0 || onlineSt.Agents == nil {
		t.Fatalf("online ctl status = %+v", onlineSt)
	}

	// ctl flight-recorder --out writes JSONL from core API + blob store.
	frOut := filepath.Join(tmp, "flight.jsonl")
	out.Reset()
	errBuf.Reset()
	code = run([]string{
		"ctl", "flight-recorder",
		"--state-dir", stateDir,
		epFlag, ep,
		"--out", frOut,
	}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("ctl flight-recorder code=%d stderr=%q", code, errBuf.String())
	}
	frBytes, err := os.ReadFile(frOut)
	if err != nil {
		t.Fatal(err)
	}
	frText := string(frBytes)
	if !strings.Contains(frText, "in-process core ready") || !strings.Contains(frText, "last aux stderr line") {
		t.Fatalf("flight recorder file = %q, missing entries", frText)
	}

	// ctl stop while core is running works without touching locked ledger.
	out.Reset()
	errBuf.Reset()
	code = run([]string{"ctl", "stop", "--state-dir", stateDir}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("ctl stop while core up code=%d stderr=%q", code, errBuf.String())
	}
	if err := stopStore.Guard(); err == nil {
		t.Fatal("stopStore.Guard() = nil after ctl stop while core up")
	}
}

func TestCtlQuarantineCommand(t *testing.T) {
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })

	tmp := t.TempDir()
	stateDir := filepath.Join(tmp, "core")
	releaseRoot := filepath.Join(tmp, "releases")
	ledgerPath := filepath.Join(stateDir, "ledger.db")
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	w, err := ledger.Open(ledgerPath, "n-q01")
	if err != nil {
		t.Fatal(err)
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		_ = w.Close()
		t.Fatal(err)
	}
	mgr, err := release.NewManager(release.Config{
		Root:        releaseRoot,
		Ledger:      w,
		PinnedKey:   pub,
		PinnedKeyID: "k1",
	})
	if err != nil {
		_ = w.Close()
		t.Fatal(err)
	}
	b1, s1 := buildTestAuxBundle(t, tmp, "1.0.0", priv)
	if err := mgr.Stage(b1, s1); err != nil {
		_ = w.Close()
		t.Fatal(err)
	}
	if err := mgr.Activate(); err != nil {
		_ = w.Close()
		t.Fatal(err)
	}
	_ = w.Close()

	var out, errBuf bytes.Buffer
	code := run([]string{
		"ctl", "quarantine",
		"--release-root", releaseRoot,
		"--state-dir", stateDir,
		"b",
	}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("ctl quarantine b code=%d stderr=%q", code, errBuf.String())
	}
	st, err := release.ReadStatus(releaseRoot)
	if err != nil {
		t.Fatal(err)
	}
	if st.Slots.B.Status != release.SlotQuarantined {
		t.Fatalf("slot b status = %s, want quarantined", st.Slots.B.Status)
	}

	// Ledger recorded release.quarantined.
	wCheck, err := ledger.Open(ledgerPath, "n-q01")
	if err != nil {
		t.Fatal(err)
	}
	defer wCheck.Close()
	evs, err := wCheck.Read(1, 0)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, ev := range evs {
		if ev.Kind == events.KindReleaseQuarantined {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected %s event in ledger", events.KindReleaseQuarantined)
	}
}

func TestServeWiresStopWatchAndFlightRecorder(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("unix socket serve integration test runs on linux")
	}

	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })

	sockDir, err := os.MkdirTemp("/tmp", "tr-srv-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })

	tmp := t.TempDir()
	stateDir := filepath.Join(tmp, "core")
	ledgerPath := filepath.Join(stateDir, "ledger.db")
	sockPath := filepath.Join(sockDir, "core.sock")
	policyDir := filepath.Join("..", "..", "..", "policy")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var srvOut, srvErr bytes.Buffer
	codeCh := make(chan int, 1)
	go func() {
		codeCh <- runContext(ctx, []string{
			"serve",
			"--ledger", ledgerPath,
			"--socket", sockPath,
			"--policy", policyDir,
			"--state-dir", stateDir,
		}, &srvOut, &srvErr)
	}()

	deadline := time.Now().Add(1500 * time.Millisecond)
	for {
		if _, err := os.Stat(sockPath); err == nil {
			break
		}
		if time.Now().After(deadline) {
			cancel()
			t.Fatalf("socket %s did not appear (stderr=%q)", sockPath, srvErr.String())
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Write stop file directly via ctl stop while serve is running.
	var out, errBuf bytes.Buffer
	if code := run([]string{"ctl", "stop", "--state-dir", stateDir, "--kill-inflight"}, &out, &errBuf); code != 0 {
		t.Fatalf("ctl stop code=%d stderr=%q", code, errBuf.String())
	}

	// Wait for Watch inside serve to record the stop state change into the flight recorder.
	frDeadline := time.Now().Add(1500 * time.Millisecond)
	var frText string
	for {
		out.Reset()
		errBuf.Reset()
		if code := run([]string{"ctl", "flight-recorder", "--state-dir", stateDir, "--socket", sockPath}, &out, &errBuf); code != 0 {
			t.Fatalf("ctl flight-recorder code=%d stderr=%q", code, errBuf.String())
		}
		frText = out.String()
		if strings.Contains(frText, "stop state changed local=true") {
			break
		}
		if time.Now().After(frDeadline) {
			t.Fatalf("flight recorder did not observe stop Watch change within 1.5s: %q", frText)
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !strings.Contains(frText, "trellisd serve starting") {
		t.Fatalf("flight recorder missing startup entry: %q", frText)
	}

	cancel()
	select {
	case code := <-codeCh:
		if code != 0 {
			t.Fatalf("serve exit=%d stderr=%q", code, srvErr.String())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("serve did not exit on cancel")
	}
}
