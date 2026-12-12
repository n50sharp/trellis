package api

// Broker methods of core.v1: escalate, escalation.status (agent, admin; aux keeps its earlier read access)
// and approvals.list, approvals.show, approvals.decide (admin only; the owner is identified by peer
// credentials through Server.Principal, so an agent principal gets E_FORBIDDEN from the permission table).
//
// Specification references:
//   - docs/spec/05-design.md section 2.2 (escalate, escalation.status), 7.3 (ApprovalGrant)
//   - docs/spec/03-architecture.md K5; docs/spec/01-prd.md E05-S06, E05-S07, E22-S01
//   - specs/005-m1-agent-works-unattended/plan.md decisions 1 to 3 and 9

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/errs"
)

// EscalateParams are the escalate parameters.
type EscalateParams = broker.EscalateParams

// EscalateResult is the result of escalate and escalation.status.
type EscalateResult = broker.Ticket

// EscalationStatusParams are the escalation.status parameters. wait_ms > 0 long-polls until the request is
// final or the wait ends (max 120000).
type EscalationStatusParams struct {
	EscalationID string `json:"escalation_id"`
	WaitMS       int    `json:"wait_ms,omitempty"`
}

// EscalationConsumeParams: the approved escalation and the action digest it is bound to (spec 008 O8c).
type EscalationConsumeParams struct {
	EscalationID string `json:"escalation_id"`
	Digest       string `json:"digest"`
}

// ApprovalsListParams filter approvals.list by state (pending, approved, denied, expired, done, failed,
// refused); empty lists all.
type ApprovalsListParams struct {
	State string `json:"state,omitempty"`
}

// ApprovalsListResult is the result of approvals.list.
type ApprovalsListResult struct {
	Approvals []broker.View `json:"approvals"`
}

// ApprovalsShowParams are the approvals.show parameters. The field is "id" because a params "request_id"
// is the core API idempotency key (design 5.2).
type ApprovalsShowParams struct {
	ID string `json:"id"`
}

// ApprovalView is one request as shown to the owner (justification marked untrusted).
type ApprovalView = broker.View

// ApprovalsDecideParams are the approvals.decide parameters: decision "approve" or "deny".
type ApprovalsDecideParams struct {
	ID       string `json:"id"`
	Decision string `json:"decision"`
	Reason   string `json:"reason,omitempty"`
}

// BrokerMethods lists the methods RegisterBroker serves.
var BrokerMethods = []string{"escalate", "escalation.status", "escalation.consume", "approvals.list", "approvals.show", "approvals.decide"}

func brokerErr(err error) *errs.Error {
	var e *errs.Error
	if errors.As(err, &e) {
		return e
	}
	return errs.New(errs.EInternal, err.Error())
}

// RegisterBroker serves the broker methods from b. Call before Serve.
func (s *Server) RegisterBroker(b *broker.Service) {
	s.Handle("escalate", func(ctx context.Context, principal string, raw json.RawMessage) (any, *errs.Error) {
		var p EscalateParams
		if e := decodeParams("escalate", raw, &p, paramsRequired); e != nil {
			return nil, e
		}
		t, err := b.Escalate(ctx, principal, p)
		if err != nil {
			return nil, brokerErr(err)
		}
		return t, nil
	})
	s.Handle("escalation.status", func(ctx context.Context, principal string, raw json.RawMessage) (any, *errs.Error) {
		var p EscalationStatusParams
		if e := decodeParams("escalation.status", raw, &p, paramsRequired); e != nil {
			return nil, e
		}
		if p.WaitMS < 0 || time.Duration(p.WaitMS)*time.Millisecond > broker.MaxWait {
			return nil, errs.New(errs.EBadRequest, "escalation.status: wait_ms must be between 0 and 120000")
		}
		t, err := b.Status(ctx, principal, p.EscalationID, time.Duration(p.WaitMS)*time.Millisecond)
		if err != nil {
			return nil, brokerErr(err)
		}
		return t, nil
	})
	s.Handle("escalation.consume", func(ctx context.Context, principal string, raw json.RawMessage) (any, *errs.Error) {
		var p EscalationConsumeParams
		if e := decodeParams("escalation.consume", raw, &p, paramsRequired); e != nil {
			return nil, e
		}
		t, err := b.Consume(ctx, principal, p.EscalationID, p.Digest)
		if err != nil {
			return nil, brokerErr(err)
		}
		return t, nil
	})
	s.Handle("approvals.list", func(ctx context.Context, _ string, raw json.RawMessage) (any, *errs.Error) {
		var p ApprovalsListParams
		if e := decodeParams("approvals.list", raw, &p, paramsOptional); e != nil {
			return nil, e
		}
		vs, err := b.List(ctx, p.State)
		if err != nil {
			return nil, brokerErr(err)
		}
		return ApprovalsListResult{Approvals: vs}, nil
	})
	s.Handle("approvals.show", func(ctx context.Context, _ string, raw json.RawMessage) (any, *errs.Error) {
		var p ApprovalsShowParams
		if e := decodeParams("approvals.show", raw, &p, paramsRequired); e != nil {
			return nil, e
		}
		v, err := b.Show(ctx, p.ID)
		if err != nil {
			return nil, brokerErr(err)
		}
		return v, nil
	})
	s.Handle("approvals.decide", func(ctx context.Context, principal string, raw json.RawMessage) (any, *errs.Error) {
		var p ApprovalsDecideParams
		if e := decodeParams("approvals.decide", raw, &p, paramsRequired); e != nil {
			return nil, e
		}
		if p.Decision != "approve" && p.Decision != "deny" {
			return nil, errs.New(errs.EBadRequest, `approvals.decide: decision must be "approve" or "deny"`)
		}
		t, err := b.Decide(ctx, principal, p.ID, p.Decision == "approve", p.Reason)
		if err != nil {
			return nil, brokerErr(err)
		}
		return t, nil
	})
}
