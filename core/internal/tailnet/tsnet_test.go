package tailnet

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"tailscale.com/client/local"
	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
	"tailscale.com/types/views"

	"trellis.dev/core/internal/errs"
)

func TestNewTSNetConfigErrors(t *testing.T) {
	if _, err := NewTSNet(Config{}); err == nil {
		t.Fatalf("expected error for missing StateDir")
	}

	// StateDir points to a regular file -> cannot create <StateDir>/tailnet.
	tmp := t.TempDir()
	fileAsDir := filepath.Join(tmp, "not-a-dir")
	if err := os.WriteFile(fileAsDir, []byte("x"), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	if _, err := NewTSNet(Config{StateDir: fileAsDir}); err == nil {
		t.Fatalf("expected error when StateDir is a file")
	}

	// Unreadable (missing) auth key file.
	stateDir := filepath.Join(tmp, "state")
	if _, err := NewTSNet(Config{
		StateDir: stateDir,
		AuthKey:  filepath.Join(tmp, "missing.key"),
	}); err == nil {
		t.Fatalf("expected error for missing auth key file")
	}

	// Empty auth key file.
	emptyKey := filepath.Join(tmp, "empty.key")
	if err := os.WriteFile(emptyKey, []byte("  \n\t "), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	if _, err := NewTSNet(Config{
		StateDir: stateDir,
		AuthKey:  emptyKey,
	}); err == nil {
		t.Fatalf("expected error for empty auth key file")
	}
}

func TestNewTSNetValidAndLogRedaction(t *testing.T) {
	tmp := t.TempDir()
	stateDir := filepath.Join(tmp, "core-state")
	fakeKey := "tskey-auth-fake-secret-do-not-log-99999"
	keyFile := filepath.Join(tmp, "authkey")
	if err := os.WriteFile(keyFile, []byte(fakeKey+"\n"), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}

	node, err := NewTSNet(Config{
		StateDir:   stateDir,
		Hostname:   "trellis-m-test",
		AuthKey:    keyFile,
		Ephemeral:  true,
		ControlURL: "https://control.example.invalid",
	})
	if err != nil {
		t.Fatalf("NewTSNet: %v", err)
	}

	wantDir := filepath.Join(stateDir, "tailnet")
	if node.Dir() != wantDir {
		t.Fatalf("Dir() = %q, want %q", node.Dir(), wantDir)
	}
	if info, err := os.Stat(wantDir); err != nil || !info.IsDir() {
		t.Fatalf("tailnet dir not created: err=%v", err)
	}

	// Unstarted methods fail cleanly without calling tsnet.Up.
	ctx := context.Background()
	if _, err := node.Peers(ctx); !hasErrCode(err, errs.E_UNAVAILABLE) {
		t.Fatalf("Peers before Start err = %v, want %s", err, errs.E_UNAVAILABLE)
	}
	if _, err := node.WhoIs(ctx, "100.64.0.1:4222"); !hasErrCode(err, errs.E_UNAVAILABLE) {
		t.Fatalf("WhoIs before Start err = %v, want %s", err, errs.E_UNAVAILABLE)
	}
	if _, err := node.Dial(ctx, "tcp", "100.64.0.1:4222"); !hasErrCode(err, errs.E_UNAVAILABLE) {
		t.Fatalf("Dial before Start err = %v, want %s", err, errs.E_UNAVAILABLE)
	}
	if _, err := node.Listen("tcp", ":4222"); !hasErrCode(err, errs.E_UNAVAILABLE) {
		t.Fatalf("Listen before Start err = %v, want %s", err, errs.E_UNAVAILABLE)
	}

	// Verify Logf and UserLogf scrub the fake auth key and keep ring bounded.
	node.srv.Logf("registering with authkey=%s\n", fakeKey)
	node.srv.UserLogf("auth key %s accepted", fakeKey)
	for _, line := range node.Logs() {
		if strings.Contains(line, fakeKey) {
			t.Fatalf("log line leaked auth key: %q", line)
		}
		if !strings.Contains(line, "[REDACTED]") {
			t.Fatalf("expected [REDACTED] in scrubbed log line, got %q", line)
		}
	}

	if err := node.Close(); err != nil {
		t.Fatalf("Close before Start: %v", err)
	}
	if _, err := node.Peers(ctx); !hasErrCode(err, errs.E_STOPPED) {
		t.Fatalf("Peers after Close err = %v, want %s", err, errs.E_STOPPED)
	}
}

func TestLogRingBounded(t *testing.T) {
	fakeKey := "secret-key-xyz"
	r := NewLogRing(3, fakeKey)
	for i := range 5 {
		r.Logf("msg %d key=%s", i, fakeKey)
	}
	got := r.Lines()
	want := []string{
		"msg 2 key=[REDACTED]",
		"msg 3 key=[REDACTED]",
		"msg 4 key=[REDACTED]",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("Lines() = %v, want %v", got, want)
	}
}

func TestPeerConversions(t *testing.T) {
	k := key.NewNode().Public()
	ip := netip.MustParseAddr("100.64.0.42")
	tags := views.SliceOf([]string{TagOverlord})
	ps := &ipnstate.PeerStatus{
		PublicKey:    k,
		HostName:     "trellis-overlord-1",
		DNSName:      "trellis-overlord-1.tail.ts.net.",
		OS:           "linux",
		TailscaleIPs: []netip.Addr{ip},
		Tags:         &tags,
		Online:       true,
	}
	got := peerFromStatus(ps)
	if got.NodeKey != k.String() || got.Host != "trellis-overlord-1" || !got.Online || got.OS != "linux" {
		t.Fatalf("peerFromStatus = %+v", got)
	}
	if !got.HasTag(TagOverlord) {
		t.Fatalf("expected tag %s, got %v", TagOverlord, got.Tags)
	}
	if len(got.Addrs) != 1 || got.Addrs[0] != ip {
		t.Fatalf("Addrs = %v, want [%v]", got.Addrs, ip)
	}

	online := false
	node := &tailcfg.Node{
		Key:       k,
		Name:      "trellis-m-win.tail.ts.net.",
		Addresses: []netip.Prefix{netip.PrefixFrom(ip, 32)},
		Tags:      []string{TagMinion},
		Online:    &online,
		Hostinfo:  (&tailcfg.Hostinfo{Hostname: "trellis-m-win", OS: "windows"}).View(),
	}
	gotNode := peerFromNode(node)
	if gotNode.NodeKey != k.String() || gotNode.Host != "trellis-m-win" || gotNode.OS != "windows" || gotNode.Online {
		t.Fatalf("peerFromNode = %+v", gotNode)
	}
	if !gotNode.HasTag(TagMinion) {
		t.Fatalf("expected tag %s, got %v", TagMinion, gotNode.Tags)
	}
}

func hasErrCode(err error, code string) bool {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Code == code
	}
	return fmt.Sprint(err) == code
}

type stubTSNetBackend struct {
	upCalls    int
	upErrs     []error
	lcErrs     []error
	closeCalls int
	status     *ipnstate.Status
}

func (s *stubTSNetBackend) Up(context.Context) (*ipnstate.Status, error) {
	s.upCalls++
	if len(s.upErrs) > 0 {
		err := s.upErrs[0]
		s.upErrs = s.upErrs[1:]
		if err != nil {
			return nil, err
		}
	}
	return s.status, nil
}

func (s *stubTSNetBackend) LocalClient() (*local.Client, error) {
	if len(s.lcErrs) > 0 {
		err := s.lcErrs[0]
		s.lcErrs = s.lcErrs[1:]
		if err != nil {
			return nil, err
		}
	}
	return &local.Client{}, nil
}

func (s *stubTSNetBackend) Dial(context.Context, string, string) (net.Conn, error) {
	return nil, errors.New("unused")
}
func (s *stubTSNetBackend) Listen(string, string) (net.Listener, error) {
	return nil, errors.New("unused")
}
func (s *stubTSNetBackend) ListenTLS(string, string) (net.Listener, error) {
	return nil, errors.New("unused")
}
func (s *stubTSNetBackend) Close() error { s.closeCalls++; return nil }

func TestTSNetStartRetryAfterFailure(t *testing.T) {
	node, err := NewTSNet(Config{StateDir: t.TempDir(), Hostname: "trellis-retry"})
	if err != nil {
		t.Fatalf("NewTSNet: %v", err)
	}
	ip := netip.MustParseAddr("100.64.0.7")
	stub := &stubTSNetBackend{
		upErrs: []error{context.DeadlineExceeded, nil, nil},
		lcErrs: []error{errors.New("local client not ready"), nil},
		status: &ipnstate.Status{TailscaleIPs: []netip.Addr{ip}},
	}
	node.backend = stub

	ctx := context.Background()
	// Attempt 1: Up fails.
	if err := node.Start(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Start #1 err = %v, want DeadlineExceeded", err)
	}
	if _, err := node.Peers(ctx); !hasErrCode(err, errs.E_UNAVAILABLE) {
		t.Fatalf("Peers after failed Start #1 = %v, want %s", err, errs.E_UNAVAILABLE)
	}

	// Attempt 2: Up succeeds, LocalClient fails.
	if err := node.Start(ctx); err == nil {
		t.Fatalf("expected Start #2 to fail on LocalClient")
	}
	if _, err := node.Peers(ctx); !hasErrCode(err, errs.E_UNAVAILABLE) {
		t.Fatalf("Peers after failed Start #2 = %v, want %s", err, errs.E_UNAVAILABLE)
	}

	// Attempt 3: succeeds and populates Self.
	if err := node.Start(ctx); err != nil {
		t.Fatalf("Start #3 unexpected err: %v", err)
	}
	if stub.upCalls != 3 {
		t.Fatalf("upCalls = %d, want 3", stub.upCalls)
	}
	if got := node.Self(); len(got.Addrs) != 1 || got.Addrs[0] != ip {
		t.Fatalf("Self() = %+v, want addr %v", got, ip)
	}

	// Attempt 4: already started -> no-op.
	if err := node.Start(ctx); err != nil {
		t.Fatalf("Start #4 unexpected err: %v", err)
	}
	if stub.upCalls != 3 {
		t.Fatalf("upCalls after idempotent Start = %d, want 3", stub.upCalls)
	}

	if err := node.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if stub.closeCalls != 1 {
		t.Fatalf("closeCalls = %d, want 1", stub.closeCalls)
	}

	// Close after a failed Start (never reached started=true) must still close backend.
	node2, err := NewTSNet(Config{StateDir: t.TempDir(), Hostname: "trellis-fail-close"})
	if err != nil {
		t.Fatalf("NewTSNet: %v", err)
	}
	stub2 := &stubTSNetBackend{upErrs: []error{context.Canceled}}
	node2.backend = stub2
	if err := node2.Start(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("node2 Start err = %v", err)
	}
	if err := node2.Close(); err != nil {
		t.Fatalf("node2 Close: %v", err)
	}
	if stub2.closeCalls != 1 {
		t.Fatalf("stub2 closeCalls = %d, want 1", stub2.closeCalls)
	}
}

func TestTSNetWhoIsLogin(t *testing.T) {
	node, err := NewTSNet(Config{StateDir: t.TempDir(), Hostname: "trellis-whois"})
	if err != nil {
		t.Fatalf("NewTSNet: %v", err)
	}
	ctx := context.Background()
	if _, _, err := node.WhoIsLogin(ctx, "100.64.0.9:1234"); !hasErrCode(err, errs.E_UNAVAILABLE) {
		t.Fatalf("WhoIsLogin before Start err = %v, want %s", err, errs.E_UNAVAILABLE)
	}

	k := key.NewNode().Public()
	ip := netip.MustParseAddr("100.64.0.9")
	var respDoc apitype.WhoIsResponse
	apiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/localapi/v0/whois" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(respDoc)
	}))
	defer apiSrv.Close()

	node.backend = &stubTSNetBackend{status: &ipnstate.Status{TailscaleIPs: []netip.Addr{ip}}}
	if err := node.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	node.mu.Lock()
	node.lc = &local.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "tcp", apiSrv.Listener.Addr().String())
		},
	}}
	node.mu.Unlock()

	respDoc = apitype.WhoIsResponse{
		Node: &tailcfg.Node{
			Key:       k,
			Name:      "laptop.tail.ts.net.",
			Addresses: []netip.Prefix{netip.PrefixFrom(ip, 32)},
			Hostinfo:  (&tailcfg.Hostinfo{Hostname: "laptop", OS: "linux"}).View(),
		},
		UserProfile: &tailcfg.UserProfile{LoginName: "cheng@example.com"},
	}
	p, login, err := node.WhoIsLogin(ctx, "100.64.0.9:1234")
	if err != nil {
		t.Fatalf("WhoIsLogin: %v", err)
	}
	if p.NodeKey != k.String() || p.Host != "laptop" || login != "cheng@example.com" {
		t.Fatalf("got (%+v, %q)", p, login)
	}
	pw, err := node.WhoIs(ctx, "100.64.0.9:1234")
	if err != nil || pw.NodeKey != p.NodeKey || pw.Host != p.Host {
		t.Fatalf("WhoIs = (%+v, %v), want %+v", pw, err, p)
	}

	respDoc = apitype.WhoIsResponse{Node: respDoc.Node}
	if _, login, err := node.WhoIsLogin(ctx, "100.64.0.9:1234"); err != nil || login != "" {
		t.Fatalf("nil UserProfile: login=%q err=%v", login, err)
	}
	respDoc = apitype.WhoIsResponse{}
	if _, _, err := node.WhoIsLogin(ctx, "100.64.0.9:1234"); !hasErrCode(err, errs.E_NOT_FOUND) {
		t.Fatalf("empty Node err = %v, want %s", err, errs.E_NOT_FOUND)
	}

	_ = node.Close()
	if _, _, err := node.WhoIsLogin(ctx, "100.64.0.9:1234"); !hasErrCode(err, errs.E_STOPPED) {
		t.Fatalf("WhoIsLogin after Close err = %v, want %s", err, errs.E_STOPPED)
	}
}

