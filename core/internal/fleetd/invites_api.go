package fleetd

import (
	"context"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/registry"
)

// InviteRow is one fleet.invites row (spec 015); never a token or a hash.
type InviteRow struct {
	Label     string `json:"label"`
	State     string `json:"state"` // valid | used | expired
	CreatedAt string `json:"created_at"`
	ExpiresAt string `json:"expires_at"`
	NodeID    string `json:"node_id"`
	NodeState string `json:"node_state,omitempty"`
}

// InvitesResult is the fleet.invites result, newest first.
type InvitesResult struct {
	Invites []InviteRow `json:"invites"`
}

// ListInvites answers fleet.invites; the api server reaches it through its InviteLister interface.
func (r *Runtime) ListInvites(ctx context.Context) (InvitesResult, error) {
	return InvitesFrom(ctx, r.reg)
}

// InvitesFrom lists the registry's invites with each used invite's node state joined in.
func InvitesFrom(ctx context.Context, reg *registry.Registry) (InvitesResult, error) {
	res := InvitesResult{Invites: []InviteRow{}}
	if reg == nil {
		return res, errs.New(errs.EUnavailable, "fleetd: registry unavailable")
	}
	list, err := reg.Invites(ctx)
	if err != nil {
		return res, err
	}
	for _, i := range list {
		row := InviteRow{Label: i.Label, State: i.State, CreatedAt: i.CreatedAt, ExpiresAt: i.ExpiresAt, NodeID: i.UsedBy}
		if n, err := reg.GetByID(ctx, i.UsedBy); i.UsedBy != "" && err == nil {
			row.NodeState = n.State
		}
		res.Invites = append(res.Invites, row)
	}
	return res, nil
}
