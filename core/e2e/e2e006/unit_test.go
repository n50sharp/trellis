//go:build e2e && privileged

package e2e006_test

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestUnit_ScanTCPPortsCancel(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancel()

	blockingDial := func(dctx context.Context, _, _ string) (net.Conn, error) {
		<-dctx.Done()
		return nil, dctx.Err()
	}
	done := make(chan []int, 1)
	go func() {
		done <- scanTCPPorts(ctx, blockingDial, "127.0.0.1", 64, 5*time.Second)
	}()
	select {
	case open := <-done:
		if len(open) != 0 {
			t.Fatalf("expected 0 open ports on cancelled scan, got %v", open)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("scanTCPPorts hung after context cancellation")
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
