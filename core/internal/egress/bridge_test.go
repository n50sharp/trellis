package egress

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"trellis.dev/core/internal/claudebridge"
)

// Claude Code that is installed but not usable answers like one that is not installed: 503 with the plain reason.
func TestBridgeClaudeNotUsable(t *testing.T) {
	fail := fmt.Errorf("%w: it has no valid signature by Anthropic, PBC", claudebridge.ErrNotUsable)
	rt := bridgeTransport{Bridge{
		Messages: func(context.Context, []byte, io.Writer) error { return fail },
		Models:   func(context.Context) (*claudebridge.ModelList, error) { return nil, fail },
	}}
	for _, c := range []struct{ method, path string }{{http.MethodPost, "/v1/messages"}, {http.MethodGet, "/v1/models"}} {
		req, err := http.NewRequest(c.method, "http://claude-cli"+c.path, strings.NewReader("{}"))
		if err != nil {
			t.Fatal(err)
		}
		resp, err := rt.RoundTrip(req)
		if err != nil {
			t.Errorf("%s: %v", c.path, err)
			continue
		}
		body, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != http.StatusServiceUnavailable || !strings.Contains(string(body), "no valid signature by Anthropic, PBC") {
			t.Errorf("%s: %d %s", c.path, resp.StatusCode, body)
		}
	}
}
