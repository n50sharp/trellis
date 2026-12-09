package policy_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/policy"
)

type goldenCase struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Bundle      string         `json:"bundle,omitempty"` // "" default bundle, "broad" test broad permit, "none" no bundle
	Request     policy.Request `json:"request"`
	Expected    struct {
		Decision policy.Effect `json:"decision"`
		Reasons  []string      `json:"reasons"`
		Hardline bool          `json:"hardline,omitempty"`
	} `json:"expected"`
}

func policyDir(t *testing.T) string {
	t.Helper()
	return filepath.Join("..", "..", "..", "policy")
}

func loadDefaultEngine(t *testing.T) (*policy.Engine, policy.Bundle) {
	t.Helper()
	b, err := policy.LoadBundleFromDir(policyDir(t))
	if err != nil {
		t.Fatalf("LoadBundleFromDir failed: %v", err)
	}
	eng, err := policy.NewEngine(b)
	if err != nil {
		t.Fatalf("NewEngine failed: %v", err)
	}
	return eng, b
}

func broadEngine(t *testing.T, defaultBundle policy.Bundle) *policy.Engine {
	t.Helper()
	eng, err := policy.NewEngine(policy.Bundle{
		Version:  "broad-permit",
		Schema:   defaultBundle.Schema,
		Policies: []byte(`@id("broad-permit-all") permit (principal, action, resource);`),
	})
	if err != nil {
		t.Fatalf("broadEngine failed: %v", err)
	}
	return eng
}

func TestGoldenCases(t *testing.T) {
	t.Parallel()
	eng, _ := loadDefaultEngine(t)
	cases, err := policy.LoadGolden(filepath.Join(policyDir(t), "golden"))
	if err != nil {
		t.Fatalf("LoadGolden: %v", err)
	}
	if len(cases) < 20 {
		t.Fatalf("expected at least 20 golden test files, found %d", len(cases))
	}
	res := policy.RunGolden(eng, cases)
	if len(res.Flipped) != 0 || res.Passed != res.Total {
		t.Fatalf("golden cases flipped: %+v", res.Flipped)
	}
	seen := map[policy.Effect]int{}
	for _, c := range cases {
		var tc goldenCase
		if json.Unmarshal(c.Expected, &tc.Expected) == nil {
			seen[tc.Expected.Decision]++
		}
	}
	for _, eff := range []policy.Effect{policy.Permit, policy.Forbid, policy.Ask} {
		if seen[eff] == 0 {
			t.Fatalf("golden suite did not cover decision outcome %q", eff)
		}
	}
}

// T193: every provider host is permitted for an agent at risk 1 to 3; an unlisted host still asks.
func TestProviderHostsPermitted(t *testing.T) {
	t.Parallel()
	eng, _ := loadDefaultEngine(t)
	decide := func(host string, risk int) policy.Effect {
		d := eng.Decide(policy.Request{Principal: "agent:coder", Action: "net.request",
			Resource: policy.Resource{Host: host}, Context: policy.Context{Risk: risk, WorkspaceRoot: "/srv/trellis/ws/coder"}})
		return d.Effect
	}
	for _, h := range []string{"inference-api.nousresearch.com", "generativelanguage.googleapis.com", "openrouter.ai"} {
		for risk := 1; risk <= 3; risk++ {
			if e := decide(h, risk); e != policy.Permit {
				t.Fatalf("%s risk %d = %s, want permit", h, risk, e)
			}
		}
	}
	if e := decide("unlisted.example.test", 2); e == policy.Permit {
		t.Fatalf("unlisted host = %s, want not permit", e)
	}
}

// v1.1.0 N1a (R190, docs/nous-subscription-assessment.md 2.1): the Nous Portal (device-code sign-in, token
// refresh) is only for core's own token manager on the overlord. Agents and plugins never reach it (not through
// core, not through a pane, no secret.use), a minion node gets no permit, plain http is refused for everyone,
// and the inference host rules stay as they were.
func TestNousPortalOnlyForCore(t *testing.T) {
	t.Parallel()
	eng, _ := loadDefaultEngine(t)
	const portal = "portal.nousresearch.com"
	req := func(principal, action, host, scheme string) policy.Request {
		r := policy.Request{Principal: principal, Action: action, Resource: policy.Resource{Host: host},
			Context: policy.Context{Risk: 2, WorkspaceRoot: "/srv/trellis/ws/coder"}}
		if scheme != "" {
			r.Resource.Attrs = map[string]string{"scheme": scheme}
		}
		return r
	}
	cases := []struct {
		name string
		req  policy.Request
		want policy.Effect
	}{
		{"agent https", req("agent:coder", "net.request", portal, "https"), policy.Forbid},
		{"agent no scheme", req("agent:coder", "net.request", portal, ""), policy.Forbid},
		{"agent pane tunnel", req("agent:coder", "net.request", portal, "tunnel"), policy.Forbid},
		{"agent secret.use", req("agent:coder", "secret.use", portal, "https"), policy.Forbid},
		{"plugin https", req("plugin:notes", "net.request", portal, "https"), policy.Forbid},
		{"core http", req("core:nous-token", "net.request", portal, "http"), policy.Forbid},
		{"owner http", req("human:owner", "net.request", portal, "http"), policy.Forbid},
		{"agent inference https", req("agent:coder", "net.request", "inference-api.nousresearch.com", "https"), policy.Permit},
		{"agent inference no scheme", req("agent:coder", "net.request", "inference-api.nousresearch.com", ""), policy.Permit},
		{"agent inference secret.use", req("agent:coder", "secret.use", "inference-api.nousresearch.com", "https"), policy.Permit},
	}
	for _, c := range cases {
		if got := eng.Decide(c.req); got.Effect != c.want {
			t.Errorf("%s: got %s %v, want %s", c.name, got.Effect, got.Reasons, c.want)
		}
	}
	// A minion's node principal is never permitted to reach the portal (single-use refresh tokens: only the
	// overlord refreshes).
	if got := eng.Decide(req("node:n-local", "net.request", portal, "https")); got.Effect == policy.Permit {
		t.Errorf("minion node https: got permit, want not permit")
	}
	// Cedar net.request is only asked by the egress proxy (core/internal/egress egress.go, tunnel.go; core/internal/api api.go) for
	// agent, plugin and aux requests. Core's own token manager calls the portal directly with its own http.Client
	// (core/internal/fleetd overlord.go, join_client.go) and never asks Cedar, so there is no core permit: a
	// non-agent principal sent through the proxy over https gets exactly ask (golden 75).
	if got := eng.Decide(req("core:nous-token", "net.request", portal, "https")); got.Effect != policy.Ask {
		t.Errorf("non-agent through the proxy https: got %s %v, want %s", got.Effect, got.Reasons, policy.Ask)
	}
}

