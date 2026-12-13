package api

import (
	"reflect"
	"testing"
)

// Permission rows of the app-control methods: contract entries later methods build on.
func TestSprint8PermissionRows(t *testing.T) {
	want := map[string][]PrincipalType{
		"proc.launch":        {PermAux},
		"pane.cdp":           {PermAux},
		"escalation.consume": {PermAux},
		"blob.put":           {PermAux, PermAgent, PermPlugin},
		"escalate":           {PermAgent}, // unchanged: aux only through OpPermissions
	}
	for m, w := range want {
		if got := MethodPermissions[m]; !reflect.DeepEqual(got, w) {
			t.Errorf("%s = %v, want %v", m, got, w)
		}
	}
	if got := OpPermissions["escalate"]["app.act"]; !reflect.DeepEqual(got, []PrincipalType{PermAux}) {
		t.Errorf("escalate op app.act = %v, want [X]", got)
	}
	if len(OpPermissions) != 1 || len(OpPermissions["escalate"]) != 1 {
		t.Errorf("OpPermissions = %v, want only escalate/app.act", OpPermissions)
	}
	if IsMethodAllowed("escalate", "aux") {
		t.Error("aux must not reach escalate by the method row (only op app.act, enforced by T089)")
	}
}
