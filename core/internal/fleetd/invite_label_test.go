package fleetd

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/registry"
)

// Spec 015 entry test: an install line minted with a label lists as valid, then used by the node that joins.
func TestInstallLineLabelThenNodeJoins(t *testing.T) {
	ctx := context.Background()
	getDir, _, _, _ := writeFakeGetDir(t)
	ak := filepath.Join(t.TempDir(), "pending.authkey")
	if err := os.WriteFile(ak, []byte("tskey-auth-test\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	reg, err := registry.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Close()
	in := InviteInput{OS: "linux", GetDir: getDir, AuthKeyFile: ak, TTL: time.Hour, Registry: reg,
		Realm: RealmStatus{Host: "ov.example.test", NodeKey: "nk", RealmID: "r1", RealmPub: "p", Epoch: 1}, Label: "  kitchen pc.1 "}
	line, _, err := BuildInstallLine(in)
	if err != nil {
		t.Fatal(err)
	}
	fields := strings.Fields(line)
	raw, _ := strings.CutPrefix(fields[len(fields)-1], "t7.")
	b, _ := base64.RawURLEncoding.DecodeString(raw)
	var arg struct {
		Invite string `json:"invite"`
	}
	if err := json.Unmarshal(b, &arg); err != nil {
		t.Fatal(err)
	}
	res, _ := InvitesFrom(ctx, reg)
	if len(res.Invites) != 1 || res.Invites[0].Label != "kitchen pc.1" || res.Invites[0].State != "valid" {
		t.Fatalf("before join = %+v", res)
	}
	n, err := reg.AddJoined(ctx, registry.JoinRow{NodeID: "n_join", TailnetNodeKey: "nodekey:j", NodePub: strings.Repeat("ab", 32), Host: "h", OS: "linux", State: registry.StatePending})
	if err != nil {
		t.Fatal(err)
	}
	if st, _ := reg.ConsumeInvite(ctx, arg.Invite, n.NodeID); st != registry.InviteValid {
		t.Fatalf("consume = %q", st)
	}
	res, _ = InvitesFrom(ctx, reg)
	if got := res.Invites[0]; got.State != "used" || got.NodeID != "n_join" || got.NodeState != registry.StatePending {
		t.Fatalf("after join = %+v", got)
	}
}

func TestInstallLineLabelRejected(t *testing.T) {
	for _, l := range []string{strings.Repeat("a", 65), "bad;label", "tab\tx"} {
		_, _, err := BuildInstallLine(InviteInput{Label: l, TTL: time.Hour})
		var e *errs.Error
		if !asErr(err, &e) || e.Code != errs.EBadRequest {
			t.Errorf("label %q: err = %v, want E_BAD_REQUEST", l, err)
		}
	}
}

func asErr(err error, e **errs.Error) bool { return errors.As(err, e) }
