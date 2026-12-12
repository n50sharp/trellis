//go:build e2e

// Windows lane helpers of the shared e2e harness (spec 010 sprint 11, T133; e2e009 version): when
// TRELLIS_E2E_MINION_OS=windows the minion is the Windows host running the test binary and the overlord is a
// Linux coordinator.
package e2ekit

import (
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

func WinLaneOn() bool { return os.Getenv("TRELLIS_E2E_MINION_OS") == "windows" }

func WinLaneToken(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile(os.Getenv("TRELLIS_E2E_COORD_TOKEN_FILE"))
	if err != nil {
		t.Fatalf("coord token: %v", err)
	}
	return strings.TrimSpace(string(b))
}

func WinLaneGet(url, tok string) (int, error) {
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	return resp.StatusCode, nil
}