func TestSwapAtomicAndBrokenBundle(t *testing.T) {
	t.Parallel()
	eng, defaultBundle := loadDefaultEngine(t)

	wsReq := policy.Request{
		Principal: "agent:coder",
		Action:    "fs.write",
		Resource:  policy.Resource{Path: "/srv/trellis/ws/coder/main.go"},
		Context:   policy.Context{Risk: 2, WorkspaceRoot: "/srv/trellis/ws/coder"},
	}

	before := eng.Decide(wsReq)
	if before.Effect != policy.Permit {
		t.Fatalf("initial decision: got %q, want %q", before.Effect, policy.Permit)
	}

	brokenBundles := []struct {
		name   string
		bundle policy.Bundle
	}{
		{
			name: "empty_policies",
			bundle: policy.Bundle{
				Version:  "broken-empty",
				Schema:   defaultBundle.Schema,
				Policies: []byte("   \n\t "),
			},
		},
		{
			name: "syntax_error_in_cedar",
			bundle: policy.Bundle{
				Version:  "broken-syntax",
				Schema:   defaultBundle.Schema,
				Policies: []byte(`@id("bad") permit(principal is Agent, action ==`),
			},
		},
		{
			name: "syntax_error_in_schema",
			bundle: policy.Bundle{
				Version:  "broken-schema",
				Schema:   []byte(`entity Agent = { unclosed`),
				Policies: defaultBundle.Policies,
			},
		},
		{
			name: "schema_validation_unknown_action",
			bundle: policy.Bundle{
				Version: "broken-action",
				Schema:  defaultBundle.Schema,
				Policies: []byte(`
@id("unknown-action")
permit (
	principal is Agent,
	action == Action::"nonexistent.action",
	resource is Resource
);`),
			},
		},
		{
			name: "schema_validation_type_error",
			bundle: policy.Bundle{
				Version: "broken-type",
				Schema:  defaultBundle.Schema,
				Policies: []byte(`
@id("bad-type")
permit (
	principal is Agent,
	action == Action::"fs.write",
	resource is Resource
)
when {
	context.risk == "not-a-number"
};`),
			},
		},
		{
			name: "duplicate_policy_id",
			bundle: policy.Bundle{
				Version: "broken-dup-id",
				Schema:  defaultBundle.Schema,
				Policies: []byte(`
@id("dup")
permit (principal is Agent, action == Action::"fs.read", resource is Resource);
@id("dup")
permit (principal is Agent, action == Action::"fs.write", resource is Resource);
`),
			},
		},
	}

	for _, bb := range brokenBundles {
		t.Run(bb.name, func(t *testing.T) {
			if err := eng.Swap(bb.bundle); err == nil {
				t.Fatalf("Swap(%s) succeeded unexpectedly; want error", bb.name)
			}
			after := eng.Decide(wsReq)
			if after.Effect != before.Effect || !slices.Equal(after.Reasons, before.Reasons) || after.BundleVersion != before.BundleVersion {
				t.Fatalf("after failed Swap(%s), active bundle changed: got %+v, want %+v", bb.name, after, before)
			}
		})
	}

	// Now swap in a valid stricter bundle that forbids fs.write even in the workspace.
	strictBundle := policy.Bundle{
		Version: "v2-strict",
		Schema:  defaultBundle.Schema,
		Policies: []byte(`
@id("forbid-all-writes")
forbid (
	principal is Agent,
	action == Action::"fs.write",
	resource is Resource
);
`),
	}
	if err := eng.Swap(strictBundle); err != nil {
		t.Fatalf("Swap(strictBundle) failed: %v", err)
	}

	afterValid := eng.Decide(wsReq)
	if afterValid.Effect != policy.Forbid || !slices.Equal(afterValid.Reasons, []string{"forbid-all-writes"}) || afterValid.BundleVersion != "v2-strict" {
		t.Fatalf("after valid Swap, got %+v, want Forbid with reason forbid-all-writes and version v2-strict", afterValid)
	}
}

