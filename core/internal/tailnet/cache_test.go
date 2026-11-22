package tailnet

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestOverlordCacheSaveAndLoad(t *testing.T) {
	stateDir := t.TempDir()
	cache, err := NewOverlordCache(stateDir)
	if err != nil {
		t.Fatalf("NewOverlordCache: %v", err)
	}
	wantPath := filepath.Join(stateDir, "tailnet", "overlord.json")
	if cache.Path() != wantPath {
		t.Fatalf("Path() = %q, want %q", cache.Path(), wantPath)
	}

	if _, ok, err := cache.Load(); err != nil || ok {
		t.Fatalf("initial Load = (_, %v, %v), want (_, false, nil)", ok, err)
	}

	first := CachedOverlord{
		NodeKey:  "nodekey:ov-1",
		RealmID:  "realm-abc",
		Epoch:    1,
		LastAddr: "100.64.0.1",
		Host:     "trellis-overlord-1",
	}
	if err := cache.Save(first); err != nil {
		t.Fatalf("Save first: %v", err)
	}

	got, ok, err := cache.Load()
	if err != nil || !ok || got != first {
		t.Fatalf("Load after first Save = (%+v, %v, %v), want (%+v, true, nil)", got, ok, err, first)
	}

	// Atomic overwrite leaves no leftover temp files.
	second := CachedOverlord{
		NodeKey:  "nodekey:ov-1",
		RealmID:  "realm-abc",
		Epoch:    2,
		LastAddr: "100.64.0.99",
		Host:     "trellis-overlord-1",
	}
	if err := cache.Save(second); err != nil {
		t.Fatalf("Save second: %v", err)
	}
	got, ok, err = cache.Load()
	if err != nil || !ok || got != second {
		t.Fatalf("Load after second Save = (%+v, %v, %v), want (%+v, true, nil)", got, ok, err, second)
	}

	entries, err := os.ReadDir(filepath.Dir(cache.Path()))
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != OverlordCacheFile {
		t.Fatalf("unexpected files in cache dir: %+v", entries)
	}
}

