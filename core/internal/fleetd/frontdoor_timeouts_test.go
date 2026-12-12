package fleetd

import (
	"bufio"
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestFrontDoorServerDefaults(t *testing.T) {
	s := newFrontDoorServer(http.NotFoundHandler())
	if s.IdleTimeout != 60*time.Second {
		t.Fatalf("IdleTimeout = %v, want 60s", s.IdleTimeout)
	}
	if s.ReadTimeout != 30*time.Second {
		t.Fatalf("ReadTimeout = %v, want 30s", s.ReadTimeout)
	}
	if s.ReadHeaderTimeout != 5*time.Second {
		t.Fatalf("ReadHeaderTimeout = %v, want 5s", s.ReadHeaderTimeout)
	}
	if s.WriteTimeout != 0 {
		t.Fatalf("WriteTimeout = %v, want 0", s.WriteTimeout)
	}
}

func TestFrontDoorIdleTimeoutClosesKeepAlive(t *testing.T) {
	origIdle, origRead := frontIdleTimeout, frontReadTimeout
	t.Cleanup(func() {
		frontIdleTimeout = origIdle
		frontReadTimeout = origRead
	})
	frontIdleTimeout = 150 * time.Millisecond
	frontReadTimeout = 500 * time.Millisecond

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	r := &Runtime{}
	t.Cleanup(r.Close)

	okHandler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	r.serveFrontDoor(context.Background(), ln, okHandler)

	c, err := net.DialTimeout("tcp", ln.Addr().String(), 2*time.Second)
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	t.Cleanup(func() { _ = c.Close() })

	if _, err := io.WriteString(c, "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n"); err != nil {
		t.Fatalf("write request: %v", err)
	}
	br := bufio.NewReader(c)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodGet})
	if err != nil {
		t.Fatalf("ReadResponse: %v", err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}

	time.Sleep(300 * time.Millisecond)

	_ = c.SetReadDeadline(time.Now().Add(time.Second))
	var buf [1]byte
	n, err := c.Read(buf[:])
	if err == nil {
		t.Fatalf("expected closed keep-alive conn, read %d bytes", n)
	}
	if ne, ok := err.(net.Error); ok && ne.Timeout() {
		t.Fatalf("expected io.EOF or closed conn error, got timeout: %v", err)
	}
}

func TestFrontDoorStreamingSurvivesReadTimeout(t *testing.T) {
	origIdle, origRead := frontIdleTimeout, frontReadTimeout
	t.Cleanup(func() {
		frontIdleTimeout = origIdle
		frontReadTimeout = origRead
	})
	frontReadTimeout = 100 * time.Millisecond
	frontIdleTimeout = 5 * time.Second

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	r := &Runtime{}
	t.Cleanup(r.Close)

	streamHandler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fl, _ := w.(http.Flusher)
		w.WriteHeader(http.StatusOK)
		for range 4 {
			_, _ = io.WriteString(w, "chunk\n")
			if fl != nil {
				fl.Flush()
			}
			time.Sleep(60 * time.Millisecond)
		}
	})
	r.serveFrontDoor(context.Background(), ln, streamHandler)

	client := &http.Client{
		Timeout:   2 * time.Second,
		Transport: &http.Transport{DisableKeepAlives: true},
	}
	resp, err := client.Get("http://" + ln.Addr().String() + "/")
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("ReadAll: %v", err)
	}
	want := strings.Repeat("chunk\n", 4)
	if string(body) != want {
		t.Fatalf("body = %q, want %q", string(body), want)
	}
}