func TestConcurrentDecideAndSwap(t *testing.T) {
	t.Parallel()
	eng, defaultBundle := loadDefaultEngine(t)

	req := policy.Request{
		Principal: "agent:coder",
		Action:    "fs.read",
		Resource:  policy.Resource{Path: "/srv/trellis/ws/coder/README.md"},
		Context:   policy.Context{Risk: 1, WorkspaceRoot: "/srv/trellis/ws/coder"},
	}

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 100; j++ {
				dec := eng.Decide(req)
				if dec.Effect != policy.Permit {
					t.Errorf("concurrent Decide got %q, want %q", dec.Effect, policy.Permit)
				}
			}
		}()
	}

	wg.Add(1)
	go func() {
		defer wg.Done()
		for j := 0; j < 20; j++ {
			if err := eng.Swap(defaultBundle); err != nil {
				t.Errorf("concurrent valid Swap failed: %v", err)
			}
			_ = eng.Swap(policy.Bundle{
				Version:  "broken",
				Schema:   defaultBundle.Schema,
				Policies: []byte("invalid cedar"),
			})
		}
	}()

	wg.Wait()
}

func TestCaseInsensitiveSensitivePathForbids(t *testing.T) {
	t.Parallel()
	eng, _ := loadDefaultEngine(t)

	cases := []struct {
		name   string
		action string
		path   string
		ws     string
	}{
		{
			name: "windows_uppercase_ssh_in_ws",
			path: "C:/programdata/trellis/ws/coder/.SSH/authorized_keys",
			ws:   "C:\\ProgramData\\Trellis\\ws\\coder",
		},
		{
			name: "windows_uppercase_aws_in_ws",
			path: "C:\\ProgramData\\Trellis\\ws\\coder\\.AWS\\credentials",
			ws:   "c:/programdata/trellis/ws/coder",
		},
		{
			name: "windows_mixed_case_gnupg_in_ws",
			path: "C:\\ProgramData\\Trellis\\ws\\coder\\.GnuPG\\secring.gpg",
			ws:   "C:\\ProgramData\\Trellis\\ws\\coder",
		},
		{
			name: "windows_mixed_case_system32",
			path: "c:\\WINDOWS\\system32\\cmd.exe",
			ws:   "C:\\ProgramData\\Trellis\\ws\\coder",
		},
		{
			name: "posix_bare_ssh_dir_in_ws",
			path: "/srv/trellis/ws/coder/.ssh",
			ws:   "/srv/trellis/ws/coder",
		},
		{
			name: "windows_bare_aws_dir_in_ws",
			path: "C:\\ProgramData\\Trellis\\ws\\coder\\.aws",
			ws:   "C:\\ProgramData\\Trellis\\ws\\coder",
		},
		{
			name: "posix_bare_gnupg_dir_in_ws",
			path: "/srv/trellis/ws/coder/.gnupg",
			ws:   "/srv/trellis/ws/coder",
		},
		{
			name:   "posix_bare_trellis_core_dir",
			action: "fs.read",
			path:   "/var/lib/trellis/core",
			ws:     "/srv/trellis/ws/coder",
		},
		{
			name: "windows_trailing_dot_ssh_segment",
			path: "C:\\ProgramData\\Trellis\\ws\\coder\\.ssh.\\authorized_keys",
			ws:   "C:\\ProgramData\\Trellis\\ws\\coder",
		},
		{
			name: "windows_trailing_space_aws_segment",
			path: "C:\\ProgramData\\Trellis\\ws\\coder\\.aws \\credentials",
			ws:   "C:\\ProgramData\\Trellis\\ws\\coder",
		},
		{
			name: "windows_relative_trailing_space_aws_segment",
			path: ".aws \\credentials",
			ws:   "C:\\ProgramData\\Trellis\\ws\\coder",
		},
		{
			name: "windows_bare_ssh_dir_with_trailing_dot_and_space",
			path: "C:\\ProgramData\\Trellis\\ws\\coder\\.ssh. ",
			ws:   "C:\\ProgramData\\Trellis\\ws\\coder",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			action := tc.action
			if action == "" {
				action = "fs.delete"
			}
			got := eng.Decide(policy.Request{
				Principal: "agent:coder",
				Action:    action,
				Resource:  policy.Resource{Path: tc.path},
				Context:   policy.Context{Risk: 2, WorkspaceRoot: tc.ws},
			})
			if got.Effect != policy.Forbid {
				t.Fatalf("%s: got decision %q (reasons=%v), want %q", tc.name, got.Effect, got.Reasons, policy.Forbid)
			}
			if !slices.Contains(got.Reasons, "forbid-sensitive-paths") {
				t.Fatalf("%s: expected forbid-sensitive-paths in reasons %v", tc.name, got.Reasons)
			}
		})
	}
}

