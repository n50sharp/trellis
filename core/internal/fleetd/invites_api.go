package fleetd

import "context"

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
// STUB(T194): returns an empty list until T194 reads the registry.
func (r *Runtime) ListInvites(_ context.Context) (InvitesResult, error) {
	return InvitesResult{Invites: []InviteRow{}}, nil
}
