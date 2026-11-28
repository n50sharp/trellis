// D15 (CHANGELOG): a blank api in POST /ops/setup/provider must behave as the preset's api (openai-completions).
package fleetd

import (
	"net/url"
	"testing"

	"trellis.dev/core/internal/vault"
)

func TestSetupProviderBlankAPIStripsV1(t *testing.T) {
	v, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ api, base, want string }{
		{"", "https://inference-api.nousresearch.com/v1", "https://inference-api.nousresearch.com"},
		{"", "https://api.openai.com/v1/", "https://api.openai.com"},
		{"  ", "https://openrouter.ai/api/v1", "https://openrouter.ai/api"},
		{"openai-completions", "https://api.openai.com/v1", "https://api.openai.com"},
		{"", "https://llm.example.test", "https://llm.example.test"},
	} {
		var got string
		b := &ProviderBackend{Vault: v, Upsert: func(name string, u *url.URL, secret, header, scheme string) error {
			got = u.String()
			return nil
		}}
		if _, err := SetupProvider(b, "t", ProviderSetupInput{Provider: "nous", BaseURL: tc.base, API: tc.api, Key: "k"}); err != nil {
			t.Fatal(err)
		}
		if got != tc.want {
			t.Errorf("api=%q base=%q -> %q, want %q", tc.api, tc.base, got, tc.want)
		}
	}
}
