package tailnet

import (
	"context"
	"io"
	"net/netip"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

func TestFakeNetPeersListenDialWhoIsOfflineAndTags(t *testing.T) {
	fn := NewFakeNet()
	overlord := fn.AddNode(Peer{
		Host: "trellis-overlord-1",
		Tags: []string{TagOverlord},
	})
	minion1 := fn.AddNode(Peer{
		Host: "trellis-m-1",
		Tags: []string{TagPending},
	})
	minion2 := fn.AddNode(Peer{
		Host: "trellis-m-2",
		Tags: []string{TagMinion},
	})

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	for _, n := range []*FakeNode{overlord, minion1, minion2} {
		if err := n.Start(ctx); err != nil {
			t.Fatalf("Start: %v", err)
		}
	}
	defer func() {
		_ = minion1.Close()
		_ = minion2.Close()
		_ = overlord.Close()
	}()

	// Shared peer visibility (excludes self).
	peers, err := minion1.Peers(ctx)
	if err != nil {
		t.Fatalf("Peers: %v", err)
	}
	if len(peers) != 2 {
		t.Fatalf("Peers len = %d, want 2", len(peers))
	}

	// Listen on overlord and Dial from both minions; WhoIs maps back to the dialing node.
	ln, err := overlord.Listen("tcp", ":4222")
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	defer ln.Close()

	ovAddr, _ := overlord.Self().Addr()
	accepted := make(chan string, 2)
	errCh := make(chan error, 2)
	go func() {
		for range 2 {
			c, err := ln.Accept()
			if err != nil {
				errCh <- err
				return
			}
			who, err := overlord.WhoIs(ctx, c.RemoteAddr().String())
			if err != nil {
				_ = c.Close()
				errCh <- err
				return
			}
			buf := make([]byte, 16)
			n, err := c.Read(buf)
			if err != nil && err != io.EOF {
				_ = c.Close()
				errCh <- err
				return
			}
			_, _ = c.Write([]byte("ack:" + who.Host))
			_ = c.Close()
			accepted <- who.NodeKey + ":" + string(buf[:n])
		}
	}()

	for _, m := range []*FakeNode{minion1, minion2} {
		c, err := m.Dial(ctx, "tcp", ovAddr.String()+":4222")
		if err != nil {
			t.Fatalf("Dial from %s: %v", m.Self().Host, err)
		}
		if _, err := c.Write([]byte(m.Self().Host)); err != nil {
			t.Fatalf("Write: %v", err)
		}
		reply, err := io.ReadAll(c)
		_ = c.Close()
		if err != nil {
			t.Fatalf("ReadAll: %v", err)
		}
		wantReply := "ack:" + m.Self().Host
		if string(reply) != wantReply {
			t.Fatalf("reply = %q, want %q", string(reply), wantReply)
		}
	}

	select {
	case err := <-errCh:
		t.Fatalf("server accept/whois error: %v", err)
	default:
	}

	seen := map[string]bool{}
	for range 2 {
		seen[<-accepted] = true
	}
	if !seen[minion1.Self().NodeKey+":trellis-m-1"] || !seen[minion2.Self().NodeKey+":trellis-m-2"] {
		t.Fatalf("unexpected accepted dialers: %v", seen)
	}

	// Dynamic tags and offline transitions.
	minion1.SetTags(TagMinion)
	who, err := overlord.WhoIs(ctx, minion1.Self().Addrs[0].String())
	if err != nil || !who.HasTag(TagMinion) || who.HasTag(TagPending) {
		t.Fatalf("WhoIs after SetTags = (%+v, %v)", who, err)
	}

	overlord.SetOnline(false)
	if _, err := minion1.Dial(ctx, "tcp", ovAddr.String()+":4222"); !hasErrCode(err, errs.EUnavailable) {
		t.Fatalf("Dial to offline overlord err = %v, want %s", err, errs.EUnavailable)
	}
	peers, err = minion1.Peers(ctx)
	if err != nil {
		t.Fatalf("Peers while overlord offline: %v", err)
	}
	for _, p := range peers {
		if p.NodeKey == overlord.Self().NodeKey && p.Online {
			t.Fatalf("expected overlord Online=false in Peers")
		}
	}

	// SetAddrs updates IP mapping.
	overlord.SetOnline(true)
	newIP := netip.MustParseAddr("100.64.9.9")
	overlord.SetAddrs(newIP)
	if _, err := minion1.Dial(ctx, "tcp", ovAddr.String()+":4222"); !hasErrCode(err, errs.ENotFound) {
		t.Fatalf("Dial old IP after SetAddrs err = %v, want %s", err, errs.ENotFound)
	}
	c, err := minion1.Dial(ctx, "tcp", newIP.String()+":4222")
	if err != nil {
		t.Fatalf("Dial new IP after SetAddrs: %v", err)
	}
	_ = c.Close()
}
