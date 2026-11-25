package api_test

import (
	"bufio"
	"context"
	"encoding/json"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/registry"
)

type regInvites struct{ reg *registry.Registry }

func (l regInvites) ListInvites(ctx context.Context) (fleetd.InvitesResult, error) {
	return fleetd.InvitesFrom(ctx, l.reg)
}

// Spec 015 entry test: fleet.invites over the real api server answers from the registry, newest first.
func TestFleetInvitesRPC(t *testing.T) {
	ctx := context.Background()
	reg, err := registry.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Close()
	tok, _ := reg.MintInviteLabeled(ctx, time.Hour, "lab laptop")
	_, _ = reg.MintInvite(ctx, time.Hour)
	_, _ = reg.ConsumeInvite(ctx, tok, "n_1")
	conn := dialAPIEndpoint(t, startHTTPServer(t, "aux", &api.Server{Invites: regInvites{reg}}))
	defer conn.Close()
	r := sendRPC(t, conn, bufio.NewReader(conn), map[string]any{"jsonrpc": "2.0", "id": 1, "method": "fleet.invites", "params": map[string]any{}})
	if r.Error != nil {
		t.Fatalf("fleet.invites: %+v", r.Error)
	}
	var out fleetd.InvitesResult
	if err := json.Unmarshal(r.Result, &out); err != nil || len(out.Invites) != 2 {
		t.Fatalf("result = %s, %v", r.Result, err)
	}
	if o := out.Invites[1]; o.Label != "lab laptop" || o.State != "used" || o.NodeID != "n_1" || out.Invites[0].Label != "" || out.Invites[0].State != "valid" {
		t.Fatalf("rows = %+v", out.Invites)
	}
}
