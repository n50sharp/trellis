package api

import "testing"

// Live check 0.9.12 (ryzen, Windows): an agent's pane tools were off because the core dialled the unix default path;
// the default must be the platform's own aux pane socket, an explicit setting still wins.
func TestPaneSocketPathDefaultIsPlatformSocket(t *testing.T) {
	t.Setenv("TRELLIS_PANE_SOCKET", "")
	s := &Server{}
	if got, want := s.paneSocketPath(), platformPaneSocket(); got != want {
		t.Fatalf("default pane socket %q, want %q", got, want)
	}
	s.PaneSocket = "/tmp/custom.sock"
	if got := s.paneSocketPath(); got != "/tmp/custom.sock" {
		t.Fatalf("explicit socket ignored: %q", got)
	}
}
