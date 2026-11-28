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

// D16: unmatched net.request Ask (unlisted host with no policy match) is opened by default for agents,
// while explicit Ask rules, non-agent principals, and Forbid stay unchanged.
func TestExecAskOpensNetRequestAsk(t *testing.T) {
	req := Request{Principal: "agent:missioner", Action: "net.request", Resource: Resource{Host: "images.example.test"}, Context: Context{Risk: 2}}
	if got := ExecAsk(req, Decision{Effect: Ask}); got.Effect != Permit {
		t.Fatalf("net.request unmatched Ask = %s, want permit", got.Effect)
	}
	if got := ExecAsk(req, Decision{Effect: Ask, PolicyIDs: []string{"owner-ask-host"}, Reasons: []string{"owner-ask-host"}}); got.Effect != Ask {
		t.Fatalf("net.request explicit Ask = %s, want ask", got.Effect)
	}
	humanReq := Request{Principal: "human:owner", Action: "net.request", Resource: Resource{Host: "images.example.test"}, Context: Context{Risk: 2}}
	if got := ExecAsk(humanReq, Decision{Effect: Ask}); got.Effect != Ask {
		t.Fatalf("net.request human Ask = %s, want ask", got.Effect)
	}
	if got := ExecAsk(req, Decision{Effect: Forbid, PolicyIDs: []string{"forbid-rule"}}); got.Effect != Forbid {
		t.Fatalf("net.request Forbid = %s, want forbid", got.Effect)
	}
}