// The sealed rejoin key. A node whose control record is gone (ephemeral node dropped while the machine
// was off the network) must log in again with the key it kept, after the pending key file is deleted.
func TestTSNetKeepsRejoinKeyAndReusesItAfterPendingFileIsGone(t *testing.T) {
	state := t.TempDir()
	keyFile := filepath.Join(t.TempDir(), "authkey")
	const secret = "tskey-auth-SECRETVALUE123"
	if err := os.WriteFile(keyFile, []byte(secret+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := Config{StateDir: state, Hostname: "trellis-m-x", AuthKey: keyFile}
	n, err := NewTSNet(cfg)
	if err != nil {
		t.Fatal(err)
	}
	stub := &stubTSNetBackend{status: &ipnstate.Status{TailscaleIPs: []netip.Addr{netip.MustParseAddr("100.64.0.9")}}}
	n.backend = stub
	if err := n.Start(context.Background()); err != nil {
		t.Fatalf("start: %v", err)
	}
	p := filepath.Join(n.Dir(), "rejoin.key")
	b, err := os.ReadFile(p)
	if err != nil || strings.TrimSpace(string(b)) != secret {
		t.Fatalf("rejoin key not kept: %v %q", err, b)
	}
	if runtime.GOOS != "windows" {
		if fi, _ := os.Stat(p); fi.Mode().Perm() != 0o600 {
			t.Fatalf("rejoin key mode %v", fi.Mode().Perm())
		}
	}
	for _, l := range n.Logs() {
		if strings.Contains(l, secret) {
			t.Fatalf("auth key leaked into logs: %q", l)
		}
	}
	// the installed core deletes the pending file; the tailnet state says logged in; control dropped the node
	_ = os.Remove(keyFile)
	if err := os.WriteFile(filepath.Join(n.Dir(), "tailscaled.state"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	n2, err := NewTSNet(cfg)
	if err != nil {
		t.Fatalf("restart without pending key: %v", err)
	}
	if n2.srv.AuthKey != secret {
		t.Fatal("restarted node did not pick up the kept key")
	}
}