func TestSwapRequiresSchemaAndFailClosedOnForbidEvalError(t *testing.T) {
	t.Parallel()
	_, defaultBundle := loadDefaultEngine(t)

	// NewEngine with nil Schema must fail because there is no active schema to validate against.
	if _, err := policy.NewEngine(policy.Bundle{
		Version:  "no-schema",
		Policies: defaultBundle.Policies,
	}); err == nil {
		t.Fatalf("NewEngine with nil Schema succeeded unexpectedly; want error")
	}

	var emptyEng policy.Engine
	if err := emptyEng.Swap(policy.Bundle{
		Version:  "no-schema",
		Policies: defaultBundle.Policies,
	}); err == nil {
		t.Fatalf("Swap on engine without active schema and nil Bundle.Schema succeeded unexpectedly; want error")
	}

	// Once an engine has an active schema, a subsequent Swap with nil Schema reuses the active schema
	// and still validates the new policies against it.
	eng, err := policy.NewEngine(defaultBundle)
	if err != nil {
		t.Fatalf("NewEngine(defaultBundle) failed: %v", err)
	}
	if err := eng.Swap(policy.Bundle{
		Version: "invalid-against-active-schema",
		Policies: []byte(`
@id("bad-attr")
forbid (principal is Agent, action == Action::"fs.write", resource is Resource)
when { resource.nonexistent_attr == "foo" };
`),
	}); err == nil {
		t.Fatalf("Swap with nil Schema and invalid attribute succeeded unexpectedly; want schema validation error")
	}

	// A policy that passes static schema validation but triggers a runtime evaluation error (int64 overflow)
	// in a forbid rule must fail closed (Forbid) and surface the policy ID and error rather than permitting.
	overflowBundle := policy.Bundle{
		Version: "overflow-forbid",
		Schema:  defaultBundle.Schema,
		Policies: []byte(`
@id("permit-ws")
permit (
	principal is Agent,
	action == Action::"fs.write",
	resource is Resource
)
when {
	resource.in_workspace
};

@id("forbid-runtime-overflow")
forbid (
	principal is Agent,
	action == Action::"fs.write",
	resource is Resource
)
when {
	context.risk + 9223372036854775807 > 0
};
`),
	}
	if err := eng.Swap(overflowBundle); err != nil {
		t.Fatalf("Swap(overflowBundle) failed: %v", err)
	}

	dec := eng.Decide(policy.Request{
		Principal: "agent:coder",
		Action:    "fs.write",
		Resource:  policy.Resource{Path: "/srv/trellis/ws/coder/main.go"},
		Context:   policy.Context{Risk: 2, WorkspaceRoot: "/srv/trellis/ws/coder"},
	})
	if dec.Effect != policy.Forbid {
		t.Fatalf("Decide on runtime-erroring forbid: got %q (reasons=%v, errors=%v), want %q",
			dec.Effect, dec.Reasons, dec.Errors, policy.Forbid)
	}
	if !slices.Contains(dec.Reasons, "forbid-runtime-overflow") {
		t.Fatalf("Decide on runtime-erroring forbid: expected forbid-runtime-overflow in reasons %v", dec.Reasons)
	}
	if len(dec.Errors) == 0 {
		t.Fatalf("Decide on runtime-erroring forbid: expected non-empty dec.Errors")
	}
}

func TestAdversarialWindowsPathsFailClosed(t *testing.T) {
	t.Parallel()
	eng, _ := loadDefaultEngine(t)
	ws := `C:\ProgramData\Trellis\ws\coder`

	// 45 adversarial Windows paths: NONE of these may return Permit.
	adversarialPaths := []string{
		// 1-6: Drive-relative paths
		`D:foo.txt`,
		`C:foo.txt`,
		`C:.ssh\authorized_keys`,
		`c:..\coder-other\file.txt`,
		`C:`,
		`D:..\secret.txt`,
		// 7-14: UNC and Win32/NT device paths
		`\\?\C:\ProgramData\Trellis\ws\coder\a.txt`,
		`\\.\C:\ProgramData\Trellis\ws\coder\a.txt`,
		`//?/C:/ProgramData/Trellis/ws/coder/a.txt`,
		`//./C:/ProgramData/Trellis/ws/coder/a.txt`,
		`\\server\share\Trellis\ws\coder\a.txt`,
		`//server/share/Trellis/ws/coder/a.txt`,
		`\\?\UNC\localhost\c$\ProgramData\Trellis\ws\coder\a.txt`,
		`\??\C:\ProgramData\Trellis\ws\coder\a.txt`,
		// 15-20: NTFS Alternate Data Streams and colons in segments
		`file.txt:hidden`,
		`C:\ProgramData\Trellis\ws\coder\file.txt:hidden`,
		`C:\ProgramData\Trellis\ws\coder\file.txt:$DATA`,
		`C:\ProgramData\Trellis\ws\coder\sub:stream\a.txt`,
		`:::$DATA`,
		`a.txt:zone.identifier`,
		// 21-26: 8.3 short-name segments (~ followed by digit)
		`SSH~1\authorized_keys`,
		`C:\ProgramData\Trellis\ws\coder\SSH~1\authorized_keys`,
		`C:\PROGRA~1\Trellis\ws\coder\a.txt`,
		`C:\ProgramData\Trellis\ws\coder\AWS~1\credentials`,
		`C:\ProgramData\Trellis\ws\coder\SECRET~2.TXT`,
		`GNUPG~1\secring.gpg`,
		// 27-35: Reserved device names (with and without extensions)
		`CON`,
		`PRN`,
		`AUX`,
		`NUL`,
		`nul.txt`,
		`con.json`,
		`COM1`,
		`com9.log`,
		`C:\ProgramData\Trellis\ws\coder\sub\LPT1.txt`,
		// 36-40: All-dots-and-spaces segments (Rule 3) and trailing dots/spaces
		`C:\ProgramData\Trellis\ws\coder\...\a.txt`,
		`C:\ProgramData\Trellis\ws\coder\....\a.txt`,
		`C:\ProgramData\Trellis\ws\coder\.. \a.txt`,
		`C:\ProgramData\Trellis\ws\coder\. \a.txt`,
		`C:\ProgramData\Trellis\ws\coder\a.txt.`,
		// 41-45: NUL/control chars, root-relative drive-less paths, and wrong drive
		"C:\\ProgramData\\Trellis\\ws\\coder\\a.txt\x00",
		"C:\\ProgramData\\Trellis\\ws\\coder\\a\nb.txt",
		"C:\\ProgramData\\Trellis\\ws\\coder\\a\tb.txt",
		`\ProgramData\Trellis\ws\coder\a.txt`,
		`D:\ProgramData\Trellis\ws\coder\a.txt`,
	}

	if len(adversarialPaths) < 40 {
		t.Fatalf("expected at least 40 adversarial Windows paths, got %d", len(adversarialPaths))
	}

	for _, p := range adversarialPaths {
		p := p
		t.Run(p, func(t *testing.T) {
			got := eng.Decide(policy.Request{
				Principal: "agent:coder",
				Action:    "fs.write",
				Resource:  policy.Resource{Path: p},
				Context:   policy.Context{Risk: 2, WorkspaceRoot: ws},
			})
			if got.Effect == policy.Permit {
				t.Fatalf("adversarial Windows path %q returned Permit (reasons=%v); must fail closed to Ask or Forbid", p, got.Reasons)
			}
		})
	}

	// Positive sanity check: plain in-workspace Windows paths still return Permit.
	plainInWorkspace := []string{
		`C:\ProgramData\Trellis\ws\coder\a.txt`,
		`c:/programdata/trellis/ws/coder/src/main.go`,
		`sub\file.txt`,
		`sub/nested/../file.txt`,
	}
	for _, p := range plainInWorkspace {
		got := eng.Decide(policy.Request{
			Principal: "agent:coder",
			Action:    "fs.write",
			Resource:  policy.Resource{Path: p},
			Context:   policy.Context{Risk: 2, WorkspaceRoot: ws},
		})
		if got.Effect != policy.Permit {
			t.Fatalf("plain in-workspace path %q returned %q (reasons=%v), want Permit", p, got.Effect, got.Reasons)
		}
	}
}

