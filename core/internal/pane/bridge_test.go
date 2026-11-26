package pane

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestParseDevToolsActivePort(t *testing.T) {
	p, path, err := ParseDevToolsActivePort("9222\r\n/devtools/browser/abc-123\n")
	if err != nil || p != 9222 || path != "/devtools/browser/abc-123" {
		t.Fatalf("got %d %q %v", p, path, err)
	}
	for _, bad := range []string{"", "9222", "0\n/devtools/browser/x", "x\n/devtools/browser/x", "9222\n/other"} {
		if _, _, err := ParseDevToolsActivePort(bad); err == nil {
			t.Errorf("%q parsed, want error", bad)
		}
	}
}

func TestProfileDirFromArgs(t *testing.T) {
	if got := profileDirFromArgs([]string{"x", "--user-data-dir=C:\\p", "--y"}); got != `C:\p` {
		t.Fatalf("got %q", got)
	}
	if profileDirFromArgs([]string{"x"}) != "" {
		t.Fatal("want empty")
	}
}

// A fake Chrome devtools socket (echoes with a marker) behind a DevToolsActivePort file;
// the bridge must translate NUL-framed pipe messages both ways.
func TestBridgeCDPRoundTrip(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		for {
			typ, data, err := c.Read(r.Context())
			if err != nil {
				return
			}
			_ = c.Write(r.Context(), typ, append([]byte("echo:"), data...))
		}
	}))
	defer srv.Close()
	port := srv.Listener.Addr().(interface{ String() string }).String()
	port = port[strings.LastIndex(port, ":")+1:]
	if _, err := strconv.Atoi(port); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	// Chrome writes the file after start; bridge must wait for it.
	go func() {
		time.Sleep(150 * time.Millisecond)
		_ = os.WriteFile(filepath.Join(dir, devToolsActivePort), []byte(port+"\n/devtools/browser/guid\n"), 0o600)
	}()

	inR, inW, _ := os.Pipe()
	outR, outW, _ := os.Pipe()
	done := make(chan error, 1)
	go func() { done <- bridgeCDP(context.Background(), dir, inR, outW) }()

	if _, err := inW.Write([]byte(`{"id":1,"method":"Target.getTargets"}` + "\x00")); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 0, 128)
	one := make([]byte, 1)
	for {
		outR.SetReadDeadline(time.Now().Add(5 * time.Second))
		if _, err := outR.Read(one); err != nil {
			t.Fatalf("read: %v (got %q)", err, buf)
		}
		if one[0] == 0 {
			break
		}
		buf = append(buf, one[0])
	}
	if want := `echo:{"id":1,"method":"Target.getTargets"}`; string(buf) != want {
		t.Fatalf("got %q want %q", buf, want)
	}
	_ = inW.Close() // trellisd closes its end: the bridge ends and the reader sees EOF
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("bridge did not end")
	}
	if n, err := io.Copy(io.Discard, outR); err != nil && n == 0 && !bytes.Contains([]byte(err.Error()), []byte("closed")) {
		t.Fatalf("expected EOF, got %v", err)
	}
}

func TestBridgeCDPNoPortFileFailsAndClosesPipes(t *testing.T) {
	inR, inW, _ := os.Pipe()
	defer inW.Close()
	_, outW, _ := os.Pipe()
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	// bridgeWait is 30 s; the parent ctx bounds the test.
	if err := bridgeCDP(ctx, t.TempDir(), inR, outW); err == nil {
		t.Fatal("want error without DevToolsActivePort")
	}
	if _, err := outW.Write([]byte("x")); err == nil {
		t.Fatal("outW should be closed by the bridge")
	}
}
