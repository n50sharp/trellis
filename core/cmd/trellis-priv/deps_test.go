// v1.2.0 H5 (R206 memory, R207 size): trellis-priv is the root/SYSTEM helper, so it must not link the heavy
// libraries the core uses. It once imported internal/proc only for the default Node path, which pulled
// proc -> api -> fleetd -> natsx/tailnet (681 packages). Now it imports internal/nodeexe (no imports).
package main

import (
	"os/exec"
	"strings"
	"testing"
)

func TestPrivDoesNotLinkHeavyDependencies(t *testing.T) {
	// modernc.org/sqlite is still linked here through priv -> supervisor -> audit -> ledger (second step, out of
	// scope for H5); add it to the list below when that chain is cut.
	// Same build tags every trellisd build uses (scripts/go-tags.sh).
	out, err := exec.Command("go", "list", "-deps", "-tags", "ts_omit_peerapiserver", ".").CombinedOutput()
	if err != nil {
		t.Fatalf("go list -deps: %v\n%s", err, out)
	}
	deps := strings.Fields(string(out))
	t.Logf("trellis-priv links %d packages", len(deps))
	for _, banned := range []string{"github.com/nats-io/nats-server", "tailscale.com", "gvisor.dev"} {
		for _, d := range deps {
			if strings.HasPrefix(d, banned) {
				t.Errorf("trellis-priv links %s (via %s): it must not", d, banned)
				break
			}
		}
	}
}
