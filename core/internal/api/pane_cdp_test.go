package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net"
	"os"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

type testPipePair struct {
	w        *os.File
	r        *os.File
	done     chan struct{}
	stopOnce sync.Once
	mu       sync.Mutex
	attached bool
}

func (p *testPipePair) Read(b []byte) (int, error)        { return p.r.Read(b) }
func (p *testPipePair) Write(b []byte) (int, error)       { return p.w.Write(b) }
func (p *testPipePair) SetReadDeadline(t time.Time) error { return p.r.SetReadDeadline(t) }
func (p *testPipePair) Close() error {
	p.stopOnce.Do(func() { close(p.done) })
	_ = p.w.Close()
	return p.r.Close()
}

func newTestPaneServer(t *testing.T, principal string) (*Server, *testPipePair, func()) {
	t.Helper()
	inR, inW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = inR.Close()
		_ = inW.Close()
		_ = outR.Close()
		_ = outW.Close()
	})
	pair := &testPipePair{w: inW, r: outR, done: make(chan struct{})}

	// Fake child reading NUL-delimited CDP messages on fd3 (inR) and echoing them on fd4 (outW).
	go func() {
		defer outW.Close()
		r := bufio.NewReader(inR)
		for {
			msg, err := r.ReadBytes(0)
			if len(msg) > 0 {
				if _, werr := outW.Write(msg); werr != nil {
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()

	s := &Server{Principal: func(Peer) (string, error) { return principal, nil }}
	RegisterPaneCDP(s, func(paneID string) (*PaneCDPSession, *errs.Error) {
		if paneID != "l-pane-1" {
			return nil, errs.New(errs.E_NOT_FOUND, "pane not found")
		}
		pair.mu.Lock()
		defer pair.mu.Unlock()
		select {
		case <-pair.done:
			return nil, errs.New(errs.E_NOT_FOUND, "pane exited")
		default:
		}
		if pair.attached {
			return nil, errs.New(errs.E_CONFLICT, "pane.cdp already attached")
		}
		pair.attached = true
		return &PaneCDPSession{
			Pipe: pair,
			Done: pair.done,
			Release: func() {
				pair.mu.Lock()
				pair.attached = false
				pair.mu.Unlock()
			},
		}, nil
	})
	stop := func() { _ = pair.Close() }
	return s, pair, stop
}

func dialPaneCDP(t *testing.T, s *Server, req string) (net.Conn, *bufio.Reader, string, <-chan struct{}) {
	t.Helper()
	c, done := serveOne(t, s)
	go func() { _, _ = c.Write([]byte(req)) }()
	r := bufio.NewReader(c)
	line, err := r.ReadString('\n')
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	return c, r, line, done
}

func TestPaneCDPAuxOnlyAndValidation(t *testing.T) {
	for _, p := range []string{"agent:coder", "admin"} {
		s, _, _ := newTestPaneServer(t, p)
		c, _, line, done := dialPaneCDP(t, s, `{"jsonrpc":"2.0","id":1,"method":"pane.cdp","params":{"pane_id":"l-pane-1"}}`+"\n")
		_ = c.Close()
		<-done
		if !bytes.Contains([]byte(line), []byte(errs.E_FORBIDDEN)) {
			t.Fatalf("principal %q got %s, want E_FORBIDDEN", p, line)
		}
	}
	s, _, _ := newTestPaneServer(t, "aux")
	for _, bad := range []string{
		`{"jsonrpc":"2.0","id":1,"method":"pane.cdp"}` + "\n",
		`{"jsonrpc":"2.0","id":1,"method":"pane.cdp","params":{}}` + "\n",
		`{"jsonrpc":"2.0","id":1,"method":"pane.cdp","params":{"pane_id":"l-pane-1","extra":1}}` + "\n",
	} {
		c, _, line, done := dialPaneCDP(t, s, bad)
		_ = c.Close()
		<-done
		if !bytes.Contains([]byte(line), []byte(errs.E_BAD_REQUEST)) {
			t.Fatalf("bad req %s -> %s, want E_BAD_REQUEST", bad, line)
		}
	}
	c, _, line, done := dialPaneCDP(t, s, `{"jsonrpc":"2.0","id":1,"method":"pane.cdp","params":{"pane_id":"missing"}}`+"\n")
	_ = c.Close()
	<-done
	if !bytes.Contains([]byte(line), []byte(errs.E_NOT_FOUND)) {
		t.Fatalf("missing pane -> %s, want E_NOT_FOUND", line)
	}
}

func TestPaneCDPRelayRoundTripConflictAndStop(t *testing.T) {
	s, _, stop := newTestPaneServer(t, "aux")
	// Send request and first NUL-delimited CDP frame in one write to exercise buffered takeover.
	firstMsg := `{"id":1,"method":"Browser.getVersion"}` + "\x00"
	c1, r1, line1, done1 := dialPaneCDP(t, s, `{"jsonrpc":"2.0","id":1,"method":"pane.cdp","params":{"pane_id":"l-pane-1"}}`+"\n"+firstMsg)
	var okResp struct {
		Result OKResult        `json:"result"`
		Error  json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal([]byte(line1), &okResp); err != nil || !okResp.Result.OK || okResp.Error != nil {
		t.Fatalf("attach response = %q (%v)", line1, err)
	}
	got1, err := r1.ReadBytes(0)
	if err != nil || string(got1) != firstMsg {
		t.Fatalf("echo1 = (%q, %v), want %q", got1, err, firstMsg)
	}

	// Second concurrent attachment gets E_CONFLICT.
	c2, _, line2, done2 := dialPaneCDP(t, s, `{"jsonrpc":"2.0","id":2,"method":"pane.cdp","params":{"pane_id":"l-pane-1"}}`+"\n")
	if !bytes.Contains([]byte(line2), []byte(errs.E_CONFLICT)) {
		t.Fatalf("second attach = %s, want E_CONFLICT", line2)
	}
	_ = c2.Close()
	<-done2

	// Disconnect first client; re-attach should succeed.
	_ = c1.Close()
	<-done1

	c3, r3, line3, done3 := dialPaneCDP(t, s, `{"jsonrpc":"2.0","id":3,"method":"pane.cdp","params":{"pane_id":"l-pane-1"}}`+"\n")
	if !bytes.Contains([]byte(line3), []byte(`"ok":true`)) {
		t.Fatalf("reattach = %s, want ok:true", line3)
	}
	secondMsg := `{"id":2,"method":"Page.navigate","params":{"url":"https://shop.example"}}` + "\x00"
	if _, err := c3.Write([]byte(secondMsg)); err != nil {
		t.Fatal(err)
	}
	got2, err := r3.ReadBytes(0)
	if err != nil || string(got2) != secondMsg {
		t.Fatalf("echo2 = (%q, %v), want %q", got2, err, secondMsg)
	}

	// Cut on stop / process exit.
	stopped := make(chan struct{})
	go func() {
		stop()
		close(stopped)
	}()
	if _, err := r3.ReadByte(); err == nil {
		t.Fatal("expected EOF after stop")
	}
	<-done3
	<-stopped
	_ = context.Background()
}
