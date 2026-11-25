package policy_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/policy"
)

func defaultPolicies(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(policyDir(t), "default.cedar"))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestCheckCleanDraftPasses(t *testing.T) {
	t.Parallel()
	res, err := policy.CheckIn(policy.CheckRequest{Policies: defaultPolicies(t)}, policyDir(t))
	if err != nil || !res.OK || res.Golden.Total < 20 || res.Golden.Passed != res.Golden.Total {
		t.Fatalf("clean draft: %+v %v", res, err)
	}
}

func TestCheckNamesFlippedCase(t *testing.T) {
	t.Parallel()
	draft := defaultPolicies(t) + "\n@id(\"no-ws-write\") forbid (principal, action == Action::\"fs.write\", resource);\n"
	res, err := policy.CheckIn(policy.CheckRequest{Policies: draft}, policyDir(t))
	if err != nil || res.OK || len(res.Errors) != 0 {
		t.Fatalf("draft: %+v %v", res, err)
	}
	found := false
	for _, f := range res.Golden.Flipped {
		found = found || f.Name == "agent_ws_write_posix_permit" && f.Expected == "permit" && f.Got == "forbid"
	}
	if !found {
		t.Fatalf("flipped = %+v", res.Golden.Flipped)
	}
}

func TestCheckCompileErrorNamesFile(t *testing.T) {
	t.Parallel()
	res, err := policy.CheckIn(policy.CheckRequest{Policies: "permit (principal"}, policyDir(t))
	if err != nil || res.OK || len(res.Errors) != 1 || res.Errors[0].File != "policies.cedar" || res.Errors[0].Msg == "" {
		t.Fatalf("policies error: %+v %v", res, err)
	}
	res, _ = policy.CheckIn(policy.CheckRequest{Schema: "entity {", Policies: defaultPolicies(t)}, policyDir(t))
	if res.OK || len(res.Errors) != 1 || !strings.HasPrefix(res.Errors[0].File, "schema") {
		t.Fatalf("schema error: %+v", res)
	}
}
