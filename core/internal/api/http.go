package api

// HTTP/1.1 on the core endpoint (docs/spec/05-design.md section 2.1): a connection whose first bytes are an
// HTTP request line is served by net/http with Server.HTTP; every other connection stays JSON-RPC.
// The principal is resolved from the peer credentials exactly as for JSON-RPC and put in the request
// context (PrincipalFrom). Path permissions: /egress/ needs net.request (section 2.2).

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/errs"
)

// httpMethods maps an HTTP path prefix to the core.v1 method whose permission it needs.
var httpMethods = map[string]string{"/egress/": "net.request"}

var httpRequestPrefixes = []string{"GET ", "POST ", "PUT ", "HEAD ", "DELETE ", "PATCH "}

type ctxKey struct{}

type callerInfo struct {
	principal string
	peer      Peer
}

// PrincipalFrom returns the resolved caller principal of an HTTP request served on the core endpoint.
func PrincipalFrom(ctx context.Context) (string, bool) {
	c, ok := ctx.Value(ctxKey{}).(callerInfo)
	return c.principal, ok && c.principal != ""
}

// PeerFrom returns the OS peer credentials of an HTTP request served on the core endpoint.
func PeerFrom(ctx context.Context) (Peer, bool) {
	c, ok := ctx.Value(ctxKey{}).(callerInfo)
	return c.peer, ok
}

// WithPrincipal returns ctx carrying principal and peer as PrincipalFrom and PeerFrom read them.
func WithPrincipal(ctx context.Context, principal string, peer Peer) context.Context {
	return context.WithValue(ctx, ctxKey{}, callerInfo{principal, peer})
}

// WriteHTTPError writes e as the JSON body {"error": {code, message, retryable}} with status.
func WriteHTTPError(w http.ResponseWriter, status int, e *errs.Error) {
	body, _ := json.Marshal(map[string]*errs.Error{"error": e})
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Length", fmt.Sprint(len(body)+1))
	w.WriteHeader(status)
	_, _ = w.Write(append(body, '\n'))
}

// isHTTPStart reports whether the connection begins with an HTTP/1.1 request line. A JSON-RPC frame
// never starts with an ASCII capital, so only then does it wait for a whole method token.
func isHTTPStart(br *bufio.Reader) bool {
	b, err := br.Peek(1)
	if err != nil || b[0] < 'A' || b[0] > 'Z' {
		return false
	}
	for _, p := range httpRequestPrefixes {
		if p[0] != b[0] {
			continue
		}
		if got, _ := br.Peek(len(p)); string(got) == p {
			return true
		}
	}
	return false
}

func (s *Server) gateHTTP(principal string, perr error) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if errors.Is(perr, ErrPeerForbidden) {
			WriteHTTPError(w, http.StatusForbidden, errs.New(errs.E_FORBIDDEN, perr.Error()))
			return
		}
		if perr != nil {
			WriteHTTPError(w, http.StatusUnauthorized, errs.New(errs.E_UNAUTHENTICATED, "caller identity not established: "+perr.Error()))
			return
		}
		method := ""
		if r.Method == http.MethodPost && (r.URL.Path == "/blob/put" || r.URL.Path == "/blob") {
			method = "blob.put"
		} else {
			for prefix, m := range httpMethods {
				if strings.HasPrefix(r.URL.Path, prefix) {
					method = m
				}
			}
		}
		if method == "" {
			WriteHTTPError(w, http.StatusNotFound, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("no HTTP method at %q", r.URL.Path)))
			return
		}
		if !IsMethodAllowed(method, principal) {
			WriteHTTPError(w, http.StatusForbidden, errs.New(errs.E_FORBIDDEN, fmt.Sprintf("principal %q is not allowed to call %q", principal, method)))
			return
		}
		if method == "blob.put" {
			s.handleBlobPutHTTP(w, r)
			return
		}
		if s.HTTP == nil {
			WriteHTTPError(w, http.StatusNotFound, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("no HTTP handler at %q", r.URL.Path)))
			return
		}
		s.HTTP.ServeHTTP(w, r)
	})
}

// serveHTTP serves one connection (keep-alive requests included) with net/http and returns when it closes.
func (s *Server) serveHTTP(ctx context.Context, conn Conn, br *bufio.Reader, peer Peer) {
	principal, perr := s.resolvePrincipal(peer)
	hc := &httpConn{Conn: conn, br: br, dl: make(chan struct{}), peer: peer}
	ln := &oneConnListener{conn: hc, done: make(chan struct{})}
	hs := &http.Server{
		Handler:           s.gateHTTP(principal, perr),
		ReadHeaderTimeout: 30 * time.Second,
		BaseContext:       func(net.Listener) context.Context { return WithPrincipal(ctx, principal, peer) },
		ErrorLog:          log.New(logfWriter{s}, "", 0),
		ConnState: func(_ net.Conn, st http.ConnState) {
			if st == http.StateClosed || st == http.StateHijacked {
				ln.once.Do(func() { close(ln.done) })
			}
		},
	}
	_ = hs.Serve(ln)
}

