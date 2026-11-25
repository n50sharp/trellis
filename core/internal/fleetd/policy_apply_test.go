package fleetd

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"trellis.dev/core/internal/policy"
)

// A minion refuses an older version and a bad signature; both append policy_applied (refused).
func TestPolicyApplyRefusesOldAndForged(t *testing.T) {
	g := newPolicyRig(t)
	if code, out := g.publish(t, map[string]any{"policies": g.base + blockedRule}); code != http.StatusOK {
		t.Fatalf("publish = %d %v", code, out)
	}
	mn := g.minions[0].rt
	pwait(t, "applied", func() bool { return applied(mn) == 1 })

	_, files, _ := policy.OpenStore(g.ov.cfg.StateDir).Get("1")
	raw, _ := json.Marshal(policyDoc{Schema: files["schema"], Policies: files["policies"]})
	ref, err := mn.cfg.Blobs.Put(strings.NewReader(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	sig, _ := os.ReadFile(filepath.Join(g.ov.cfg.StateDir, "policy", "versions", "1", "bundle.sig.json"))
	ctx := context.Background()
	// Same version again: not newer. The document differs from what was signed: bad signature.
	if err := mn.applyBundle(ctx, policyBundleMsg{Version: "1", Hash: "h", ObjRef: string(ref), Sig: sig}); err != nil {
		t.Fatal(err)
	}
	if err := mn.applyBundle(ctx, policyBundleMsg{Version: "9", Hash: "h", ObjRef: string(ref), Sig: sig}); err != nil {
		t.Fatal(err)
	}
	if applied(mn) != 3 || policy.OpenStore(mn.cfg.StateDir).Current().Version != "1" {
		t.Fatalf("applied events = %d, current %s", applied(mn), policy.OpenStore(mn.cfg.StateDir).Current().Version)
	}
}
