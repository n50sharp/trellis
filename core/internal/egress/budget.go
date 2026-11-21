package egress

// T041 budget gate and credential pool on net.request (specs/005-m1-agent-works-unattended/plan.md
// decisions 6 and 7; stories E20-S05, E20-S02). Only model profiles (`model = true`) are gated; a stop
// refuses new calls with E_CAP_REACHED and details.budget, calls already forwarded are never cancelled.

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"time"

	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/errs"
)

// BudgetGate is the budget stop gate (*budget.Budget).
type BudgetGate interface {
	Check(ctx context.Context, agent string) (*budget.Refusal, error)
}

// writeDetailed writes an error body with details (the errs.Error wire shape plus "details").
func writeDetailed(w http.ResponseWriter, status int, e *errs.Error, retryAfter time.Duration, details map[string]any) {
	body := map[string]any{"code": e.Code, "message": e.Message, "retryable": errs.IsRetryable(e.Code)}
	if retryAfter > 0 {
		s := int(math.Ceil(retryAfter.Seconds()))
		w.Header().Set("Retry-After", strconv.Itoa(s))
		if details == nil {
			details = map[string]any{}
		}
		details["retry_after_s"] = s
	}
	if details != nil {
		body["details"] = details
	}
	raw, _ := json.Marshal(map[string]any{"error": body})
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Length", fmt.Sprint(len(raw)+1))
	w.WriteHeader(status)
	_, _ = w.Write(append(raw, '\n'))
}

// budgetRefused runs the gate and, when the agent's day or the node's month is stopped, writes
// E_CAP_REACHED and reports true. A gate that cannot read the ledger fails closed (E_UNAVAILABLE).
func (h *Handler) budgetRefused(w http.ResponseWriter, r *http.Request, agentID string, isAgent bool) bool {
	agent := ""
	if isAgent {
		agent = agentID
	}
	ref, err := h.Budget.Check(r.Context(), agent)
	if err != nil {
		h.record("egress: budget gate: " + err.Error())
		writeDetailed(w, http.StatusServiceUnavailable, errs.New(errs.EUnavailable, "budget gate unavailable"), 0, nil)
		return true
	}
	if ref == nil {
		return false
	}
	writeDetailed(w, http.StatusPaymentRequired, errs.New(errs.ECapReached,
		fmt.Sprintf("%s budget reached: spent %.4f of %.4f USD", ref.Period, ref.SpentUSD, ref.LimitUSD)), 0,
		map[string]any{"budget": ref})
	return true
}

func (h *Handler) pool() *budget.Pool {
	h.poolOnce.Do(func() {
		if h.Pool == nil {
			h.Pool = &budget.Pool{}
			if h.Ledger != nil {
				h.Pool.Ledger = h.Ledger
			}
		}
	})
	return h.Pool
}

// pickCredential returns the secret name to inject; "" with the wait when every credential is cooling down.
func (h *Handler) pickCredential(p *Profile) (string, time.Duration) {
	names := p.Credentials()
	if len(names) == 1 && len(p.Pool) == 0 && h.Pool == nil {
		return names[0], 0 // a plain profile keeps the sprint-3 behaviour, with no pool state
	}
	name, wait, ok := h.pool().Pick(p.ProviderKey(), names)
	if !ok {
		return "", wait
	}
	return name, 0
}

// credentialRateLimited puts the credential in cooldown after the provider answered 429.
func (h *Handler) credentialRateLimited(ctx context.Context, agentID string, isAgent bool, lane string, p *Profile, credential, retryAfter string) {
	if len(p.Pool) == 0 && h.Pool == nil {
		return
	}
	agent := ""
	if isAgent {
		agent = agentID
	}
	pool := h.pool()
	now := time.Now()
	if pool.Now != nil {
		now = pool.Now()
	}
	if _, err := pool.RateLimited(ctx, agent, lane, p.ProviderKey(), credential, p.Credentials(),
		budget.ParseRetryAfter(retryAfter, now), "provider answered 429"); err != nil {
		h.record("egress: " + err.Error())
	}
}
