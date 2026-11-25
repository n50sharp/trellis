package policy_test

import (
	"testing"

	"trellis.dev/core/internal/policy"
)

func TestResolveDirPrefersNewerStoredVersion(t *testing.T) {
	old := policy.PackagedDir
	policy.PackagedDir = policyDir(t)
	defer func() { policy.PackagedDir = old }()
	state := t.TempDir()
	if got := policy.ResolveDir(state, "packaged"); got != "packaged" {
		t.Fatalf("empty state = %s", got)
	}
	s := policy.OpenStore(state)
	vi, err := s.SaveAs("4", policy.SaveInput{Schema: []byte("s"), Policies: []byte("p")})
	if err != nil || vi.Version != "4" {
		t.Fatalf("SaveAs = %+v %v", vi, err)
	}
	if got := policy.ResolveDir(state, "packaged"); got != "packaged" {
		t.Fatalf("saved but not current = %s", got)
	}
	if err := s.SetCurrent("4"); err != nil {
		t.Fatal(err)
	}
	got := policy.ResolveDir(state, "packaged")
	if got == "packaged" {
		t.Fatal("current version 4 not preferred")
	}
	if b, err := policy.LoadBundleFromDir(got); err != nil || string(b.Policies) != "p" {
		t.Fatalf("serve loader cannot read the resolved dir: %v", err)
	}
}
