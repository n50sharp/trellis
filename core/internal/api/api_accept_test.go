//go:build linux

// Accept-loop resilience tests (docs/spec/05-design.md section 2.1): one client's
// failure (peer credentials, immediate disconnect, EMFILE or other temporary
// errors) closes only that connection; only ctx cancel or a closed listener ends Serve.
package api_test

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/ledger"
)

type logSink struct {
	mu    sync.Mutex
	lines []string
}

func (l *logSink) Logf(format string, args ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lines = append(l.lines, fmt.Sprintf(format, args...))
}

func (l *logSink) contains(sub string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, s := range l.lines {
		if strings.Contains(s, sub) {
			return true
		}
	}
	return false
}

// serveOn runs a Server on ln and returns a stop func that reports Serve's result.
func serveOn(t *testing.T, ln api.Listener, logs *logSink) (stop func() error) {
	t.Helper()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test01")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	srv := &api.Server{
		Ledger:    w,
		Policy:    testPolicyEngine(t),
		Principal: func(api.Peer) (string, error) { return "aux", nil },
		NodeID:    "n-test01",
		Logf:      logs.Logf,
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	return func() error {
		defer w.Close()
		select {
		case err := <-done:
			cancel()
			return fmt.Errorf("Serve returned before stop: %v", err)
		default:
		}
		cancel()
		select {
		case err := <-done:
			return err
		case <-time.After(3 * time.Second):
			return errors.New("Serve did not stop within 3s")
		}
	}
}

func helloOK(t *testing.T, sock string) {
	t.Helper()
	conn, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	resp := sendRPC(t, conn, bufio.NewReader(conn), map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "core.hello",
	})
	if resp.Error != nil {
		t.Fatalf("core.hello: %+v", resp.Error)
	}
}

func TestServeSurvivesConnectCloseFlood(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "core.sock")
	ln, err := api.Listen(sock)
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	stop := serveOn(t, ln, &logSink{})

	for i := 0; i < 200; i++ {
		c, err := net.Dial("unix", sock)
		if err != nil {
			t.Fatalf("dial %d: %v", i, err)
		}
		_ = c.Close()
	}
	helloOK(t, sock)
	if err := stop(); err != nil {
		t.Fatalf("stop: %v", err)
	}
}

func TestPeerCredFailureRejectsOnlyThatConn(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "core.sock")
	ln, err := api.Listen(sock)
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	var calls atomic.Int32
	api.SetPeerCredHook(ln, func(p api.Peer, err error) (api.Peer, error) {
		if calls.Add(1) == 1 {
			return api.Peer{}, errors.New("injected SO_PEERCRED failure")
		}
		return p, err
	})
	logs := &logSink{}
	stop := serveOn(t, ln, logs)

	// First client: the server closes it without serving it.
	bad, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatalf("dial bad: %v", err)
	}
	_ = bad.SetDeadline(time.Now().Add(5 * time.Second))
	_, _ = bad.Write([]byte(`{"jsonrpc":"2.0","id":1,"method":"core.hello"}` + "\n"))
	if _, err := bufio.NewReader(bad).ReadBytes('\n'); !errors.Is(err, io.EOF) && !errors.Is(err, syscall.ECONNRESET) {
		t.Fatalf("rejected client: got %v, want EOF/ECONNRESET", err)
	}
	_ = bad.Close()

	helloOK(t, sock)
	helloOK(t, sock)
	if !logs.contains("injected SO_PEERCRED failure") {
		t.Fatalf("per-client failure was not logged: %v", logs.lines)
	}
	if err := stop(); err != nil {
		t.Fatalf("stop: %v", err)
	}
}

// flakyListener returns scripted Accept errors before delegating to a real listener.
type flakyListener struct {
	api.Listener
	mu   sync.Mutex
	errs []error
}

func (f *flakyListener) Accept() (api.Conn, error) {
	f.mu.Lock()
	if len(f.errs) > 0 {
		err := f.errs[0]
		f.errs = f.errs[1:]
		f.mu.Unlock()
		return nil, err
	}
	f.mu.Unlock()
	return f.Listener.Accept()
}

func TestServeContinuesOnAcceptErrors(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "core.sock")
	real, err := api.Listen(sock)
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	fl := &flakyListener{Listener: real, errs: []error{
		api.ClientFailed(errors.New("client exited before credentials")),
		api.AcceptTemporary(syscall.EMFILE),
		api.AcceptTemporary(syscall.ENFILE),
		syscall.ECONNABORTED,
		errors.New("some unclassified accept error"),
		api.ClientFailed(errors.New("second client failure")),
	}}
	logs := &logSink{}
	start := time.Now()
	stop := serveOn(t, fl, logs)

	helloOK(t, sock)
	if el := time.Since(start); el > 2*time.Second {
		t.Fatalf("backoff too slow: hello after %v", el)
	}
	for _, want := range []string{"client exited before credentials", "too many open files", "unclassified", "second client failure"} {
		if !logs.contains(want) {
			t.Fatalf("log missing %q: %v", want, logs.lines)
		}
	}
	// ctx cancel ends Serve cleanly.
	if err := stop(); err != nil {
		t.Fatalf("stop: %v", err)
	}
}

// Closing the listener (without ctx cancel) ends Serve with a nil error.
func TestServeEndsWhenListenerClosed(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "core.sock")
	ln, err := api.Listen(sock)
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	srv := &api.Server{Principal: func(api.Peer) (string, error) { return "aux", nil }, Logf: (&logSink{}).Logf}
	done := make(chan error, 1)
	go func() { done <- srv.Serve(context.Background(), ln) }()
	helloOK(t, sock)
	_ = ln.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Serve after Close: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Serve did not return after listener Close")
	}
}
