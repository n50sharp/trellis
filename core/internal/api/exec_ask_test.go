package api

import (
	"encoding/json"
	"testing"

	"trellis.dev/core/internal/policy"
)

// D14: policy.decide for an agent's exec.run answers ask, even though the no-bundle set permits it.
func TestPolicyDecideExecAsks(t *testing.T) {
	t.Setenv("TRELLIS_EXEC_ASK", "")
	s := &Server{Policy: policy.NewNoBundleEngine()}
	for _, who := range []string{"agent:overlord", "agent:missioner"} {
		raw, _ := json.Marshal(map[string]any{"principal": who, "action": "exec.run",
			"resource": map[string]any{"path": "/ws", "attrs": map[string]string{"argv": "touch x"}},
			"context":  map[string]any{"risk": 3, "workspace_root": "/ws"}})
		res, _, e := s.handlePolicyDecide(who, raw)
		if e != nil {
			t.Fatal(e)
		}
		if got := res.(PolicyDecideResult).Decision; got != policy.Ask {
			t.Fatalf("%s exec.run = %s, want ask", who, got)
		}
	}
}
