package policy_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"

	"trellis.dev/core/internal/policy"
)

type goldenCase struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Request     policy.Request `json:"request"`
	Expected    struct {
		Decision policy.Effect `json:"decision"`
		Reasons  []string      `json:"reasons"`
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

func TestGoldenCases(t *testing.T) {
	t.Parallel()
	eng, _ := loadDefaultEngine(t)

	goldenGlob := filepath.Join(policyDir(t), "golden", "*.json")
	files, err := filepath.Glob(goldenGlob)
	if err != nil {
		t.Fatalf("Glob(%q) failed: %v", goldenGlob, err)
	}
	slices.Sort(files)

	if len(files) < 20 {
		t.Fatalf("expected at least 20 golden test files, found %d", len(files))
	}

	seenDecisions := map[policy.Effect]int{}

	for _, file := range files {
		file := file
		base := filepath.Base(file)
		t.Run(base, func(t *testing.T) {
			data, err := os.ReadFile(file)
			if err != nil {
				t.Fatalf("ReadFile(%s): %v", file, err)
			}
			var tc goldenCase
			if err := json.Unmarshal(data, &tc); err != nil {
				t.Fatalf("Unmarshal(%s): %v", file, err)
			}

			got := eng.Decide(tc.Request)
			if got.Effect != tc.Expected.Decision {
				t.Fatalf("%s (%s): got decision %q (reasons=%v), want %q (reasons=%v)",
					tc.Name, tc.Description, got.Effect, got.Reasons, tc.Expected.Decision, tc.Expected.Reasons)
			}

			wantReasons := slices.Clone(tc.Expected.Reasons)
			slices.Sort(wantReasons)
			if !slices.Equal(got.Reasons, wantReasons) {
				t.Fatalf("%s: got reasons %v, want %v", tc.Name, got.Reasons, wantReasons)
			}
			if !slices.Equal(got.PolicyIDs, wantReasons) {
				t.Fatalf("%s: got policy_ids %v, want %v", tc.Name, got.PolicyIDs, wantReasons)
			}
		})

		data, err := os.ReadFile(file)
		if err == nil {
			var tc goldenCase
			if json.Unmarshal(data, &tc) == nil {
				seenDecisions[tc.Expected.Decision]++
			}
		}
	}

	for _, eff := range []policy.Effect{policy.Permit, policy.Forbid, policy.Ask} {
		if seenDecisions[eff] == 0 {
			t.Fatalf("golden suite did not cover decision outcome %q", eff)
		}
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
		name string
		path string
		ws   string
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
			name: "posix_bare_trellis_core_dir",
			path: "/var/lib/trellis/core",
			ws:   "/srv/trellis/ws/coder",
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
			got := eng.Decide(policy.Request{
				Principal: "agent:coder",
				Action:    "fs.delete",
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
