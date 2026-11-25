// T179 entry test: the owner publishes at the overlord front door, a minion verifies, swaps and acks.
package fleetd

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/fleetobj"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/realm"
)

const blockedRule = "\n@id(\"ex-block\") forbid (principal is Agent, action == Action::\"fs.write\", resource is Resource) when { resource.path like \"*/example-blocked/*\" };\n"

const blockedReq = `{"principal":"agent:coder","action":"fs.write","resource":{"path":"/srv/trellis/ws/coder/example-blocked/a.go"},"context":{"risk":2,"workspace_root":"/srv/trellis/ws/coder"}}`

type policyRig struct {
	*frontDoorStopRig
	ovEng, mnEng *policy.Engine
	base         string
}

func newPolicyRig(t *testing.T) *policyRig {
	t.Helper()
	old := policy.PackagedDir
	policy.PackagedDir = filepath.Join("..", "..", "..", "policy")
	t.Cleanup(func() { policy.PackagedDir = old })
	g := &policyRig{frontDoorStopRig: newFrontDoorStopRig(t, nil)}
	b, err := policy.LoadBundleFromDir(policy.PackagedDir)
	if err != nil {
		t.Fatal(err)
	}
	g.base = string(b.Policies)
	for _, rt := range []*Runtime{g.ov, g.minions[0].rt, g.minions[1].rt} {
		eng, _ := policy.NewEngine(b)
		rec, err := audit.NewRecorder(rt.cfg.Ledger.(*ledger.Writer))
		if err != nil {
			t.Fatal(err)
		}
		st, err := blob.New(filepath.Join(rt.cfg.StateDir, "blobs"))
		if err != nil {
			t.Fatal(err)
		}
		rt.cfg.Policy, rt.cfg.Recorder, rt.cfg.Blobs, rt.cfg.MaxObjectBytes = eng, rec, st, 1<<20
		if rt == g.ov {
			g.ovEng = eng
		}
	}
	g.mnEng = g.minions[0].rt.cfg.Policy
	for _, m := range g.minions {
		if err := m.rt.objHandlers(realm.RoleMinion); err != nil {
			t.Fatal(err)
		}
		m.rt.policyMinion()
	}
	// The real SendObject needs the NATS stream set up; chunk straight onto the in-memory hub instead.
	old2 := policySendObject
	policySendObject = func(r *Runtime, _ context.Context, to string, ref blob.Hash) error {
		send := func(kind string, p any) error { return r.Link().SendTo(kind, to, p) }
		m, err := fleetobj.Split(r.cfg.Blobs, ref, fleetobj.ChunkSize, r.cfg.MaxObjectBytes, func(c fleetobj.Chunk) error { return send("obj.chunk", c) })
		if err == nil {
			err = send("obj.done", m)
		}
		return err
	}
	t.Cleanup(func() { policySendObject = old2 })
	return g
}

func (g *policyRig) publish(t *testing.T, body map[string]any) (int, map[string]any) {
	t.Helper()
	b, _ := json.Marshal(body)
	resp, raw := g.do(t, g.owner, http.MethodPost, "/canvas/policy/publish", b, nil)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out
}

func decideBlocked(t *testing.T, e *policy.Engine) string {
	t.Helper()
	var req policy.Request
	if err := json.Unmarshal([]byte(blockedReq), &req); err != nil {
		t.Fatal(err)
	}
	return e.Decide(req).String()
}

func pwait(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for i := 0; i < 200; i++ {
		if ok() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timed out: %s", what)
}

func applied(rt *Runtime) int {
	res, _ := rt.cfg.Ledger.(*ledger.Writer).Query(context.Background(), ledger.QueryFilter{Types: []string{"policy_applied"}})
	return len(res.Events)
}

func TestPolicyPublishReachesMinion(t *testing.T) {
	g := newPolicyRig(t)
	if got := decideBlocked(t, g.mnEng); got == "forbid" {
		t.Fatalf("before publish already forbid")
	}
	// A non-owner is refused; a flipped golden case is 409 and nothing is sent.
	if resp, _ := g.do(t, g.other, http.MethodPost, "/canvas/policy/publish", []byte(`{"policies":"x"}`), nil); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("non-owner = %d", resp.StatusCode)
	}
	flip := g.base + "\n@id(\"no-ws-write\") forbid (principal, action == Action::\"fs.write\", resource);\n"
	if code, out := g.publish(t, map[string]any{"policies": flip}); code != http.StatusConflict {
		t.Fatalf("flipped = %d %v", code, out)
	}
	if code, _ := g.publish(t, map[string]any{"policies": "permit (principal"}); code != http.StatusBadRequest {
		t.Fatalf("bad policy = %d", code)
	}
	if applied(g.minions[0].rt) != 0 || policy.OpenStore(g.ov.cfg.StateDir).Current().Version != "0" {
		t.Fatal("a refused publish changed something")
	}

	code, out := g.publish(t, map[string]any{"policies": g.base + blockedRule, "note": "block example"})
	if code != http.StatusOK || out["version"] != "1" || len(out["sent_to"].([]any)) != 2 {
		t.Fatalf("publish = %d %v", code, out)
	}
	pwait(t, "minion applies", func() bool { return applied(g.minions[0].rt) == 1 && applied(g.minions[1].rt) == 1 })
	if decideBlocked(t, g.mnEng) != "forbid" || decideBlocked(t, g.ovEng) != "forbid" {
		t.Fatal("engines do not decide with the new rule")
	}
	cur := policy.OpenStore(g.minions[0].rt.cfg.StateDir).Current()
	if cur.Version != "1" || cur.Hash != out["hash"] {
		t.Fatalf("minion current = %+v, published %v", cur, out)
	}
	if d := policy.ResolveDir(g.minions[0].rt.cfg.StateDir, "packaged"); filepath.Base(d) != "1" {
		t.Fatalf("ResolveDir = %s", d)
	}

	// Rollback republishes the old files as a higher version.
	code, out = g.publish(t, map[string]any{"rollback_of": "0"})
	if code != http.StatusOK || out["version"] != "2" {
		t.Fatalf("rollback = %d %v", code, out)
	}
	pwait(t, "minion rolls back", func() bool { return decideBlocked(t, g.mnEng) != "forbid" })
	_, files, _ := policy.OpenStore(g.ov.cfg.StateDir).Get("2")
	if files["policies"] != g.base {
		t.Fatal("version 2 does not hold the version 0 files")
	}
}
