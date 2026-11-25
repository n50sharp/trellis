package policy_test

import (
	"encoding/json"
	"testing"

	"trellis.dev/core/internal/policy"
)

func TestStoreRoundTrip(t *testing.T) {
	policy.PackagedDir = policyDir(t) // sequential: no t.Parallel
	dir := t.TempDir()
	s := policy.OpenStore(dir)
	if c := s.Current(); c.Version != "0" || c.Hash == "" {
		t.Fatalf("current = %+v", c)
	}
	g := []policy.GoldenCase{{Name: "x", Request: json.RawMessage(`{}`), Expected: json.RawMessage(`{}`)}}
	v1, err := s.Save(policy.SaveInput{Schema: []byte("s"), Policies: []byte("p1"), Golden: g, By: "owner", Note: "n"})
	if err != nil || v1.Version != "1" || v1.Parent != "0" {
		t.Fatalf("v1 = %+v %v", v1, err)
	}
	v2, err := s.Save(policy.SaveInput{Schema: []byte("s"), Policies: []byte("p0"), RollbackOf: "1"})
	if err != nil || v2.Version != "2" {
		t.Fatalf("v2 = %+v %v", v2, err)
	}
	if err := s.SetCurrent("1"); err != nil || s.Current().Version != "1" {
		t.Fatalf("current after set: %+v %v", s.Current(), err)
	}
	if err := s.SetCurrent("9"); err == nil {
		t.Fatal("SetCurrent of unknown version succeeded")
	}
	list, err := s.List()
	if err != nil || len(list) != 3 || list[2].RollbackOf != "1" {
		t.Fatalf("list = %+v %v", list, err)
	}
	vi, files, err := s.Get("1")
	if err != nil || vi.Hash != v1.Hash || files["policies"] != "p1" || files["schema"] != "s" {
		t.Fatalf("get = %+v %v %v", vi, files, err)
	}
	res, err := policy.Versions(dir, "2")
	if err != nil || res.Current.Version != "1" || len(res.Versions) != 3 || res.Files["policies"] != "p0" {
		t.Fatalf("Versions = %+v %v", res, err)
	}
}
