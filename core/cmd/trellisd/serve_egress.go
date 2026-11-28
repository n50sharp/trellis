// Egress wiring for trellisd serve (T023): net.request at /egress/<profile>/... on the core endpoint
// (docs/spec/05-design.md sections 2.1, 2.3; architecture K6). Keys come from the core vault (T022);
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

// serveEgress loads the egress profiles and installs the proxy and the redaction filter on srv;
// the handler is returned so pane tunnels share its policy and audit path.
func serveEgress(srv *api.Server, path, coreConfig string, rec *telemetry.Recorder, v *vault.Vault) (*egress.Handler, error) {
	profiles, err := egress.Load(path)
	if err != nil {
		return nil, fmt.Errorf("load egress profiles: %w", err)
	}
	proto, err := loadPrototype(coreConfig)
	if err != nil {
		return nil, err
	}
	if proto.Open {
		fmt.Fprintln(os.Stderr, "trellisd: PROTOTYPE OPEN MODE: every egress host is permitted (recorded as prototype_open); demos only")
	}
	var secrets egress.Secrets = noVault{}
	if v != nil { // never store a typed nil *vault.Vault in the interface
		secrets = v
	}
	h := &egress.Handler{Profiles: profiles, Vault: secrets, Ledger: srv.Ledger, Recorder: rec, Proto: proto}
	if srv.Policy != nil {
		h.Policy = srv.Policy
	}
	h.Refresh()
	if v != nil {
		b := providerBackend(v, h, path)
		fleetd.SetProviderBackend(b)                          // T193 POST /ops/setup/provider
		srv.Handle("provider.setup", providerSetupHandler(b)) // R30 minion Welcome via aux->core
	}
	srv.HTTP = h
	srv.Redact = egress.Redact
	return h, nil
}

// noVault is used when the vault could not be opened at start.
type noVault struct{}

func (noVault) Use(_, name, _, _, _ string) ([]byte, error) {
	return nil, errs.New(errs.EUnavailable, "vault is not available in this build; secret "+name+" cannot be injected")
}

func (noVault) Values() [][]byte { return nil }

// providerBackend lets the front door route write a provider profile into egress.toml and reload h.
func providerBackend(v *vault.Vault, h *egress.Handler, path string) *fleetd.ProviderBackend {
	return &fleetd.ProviderBackend{Vault: v,
		Upsert: func(name string, u *url.URL, secret, header, scheme string) error {
			if err := egress.UpsertProfile(path, &egress.Profile{Name: name, BaseURL: u, Secret: secret, Header: header,
				Scheme: scheme, TimeoutS: 120, Model: true, Provider: name}); err != nil {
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
				for _, n := range slices.Sorted(maps.Keys(ps)) {
					if ps[n].Model {
						name = n
						break
					}
				}
			}
			if p := ps[name]; p != nil {
				return name, p.BaseURL.String(), nil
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
				return nil, errs.New(errs.EBadRequest, "provider.setup: invalid params: "+err.Error())
			}
		}
		res, err := fleetd.SetupProvider(b, principal, in)
		if err != nil {
			var e *errs.Error
			if errors.As(err, &e) {
				return nil, e
			}
			return nil, errs.New(errs.EInternal, err.Error())
		}
		return res, nil
	}
}