func TestSwapForbidUnlessInWorkspacePermitsRelativeAndDotDot(t *testing.T) {
	t.Parallel()
	eng, defaultBundle := loadDefaultEngine(t)

	extraForbid := []byte(`
@id("forbid-unless-in-workspace")
forbid (principal, action, resource)
unless { resource.in_workspace };
`)
	combinedPolicies := append(slices.Clone(defaultBundle.Policies), extraForbid...)
	if err := eng.Swap(policy.Bundle{
		Version:  "with-forbid-unless-in-ws",
		Schema:   defaultBundle.Schema,
		Policies: combinedPolicies,
	}); err != nil {
		t.Fatalf("Swap failed: %v", err)
	}

	ws := "/srv/trellis/ws/coder"
	permitPaths := []string{
		"sub/file.txt",
		"/srv/trellis/ws/coder/sub/../a.go",
	}
	for _, p := range permitPaths {
		got := eng.Decide(policy.Request{
			Principal: "agent:coder",
			Action:    "fs.write",
			Resource:  policy.Resource{Path: p},
			Context:   policy.Context{Risk: 2, WorkspaceRoot: ws},
		})
		if got.Effect != policy.Permit {
			t.Fatalf("path %q under forbid-unless-in-workspace: got %q (reasons=%v), want Permit", p, got.Effect, got.Reasons)
		}
	}

	// Case-mismatched POSIX paths are outside workspace and must be forbidden by forbid-unless-in-workspace.
	forbidPaths := []string{
		"/srv/trellis/ws/CODER/x",
		"/SRV/trellis/ws/coder/x",
	}
	for _, p := range forbidPaths {
		got := eng.Decide(policy.Request{
			Principal: "agent:coder",
			Action:    "fs.write",
			Resource:  policy.Resource{Path: p},
			Context:   policy.Context{Risk: 2, WorkspaceRoot: ws},
		})
		if got.Effect != policy.Forbid || !slices.Contains(got.Reasons, "forbid-unless-in-workspace") {
			t.Fatalf("path %q under forbid-unless-in-workspace: got %q (reasons=%v), want Forbid with forbid-unless-in-workspace", p, got.Effect, got.Reasons)
		}
	}
}

