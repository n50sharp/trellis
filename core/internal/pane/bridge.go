package pane

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Windows CDP transport. Chrome's --remote-debugging-io-pipes never answered on the
// handles it was handed under the agent account (live effibit01: Target.getTargets timed
// out after 15 s, every task app_crash). On Windows the pane therefore runs Chrome with
// --remote-debugging-port=0 on 127.0.0.1, reads the port from DevToolsActivePort in the
// profile dir, and bridges that loopback WebSocket to the same NUL-framed pipe pair the
// Linux --remote-debugging-pipe path uses, so everything above (proc, pane.cdp) is unchanged.

const (
	devToolsActivePort = "DevToolsActivePort"
	bridgeWait         = 30 * time.Second
	bridgePoll         = 50 * time.Millisecond
)

// ParseDevToolsActivePort parses the two-line DevToolsActivePort file Chrome writes:
// the TCP port, then the browser WebSocket path (/devtools/browser/<guid>).
func ParseDevToolsActivePort(content string) (port int, path string, err error) {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	if len(lines) < 2 {
		return 0, "", errors.New("pane: DevToolsActivePort needs port and path lines")
	}
	port, err = strconv.Atoi(strings.TrimSpace(lines[0]))
	if err != nil || port < 1 || port > 65535 {
		return 0, "", fmt.Errorf("pane: DevToolsActivePort bad port %q", lines[0])
	}
	path = strings.TrimSpace(lines[1])
	if !strings.HasPrefix(path, "/devtools/browser/") {
		return 0, "", fmt.Errorf("pane: DevToolsActivePort bad path %q", path)
	}
	return port, path, nil
}

// profileDirFromArgs returns the --user-data-dir value in argv.
func profileDirFromArgs(args []string) string {
	for _, a := range args {
		if v, ok := strings.CutPrefix(a, "--user-data-dir="); ok {
			return v
		}
	}
	return ""
}

// readActivePort polls profileDir/DevToolsActivePort until it parses or ctx ends.
func readActivePort(ctx context.Context, profileDir string) (int, string, error) {
	file := filepath.Join(profileDir, devToolsActivePort)
	t := time.NewTicker(bridgePoll)
	defer t.Stop()
	for {
		if b, err := os.ReadFile(file); err == nil {
			if p, path, perr := ParseDevToolsActivePort(string(b)); perr == nil {
				return p, path, nil
			}
		}
		select {
		case <-ctx.Done():
			return 0, "", fmt.Errorf("pane: no DevToolsActivePort in %s: %w", profileDir, ctx.Err())
		case <-t.C:
		}
	}
}

// bridgeCDP connects to Chrome's loopback WebSocket and pumps NUL-framed CDP messages
// between in/out (the pipe pair trellisd holds) and the socket. It closes in and out
// when it ends so the reader above sees EOF. profileDir must have had any stale
// DevToolsActivePort removed before Chrome started.
func bridgeCDP(ctx context.Context, profileDir string, in io.ReadCloser, out io.WriteCloser) error {
	defer in.Close()
	defer out.Close()
	wctx, cancel := context.WithTimeout(ctx, bridgeWait)
	port, path, err := readActivePort(wctx, profileDir)
	cancel()
	if err != nil {
		return err
	}
	conn, _, err := websocket.Dial(ctx, "ws://127.0.0.1:"+strconv.Itoa(port)+path, nil)
	if err != nil {
		return fmt.Errorf("pane: dial devtools websocket: %w", err)
	}
	defer conn.CloseNow()
	conn.SetReadLimit(64 << 20)

	ctx, stop := context.WithCancel(ctx)
	defer stop()
	var wg sync.WaitGroup
	var once sync.Once
	var first error
	fail := func(e error) {
		once.Do(func() { first = e; stop(); _ = in.Close(); _ = conn.CloseNow() })
	}
	wg.Add(2)
	go func() { // trellisd -> Chrome
		defer wg.Done()
		r := bufio.NewReaderSize(in, 64<<10)
		for {
			msg, err := r.ReadBytes(0)
			if len(msg) > 0 {
				msg = bytes.TrimSuffix(msg, []byte{0})
				if len(msg) > 0 {
					if werr := conn.Write(ctx, websocket.MessageText, msg); werr != nil {
						fail(werr)
						return
					}
				}
			}
			if err != nil {
				fail(err)
				return
			}
		}
	}()
	go func() { // Chrome -> trellisd
		defer wg.Done()
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				fail(err)
				return
			}
			if _, err := out.Write(append(data, 0)); err != nil {
				fail(err)
				return
			}
		}
	}()
	wg.Wait()
	return first
}
