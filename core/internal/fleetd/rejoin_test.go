package fleetd

// D87 (Kheira v1.0.4): a minion rejoins the overlord by itself after sleep or network loss.
// Tests on tailnet.FakeNet: a node the tailnet dropped is replaced by a fresh join without the used-up
// auth key, and a core that cannot join still starts its local side and says it is not connected.

import (
	"context"
	"errors"
	"net"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
)

// loggedOutNode is a node the tailnet control dropped: it starts, but sees no peers and dials nothing.
type loggedOutNode struct{ *reNode }

func (n *loggedOutNode) Peers(context.Context) ([]tailnet.Peer, error) {
	return nil, errors.New("tailnet: node logged out")
}
func (n *loggedOutNode) Dial(context.Context, string, string) (net.Conn, error) {
	return nil, errors.New("tailnet: node logged out")
}

func pinMinion(t *testing.T, fn *tailnet.FakeNet, ov *side, host, name string) *side {
	t.Helper()
	mn := newSide(t, fn, host, tailnet.TagMinion)
	pin := filepath.Join(t.TempDir(), "pin.json")
	self := ov.node.Self()
	addr, _ := self.Addr()
	if err := realm.Export(pin, ov.rt.ident, self.NodeKey, addr.String(), self.Host); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(mn.dir, pin, false); err != nil {
		t.Fatal(err)
	}
	pub, err := NodePub(mn.dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ov.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, pub, name, "linux"); err != nil {
		t.Fatal(err)
	}
	return mn
}

func TestMinionRejoinsAfterTailnetDroppedItsNode(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov := newSide(t, fn, "trellis-overlord-o", tailnet.TagOverlord)
	if err := ov.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	mn := pinMinion(t, fn, ov, "trellis-m-a", "a")
	var made atomic.Int32
	err := mn.start(t, realm.RoleMinion, func(c *Config) {
		c.Tailnet.AuthKey = filepath.Join(mn.dir, "authkey") // used up: the file does not exist any more
		c.NewNode = func(tailnet.Config) (tailnet.Node, error) {
			if made.Add(1) == 1 {
				return &loggedOutNode{&reNode{FakeNode: mn.node}}, nil // the dropped node
			}
			return &reNode{FakeNode: mn.node}, nil // the fresh join, no key needed
		}
		c.RejoinEvery = 100 * time.Millisecond
		c.RejoinAfter = 3
	})
	if err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)
	if made.Load() < 2 {
		t.Fatalf("expected the tailnet node to be rebuilt, built %d", made.Load())
	}
}

func TestMinionWithoutJoinStartsLocalSideAndSaysNotConnected(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov := newSide(t, fn, "trellis-overlord-o", tailnet.TagOverlord)
	if err := ov.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	mn := pinMinion(t, fn, ov, "trellis-m-a", "a")
	var canJoin atomic.Bool
	err := mn.start(t, realm.RoleMinion, func(c *Config) {
		c.TailnetWait = 200 * time.Millisecond
		c.RejoinEvery = 100 * time.Millisecond
		c.NewNode = func(tailnet.Config) (tailnet.Node, error) {
			if !canJoin.Load() {
				return &failStartNode{reNode: &reNode{FakeNode: mn.node}}, nil
			}
			return &reNode{FakeNode: mn.node}, nil
		}
	})
	if err != nil {
		t.Fatalf("a core that cannot join must still start its local side: %v", err)
	}
	st, _ := mn.rt.Status(context.Background())
	if st.State != StateNotConnected || st.Link == "up" {
		t.Fatalf("state=%q link=%q, want %q", st.State, st.Link, StateNotConnected)
	}
	if mn.rt.NotConnectedReason() == "" {
		t.Fatal("no plain-words reason for the owner")
	}
	if _, err := mn.rt.node.Peers(context.Background()); err == nil {
		t.Fatal("a node that never joined must answer with an error, not panic or block")
	}
	canJoin.Store(true) // the tailnet is reachable again
	waitUp(t, mn)
	if st, _ := mn.rt.Status(context.Background()); st.State == StateNotConnected {
		t.Fatalf("still %q after joining", st.State)
	}
}

// failStartNode never gets logged in: Start blocks until its context ends, like tsnet waiting for a login.
type failStartNode struct{ *reNode }

func (n *failStartNode) Start(ctx context.Context) error {
	<-ctx.Done()
	return ctx.Err()
}