type logfWriter struct{ s *Server }

func (l logfWriter) Write(p []byte) (int, error) {
	l.s.logf("api: http: %s", bytes.TrimRight(p, "\n"))
	return len(p), nil
}

// oneConnListener hands out one connection, then blocks Accept until that connection is closed.
type oneConnListener struct {
	mu   sync.Mutex
	conn net.Conn
	once sync.Once
	done chan struct{}
}

func (l *oneConnListener) Accept() (net.Conn, error) {
	l.mu.Lock()
	c := l.conn
	l.conn = nil
	l.mu.Unlock()
	if c != nil {
		return c, nil
	}
	<-l.done
	return nil, net.ErrClosed
}

func (l *oneConnListener) Close() error   { return nil }
func (l *oneConnListener) Addr() net.Addr { return localAddr("core") }

type localAddr string

func (a localAddr) Network() string { return "local" }
func (a localAddr) String() string  { return string(a) }

// httpConn is a net.Conn over an accepted Conn whose reads come from the bufio.Reader that already
// holds the peeked bytes. Read deadlines are implemented here (pipes and sockets alike), because
// net/http aborts its background read by setting a deadline in the past.
type httpConn struct {
	Conn
	br   *bufio.Reader
	peer Peer

	mu       sync.Mutex
	pending  chan readResult // read still running in the background, nil if none
	leftover []byte          // bytes from a finished background read not yet returned
	leftErr  error           // that read's error, returned once leftover is drained
	dl       chan struct{}   // closed once the read deadline has passed
	timer    *time.Timer
}

type readResult struct {
	b   []byte
	err error
}

func (c *httpConn) Read(p []byte) (int, error) {
	c.mu.Lock()
	if len(c.leftover) > 0 || c.leftErr != nil {
		n := copy(p, c.leftover)
		c.leftover = c.leftover[n:]
		var err error
		if len(c.leftover) == 0 {
			err, c.leftErr = c.leftErr, nil
		}
		c.mu.Unlock()
		return n, err
	}
	if c.pending == nil {
		if c.br.Buffered() > 0 {
			c.mu.Unlock()
			return c.br.Read(p)
		}
		ch := make(chan readResult, 1)
		c.pending = ch
		size := len(p)
		go func() {
			b := make([]byte, size)
			n, err := c.br.Read(b)
			ch <- readResult{b[:n], err}
		}()
	}
	ch, dl := c.pending, c.dl
	c.mu.Unlock()
	select {
	case r := <-ch:
		c.mu.Lock()
		c.pending = nil
		n := copy(p, r.b)
		if c.leftover = r.b[n:]; len(c.leftover) > 0 {
			c.leftErr, r.err = r.err, nil
		}
		c.mu.Unlock()
		return n, r.err
	case <-dl:
		// The background read stays pending; the next Read takes its result, so nothing is lost.
		return 0, os.ErrDeadlineExceeded
	}
}

func (c *httpConn) SetReadDeadline(t time.Time) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.timer != nil {
		c.timer.Stop()
		c.timer = nil
	}
	select {
	case <-c.dl:
		c.dl = make(chan struct{})
	default:
	}
	if t.IsZero() {
		return nil
	}
	dl := c.dl
	fire := func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		select {
		case <-dl:
		default:
			if c.dl == dl {
				close(dl)
			}
		}
	}
	if d := time.Until(t); d > 0 {
		c.timer = time.AfterFunc(d, fire)
	} else {
		close(dl)
	}
	return nil
}

func (c *httpConn) SetDeadline(t time.Time) error    { return c.SetReadDeadline(t) }
func (c *httpConn) SetWriteDeadline(time.Time) error { return nil }
func (c *httpConn) LocalAddr() net.Addr              { return localAddr("core") }
func (c *httpConn) RemoteAddr() net.Addr             { return localAddr(fmt.Sprintf("pid:%d", c.peer.PID)) }
func (c *httpConn) Write(p []byte) (int, error)      { return c.Conn.Write(p) }
func (c *httpConn) Close() error                     { return c.Conn.Close() }

// redactedFlightRecorder is telemetry.flight_recorder with secret values filtered out (E19-S04).
func (s *Server) redactedFlightRecorder(params json.RawMessage) (any, int, *errs.Error) {
	if len(params) > 0 && string(params) != "null" {
		var obj map[string]any
		if err := json.Unmarshal(params, &obj); err != nil {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid telemetry.flight_recorder params: %v", err))
		}
	}
	var buf bytes.Buffer
	if err := s.Recorder.WriteJSONL(&buf); err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	h, err := s.Blobs.Put(bytes.NewReader(s.Redact(buf.Bytes())))
	if err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	return FlightRecorderResult{BlobRef: h.String()}, 0, nil
}
