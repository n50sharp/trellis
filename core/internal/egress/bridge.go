// The claude-bridge profile kind (K54, Claude subscription card 3): a request for it is answered in process by
// claudebridge instead of being dialled. It is an http.RoundTripper, so policy, the budget gate, the profile
// timeout and the redacted response stream in Handler.serve are the same as for every model profile.
//
// Design: harness docs/v1.3.0/k54-claude-subscription-provider.md sections 3.2 and 4 card 3.
package egress

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"sync"

	"trellis.dev/core/internal/claudebridge"
)

// Bridge answers one Anthropic Messages body in process by writing its SSE answer to w. An error before the
// first write becomes the response status (see bridgeTransport).
type Bridge func(ctx context.Context, body []byte, w io.Writer) error

// ClaudeBridge is the Bridge over the Claude Code command on this machine, run in workDir.
func ClaudeBridge(workDir string) Bridge {
	b := claudebridge.New("claude", workDir)
	return func(ctx context.Context, body []byte, w io.Writer) error {
		s, err := b.Run(ctx, body)
		if err != nil {
			return err
		}
		return claudebridge.WriteSSE(w, s)
	}
}

type bridgeTransport struct{ run Bridge }

func (t bridgeTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	var body []byte
	if req.Body != nil {
		defer req.Body.Close()
		var err error
		if body, err = io.ReadAll(req.Body); err != nil {
			return nil, err
		}
	}
	if req.Method != http.MethodPost || req.URL.Path != "/v1/messages" {
		return bridgeFailure(http.StatusNotFound, "not_found_error", "Claude Code answers only POST /v1/messages"), nil
	}
	pr, pw := io.Pipe()
	w := &startWriter{w: pw, started: make(chan struct{})}
	done := make(chan error, 1)
	go func() {
		err := t.run(req.Context(), body, w)
		done <- err
		var answered *claudebridge.Error
		if errors.As(err, &answered) {
			err = nil // WriteSSE already ended the stream with it as an SSE error event
		}
		pw.CloseWithError(err) // any other error cuts the stream
	}()
	// A pipe write waits for its reader, so the bridge cannot be done after a first write until the response is read.
	select {
	case <-w.started:
		return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: pr}, nil
	case err := <-done:
		var failed *claudebridge.Error
		switch {
		case errors.As(err, &failed):
			resp := bridgeFailure(failed.Status, cmp.Or(failed.Code, "api_error"), failed.Message)
			if failed.ResetsAt != 0 {
				resp.Header.Set("Anthropic-Ratelimit-Unified-Reset", strconv.FormatInt(failed.ResetsAt, 10))
			}
			return resp, nil
		case errors.Is(err, claudebridge.ErrBadRequest):
			return bridgeFailure(http.StatusBadRequest, "invalid_request_error", err.Error()), nil
		case errors.Is(err, claudebridge.ErrNotInstalled):
			return bridgeFailure(http.StatusServiceUnavailable, "api_error", err.Error()), nil
		}
		return nil, err // a timeout or a broken bridge: the same 504 / 502 as a failed dial
	}
}

// bridgeFailure is an error answer in the Anthropic Messages shape, as a keyed Anthropic provider would send it.
func bridgeFailure(status int, kind, message string) *http.Response {
	body, _ := json.Marshal(map[string]any{"type": "error", "error": map[string]string{"type": kind, "message": message}})
	return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"application/json"}},
		Body: io.NopCloser(bytes.NewReader(body))}
}

// startWriter closes started when the bridge first writes.
type startWriter struct {
	w       io.Writer
	once    sync.Once
	started chan struct{}
}

func (s *startWriter) Write(p []byte) (int, error) {
	s.once.Do(func() { close(s.started) })
	return s.w.Write(p)
}
