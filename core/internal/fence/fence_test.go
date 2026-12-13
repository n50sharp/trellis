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
	if runtime.GOOS == "linux" || runtime.GOOS == "windows" {
		t.Skip("non-linux/non-windows unavailable check")
	}
	for _, err := range []error{Apply(nil), Remove()} {
		var te *errs.Error
		if !errors.As(err, &te) || te.Code != errs.E_UNAVAILABLE {
			t.Fatalf("err = %v, want %s", err, errs.E_UNAVAILABLE)
		}
	}
	if _, err := Check(); err == nil {
		t.Fatal("Check() on unsupported OS succeeded, want error")
	}
}

func TestBuildWantedFilters(t *testing.T) {
	const (
		sidCoder  = "S-1-5-21-1000-2000-3000-1001"
		sidWriter = "S-1-5-21-1000-2000-3000-1002"
	)

	t.Run("empty users", func(t *testing.T) {
		got, err := BuildWantedFilters(nil, 20000)
		if err != nil {
			t.Fatalf("BuildWantedFilters(nil): %v", err)
		}
		if len(got) != 0 {
			t.Fatalf("len = %d, want 0", len(got))
		}
	})

	t.Run("rejects empty or unparsable SID with E_BAD_REQUEST", func(t *testing.T) {
		badUsers := []UserRange{
			{Name: "empty", SID: "", Slot: 0},
			{Name: "spaces", SID: "   ", Slot: 0},
			{Name: "garbage", SID: "not-a-sid", Slot: 0},
			{Name: "too-short", SID: "S-1-5", Slot: 0},
			{Name: "bad-rev", SID: "S-2-5-21-1001", Slot: 0},
			{Name: "bad-sub", SID: "S-1-5-21-abc", Slot: 0},
			{Name: "neg-slot", SID: sidCoder, Slot: -1},
			{Name: "port-overflow", SID: sidCoder, Slot: 700},
		}
		for _, u := range badUsers {
			_, err := BuildWantedFilters([]UserRange{u}, 20000)
			if err == nil {
				t.Fatalf("BuildWantedFilters(%+v) succeeded, want error", u)
			}
			var te *errs.Error
			if !errors.As(err, &te) || te.Code != errs.E_BAD_REQUEST {
				t.Fatalf("BuildWantedFilters(%+v) err = %v, want %s", u, err, errs.E_BAD_REQUEST)
			}
		}
	})

	t.Run("rejects duplicate SID", func(t *testing.T) {
		_, err := BuildWantedFilters([]UserRange{
			{Name: "a", SID: sidCoder, Slot: 0},
			{Name: "b", SID: "s-1-5-21-1000-2000-3000-1001", Slot: 1},
		}, 20000)
		var te *errs.Error
		if !errors.As(err, &te) || te.Code != errs.E_BAD_REQUEST {
			t.Fatalf("duplicate SID err = %v, want %s", err, errs.E_BAD_REQUEST)
		}
	})

	t.Run("builds 4 persistent filters per user sorted by slot", func(t *testing.T) {
		got, err := BuildWantedFilters([]UserRange{
			{Name: "writer", SID: sidWriter, Slot: 1},
			{Name: "coder", SID: sidCoder, Slot: 0},
		}, 20000)
		if err != nil {
			t.Fatalf("BuildWantedFilters: %v", err)
		}
		if len(got) != 8 {
			t.Fatalf("len = %d, want 8", len(got))
		}

		// Slot 0 (coder) comes first: v4_permit, v4_block, v6_permit, v6_block.
		wantFirst := []struct {
			sid    string
			kind   WFPFilterKind
			layer  WFPLayer
			action WFPAction
			weight uint8
			pStart uint16
			pEnd   uint16
		}{
			{sidCoder, WFPFilterV4Permit, WFPLayerV4, WFPActionPermit, 10, 20000, 20099},
			{sidCoder, WFPFilterV4Block, WFPLayerV4, WFPActionBlock, 1, 0, 0},
			{sidCoder, WFPFilterV6Permit, WFPLayerV6, WFPActionPermit, 10, 20000, 20099},
			{sidCoder, WFPFilterV6Block, WFPLayerV6, WFPActionBlock, 1, 0, 0},
			{sidWriter, WFPFilterV4Permit, WFPLayerV4, WFPActionPermit, 10, 20100, 20199},
			{sidWriter, WFPFilterV4Block, WFPLayerV4, WFPActionBlock, 1, 0, 0},
			{sidWriter, WFPFilterV6Permit, WFPLayerV6, WFPActionPermit, 10, 20100, 20199},
			{sidWriter, WFPFilterV6Block, WFPLayerV6, WFPActionBlock, 1, 0, 0},
		}
		seenKeys := make(map[GUID]bool)
		for i, w := range wantFirst {
			f := got[i]
			if f.SID != w.sid || f.Kind != w.kind || f.Layer != w.layer || f.Action != w.action || f.Weight != w.weight {
				t.Fatalf("filter[%d] = %+v, want %+v", i, f, w)
			}
			if !f.Persistent {
				t.Fatalf("filter[%d] Persistent = false, want true", i)
			}
			if f.PortStart != w.pStart || f.PortEnd != w.pEnd {
				t.Fatalf("filter[%d] ports = %d-%d, want %d-%d", i, f.PortStart, f.PortEnd, w.pStart, w.pEnd)
			}
			wantSDDL := "O:SYG:SYD:(A;;CC;;;" + w.sid + ")"
			if f.SDDL != wantSDDL {
				t.Fatalf("filter[%d] SDDL = %q, want %q", i, f.SDDL, wantSDDL)
			}
			if seenKeys[f.Key] {
				t.Fatalf("duplicate filter key %s", f.Key)
			}
			seenKeys[f.Key] = true
		}
	})
}

