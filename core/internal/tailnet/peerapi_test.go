package tailnet

import (
	"context"
	"errors"
	"net/netip"
	"strings"
	"testing"

	"tailscale.com/feature/buildfeatures"
	"tailscale.com/ipn/ipnstate"
)

func TestPeerAPIServerCompiledMatchesBuild(t *testing.T) {
	// Runs under both `go test` and `go test -tags ts_omit_peerapiserver`; each must report its own build.
	if got := PeerAPIServerCompiled(); got != buildfeatures.HasPeerAPIServer {
		t.Fatalf("PeerAPIServerCompiled() = %v, want %v", got, buildfeatures.HasPeerAPIServer)
	}
	if !strings.Contains(PeerAPIFix, "-tags ts_omit_peerapiserver") {
		t.Fatalf("PeerAPIFix = %q, want it to name -tags ts_omit_peerapiserver", PeerAPIFix)
	}
}

func countPeerAPIWarnings(lines []string) int {
	n := 0
	for _, l := range lines {
		if l == PeerAPIWarning {
			n++
		}
	}
	return n
}

func TestTSNetStartWarnsOnceWhenPeerAPICompiledIn(t *testing.T) {
	for _, compiled := range []bool{true, false} {
		t.Run(map[bool]string{true: "compiled_in", false: "omitted"}[compiled], func(t *testing.T) {
			old := peerAPICompiled
			peerAPICompiled = func() bool { return compiled }
			t.Cleanup(func() { peerAPICompiled = old })

			node, err := NewTSNet(Config{StateDir: t.TempDir(), Hostname: "trellis-peerapi"})
			if err != nil {
				t.Fatalf("NewTSNet: %v", err)
			}
			node.backend = &stubTSNetBackend{
				upErrs: []error{errors.New("control not reachable"), nil},
				status: &ipnstate.Status{TailscaleIPs: []netip.Addr{netip.MustParseAddr("100.64.0.9")}},
			}
			ctx := context.Background()
			if err := node.Start(ctx); err == nil {
				t.Fatal("Start #1: want error from stub")
			}
			if err := node.Start(ctx); err != nil {
				t.Fatalf("Start #2: %v", err)
			}
			want := 0
			if compiled {
				want = 1
			}
			if got := countPeerAPIWarnings(node.Logs()); got != want {
				t.Fatalf("PeerAPI warnings in log ring = %d, want %d (lines %q)", got, want, node.Logs())
			}
		})
	}
}
