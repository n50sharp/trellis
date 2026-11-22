//go:build e2e && privileged

package e2e006_test

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
)

func TestUnit_ScanTCPPortsCancel(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancel()

	blockingDial := func(dctx context.Context, _, _ string) (net.Conn, error) {
		<-dctx.Done()
		return nil, dctx.Err()
	}
	done := make(chan portScanResult, 1)
	go func() {
		done <- scanTCPPorts(ctx, blockingDial, "127.0.0.1", 64, 5*time.Second)
	}()
	select {
	case res := <-done:
		if len(res.Open) != 0 {
			t.Fatalf("expected 0 open ports on cancelled scan, got %v", res.Open)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("scanTCPPorts hung after context cancellation")
	}
}

func TestUnit_ScanTCPPortsClassifiesOpenRefusedTimeout(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	openAddr := ln.Addr().String()
	_, openPortStr, _ := net.SplitHostPort(openAddr)
	openPort, _ := strconv.Atoi(openPortStr)

	closedLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedAddr := closedLn.Addr().String()
	_, closedPortStr, _ := net.SplitHostPort(closedAddr)
	closedPort, _ := strconv.Atoi(closedPortStr)
	_ = closedLn.Close()

	timeoutPort := 1
	if timeoutPort == openPort || timeoutPort == closedPort {
		timeoutPort = 2
	}

	dialer := func(ctx context.Context, network, addr string) (net.Conn, error) {
		_, pStr, _ := net.SplitHostPort(addr)
		p, _ := strconv.Atoi(pStr)
		switch p {
		case openPort:
			return (&net.Dialer{}).DialContext(ctx, network, openAddr)
		case closedPort:
			return (&net.Dialer{}).DialContext(ctx, network, closedAddr)
		case timeoutPort:
			return nil, context.DeadlineExceeded
		default:
			return nil, syscall.ECONNREFUSED
		}
	}

	res := scanTCPPorts(context.Background(), dialer, "127.0.0.1", 128, 2*time.Second)
	if res.Scanned != 65535 {
		t.Fatalf("Scanned = %d, want 65535", res.Scanned)
	}
	if len(res.Open) != 1 || res.Open[0] != openPort {
		t.Fatalf("Open = %v, want [%d]", res.Open, openPort)
	}
	if res.Timeouts != 1 {
		t.Fatalf("Timeouts = %d, want 1", res.Timeouts)
	}
	if res.Refused != 65533 {
		t.Fatalf("Refused = %d, want 65533", res.Refused)
	}
}

func TestUnit_VerifyScannerReachabilityAndNonVacuous(t *testing.T) {
	openLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer openLn.Close()
	go func() {
		for {
			c, err := openLn.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()

	closedLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedAddr := closedLn.Addr().String()
	_ = closedLn.Close()

	routeDial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, _, _ := net.SplitHostPort(addr)
		if host == "100.64.0.1" {
			return (&net.Dialer{}).DialContext(ctx, network, openLn.Addr().String())
		}
		return (&net.Dialer{}).DialContext(ctx, network, closedAddr)
	}
	if err := verifyScannerReachability(context.Background(), routeDial, "100.64.0.1", "100.64.0.2", 2*time.Second); err != nil {
		t.Fatalf("verifyScannerReachability failed on reachable loopback controls: %v", err)
	}

	aclDropDial := func(_ context.Context, _, _ string) (net.Conn, error) {
		return nil, context.DeadlineExceeded
	}
	if err := verifyScannerReachability(context.Background(), aclDropDial, "", "100.64.0.2", 200*time.Millisecond); err == nil {
		t.Fatal("verifyScannerReachability succeeded on ACL-dropped timeout dialer, want failure")
	}

	ovBlockedDial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, _, _ := net.SplitHostPort(addr)
		if host == "100.64.0.1" {
			return nil, errors.New("no route")
		}
		return (&net.Dialer{}).DialContext(ctx, network, closedAddr)
	}
	if err := verifyScannerReachability(context.Background(), ovBlockedDial, "100.64.0.1", "100.64.0.2", 2*time.Second); err == nil {
		t.Fatal("verifyScannerReachability succeeded when overlord positive control failed")
	}
}

func TestUnit_StartManagedCommandErrAndCoordEnsureOverlordNoPanic(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	p, err := startManagedCommandErr(exec.Command(exe, "-test.run=^$"))
	if err != nil {
		t.Fatalf("startManagedCommandErr: %v", err)
	}
	if waitErr, exited := p.waitExit(5 * time.Second); !exited || waitErr != nil {
		p.stop()
		t.Fatalf("waitExit = (%v, %v), want (nil, true)", waitErr, exited)
	}

	cs := &coordServer{
		trellisdExe: filepath.Join(t.TempDir(), "missing-trellisd"),
		policyDir:   t.TempDir(),
		overlordKey: filepath.Join(t.TempDir(), "key"),
		token:       "tok",
	}
	defer cs.cleanupAll()
	srv := httptest.NewServer(cs.handler())
	defer srv.Close()

	req, err := http.NewRequest(http.MethodPost, srv.URL+"/v1/ensure-overlord", strings.NewReader(`{"heartbeat_s":15}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer tok")
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatalf("POST /v1/ensure-overlord: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("POST /v1/ensure-overlord status = %d, want 500 (no panic)", resp.StatusCode)
	}
}

func TestUnit_CoordNilOverlordHandlers(t *testing.T) {
	cs := &coordServer{token: "tok"}
	srv := httptest.NewServer(cs.handler())
	defer srv.Close()

	paths := []string{
		"/v1/stop-overlord",
		"/v1/kill9-overlord",
		"/v1/start-overlord",
		"/v1/export-pin",
		"/v1/register-minion",
		"/v1/promote",
		"/v1/send-ping",
		"/v1/send-many-pings",
		"/v1/ledger",
		"/v1/sub-hello-start",
		"/v1/sub-hb-start",
	}
	for _, p := range paths {
		req, err := http.NewRequest(http.MethodPost, srv.URL+p, strings.NewReader(`{}`))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer tok")
		resp, err := srv.Client().Do(req)
		if err != nil {
			t.Fatalf("POST %s: %v", p, err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("POST %s status=%d, want 400", p, resp.StatusCode)
		}
	}
}

func TestUnit_OverlordHostMatches(t *testing.T) {
	cases := []struct {
		got  string
		want string
		ok   bool
	}{
		{"trellis-overlord-trellis-test-ov-1", "trellis-overlord-trellis-test-ov-1", true},
		{"trellis-overlord-trellis-test-ov-1.tail123.ts.net.", "trellis-test-ov-1", true},
		{"trellis-overlord-box1", "box1", true},
		{"trellis-overlord-trellis-test-box1", "box1", true},
		{"trellis-overlord-other", "box1", false},
		{"", "box1", false},
	}
	for _, tc := range cases {
		if got := overlordHostMatches(tc.got, tc.want); got != tc.ok {
			t.Fatalf("overlordHostMatches(%q, %q) = %v, want %v", tc.got, tc.want, got, tc.ok)
		}
	}
}

func TestUnit_S05_RefusesBadFrames(t *testing.T) {
	ovState := t.TempDir()
	ovLedDir := t.TempDir()
	w, err := ledger.Open(filepath.Join(ovLedDir, "ledger.db"), "n_ov")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	ovIdent, err := realm.CreateOnce(context.Background(), ovState, "n_ov", w)
	if err != nil {
		t.Fatal(err)
	}
	// Capture a real epoch-1 frame sealed with the real overlord key before promoting to epoch 2.
	ep1Env, err := ovIdent.Sealer()(envelope.Envelope{
		Kind:    "node.ping",
		Seq:     1,
		Payload: []byte(`{"nonce":"ep1"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if ep1Env.Epoch != 1 {
		t.Fatalf("epoch-1 frame got epoch %d, want 1", ep1Env.Epoch)
	}

	if next, err := ovIdent.Bump(); err != nil || next != 2 {
		t.Fatalf("Bump = (%d, %v), want (2, nil)", next, err)
	}

	fn := tailnet.NewFakeNet()
	ovNet := fn.AddNode(tailnet.Peer{Host: testHostname("u-s05ov"), Tags: []string{tailnet.TagOverlord}, Online: true})
	mnNet := fn.AddNode(tailnet.Peer{Host: testHostname("u-s05mn"), Tags: []string{tailnet.TagMinion}, Online: true})
	addr, _ := ovNet.Self().Addr()

	pinFile := filepath.Join(t.TempDir(), "pin.json")
	if err := realm.Export(pinFile, ovIdent, ovNet.Self().NodeKey, addr.String(), ovNet.Self().Host); err != nil {
		t.Fatal(err)
	}

	mnState := t.TempDir()
	if _, err := realm.Install(mnState, pinFile, false); err != nil {
		t.Fatal(err)
	}
	ps, err := realm.OpenPinStore(mnState)
	if err != nil {
		t.Fatal(err)
	}
	if highest, err := ps.Observe(2); err != nil || highest != 2 {
		t.Fatalf("Observe(2) = (%d, %v), want (2, nil)", highest, err)
	}
	// Re-open from disk to confirm highest epoch >= 2 persisted before verifying bad frames.
	ps, err = realm.OpenPinStore(mnState)
	if err != nil {
		t.Fatal(err)
	}

	verifyBadFramesViaJetStream(t, ps, ovNet, mnNet, ep1Env)
}

func TestUnit_SummarizeNodeDiagIncludesStatusLedgerTailAndRejects(t *testing.T) {
	st := &fleetd.Status{
		Role:     "minion",
		State:    fleetd.StateConnecting,
		Link:     "down",
		Rejected: map[string]uint64{"impostor": 2},
	}
	evs := []api.EventRecord{
		{Seq: 1, Kind: events.KindPeerRejected, Payload: json.RawMessage(`{"reason":"impostor","sender":"nodekey:x"}`)},
		{Seq: 2, Kind: events.KindRealmConflict, Payload: json.RawMessage(`{"what":"standby"}`)},
	}
	out := summarizeNodeDiag("s06mn", st, nil, evs, nil)
	for _, want := range []string{"diagnostics[s06mn]", "fleet.status:", `"link":"down"`, "reject_counters:", "reject_events (2):", "impostor", "realm_conflict", "ledger_tail (last 2 of 2):"} {
		if !strings.Contains(out, want) {
			t.Fatalf("diagnostics missing %q:\n%s", want, out)
		}
	}
}
