package api

// T067 fleet API (specs/006-m2-the-fleet/spec.md design decisions 5, 6, 8; docs/spec/05-design.md
// section 2.2 rows fleet.*; architecture K12 realm.status, realm.promote): fleet.status,
// fleet.send, fleet.request, fleet.subscribe, realm.status, realm.promote. Server.Fleet is nil
// when [fleet] enabled = false: every method answers E_UNAVAILABLE and no fleet code runs.

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strings"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/netpolicy"
)

// Fleet is the fleet runtime behind the API (*fleetd.Runtime).
type Fleet interface {
	Status(ctx context.Context) (fleetd.Status, error)
	RealmStatus() fleetd.RealmStatus
	Promote(ctx context.Context) (fleetd.RealmStatus, error)
	Send(ctx context.Context, principal string, p fleetd.SendParams) (fleetd.SendResult, error)
	Request(ctx context.Context, principal string, p fleetd.SendParams) (fleetd.RequestResult, error)
	Subscribe(kinds []string) (<-chan fleetd.Delivery, func())
	Doctor(ctx context.Context) ([]netpolicy.Finding, error)
}

// FleetDoctorResult is fleet.doctor: live tailnet policy findings with their exact fixes.
type FleetDoctorResult struct {
	Findings []netpolicy.Finding `json:"findings"`
}

// FleetSubscribeParams are the parameters of fleet.subscribe (kinds empty = every kind).
type FleetSubscribeParams struct {
	Kinds []string `json:"kinds,omitempty"`
}

// FleetSubscribeResult answers fleet.subscribe; after it the connection carries one JSON
// fleetd.Delivery per line until the client closes it.
type FleetSubscribeResult struct {
	Subscribed bool `json:"subscribed"`
}

func (s *Server) dispatchFleet(ctx context.Context, principal, method string, raw json.RawMessage) (any, int, *errs.Error) {
	if s.Fleet == nil {
		return nil, rpcCodeServerError, errs.New(errs.EUnavailable, "fleet is not enabled on this node ([fleet] enabled = false)")
	}
	var (
		out any
		err error
	)
	switch method {
	case "fleet.status":
		out, err = s.Fleet.Status(ctx)
	case "realm.status":
		out = s.Fleet.RealmStatus()
	case "realm.promote":
		out, err = s.Fleet.Promote(ctx)
	case "fleet.doctor":
		var f []netpolicy.Finding
		f, err = s.Fleet.Doctor(ctx)
		out = FleetDoctorResult{Findings: append([]netpolicy.Finding{}, f...)}
	case "fleet.send", "fleet.request":
		var p fleetd.SendParams
		if e := decodeBudgetParams(raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if method == "fleet.send" {
			out, err = s.Fleet.Send(ctx, principal, p)
		} else {
			out, err = s.Fleet.Request(ctx, principal, p)
		}
	case "fleet.subscribe":
		var p FleetSubscribeParams
		if e := decodeBudgetParams(raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		ch, cancel := s.Fleet.Subscribe(p.Kinds)
		return Takeover{Result: FleetSubscribeResult{Subscribed: true}, Run: func(ctx context.Context, conn io.ReadWriteCloser) {
			defer cancel()
			ctx, stop := context.WithCancel(ctx)
			defer stop()
			go func() { _, _ = io.Copy(io.Discard, bufio.NewReader(conn)); stop() }()
			enc := json.NewEncoder(conn)
			for {
				select {
				case <-ctx.Done():
					return
				case d, ok := <-ch:
					if !ok || enc.Encode(d) != nil {
						return
					}
				}
			}
		}}, 0, nil
	}
	if err != nil {
		var e *errs.Error
		if errors.As(err, &e) {
			if e.Code == errs.EBadRequest {
				return nil, rpcCodeInvalidParams, e
			}
			return nil, rpcCodeServerError, e
		}
		code := errs.EInternal
		if strings.Contains(err.Error(), "link down") {
			code = errs.EUnavailable
		}
		return nil, rpcCodeServerError, errs.New(code, err.Error())
	}
	return out, 0, nil
}
