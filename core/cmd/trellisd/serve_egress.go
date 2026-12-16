// Egress wiring for trellisd serve: net.request at /egress/<profile>/... on the core endpoint
// (docs/spec/05-design.md sections 2.1, 2.3; architecture K6). Keys come from the core vault;
// when the vault failed to open, profiles that inject a secret answer E_UNAVAILABLE.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"slices"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/telemetry"
	"trellis.dev/core/internal/vault"
)

// egressFlag registers --egress on the serve flag set.
func egressFlag(fs *flag.FlagSet) *string {
	return fs.String("egress", egress.DefaultPath(), "path to egress.toml (missing file = no egress profiles)")
}

// wireEgress loads the egress profiles and installs the proxy and the redaction filter on srv;
// the handler is returned so pane tunnels share its policy and audit path.
func wireEgress(srv *api.Server, path string, proto egress.Prototype, rec *telemetry.Recorder, v *vault.Vault) (*egress.Handler, error) {
	profiles, err := egress.Load(path)
	if err != nil {
		return nil, fmt.Errorf("load egress profiles: %w", err)
	}
	if proto.Open {
		fmt.Fprintln(os.Stderr, "trellisd: PROTOTYPE OPEN MODE: every egress host is permitted (recorded as prototype_open); demos only")
	}
	var secrets egress.Secrets = noVault{}
	if v != nil { // never store a typed nil *vault.Vault in the interface
		secrets = v
	}
	h := &egress.Handler{Profiles: profiles, Vault: secrets, Ledger: srv.Ledger, Recorder: rec, Proto: proto,
		Bridge: egress.ClaudeBridge(filepath.Dir(path))}
	if srv.Policy != nil {
		h.Policy = srv.Policy
	}
	h.Refresh()
	if v != nil {
		b := providerBackend(v, h, path)
		fleetd.SetProviderBackend(b)                          // POST /ops/setup/provider
		srv.Handle("provider.setup", providerSetupHandler(b)) // minion Welcome via aux->core
	}
	srv.HTTP = h
	srv.Redact = egress.Redact
	return h, nil
}

// noVault is used when the vault could not be opened at start.
type noVault struct{}

func (noVault) Use(_, name, _, _, _ string) ([]byte, error) {
	return nil, errs.New(errs.E_UNAVAILABLE, "vault is not available in this build; secret "+name+" cannot be injected")
}

func (noVault) Values() [][]byte { return nil }

// providerBackend lets the front door route write a provider profile into egress.toml and reload h.
func providerBackend(v *vault.Vault, h *egress.Handler, path string) *fleetd.ProviderBackend {
	return &fleetd.ProviderBackend{Vault: v,
		Upsert: func(name string, u *url.URL, secret, header, scheme string) error {
			isBridge := name == "claude" || (secret == "" && header == "" && (u == nil || u.Host == "claude-cli"))
			timeout := 120
			if isBridge {
				timeout = 900
			}
			if ps, err := egress.Load(path); err == nil && ps[name] != nil {
				timeout = ps[name].TimeoutS // setting a provider up again keeps its timeout_s
			}
			prof := &egress.Profile{Name: name, TimeoutS: timeout, Model: true, Provider: name}
			if isBridge {
				prof.Bridge = true
			} else {
				prof.BaseURL, prof.Secret, prof.Header, prof.Scheme = u, secret, header, scheme
			}
			if err := egress.UpsertProfile(path, prof); err != nil {
				return err
			}
			ps, err := egress.Load(path)
			if err != nil {
				return err
			}
			h.SetProfiles(ps)
			return nil
		},
		Show: func(name string) (string, string, error) {
			ps, err := egress.Load(path)
			if err != nil {
				return "", "", err
			}
			if name == "" {
				// Pick keyed model profiles before claude-bridge so claude does not sort ahead of nous.
				for _, bridge := range []bool{false, true} {
					for _, n := range slices.Sorted(maps.Keys(ps)) {
						if ps[n].Model && ps[n].Bridge == bridge {
							name = n
							break
						}
					}
					if name != "" {
						break
					}
				}
			}
			if p := ps[name]; p != nil {
				base := ""
				if p.BaseURL != nil {
					base = p.BaseURL.String()
				}
				return name, base, nil
			}
			return name, "", nil
		}}
}

// providerSetupHandler handles core.v1 provider.setup (PermAux) using the same vault+egress rules as POST /ops/setup/provider.
func providerSetupHandler(b *fleetd.ProviderBackend) api.MethodFunc {
	return func(_ context.Context, principal string, params json.RawMessage) (any, *errs.Error) {
		var in fleetd.ProviderSetupInput
		if len(params) > 0 && string(params) != "null" {
			if err := json.Unmarshal(params, &in); err != nil {
				return nil, errs.New(errs.E_BAD_REQUEST, "provider.setup: invalid params: "+err.Error())
			}
		}
		res, err := fleetd.SetupProvider(b, principal, in)
		if err != nil {
			var e *errs.Error
			if errors.As(err, &e) {
				return nil, e
			}
			return nil, errs.New(errs.E_INTERNAL, err.Error())
		}
		return res, nil
	}
}
