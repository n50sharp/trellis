package tailnet

import (
	"context"
	"errors"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

func TestFindOverlordByPinnedNodeKey(t *testing.T) {
	fn := NewFakeNet()
	impostor := fn.AddNode(Peer{
		NodeKey: "nodekey:aaa-impostor",
		Host:    "trellis-overlord-fake",
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	realOv := fn.AddNode(Peer{
		NodeKey: "nodekey:zzz-real",
		Host:    "trellis-overlord-real",
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	_ = fn.AddNode(Peer{
		NodeKey: "nodekey:offline-ov",
		Host:    "trellis-overlord-offline",
		Tags:    []string{TagOverlord},
		Online:  false,
	})
	_ = fn.AddNode(Peer{
		NodeKey: "nodekey:other-minion",
		Host:    "trellis-m-other",
		Tags:    []string{TagMinion},
		Online:  true,
	})
	minion := fn.AddNode(Peer{
		Host:   "trellis-m-1",
		Tags:   []string{TagMinion},
		Online: true,
	})

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	got, rejected, err := FindOverlord(ctx, minion, OverlordPin{
		RealmID:         "realm-1",
		OverlordNodeKey: realOv.Self().NodeKey,
	})
	if err != nil {
		t.Fatalf("FindOverlord: %v", err)
	}
	if got.NodeKey != realOv.Self().NodeKey {
		t.Fatalf("got NodeKey = %q, want %q", got.NodeKey, realOv.Self().NodeKey)
	}
	if len(rejected) != 1 {
		t.Fatalf("rejected len = %d, want 1 (%+v)", len(rejected), rejected)
	}
	if rejected[0].Peer.NodeKey != impostor.Self().NodeKey || rejected[0].Reason != ReasonImpostor {
		t.Fatalf("rejected[0] = %+v, want impostor %s", rejected[0], impostor.Self().NodeKey)
	}
}

func TestFindOverlordWithVerifyCallback(t *testing.T) {
	fn := NewFakeNet()
	foreign := fn.AddNode(Peer{
		NodeKey: "nodekey:foreign",
		Host:    "trellis-overlord-foreign",
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	impostor := fn.AddNode(Peer{
		NodeKey: "nodekey:impostor",
		Host:    "trellis-overlord-impostor",
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	realOv := fn.AddNode(Peer{
		NodeKey: "nodekey:real-rotated",
		Host:    "trellis-overlord-real",
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	minion := fn.AddNode(Peer{
		Host:   "trellis-m-1",
		Tags:   []string{TagMinion},
		Online: true,
	})

	ctx := context.Background()
	pin := OverlordPin{
		RealmID: "realm-1",
		Verify: func(_ context.Context, p Peer) error {
			switch p.NodeKey {
			case foreign.Self().NodeKey:
				return ErrForeignRealm
			case impostor.Self().NodeKey:
				return ErrImpostor
			case realOv.Self().NodeKey:
				return nil
			default:
				return errors.New("unexpected")
			}
		},
	}

	got, rejected, err := FindOverlord(ctx, minion, pin)
	if err != nil {
		t.Fatalf("FindOverlord: %v", err)
	}
	if got.NodeKey != realOv.Self().NodeKey {
		t.Fatalf("got NodeKey = %q, want %q", got.NodeKey, realOv.Self().NodeKey)
	}
	if len(rejected) != 2 {
		t.Fatalf("rejected len = %d, want 2", len(rejected))
	}
	reasons := map[string]string{}
	for _, r := range rejected {
		reasons[r.Peer.NodeKey] = r.Reason
	}
	if reasons[foreign.Self().NodeKey] != ReasonForeignRealm {
		t.Fatalf("foreign reason = %q, want %q", reasons[foreign.Self().NodeKey], ReasonForeignRealm)
	}
	if reasons[impostor.Self().NodeKey] != ReasonImpostor {
		t.Fatalf("impostor reason = %q, want %q", reasons[impostor.Self().NodeKey], ReasonImpostor)
	}
}

func TestFindOverlordErrors(t *testing.T) {
	ctx := context.Background()
	if _, _, err := FindOverlord(ctx, nil, OverlordPin{OverlordNodeKey: "k"}); !hasErrCode(err, errs.E_BAD_REQUEST) {
		t.Fatalf("nil node err = %v, want %s", err, errs.E_BAD_REQUEST)
	}

	fn := NewFakeNet()
	minion := fn.AddNode(Peer{Host: "m1", Online: true})
	if _, _, err := FindOverlord(ctx, minion, OverlordPin{}); !hasErrCode(err, errs.E_BAD_REQUEST) {
		t.Fatalf("empty pin err = %v, want %s", err, errs.E_BAD_REQUEST)
	}

	if _, _, err := FindOverlord(ctx, minion, OverlordPin{OverlordNodeKey: "missing"}); !hasErrCode(err, errs.E_NOT_FOUND) {
		t.Fatalf("no overlord err = %v, want %s", err, errs.E_NOT_FOUND)
	}

	wantErr := errors.New("peers unavailable")
	minion.SetPeersErr(wantErr)
	if _, _, err := FindOverlord(ctx, minion, OverlordPin{OverlordNodeKey: "k"}); !errors.Is(err, wantErr) {
		t.Fatalf("Peers error = %v, want %v", err, wantErr)
	}
}
