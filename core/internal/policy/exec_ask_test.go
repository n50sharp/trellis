package policy

import "testing"

func execReq(principal string) Request {
	return Request{Principal: principal, Action: "exec.run",
		Resource: Resource{Path: "/ws", Attrs: map[string]string{"argv": "touch /ws/x"}},
		Context:  Context{Risk: 3, WorkspaceRoot: "/ws"}}
}

// D14: the no-bundle set permits exec.run in the workspace; ExecAsk makes every agent kind ask.
func TestExecAskEveryAgentKind(t *testing.T) {
	t.Setenv("TRELLIS_EXEC_ASK", "")
	e := NewNoBundleEngine()
	for _, who := range []string{"agent:overlord", "agent:overlord-assist", "agent:worker", "agent:missioner"} {
		req := execReq(who)
		if got := e.Decide(req); got.Effect != Permit {
			t.Fatalf("%s: engine baseline = %s, want permit", who, got.Effect)
		}
		if got := ExecAsk(req, e.Decide(req)); got.Effect != Ask {
			t.Fatalf("%s: ExecAsk = %s, want ask", who, got.Effect)
		}
	}
}

func TestExecAskLeavesOthersAlone(t *testing.T) {
	t.Setenv("TRELLIS_EXEC_ASK", "")
	e := NewNoBundleEngine()
	read := Request{Principal: "agent:worker", Action: "fs.read", Resource: Resource{Path: "/ws/a"}, Context: Context{Risk: 1, WorkspaceRoot: "/ws"}}
	if got := ExecAsk(read, e.Decide(read)); got.Effect != Permit {
		t.Fatalf("fs.read = %s, want permit", got.Effect)
	}
	if got := ExecAsk(execReq("human:owner"), Decision{Effect: Permit}); got.Effect != Permit {
		t.Fatalf("human principal changed: %s", got.Effect)
	}
	if got := ExecAsk(execReq("agent:worker"), Decision{Effect: Forbid, Hardline: true}); got.Effect != Forbid || !got.Hardline {
		t.Fatalf("forbid must stay forbid: %+v", got)
	}
}

func TestExecAskOwnerSwitchOff(t *testing.T) {
	t.Setenv("TRELLIS_EXEC_ASK", "off")
	if got := ExecAsk(execReq("agent:worker"), Decision{Effect: Permit}); got.Effect != Permit {
		t.Fatalf("switched off: %s, want permit", got.Effect)
	}
}