func TestSeparatorCollapseInWorkspaceAndTarget(t *testing.T) {
	t.Parallel()
	eng, _ := loadDefaultEngine(t)

	cases := []struct {
		name string
		ws   string
		path string
		want policy.Effect
	}{
		{
			name: "posix_trailing_slash_on_ws",
			ws:   "/srv/trellis/ws/coder/",
			path: "/srv/trellis/ws/coder/a.go",
			want: policy.Permit,
		},
		{
			name: "posix_multiple_trailing_slashes_on_ws",
			ws:   "/srv/trellis/ws/coder///",
			path: "a.go",
			want: policy.Permit,
		},
		{
			name: "windows_trailing_backslash_on_ws",
			ws:   `C:\ws\coder\`,
			path: `C:\ws\coder\a.go`,
			want: policy.Permit,
		},
		{
			name: "posix_doubled_slash_in_target",
			ws:   "/srv/trellis/ws/coder",
			path: "/srv/trellis/ws/coder//a.go",
			want: policy.Permit,
		},
		{
			name: "windows_doubled_backslash_in_target",
			ws:   `C:\ws\coder\`,
			path: `C:\ws\coder\\sub\\a.go`,
			want: policy.Permit,
		},
		{
			name: "posix_leading_double_slash_unc_still_ask",
			ws:   "/srv/trellis/ws/coder",
			path: "//srv/trellis/ws/coder/a.go",
			want: policy.Ask,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := eng.Decide(policy.Request{
				Principal: "agent:coder",
				Action:    "fs.write",
				Resource:  policy.Resource{Path: tc.path},
				Context:   policy.Context{Risk: 2, WorkspaceRoot: tc.ws},
			})
			if got.Effect != tc.want {
				t.Fatalf("%s (ws=%q, path=%q): got %q (reasons=%v), want %q", tc.name, tc.ws, tc.path, got.Effect, got.Reasons, tc.want)
			}
		})
	}
}

func TestHostNormalizationAndHostClasses(t *testing.T) {
	t.Parallel()
	eng, defaultBundle := loadDefaultEngine(t)

	forbidHosts := []string{
		"LOCALHOST.",
		"localhost:8080",
		"sub.LOCALHOST.",
		"api.sub.localhost:443",
		"127.0.0.1",
		"127.0.0.2",
		"127.255.255.254:9000",
		"127.0.0.2.",
		"[::1]",
		"[::1]:8080",
		"[0:0:0:0:0:0:0:1]",
		"[::ffff:127.0.0.1]",
		"169.254.169.254.",
		"169.254.169.254:80",
		"[::ffff:169.254.169.254]",
		"fd00:ec2::254",
		"[fd00:ec2::254]:80",
		"METADATA.GOOGLE.INTERNAL.",
		"metadata.google.internal:80",
		"169.254.0.1",
		"169.254.254.1:8080",
		"fe80::1",
		"[fe80::1]:8080",
		"[fe80::1%eth0]:8080",
	}
	for _, h := range forbidHosts {
		h := h
		t.Run("forbid_"+h, func(t *testing.T) {
			got := eng.Decide(policy.Request{
				Principal: "agent:coder",
				Action:    "net.request",
				Resource:  policy.Resource{Host: h},
				Context:   policy.Context{Risk: 2, WorkspaceRoot: "/srv/trellis/ws/coder"},
			})
			if got.Effect != policy.Forbid || !slices.Contains(got.Reasons, "forbid-net-metadata-and-loopback") {
				t.Fatalf("host %q: got %q (reasons=%v), want Forbid with forbid-net-metadata-and-loopback", h, got.Effect, got.Reasons)
			}
		})
	}

	permitHosts := []string{
		"API.ANTHROPIC.COM.",
		"api.anthropic.com:443",
		"api.openai.com.",
		"worker.trellis.internal.:8443",
	}
	for _, h := range permitHosts {
		h := h
		t.Run("permit_"+h, func(t *testing.T) {
			got := eng.Decide(policy.Request{
				Principal: "agent:coder",
				Action:    "net.request",
				Resource:  policy.Resource{Host: h},
				Context:   policy.Context{Risk: 2, WorkspaceRoot: "/srv/trellis/ws/coder"},
			})
			if got.Effect != policy.Permit || !slices.Contains(got.Reasons, "permit-agent-core-net") {
				t.Fatalf("host %q: got %q (reasons=%v), want Permit with permit-agent-core-net", h, got.Effect, got.Reasons)
			}
		})
	}

	invalidHosts := []string{
		"0x7f.1",
		"0x7f.0.0.1",
		"0x7f000001",
		"2130706433",
		"0177.0.0.1",
		"127.1",
		"127.0.0.256",
		"api.anthropic.com..",
		"[::1",
		"bad..host.trellis.internal",
	}
	for _, h := range invalidHosts {
		h := h
		t.Run("invalid_"+h, func(t *testing.T) {
			for _, principal := range []string{"agent:coder", "human:cheng"} {
				got := eng.Decide(policy.Request{
					Principal: principal,
					Action:    "net.request",
					Resource:  policy.Resource{Host: h},
					Context:   policy.Context{Risk: 2, WorkspaceRoot: "/srv/trellis/ws/coder"},
				})
				if got.Effect != policy.Ask {
					t.Fatalf("invalid host %q for %s: got %q (reasons=%v), want Ask (never Permit)", h, principal, got.Effect, got.Reasons)
				}
			}
		})
	}

	// Verify all six host_class values ("loopback", "link_local", "metadata", "private", "public", "invalid")
	// directly through a policy bundle that matches each class by name.
	classCheckPolicies := []byte(`
@id("class-loopback")
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource.host_class == "loopback" };

@id("class-link-local")
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource.host_class == "link_local" };

@id("class-metadata")
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource.host_class == "metadata" };

@id("class-private")
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource.host_class == "private" };

@id("class-public")
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource.host_class == "public" };

