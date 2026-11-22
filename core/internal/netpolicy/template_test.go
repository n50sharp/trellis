package netpolicy

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestTemplateParses(t *testing.T) {
	raw := Template()
	if strings.TrimSpace(raw) == "" {
		t.Fatal("Template() returned empty string")
	}

	std, err := StripHuJSON([]byte(raw))
	if err != nil {
		t.Fatalf("StripHuJSON(Template()) failed: %v", err)
	}

	var parsed struct {
		TagOwners map[string][]string `json:"tagOwners"`
		Grants    []struct {
			Src []string `json:"src"`
			Dst []string `json:"dst"`
			IP  []string `json:"ip"`
		} `json:"grants"`
		SSH       []json.RawMessage `json:"ssh"`
		NodeAttrs []json.RawMessage `json:"nodeAttrs"`
	}
	if err := json.Unmarshal(std, &parsed); err != nil {
		t.Fatalf("json.Unmarshal standardized template failed: %v\nJSON:\n%s", err, std)
	}

	for _, tag := range RequiredTags {
		if len(parsed.TagOwners[tag]) == 0 {
			t.Errorf("template missing tagOwner for %s", tag)
		}
	}
	if len(parsed.Grants) != 2 {
		t.Fatalf("expected 2 grants in template, got %d", len(parsed.Grants))
	}
	if len(parsed.SSH) == 0 {
		t.Errorf("expected ssh section in template")
	}
	if len(parsed.NodeAttrs) == 0 {
		t.Errorf("expected nodeAttrs section in template")
	}
}

func TestStripHuJSON(t *testing.T) {
	tests := []struct {
		name    string
		in      string
		wantErr bool
		check   func(t *testing.T, out []byte)
	}{
		{
			name: "comments and trailing commas",
			in: `// header
{
  /* block */
  "a": [1, 2, /* trailing */],
  "b": "// not a comment /* also not */",
  "c": "escaped \"quote\",]",
} // eof`,
			check: func(t *testing.T, out []byte) {
				var m map[string]any
				if err := json.Unmarshal(out, &m); err != nil {
					t.Fatalf("unmarshal failed: %v\nout=%s", err, out)
				}
				if m["b"] != "// not a comment /* also not */" {
					t.Errorf("string modified: %q", m["b"])
				}
				if m["c"] != `escaped "quote",]` {
					t.Errorf("escaped string modified: %q", m["c"])
				}
			},
		},
		{
			name:    "unterminated block comment",
			in:      `{"a": 1 /* unterminated`,
			wantErr: true,
		},
		{
			name:    "unterminated string",
			in:      `{"a": "unterminated`,
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			out, err := StripHuJSON([]byte(tc.in))
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got nil (out=%s)", out)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			tc.check(t, out)
		})
	}
}