func TestReconnectCachedAddressWhenPeersFails(t *testing.T) {
	fn := NewFakeNet()
	ov := fn.AddNode(Peer{
		NodeKey: "nodekey:real-ov",
		Host:    "trellis-overlord-1",
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	minion := fn.AddNode(Peer{
		Host:   "trellis-m-1",
		Tags:   []string{TagMinion},
		Online: true,
	})

	ln, err := ov.Listen("tcp", ":4222")
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	defer ln.Close()
	go acceptOneAndClose(ln)

	ovAddr, _ := ov.Self().Addr()
	cache, err := NewOverlordCache(t.TempDir())
	if err != nil {
		t.Fatalf("NewOverlordCache: %v", err)
	}
	if err := cache.Save(CachedOverlord{
		NodeKey:  ov.Self().NodeKey,
		RealmID:  "realm-1",
		Epoch:    3,
		LastAddr: ovAddr.String(),
		Host:     ov.Self().Host,
	}); err != nil {
		t.Fatalf("Save: %v", err)
	}

	// Simulate peer list discovery failure; reconnect must still use cached address.
	minion.SetPeersErr(errors.New("control plane peer list unavailable"))

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	res, err := Reconnect(ctx, ReconnectRequest{
		Node:  minion,
		Pin:   OverlordPin{RealmID: "realm-1", OverlordNodeKey: ov.Self().NodeKey},
		Cache: cache,
		Port:  "4222",
	})
	if err != nil {
		t.Fatalf("Reconnect: %v", err)
	}
	_ = res.Conn.Close()
	if res.Source != SourceCachedAddr {
		t.Fatalf("Source = %q, want %q", res.Source, SourceCachedAddr)
	}
	if res.Addr != ovAddr.String() {
		t.Fatalf("Addr = %q, want %q", res.Addr, ovAddr.String())
	}
}

func TestReconnectOverlordAddressChangedFoundByNodeKey(t *testing.T) {
	fn := NewFakeNet()
	ov := fn.AddNode(Peer{
		NodeKey: "nodekey:real-ov",
		Host:    "trellis-overlord-1",
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	minion := fn.AddNode(Peer{
		Host:   "trellis-m-1",
		Tags:   []string{TagMinion},
		Online: true,
	})

	ln, err := ov.Listen("tcp", ":4222")
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	defer ln.Close()
	go acceptOneAndClose(ln)

	oldAddr, _ := ov.Self().Addr()
	newAddr := netip.MustParseAddr("100.64.55.55")
	ov.SetAddrs(newAddr)

	cache, err := NewOverlordCache(t.TempDir())
	if err != nil {
		t.Fatalf("NewOverlordCache: %v", err)
	}
	if err := cache.Save(CachedOverlord{
		NodeKey:  ov.Self().NodeKey,
		RealmID:  "realm-1",
		Epoch:    4,
		LastAddr: oldAddr.String(),
		Host:     ov.Self().Host,
	}); err != nil {
		t.Fatalf("Save: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	res, err := Reconnect(ctx, ReconnectRequest{
		Node:  minion,
		Pin:   OverlordPin{RealmID: "realm-1", OverlordNodeKey: ov.Self().NodeKey},
		Cache: cache,
		Port:  "4222",
	})
	if err != nil {
		t.Fatalf("Reconnect: %v", err)
	}
	_ = res.Conn.Close()
	if res.Source != SourceNodeKey {
		t.Fatalf("Source = %q, want %q", res.Source, SourceNodeKey)
	}
	if res.Addr != newAddr.String() {
		t.Fatalf("Addr = %q, want %q", res.Addr, newAddr.String())
	}

	// Cache must be updated with the new address.
	updated, ok, err := cache.Load()
	if err != nil || !ok {
		t.Fatalf("Load updated cache: ok=%v err=%v", ok, err)
	}
	if updated.LastAddr != newAddr.String() || updated.Epoch != 4 {
		t.Fatalf("updated cache = %+v, want LastAddr=%s Epoch=4", updated, newAddr)
	}
}

func TestReconnectImpostorRejectedRealKept(t *testing.T) {
	fn := NewFakeNet()
	impostor := fn.AddNode(Peer{
		NodeKey: "nodekey:aaa-impostor",
		Host:    "trellis-overlord-impostor",
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	realOv := fn.AddNode(Peer{
		NodeKey: "nodekey:zzz-real",
		Host:    "trellis-overlord-real",
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	minion := fn.AddNode(Peer{
		Host:   "trellis-m-1",
		Tags:   []string{TagMinion},
		Online: true,
	})

	impLn, err := impostor.Listen("tcp", ":4222")
	if err != nil {
		t.Fatalf("impostor Listen: %v", err)
	}
	defer impLn.Close()
	impDialed := make(chan struct{}, 1)
	go func() {
		if c, err := impLn.Accept(); err == nil {
			_ = c.Close()
			impDialed <- struct{}{}
		}
	}()

	realLn, err := realOv.Listen("tcp", ":4222")
	if err != nil {
		t.Fatalf("real Listen: %v", err)
	}
	defer realLn.Close()
	go acceptOneAndClose(realLn)

	cache, err := NewOverlordCache(t.TempDir())
	if err != nil {
		t.Fatalf("NewOverlordCache: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	// Discovery via Verify callback (no cached addr, no OverlordNodeKey) rejects impostor as foreign_realm.
	res, err := Reconnect(ctx, ReconnectRequest{
		Node:  minion,
		Cache: cache,
		Epoch: 5,
		Port:  "4222",
		Pin: OverlordPin{
			RealmID: "realm-1",
			Verify: func(_ context.Context, p Peer) error {
				if p.NodeKey == realOv.Self().NodeKey {
					return nil
				}
				return ErrForeignRealm
			},
		},
	})
	if err != nil {
		t.Fatalf("Reconnect: %v", err)
	}
	_ = res.Conn.Close()

	select {
	case <-impDialed:
		t.Fatalf("impostor was dialed; expected it to be rejected")
	default:
	}

	if res.Source != SourceDiscovery {
		t.Fatalf("Source = %q, want %q", res.Source, SourceDiscovery)
	}
	if res.Peer.NodeKey != realOv.Self().NodeKey {
		t.Fatalf("Peer.NodeKey = %q, want %q", res.Peer.NodeKey, realOv.Self().NodeKey)
	}
	if len(res.Rejected) != 1 || res.Rejected[0].Peer.NodeKey != impostor.Self().NodeKey || res.Rejected[0].Reason != ReasonForeignRealm {
		t.Fatalf("Rejected = %+v, want impostor with %q", res.Rejected, ReasonForeignRealm)
	}

	realAddr, _ := realOv.Self().Addr()
	saved, ok, err := cache.Load()
	if err != nil || !ok {
		t.Fatalf("cache Load: ok=%v err=%v", ok, err)
	}
	if saved.NodeKey != realOv.Self().NodeKey || saved.LastAddr != realAddr.String() || saved.Epoch != 5 {
		t.Fatalf("saved cache = %+v, want real overlord at %s epoch 5", saved, realAddr)
	}
}

func acceptOneAndClose(ln net.Listener) {
	if c, err := ln.Accept(); err == nil {
		_ = c.Close()
	}
}
