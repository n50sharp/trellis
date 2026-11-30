package broker

// Approval-only broker op app.act and single-use escalation.consume
// (spec 008 design decisions 8 & 9, scenario 5; escalate/decide routing lives in service.go; docs/spec/03-architecture.md K5; docs/spec/05-design.md 2.2).

import (
	"context"
	"encoding/json"
	"time"
	"unicode/utf8"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/errs"
)

const (
	OpAppAct Op = "app.act"
	// appActTTL is how long an app.act request stays open. It equals the machine's approval hold (pane controller
	// APPROVAL_HOLD_MS, 15 min), so an Approve on the overlord page is still accepted for as long as the action waits (D42).
	appActTTL           = 15 * time.Minute
	MaxAppActLabelChars = 120
)

// AppActArgs are the arguments of app.act (spec 008 decision 8).
type AppActArgs struct {
	PaneID string `json:"pane_id"`
	Step   int    `json:"step"`
	Digest string `json:"digest"`
	Class  string `json:"class"`
	Label  string `json:"label"`
	Origin string `json:"origin"`
	// Confirm marks a trust-mode confirmation (spec 012 Operator/Supervisor fallback): a human must decide it even
	// when policy would permit the class (class "none" is permitted by default.cedar permit-agent-app-act-safe).
	Confirm bool `json:"confirm,omitempty"`
}

// modeConfirm reports an app.act raised as a trust-mode confirmation: it parks for a human like an ask.
func modeConfirm(typed any) bool {
	a, ok := typed.(AppActArgs)
	return ok && a.Confirm
}

// ParseAppActArgs decodes and validates app.act arguments.
func ParseAppActArgs(raw json.RawMessage) (AppActArgs, error) {
	var a AppActArgs
	if err := decodeStrict(raw, &a); err != nil {
		return AppActArgs{}, err
	}
	switch a.Class {
	case "none", "pay", "delete", "send", "accept_terms", "submit_unknown_form":
	default:
		return AppActArgs{}, bad("invalid app.act class %q", a.Class)
	}
	switch {
	case a.PaneID == "" || hasCtl(a.PaneID):
		return AppActArgs{}, bad("pane_id is required without control characters")
	case a.Step < 0:
		return AppActArgs{}, bad("step must be non-negative")
	case a.Digest == "" || len(a.Digest) > 256 || hasCtl(a.Digest):
		return AppActArgs{}, bad("digest is required")
	case utf8.RuneCountInString(a.Label) > MaxAppActLabelChars || hasCtl(a.Label):
		return AppActArgs{}, bad("label must be at most %d chars without control characters", MaxAppActLabelChars)
	case a.Origin == "" || hasCtl(a.Origin):
		return AppActArgs{}, bad("origin is required without control characters")
	}
	return a, nil
}

// Consume atomically consumes an approved, unexpired app.act escalation once, bound to digest.
func (s *Service) Consume(ctx context.Context, principal, escalationID, digest string) (Ticket, error) {
	if principal != "aux" {
		return Ticket{}, errs.New(errs.EForbidden, "broker: only aux may consume escalations")
	}
	if escalationID == "" || digest == "" {
		return Ticket{}, bad("escalation_id and digest are required")
	}
	var out Request
	var alreadyExp, newlyExp bool
	var conflictMsg string
	err := s.store.update(func(m map[string]*Request) error {
		r, ok := m[escalationID]
		if !ok {
			return errs.New(errs.ENotFound, "broker: no request "+escalationID)
		}
		out = *r
		if r.Op != OpAppAct {
			conflictMsg = "request " + escalationID + " is not app.act"
			return errNoChange
		}
		a, perr := ParseAppActArgs(r.Args)
		if perr != nil {
			conflictMsg = perr.Error()
			return errNoChange
		}
		now := s.cfg.Now()
		switch {
		case r.State == StateExpired:
			alreadyExp = true
			return errNoChange
		case !now.Before(r.Expires) && (r.State == StatePending || r.State == StateApproved):
			t := now
			r.State, r.Reason, r.DecidedAt = StateExpired, "ttl elapsed", &t
			newlyExp, out = true, *r
			return nil
		case r.State != StateApproved:
			conflictMsg = "request " + escalationID + " is " + r.State + ", not approved"
			return errNoChange
		case digest != a.Digest: // bound to the pane action digest shown on the approval card
			conflictMsg = "digest mismatch"
			return errNoChange
		}
		t := now
		r.State, r.DecidedAt = StateDone, &t
		out = *r
		return nil
	})
	if err != nil && err != errNoChange {
		return Ticket{}, err
	}
	if alreadyExp || newlyExp {
		if newlyExp {
			if rerr := s.recordExpired(ctx, out); rerr != nil {
				return Ticket{}, unavailable(rerr)
			}
		}
		return Ticket{}, errs.New(errs.EExpired, "broker: request "+escalationID+" expired")
	}
	if conflictMsg != "" {
		if _, rerr := s.cfg.Recorder.Escalation(ctx, s.metaFor(out, principal), audit.Escalation{
			EscalationID: out.ID, Op: string(out.Op), Digest: out.Digest, Justification: out.Justification, State: "consume_conflict",
		}); rerr != nil {
			return Ticket{}, unavailable(rerr)
		}
		return Ticket{}, errs.New(errs.EConflict, "broker: "+conflictMsg)
	}
	if err := s.recordEscalation(ctx, s.metaFor(out, principal), out); err != nil {
		return Ticket{}, unavailable(err)
	}
	return ticketOf(out), nil
}
