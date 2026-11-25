package fleetd

import (
	"strings"
	"testing"

	"trellis.dev/core/internal/errs"
)

func TestCheckChange(t *testing.T) {
	cases := []struct {
		kind, payload, code, msg string
	}{
		{"change.propose", `{"tier":"T1"}`, "", ""},
		{"change_proposed", `{"tier":"T0"}`, "", ""},
		{"change_decided", `{"tier":"T3","decided_by":"owner","decision":"approved"}`, errs.E_FORBIDDEN, "never accepted from an agent"},
		{"change.propose", `{"tier":"T2"}`, errs.E_FORBIDDEN, "arrive with release 2"},
		{"change.propose", `{"name":"x"}`, errs.E_BAD_REQUEST, ""},
		{"change.propose", `{"tier":"unclassified"}`, errs.E_BAD_REQUEST, ""},
		{"memory.propose", `{"tier":"T3"}`, "", ""},
	}
	for _, c := range cases {
		err := CheckChange(c.kind, []byte(c.payload))
		if c.code == "" {
			if err != nil {
				t.Fatalf("%s %s: %v", c.kind, c.payload, err)
			}
			continue
		}
		e, ok := err.(*errs.Error)
		if !ok || e.Code != c.code || !strings.Contains(e.Message, c.msg) {
			t.Fatalf("%s %s: got %v", c.kind, c.payload, err)
		}
	}
}