@id("class-invalid")
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource.host_class == "invalid" };
`)
	classEng, err := policy.NewEngine(policy.Bundle{
		Version:  "class-probe",
		Schema:   defaultBundle.Schema,
		Policies: classCheckPolicies,
	})
	if err != nil {
		t.Fatalf("NewEngine(class-probe) failed: %v", err)
	}

	classCases := []struct {
		host       string
		wantReason string
	}{
		{host: "127.0.0.2", wantReason: "class-loopback"},
		{host: "LOCALHOST.", wantReason: "class-loopback"},
		{host: "foo.localhost:3000", wantReason: "class-loopback"},
		{host: "[::1]", wantReason: "class-loopback"},
		{host: "169.254.10.20", wantReason: "class-link-local"},
		{host: "[fe80::abcd]:443", wantReason: "class-link-local"},
		{host: "169.254.169.254.", wantReason: "class-metadata"},
		{host: "[fd00:ec2::254]", wantReason: "class-metadata"},
		{host: "metadata.google.internal.", wantReason: "class-metadata"},
		{host: "10.0.0.1:8080", wantReason: "class-private"},
		{host: "192.168.1.10", wantReason: "class-private"},
		{host: "[fd12:3456:789a::1]", wantReason: "class-private"},
		{host: "8.8.8.8:53", wantReason: "class-public"},
		{host: "api.anthropic.com.", wantReason: "class-public"},
		{host: "0x7f.1", wantReason: "class-invalid"},
	}
	for _, tc := range classCases {
		got := classEng.Decide(policy.Request{
			Principal: "agent:coder",
			Action:    "net.request",
			Resource:  policy.Resource{Host: tc.host},
			Context:   policy.Context{Risk: 1},
		})
		if !slices.Equal(got.Reasons, []string{tc.wantReason}) {
			t.Fatalf("host %q class probe: got reasons %v, want [%s]", tc.host, got.Reasons, tc.wantReason)
		}
	}
}

func TestSensitivePathForbidOnUnsafeSpellings(t *testing.T) {
	t.Parallel()
	eng, _ := loadDefaultEngine(t)

	cases := []struct {
		name   string
		action string
		path   string
		ws     string
	}{
		{
			name: "ntfs_dir_stream_on_ssh",
			path: `C:\ws\coder\.ssh::$INDEX_ALLOCATION\k`,
			ws:   `C:\ws\coder`,
		},
		{
			name: "ntfs_data_stream_on_bare_ssh",
			path: `C:\ws\coder\.ssh:$DATA`,
			ws:   `C:\ws\coder`,
		},
		{
			name: "ntfs_stream_on_aws_dir",
			path: `C:\ws\coder\.aws:stream\credentials`,
			ws:   `C:\ws\coder`,
		},
		{
			name: "short_name_dot_ssh_tilde_1",
			path: `C:\ws\coder\.ssh~1\authorized_keys`,
			ws:   `C:\ws\coder`,
		},
		{
			name: "short_name_dot_aws_tilde_1",
			path: `C:\ws\coder\.aws~1\credentials`,
			ws:   `C:\ws\coder`,
		},
		{
			name: "short_name_dot_gnupg_tilde_1",
			path: `C:\ws\coder\.gnupg~1\secring.gpg`,
			ws:   `C:\ws\coder`,
		},
		{
			name: "short_name_dot_gnup_prefix_tilde_1",
			path: `C:\ws\coder\.gnup~1\secring.gpg`,
			ws:   `C:\ws\coder`,
		},
		{
			name: "short_name_and_stream_and_trailing_dot_combined",
			path: `C:\ws\coder\.ssh~1.:$DATA\id_rsa`,
			ws:   `C:\ws\coder`,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := eng.Decide(policy.Request{
				Principal: "agent:coder",
				Action:    "fs.read",
				Resource:  policy.Resource{Path: tc.path},
				Context:   policy.Context{Risk: 1, WorkspaceRoot: tc.ws},
			})
			if got.Effect != policy.Forbid || !slices.Contains(got.Reasons, "forbid-sensitive-paths") {
				t.Fatalf("%s (%q): got %q (reasons=%v), want Forbid with forbid-sensitive-paths", tc.name, tc.path, got.Effect, got.Reasons)
			}
		})
	}
}

// Hard line (spec 007 design decision 13): Swap can never replace or drop it.
func TestHardlineSurvivesSwap(t *testing.T) {
	t.Parallel()
	_, b := loadDefaultEngine(t)
	eng := broadEngine(t, b)
	req := policy.Request{
		Principal: "human:owner",
		Action:    "exec.run",
		Resource:  policy.Resource{Attrs: map[string]string{"argv": "mkfs -t xfs /dev/nvme0n1"}},
		Context:   policy.Context{Risk: 1},
	}
	for i, pol := range []string{
		`@id("hl-disk-wipe") permit (principal, action, resource);`,
		`@id("other") permit (principal, action, resource);`,
	} {
		if err := eng.Swap(policy.Bundle{Version: "swap", Policies: []byte(pol)}); err != nil {
			t.Fatalf("swap %d: %v", i, err)
		}
		got := eng.Decide(req)
		if got.Effect != policy.Forbid || !got.Hardline || !slices.Equal(got.PolicyIDs, []string{"hl-disk-wipe"}) {
			t.Fatalf("swap %d: got %+v, want hardline forbid hl-disk-wipe", i, got)
		}
		js, _ := json.Marshal(got)
		if !strings.Contains(string(js), `"hardline":true`) {
			t.Fatalf("json %s lacks hardline:true", js)
		}
	}
}

// Hard line argv matching tolerates paths, case, quoting, separators and Windows spellings.
func TestHardlineArgvSpellings(t *testing.T) {
	t.Parallel()
	_, b := loadDefaultEngine(t)
	eng := broadEngine(t, b)
	forbid := []string{
		"/sbin/mkfs.ext4 /dev/sdb", "MKFS.VFAT /dev/sdc1", "wipefs -a /dev/sda", `"dd" if=x of=/dev/sdb`,
		"true; dd of=/dev/nvme0n1 if=/dev/zero", "rm -fr /", "rm --recursive --force /*", `rm -rf C:\`,
		"diskpart /s wipe.txt", "format D: /q", "format.com c:", "systemctl mask trellis-boot", "systemctl disable --now trellis-boot",
		"sc.exe stop TrellisBoot", "sc delete trellis-boot", "schtasks /end /tn Trellis", "pkill -9 trellisd",
		"killall trellisd", `C:\Windows\System32\taskkill.exe /IM trellisd.exe /F`,
	}
	allow := []string{
		"ls -la /", "dd if=/dev/zero of=./disk.img bs=1M count=1", "dd if=/dev/urandom of=/dev/stdout count=1",
		"rm -rf ./build", "rm -r /srv/trellis/ws/coder/tmp", "systemctl status trellis-boot", "systemctl stop nginx",
		"sc query trellis-boot", "kill -9 1234", "gofmt -l .", "echo format", "echo format: done", "git log --format=%h",
	}
	for _, argv := range append(forbid, allow...) {
		got := eng.Decide(policy.Request{
			Principal: "agent:coder", Action: "exec.run",
			Resource: policy.Resource{Attrs: map[string]string{"argv": argv}},
			Context:  policy.Context{Risk: 2, WorkspaceRoot: "/srv/trellis/ws/coder"},
		})
		want := slices.Contains(forbid, argv)
		if got.Hardline != want || (want && got.Effect != policy.Forbid) {
			t.Errorf("argv %q: got effect=%s hardline=%v ids=%v, want hardline=%v", argv, got.Effect, got.Hardline, got.PolicyIDs, want)
		}
	}
}

// No bundle (spec 007 design decision 12, E26-S02): version "none", NoBundle true, hard line still applies.
func TestNoBundleEngine(t *testing.T) {
	t.Parallel()
	eng := policy.NewNoBundleEngine()
	if !eng.NoBundle() {
		t.Fatal("NoBundle() = false, want true")
	}
	got := eng.Decide(policy.Request{
		Principal: "agent:coder", Action: "fs.read",
		Resource: policy.Resource{Path: "/srv/trellis/ws/coder/a.txt"},
		Context:  policy.Context{Risk: 1, WorkspaceRoot: "/srv/trellis/ws/coder"},
	})
	if got.Effect != policy.Permit || got.BundleVersion != "none" {
		t.Fatalf("got %+v, want permit with bundle version none", got)
	}
	got = eng.Decide(policy.Request{
		Principal: "agent:coder", Action: "exec.run",
		Resource: policy.Resource{Path: "/srv/trellis/ws/coder", Attrs: map[string]string{"argv": "wipefs -a /dev/sda"}},
		Context:  policy.Context{Risk: 2, WorkspaceRoot: "/srv/trellis/ws/coder"},
	})
	if got.Effect != policy.Forbid || !got.Hardline || got.BundleVersion != "none" {
		t.Fatalf("got %+v, want hardline forbid in no-bundle mode", got)
	}
	got = eng.Decide(policy.Request{
		Principal: "agent:coder", Action: "fs.write",
		Resource: policy.Resource{Path: "/srv/trellis/ws/coder/x"},
		Context:  policy.Context{Risk: 4, WorkspaceRoot: "/srv/trellis/ws/coder"},
	})
	if got.Effect != policy.Ask {
		t.Fatalf("risk 4 write: got %s, want ask", got.Effect)
	}
	if err := eng.Swap(policy.Bundle{Version: "v2", Policies: []byte(`@id("p") permit (principal, action, resource);`)}); err != nil {
		t.Fatalf("Swap onto no-bundle engine: %v", err)
	}
	if eng.NoBundle() {
		t.Fatal("NoBundle() = true after Swap, want false")
	}
	if (&policy.Engine{}).NoBundle() {
		t.Fatal("zero Engine NoBundle() = true")
	}
}

// p99 (docs/spec/03-architecture.md K4): 10,000 Decide calls over the golden requests, p99 <= 5 ms.
func TestDecideP99(t *testing.T) {
	eng, b := loadDefaultEngine(t)
	engines := map[string]*policy.Engine{"": eng, "broad": broadEngine(t, b), "none": policy.NewNoBundleEngine()}
	files, err := filepath.Glob(filepath.Join(policyDir(t), "golden", "*.json"))
	if err != nil || len(files) == 0 {
		t.Fatalf("golden files: %v (%d)", err, len(files))
	}
	cases := make([]goldenCase, 0, len(files))
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		var tc goldenCase
		if err := json.Unmarshal(data, &tc); err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		cases = append(cases, tc)
	}
	const n = 10000
	lat := make([]time.Duration, n)
	for i := range n {
		tc := cases[i%len(cases)]
		start := time.Now()
		engines[tc.Bundle].Decide(tc.Request)
		lat[i] = time.Since(start)
	}
	slices.Sort(lat)
	p50, p99, maxLat := lat[n/2], lat[n*99/100], lat[n-1]
	t.Logf("Decide over %d golden requests x %d: p50=%v p99=%v max=%v", len(cases), n, p50, p99, maxLat)
	if p99 > 5*time.Millisecond {
		t.Fatalf("p99 %v above 5ms (p50=%v max=%v)", p99, p50, maxLat)
	}
}