func TestEvaluateWFPStateDrift(t *testing.T) {
	const sidCoder = "S-1-5-21-1000-2000-3000-1001"
	users := []UserRange{{Name: "coder", SID: sidCoder, Slot: 0}}
	wanted, err := BuildWantedFilters(users, 20000)
	if err != nil {
		t.Fatalf("BuildWantedFilters: %v", err)
	}

	toObserved := func(ws []WantedFilter) ObservedWFPState {
		obs := ObservedWFPState{
			ProviderPresent:    true,
			ProviderPersistent: true,
			SubLayerPresent:    true,
			SubLayerPersistent: true,
			SubLayerWeight:     TrellisSubLayerWeight,
			SubLayerProviderOK: true,
		}
		for _, w := range ws {
			f := ObservedFilter{
				Key:            w.Key,
				Name:           w.Name,
				ProviderKey:    TrellisProviderGUID,
				HasProviderKey: true,
				Layer:          w.Layer,
				Action:         w.Action,
				Weight:         w.Weight,
				HasUint8Weight: true,
				Persistent:     w.Persistent,
				SID:            w.SID,
				SDDL:           w.SDDL,
				HasUserCond:    true,
			}
			if w.Action == WFPActionPermit {
				f.HasAddrCond = true
				f.RemoteLoopback = true
				f.HasPortCond = true
				f.PortStart = w.PortStart
				f.PortEnd = w.PortEnd
			}
			obs.Filters = append(obs.Filters, f)
		}
		return obs
	}

	t.Run("exact match has no drift", func(t *testing.T) {
		obs := toObserved(wanted)
		st, err := EvaluateWFPState(obs, users, 20000, true)
		if err != nil {
			t.Fatalf("EvaluateWFPState: %v", err)
		}
		if !st.TablePresent || st.Drift {
			t.Fatalf("got %+v, want TablePresent=true Drift=false", st)
		}

		// Structural check without expected users also passes.
		st2, err := EvaluateWFPState(obs, nil, 20000, false)
		if err != nil {
			t.Fatalf("EvaluateWFPState(structural): %v", err)
		}
		if !st2.TablePresent || st2.Drift {
			t.Fatalf("structural got %+v, want TablePresent=true Drift=false", st2)
		}
	})

	t.Run("absent provider and sublayer", func(t *testing.T) {
		st, err := EvaluateWFPState(ObservedWFPState{}, nil, 20000, false)
		if err != nil {
			t.Fatalf("EvaluateWFPState: %v", err)
		}
		if st.TablePresent || st.Drift {
			t.Fatalf("got %+v, want TablePresent=false Drift=false", st)
		}
	})

	t.Run("missing sublayer while provider exists reports TablePresent=false Drift=true", func(t *testing.T) {
		obs := ObservedWFPState{ProviderPresent: true, ProviderPersistent: true}
		st, err := EvaluateWFPState(obs, users, 20000, true)
		if err != nil {
			t.Fatalf("EvaluateWFPState: %v", err)
		}
		if st.TablePresent || !st.Drift {
			t.Fatalf("got %+v, want TablePresent=false Drift=true", st)
		}
	})

	t.Run("missing filter reports drift", func(t *testing.T) {
		obs := toObserved(wanted)
		obs.Filters = obs.Filters[:3]
		st, err := EvaluateWFPState(obs, users, 20000, true)
		if err != nil {
			t.Fatalf("EvaluateWFPState: %v", err)
		}
		if !st.TablePresent || !st.Drift || len(st.Details) == 0 {
			t.Fatalf("got %+v, want Drift=true with details", st)
		}
		// Structural check also catches missing v6 block for that SID.
		st2, err := EvaluateWFPState(obs, nil, 20000, false)
		if err != nil {
			t.Fatalf("EvaluateWFPState(structural): %v", err)
		}
		if !st2.TablePresent || !st2.Drift {
			t.Fatalf("structural got %+v, want Drift=true", st2)
		}
	})

	t.Run("changed port range reports drift", func(t *testing.T) {
		obs := toObserved(wanted)
		obs.Filters[0].PortEnd = 20050
		st, err := EvaluateWFPState(obs, users, 20000, true)
		if err != nil {
			t.Fatalf("EvaluateWFPState: %v", err)
		}
		if !st.TablePresent || !st.Drift {
			t.Fatalf("got %+v, want Drift=true", st)
		}
	})

	t.Run("non-persistent filter reports drift", func(t *testing.T) {
		obs := toObserved(wanted)
		obs.Filters[1].Persistent = false
		st, err := EvaluateWFPState(obs, users, 20000, true)
		if err != nil {
			t.Fatalf("EvaluateWFPState: %v", err)
		}
		if !st.TablePresent || !st.Drift {
			t.Fatalf("got %+v, want Drift=true", st)
		}
	})

	t.Run("extra unexpected filter reports drift", func(t *testing.T) {
		obs := toObserved(wanted)
		obs.Filters = append(obs.Filters, ObservedFilter{
			Key:            GUID{Data1: 1},
			Name:           "rogue",
			ProviderKey:    TrellisProviderGUID,
			HasProviderKey: true,
			Layer:          WFPLayerV4,
			Action:         WFPActionPermit,
			Weight:         99,
			HasUint8Weight: true,
			Persistent:     true,
		})
		st, err := EvaluateWFPState(obs, users, 20000, true)
		if err != nil {
			t.Fatalf("EvaluateWFPState: %v", err)
		}
		if !st.TablePresent || !st.Drift {
			t.Fatalf("got %+v, want Drift=true", st)
		}
	})

	t.Run("empty or invalid user SID in CheckUsers state evaluation returns E_BAD_REQUEST", func(t *testing.T) {
		obs := toObserved(wanted)
		_, err := EvaluateWFPState(obs, []UserRange{{Name: "bad", SID: "", Slot: 0}}, 20000, true)
		var te *errs.Error
		if !errors.As(err, &te) || te.Code != errs.E_BAD_REQUEST {
			t.Fatalf("err = %v, want %s", err, errs.E_BAD_REQUEST)
		}
	})
}
