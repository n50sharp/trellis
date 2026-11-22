package netpolicy

import (
	"strings"
	"testing"
)

func TestCheck(t *testing.T) {
	validTags := `"tagOwners": {
		"tag:trellis-overlord": ["autogroup:admin"],
		"tag:trellis-minion":   ["autogroup:admin", "tag:trellis-overlord"],
		"tag:trellis-pending":  ["autogroup:admin"]
	}`

	tests := []struct {
		name      string
		policy    string
		wantCodes []string
		wantFix   string
		wantErr   bool
	}{
		{
			name:      "shipped template passes cleanly",
			policy:    Template(),
			wantCodes: nil,
		},
		{
			name: "owners old default policy triggers wildcard and missing tagOwners",
			policy: `{
				"grants": [
					{"src": ["*"], "dst": ["*"], "ip": ["*"]}
				]
			}`,
			wantCodes: []string{
				CodeMissingTagOwner,
				CodeMissingTagOwner,
				CodeMissingTagOwner,
				CodeWildcardGrant,
			},
			wantFix: `{"src": ["autogroup:member"], "dst": ["*"], "ip": ["*"]}`,
		},
		{
			name: "old default grant with valid tagOwners triggers only wildcard",
			policy: `{
				` + validTags + `,
				"grants": [
					{"src": ["*"], "dst": ["*"], "ip": ["*"]},
					{"src": ["tag:trellis-pending", "tag:trellis-minion"], "dst": ["tag:trellis-overlord"], "ip": ["tcp:443", "tcp:4443", "tcp:4222"]}
				]
			}`,
			wantCodes: []string{CodeWildcardGrant},
			wantFix:   `{"src": ["autogroup:member"], "dst": ["*"], "ip": ["*"]}`,
		},
		{
			name: "missing one tag owner",
			policy: `{
				"tagOwners": {
					"tag:trellis-overlord": ["autogroup:admin"],
					"tag:trellis-minion": ["autogroup:admin", "tag:trellis-overlord"]
				},
				"grants": [
					{"src": ["autogroup:member"], "dst": ["*"], "ip": ["*"]},
					{"src": ["tag:trellis-pending", "tag:trellis-minion"], "dst": ["tag:trellis-overlord"], "ip": ["tcp:443", "tcp:4443", "tcp:4222"]}
				]
			}`,
			wantCodes: []string{CodeMissingTagOwner},
			wantFix:   `"tag:trellis-pending"`,
		},
		{
			name: "empty tag owner list treated as missing",
			policy: `{
				"tagOwners": {
					"tag:trellis-overlord": [],
					"tag:trellis-minion": ["autogroup:admin", "tag:trellis-overlord"],
					"tag:trellis-pending": ["autogroup:admin"]
				},
				"grants": [
					{"src": ["tag:trellis-pending", "tag:trellis-minion"], "dst": ["tag:trellis-overlord"], "ip": ["tcp:443", "tcp:4443", "tcp:4222"]}
				]
			}`,
			wantCodes: []string{CodeMissingTagOwner},
			wantFix:   `"tag:trellis-overlord"`,
		},
		{
			name: "minion reaches another destination",
			policy: `{
				` + validTags + `,
				"grants": [
					{"src": ["tag:trellis-minion"], "dst": ["tag:trellis-minion"], "ip": ["tcp:4222"]}
				]
			}`,
			wantCodes: []string{CodeMinionExcessDst},
			wantFix:   `"dst": ["tag:trellis-overlord"]`,
		},
		{
			name: "pending reaches wildcard destination",
			policy: `{
				` + validTags + `,
				"grants": [
					{"src": ["tag:trellis-pending"], "dst": ["*"], "ip": ["tcp:443"]}
				]
			}`,
			wantCodes: []string{CodeMinionExcessDst},
		},
		{
			name: "minion reaches extra port 22",
			policy: `{
				` + validTags + `,
				"grants": [
					{"src": ["tag:trellis-minion"], "dst": ["tag:trellis-overlord"], "ip": ["tcp:22", "tcp:443", "tcp:4443", "tcp:4222"]}
				]
			}`,
			wantCodes: []string{CodeMinionExcessPort},
			wantFix:   `"ip": ["tcp:443", "tcp:4443", "tcp:4222"]`,
		},
		{
			name: "pending reaches wildcard port",
			policy: `{
				` + validTags + `,
				"grants": [
					{"src": ["tag:trellis-pending"], "dst": ["tag:trellis-overlord"], "ip": ["*"]}
				]
			}`,
			wantCodes: []string{CodeMinionExcessPort},
		},
		{
			name: "overlord dials minions",
			policy: `{
				` + validTags + `,
				"grants": [
					{"src": ["tag:trellis-overlord"], "dst": ["tag:trellis-minion"], "ip": ["tcp:22"]}
				]
			}`,
			wantCodes: []string{CodeOverlordDialsMinion},
		},
		{
			name: "overlord dials wildcard",
			policy: `{
				` + validTags + `,
				"grants": [
					{"src": ["tag:trellis-overlord"], "dst": ["*"], "ip": ["*"]}
				]
			}`,
			wantCodes: []string{CodeOverlordDialsMinion},
		},
		{
			name: "overlord-to-overlord 4443 grant is allowed",
			policy: `{
				` + validTags + `,
				"grants": [
					{"src": ["autogroup:member"], "dst": ["*"], "ip": ["*"]},
					{"src": ["tag:trellis-pending", "tag:trellis-minion"], "dst": ["tag:trellis-overlord"], "ip": ["tcp:443", "tcp:4443", "tcp:4222"]},
					{"src": ["tag:trellis-overlord"], "dst": ["tag:trellis-overlord"], "ip": ["tcp:4443"]}
				]
			}`,
			wantCodes: nil,
		},
		{
			name:    "invalid json returns error",
			policy:  `{not json`,
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			findings, err := Check([]byte(tc.policy))
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got nil")
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}

			if len(findings) != len(tc.wantCodes) {
				t.Fatalf("got %d findings %+v, want %d codes %v", len(findings), findings, len(tc.wantCodes), tc.wantCodes)
			}
			for i, f := range findings {
				if f.Code != tc.wantCodes[i] {
					t.Errorf("finding[%d].Code = %q, want %q", i, f.Code, tc.wantCodes[i])
				}
				if strings.TrimSpace(f.Message) == "" {
					t.Errorf("finding[%d].Message is empty", i)
				}
				if strings.TrimSpace(f.Fix) == "" {
					t.Errorf("finding[%d].Fix is empty", i)
				}
			}
			if tc.wantFix != "" {
				matched := false
				for _, f := range findings {
					if strings.Contains(f.Fix, tc.wantFix) {
						matched = true
						break
					}
				}
				if !matched {
					t.Errorf("no finding Fix contained %q; findings=%+v", tc.wantFix, findings)
				}
			}
		})
	}
}
