// core.v1 secret.list and the vault wiring for `trellisd serve` (docs/spec/03-architecture.md K6;
// docs/spec/05-design.md 2.2 secret.list; docs/spec/01-prd.md E19-S01, E19-S03).
package main

import (
	"context"
	"encoding/json"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/vault"
)

// serveVault opens <stateDir>/vault.json for the running core, appends secret.changed events left
// by `ctl secret` while the core held the ledger, and registers secret.list. If the vault cannot be
// opened the core still serves; secret methods answer E_UNAVAILABLE. Egress (T023) uses the result.
func serveVault(ctx context.Context, srv *api.Server, stateDir string, w *ledger.Writer) *vault.Vault {
	logf := srv.Logf
	if logf == nil {
		logf = func(string, ...any) {}
	}
	v, err := vault.Open(stateDir)
	if err != nil {
		logf("vault unavailable: %v", err)
		v = nil
	} else {
		v.Ledger = w
		go func() {
			t := time.NewTicker(time.Second)
			defer t.Stop()
			for {
				if err := v.Flush(ctx); err != nil {
					logf("vault: %v", err)
				}
				select {
				case <-ctx.Done():
					return
				case <-t.C:
				}
			}
		}()
	}
	srv.Handle("secret.list", secretListHandler(v))
	return v
}

// secretListHandler: agents see their own scope plus node secrets allowed to them; aux and admin see all.
func secretListHandler(v *vault.Vault) api.MethodFunc {
	return func(_ context.Context, principal string, params json.RawMessage) (any, *errs.Error) {
		if v == nil {
			return nil, errs.New(errs.EUnavailable, "vault unavailable")
		}
		var p struct {
			Scope string `json:"scope"`
		}
		if len(params) > 0 && string(params) != "null" {
			if err := json.Unmarshal(params, &p); err != nil {
				return nil, errs.New(errs.EBadRequest, "secret.list: params must be {scope?}")
			}
		}
		pt, _ := api.ClassifyPrincipal(principal)
		out := []vault.Meta{}
		for _, m := range v.List(p.Scope) {
			if pt != api.PermAgent || vault.Allowed(m, principal) {
				out = append(out, m)
			}
		}
		return out, nil
	}
}
