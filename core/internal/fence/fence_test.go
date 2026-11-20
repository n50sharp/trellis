// Tests for package fence (docs/spec/01-prd.md E05-S05, docs/spec/03-architecture.md section 3.3).
package fence

import (
	"errors"
	"runtime"
	"testing"

	"trellis.dev/core/internal/errs"
)

func TestRenderGolden(t *testing.T) {
	t.Run("empty users", func(t *testing.T) {
		got := Render(nil, 20000)
		want := `table inet trellis
delete table inet trellis
table inet trellis {
	chain output {
		type filter hook output priority 0; policy accept;
	}
}
`
		if got != want {
			t.Fatalf("Render(empty) mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
	})

	t.Run("multiple users sorted by slot and uid", func(t *testing.T) {
		users := []UserRange{
			{Name: "writer", UID: 1002, Slot: 1},
			{Name: "coder", UID: 1001, Slot: 0},
		}
		got := Render(users, 20000)
		want := `table inet trellis
delete table inet trellis
table inet trellis {
	chain output {
		type filter hook output priority 0; policy accept;
		oif "lo" ct state established,related accept
		meta skuid 1001 oif "lo" tcp dport 20000-20099 accept
		meta skuid 1001 oif "lo" udp dport 20000-20099 accept
		meta skuid 1001 drop
		meta skuid 1002 oif "lo" tcp dport 20100-20199 accept
		meta skuid 1002 oif "lo" udp dport 20100-20199 accept
		meta skuid 1002 drop
	}
}
`
		if got != want {
			t.Fatalf("Render(users) mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
	})
}

func TestEvaluateNFTJSONDrift(t *testing.T) {
	validJSON := []byte(`{
  "nftables": [
    {"metainfo": {"version": "1.0.9", "release_name": "Old Doc", "json_schema_version": 1}},
    {"table": {"family": "inet", "name": "trellis", "handle": 10}},
    {"chain": {"family": "inet", "name": "output", "table": "trellis", "handle": 1, "type": "filter", "hook": "output", "prio": 0, "policy": "accept"}},
    {"rule": {"family": "inet", "table": "trellis", "chain": "output", "handle": 2, "expr": [
      {"match": {"op": "==", "left": {"meta": {"key": "oif"}}, "right": "lo"}},
      {"match": {"op": "in", "left": {"ct": {"key": "state"}}, "right": ["established", "related"]}},
      {"accept": null}
    ]}},
    {"rule": {"family": "inet", "table": "trellis", "chain": "output", "handle": 3, "expr": [
      {"match": {"op": "==", "left": {"meta": {"key": "skuid"}}, "right": 1001}},
      {"match": {"op": "==", "left": {"meta": {"key": "oif"}}, "right": "lo"}},
      {"match": {"op": "==", "left": {"payload": {"protocol": "tcp", "field": "dport"}}, "right": {"range": [20000, 20099]}}},
      {"accept": null}
    ]}},
    {"rule": {"family": "inet", "table": "trellis", "chain": "output", "handle": 4, "expr": [
      {"match": {"op": "==", "left": {"meta": {"key": "skuid"}}, "right": 1001}},
      {"match": {"op": "==", "left": {"meta": {"key": "oif"}}, "right": "lo"}},
      {"match": {"op": "==", "left": {"payload": {"protocol": "udp", "field": "dport"}}, "right": {"range": [20000, 20099]}}},
      {"accept": null}
    ]}},
    {"rule": {"family": "inet", "table": "trellis", "chain": "output", "handle": 5, "expr": [
      {"match": {"op": "==", "left": {"meta": {"key": "skuid"}}, "right": 1001}},
      {"drop": null}
    ]}}
  ]
}`)
	users := []UserRange{{Name: "coder", UID: 1001, Slot: 0}}

	st, err := EvaluateNFTJSON(validJSON, users, 20000, true)
	if err != nil {
		t.Fatalf("EvaluateNFTJSON(valid): %v", err)
	}
	if !st.TablePresent || st.Drift {
		t.Fatalf("got %+v, want TablePresent=true Drift=false", st)
	}

	// Missing agent in expected list -> drift!
	st, err = EvaluateNFTJSON(validJSON, []UserRange{
		{Name: "coder", UID: 1001, Slot: 0},
		{Name: "writer", UID: 1002, Slot: 1},
	}, 20000, true)
	if err != nil {
		t.Fatalf("EvaluateNFTJSON(missing user): %v", err)
	}
	if !st.TablePresent || !st.Drift {
		t.Fatalf("missing user: got %+v, want Drift=true", st)
	}

	// Structural check without expected users: missing drop rule -> drift!
	noDropJSON := []byte(`{
  "nftables": [
    {"table": {"family": "inet", "name": "trellis", "handle": 10}},
    {"chain": {"family": "inet", "name": "output", "table": "trellis", "handle": 1, "type": "filter", "hook": "output", "prio": 0, "policy": "accept"}},
    {"rule": {"family": "inet", "table": "trellis", "chain": "output", "handle": 3, "expr": [
      {"match": {"op": "==", "left": {"meta": {"key": "skuid"}}, "right": 1001}},
      {"match": {"op": "==", "left": {"meta": {"key": "oif"}}, "right": "lo"}},
      {"match": {"op": "==", "left": {"payload": {"protocol": "tcp", "field": "dport"}}, "right": {"range": [20000, 20099]}}},
      {"accept": null}
    ]}}
  ]
}`)
	st, err = EvaluateNFTJSON(noDropJSON, nil, 20000, false)
	if err != nil {
		t.Fatalf("EvaluateNFTJSON(noDrop): %v", err)
	}
	if !st.TablePresent || !st.Drift {
		t.Fatalf("noDrop: got %+v, want Drift=true", st)
	}
}

func TestNonLinuxReturnsUnavailable(t *testing.T) {
	if runtime.GOOS == "linux" {
		t.Skip("non-linux unavailable check")
	}
	for _, err := range []error{Apply(nil), Remove()} {
		var te *errs.Error
		if !errors.As(err, &te) || te.Code != errs.EUnavailable {
			t.Fatalf("err = %v, want %s", err, errs.EUnavailable)
		}
	}
	if _, err := Check(); err == nil {
		t.Fatal("Check() on non-linux succeeded, want error")
	}
}
