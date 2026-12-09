// K6b (Kheira v1.1.0 C17, docs/78-v110-design.md 6.2): the built-in forbid of remote repository writes for the
// background agent (builtin/background.cedar, compiled into the hard line). One case per spelling; other agents and
// read-only commands are not touched.
package policy_test

import (
	"slices"
	"testing"

	"trellis.dev/core/internal/policy"
)

func TestBackgroundRemoteVCSForbid(t *testing.T) {
	t.Parallel()
	eng := policy.NewNoBundleEngine()
	decide := func(principal, argv string) policy.Decision {
		return eng.Decide(policy.Request{
			Principal: principal, Action: "exec.run",
			Resource: policy.Resource{Attrs: map[string]string{"argv": argv}},
			Context:  policy.Context{Risk: 2, WorkspaceRoot: "/srv/trellis/ws/background"},
		})
	}
	forbid := []string{
		// git push, every form
		"git push",
		"git push origin main",
		"git push origin feature/x",
		"git push --force-with-lease origin HEAD:refs/heads/fix",
		"git push --all",
		"git push --mirror backup",
		"git push --tags",
		"git -C /srv/repo push origin main",
		"git -c http.extraheader=x push",
		"/usr/bin/git push origin main",
		`C:\Program Files\Git\bin\git.exe push origin main`,
		"sh -c 'git push origin main'",
		"cd repo && git push",
		// pull request merge
		"gh pr merge 12 --squash",
		"gh pr merge --admin --merge 7",
		"gh -R owner/repo pr merge 3",
		"/usr/local/bin/gh pr merge 5 --auto",
		"glab mr merge 9",
		"hub pr merge 4",
		// releases
		"gh release create v1.2.0 dist/app.tgz",
		"gh release delete v1.1.0 --yes",
		"gh release edit v1.2.0 --draft=false",
		"gh release upload v1.2.0 extra.zip",
		"glab release create v1",
		// GitHub API writes
		"gh api -X POST repos/o/r/pulls",
		"gh api -XPOST repos/o/r/issues",
		"gh api --method PATCH repos/o/r",
		"gh api --method=DELETE repos/o/r/git/refs/heads/x",
		"gh api -X PUT repos/o/r/pulls/1/merge",
		"gh api repos/o/r/issues -f title=hello",
		"gh api repos/o/r/issues -F body=@notes.md",
		"gh api repos/o/r/contents/a --input body.json",
		"gh api repos/o/r/labels --raw-field name=bug",
		`gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`,
	}
	allow := []string{
		"git status",
		"git log --oneline -5",
		"git diff HEAD~1",
		"git fetch origin",
		"gh pr view 12",
		"gh pr list",
		"gh release view v1.0",
		"gh release list",
		"gh api repos/o/r",
		"gh api -X GET repos/o/r/pulls -f state=open",
		"gh api --method=GET search/issues -f q=bug",
		"echo push",
	}
	for _, argv := range forbid {
		got := decide("agent:background", argv)
		if got.Effect != policy.Forbid || !got.Hardline || !slices.Contains(got.PolicyIDs, "hl-background-remote-vcs") {
			t.Errorf("background %q: got effect=%s hardline=%v ids=%v, want hardline forbid hl-background-remote-vcs", argv, got.Effect, got.Hardline, got.PolicyIDs)
		}
		// the same command from another agent is not this rule's business
		if other := decide("agent:coder", argv); slices.Contains(other.PolicyIDs, "hl-background-remote-vcs") {
			t.Errorf("coder %q: the background rule matched another agent: %+v", argv, other)
		}
	}
	for _, argv := range allow {
		if got := decide("agent:background", argv); slices.Contains(got.PolicyIDs, "hl-background-remote-vcs") || got.Hardline {
			t.Errorf("background %q: got effect=%s hardline=%v ids=%v, want no hard line", argv, got.Effect, got.Hardline, got.PolicyIDs)
		}
	}
}
