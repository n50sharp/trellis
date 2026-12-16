// POST and GET /ops/setup/provider: the AI key goes into the vault, the provider profile into egress.toml,
// and the running egress handler is reloaded.
package fleetd

import (
	"cmp"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/vault"
)

// ProviderBackend is what the route needs from the running core (fleetd cannot import egress: egress -> api -> fleetd).
type ProviderBackend struct {
	Vault *vault.Vault
	// Upsert writes [profile.<name>] to egress.toml and makes the running egress handler use it.
	Upsert func(name string, baseURL *url.URL, secret, header, scheme string) error
	// Show returns the named profile (or, for "", the first model profile): its name and base_url.
	Show func(name string) (provider, baseURL string, err error)
}

var (
	providerBackend atomic.Pointer[ProviderBackend]
	providerMu      sync.Mutex
	providerName    = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
)

// SetProviderBackend is called by trellisd serve once the vault and the egress handler exist.
func SetProviderBackend(b *ProviderBackend) { providerBackend.Store(b) }

func providerKeySet(v *vault.Vault, provider string) bool {
	for _, m := range v.List(vault.ScopeNode) {
		if m.Name == "provider."+provider && m.Revoked == nil {
			return true
		}
	}
	return false
}

// legacyKeySet: a key stored before the Welcome page, as the node secret "<provider>" (the install lines and the demo
// fleet used that name). A keyless Welcome call keeps the profile pointing at it instead of at an empty provider.<name>.
func legacyKeySet(v *vault.Vault, provider string) bool {
	for _, m := range v.List(vault.ScopeNode) {
		if m.Name == provider && m.Revoked == nil {
			return true
		}
	}
	return false
}

// ProviderSetupInput is the payload for POST /ops/setup/provider and the core.v1 provider.setup method.
type ProviderSetupInput struct {
	Provider  string `json:"provider"`
	BaseURL   string `json:"base_url"`
	API       string `json:"api"`
	Model     string `json:"model"`
	Key       string `json:"key"`
	KeyHeader string `json:"key_header"`
	KeyScheme string `json:"key_scheme"`
}

// ProviderSetupResult is the response from POST /ops/setup/provider and the core.v1 provider.setup method.
type ProviderSetupResult struct {
	OK     bool `json:"ok"`
	KeySet bool `json:"key_set"`
}

// SetupProvider stores or rotates a provider key in b.Vault (or keeps the existing/legacy key when empty)
// and upserts the provider profile into egress.toml + the running egress handler.
func SetupProvider(b *ProviderBackend, by string, in ProviderSetupInput) (ProviderSetupResult, error) {
	if b == nil || b.Vault == nil || b.Upsert == nil {
		return ProviderSetupResult{}, errs.New(errs.E_UNAVAILABLE, "provider setup: vault or egress not running")
	}
	name := strings.TrimSpace(in.Provider)
	if !providerName.MatchString(name) {
		return ProviderSetupResult{}, errs.New(errs.E_BAD_REQUEST, "setup: provider name and an http(s)://host[/path] base_url are required")
	}
	if name == "claude" {
		if strings.TrimSpace(in.Key) != "" {
			return ProviderSetupResult{}, errs.New(errs.E_BAD_REQUEST, "setup: claude uses the local Claude CLI login, not an API key")
		}
		providerMu.Lock()
		defer providerMu.Unlock()
		if err := b.Upsert(name, &url.URL{Scheme: "https", Host: "claude-cli"}, "", "", ""); err != nil {
			return ProviderSetupResult{}, err
		}
		return ProviderSetupResult{OK: true, KeySet: false}, nil
	}
	u, err := url.Parse(strings.TrimSpace(in.BaseURL))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return ProviderSetupResult{}, errs.New(errs.E_BAD_REQUEST, "setup: provider name and an http(s)://host[/path] base_url are required")
	}
	// The agent runtime always sends /v1/chat/completions for an openai-completions model and egress appends that path to
	// the profile base, so a preset base that already ends in /v1 (Nous, OpenAI, OpenRouter) would hit /v1/v1/... (404).
	// a blank api means the preset's api (openai-completions for Nous/OpenAI/OpenRouter), so strip the same way.
	if cmp.Or(strings.TrimSpace(in.API), "openai-completions") == "openai-completions" && strings.HasSuffix(strings.TrimRight(u.Path, "/"), "/v1") {
		u.Path = strings.TrimSuffix(strings.TrimRight(u.Path, "/"), "/v1")
		u.RawPath = ""
	}
	header, scheme := strings.TrimSpace(in.KeyHeader), strings.TrimSpace(in.KeyScheme)
	if header == "" {
		header, scheme = "Authorization", cmp.Or(scheme, "Bearer")
	}
	providerMu.Lock()
	defer providerMu.Unlock()
	secret := "provider." + name
	key := strings.TrimSpace(in.Key)
	legacy := key == "" && !providerKeySet(b.Vault, name) && legacyKeySet(b.Vault, name)
	if legacy {
		secret = name
	}
	switch {
	case key != "" && providerKeySet(b.Vault, name):
		err = b.Vault.Rotate(vault.ScopeNode, secret, []byte(key), by)
	case key != "":
		err = b.Vault.Put(vault.ScopeNode, secret, []byte(key), by)
	}
	if err == nil {
		err = b.Upsert(name, u, secret, header, scheme)
	}
	if err != nil {
		return ProviderSetupResult{}, err
	}
	return ProviderSetupResult{OK: true, KeySet: legacy || providerKeySet(b.Vault, name)}, nil
}

func (r *Runtime) handleSetupProvider(w http.ResponseWriter, q *http.Request) {
	login, ok := r.missionOwner(w, q)
	if !ok {
		return
	}
	var in ProviderSetupInput
	if !decodeCanvas(w, q, 4<<10, &in) {
		return
	}
	res, err := SetupProvider(providerBackend.Load(), login, in)
	if err != nil {
		canvasErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// handleSetupProviderGet answers {provider, base_url, key_set} for ?provider=<name>, else the first model profile.
func (r *Runtime) handleSetupProviderGet(w http.ResponseWriter, q *http.Request) {
	if _, ok := r.missionOwner(w, q); !ok {
		return
	}
	b := providerBackend.Load()
	if b == nil || b.Vault == nil {
		canvasErr(w, errs.New(errs.E_UNAVAILABLE, "provider setup: vault or egress not running"))
		return
	}
	name, base, err := b.Show(q.URL.Query().Get("provider"))
	if err != nil {
		canvasErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"provider": name, "base_url": base, "key_set": name != "" && (providerKeySet(b.Vault, name) || legacyKeySet(b.Vault, name))})
}
