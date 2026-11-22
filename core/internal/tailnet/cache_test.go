package tailnet

import (
	"context"
	"errors"
	"io"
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

func TestReconnectImpostorAtCachedAddressRejected(t *testing.T) {
	fn := NewFakeNet()
	staleIP := netip.MustParseAddr("100.64.88.1")
	impostor := fn.AddNode(Peer{
		NodeKey: "nodekey:impostor-at-cached",
		Host:    "trellis-overlord-impostor",
		Addrs:   []netip.Addr{staleIP},
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	realOv := fn.AddNode(Peer{
		NodeKey: "nodekey:real-ov",
		Host:    "trellis-overlord-real",
		Addrs:   []netip.Addr{netip.MustParseAddr("100.64.88.2")},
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
	go func() {
		for {
			c, err := impLn.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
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
	if err := cache.Save(CachedOverlord{
		NodeKey:  realOv.Self().NodeKey,
		RealmID:  "realm-1",
		Epoch:    2,
		LastAddr: staleIP.String(),
		Host:     realOv.Self().Host,
	}); err != nil {
		t.Fatalf("Save: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	res, err := Reconnect(ctx, ReconnectRequest{
		Node:  minion,
		Pin:   OverlordPin{RealmID: "realm-1", OverlordNodeKey: realOv.Self().NodeKey},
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
	if res.Peer.NodeKey != realOv.Self().NodeKey {
		t.Fatalf("Peer.NodeKey = %q, want %q", res.Peer.NodeKey, realOv.Self().NodeKey)
	}
	if len(res.Rejected) != 1 || res.Rejected[0].Peer.NodeKey != impostor.Self().NodeKey || res.Rejected[0].Reason != ReasonImpostor {
		t.Fatalf("Rejected = %+v, want impostor", res.Rejected)
	}

	// Verify failure when Peers also fails: impostor at cached address must never be accepted.
	minion.SetPeersErr(errors.New("peers down"))
	res, err = Reconnect(ctx, ReconnectRequest{
		Node: minion,
		Pin: OverlordPin{
			RealmID:  "realm-1",
			LastAddr: staleIP.String(),
			Verify: func(_ context.Context, p Peer) error {
				if p.NodeKey == realOv.Self().NodeKey {
					return nil
				}
				return ErrForeignRealm
			},
		},
		Port: "4222",
	})
	if err == nil {
		_ = res.Conn.Close()
		t.Fatalf("expected Reconnect to fail when cached address fails Verify and Peers fails")
	}
	if len(res.Rejected) != 1 || res.Rejected[0].Reason != ReasonForeignRealm {
		t.Fatalf("Rejected = %+v, want %q", res.Rejected, ReasonForeignRealm)
	}
}

func TestReconnectCachedRealmOrKeyMismatchNotDialed(t *testing.T) {
	fn := NewFakeNet()
	otherOv := fn.AddNode(Peer{
		NodeKey: "nodekey:other-realm-ov",
		Host:    "trellis-overlord-other",
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	realOv := fn.AddNode(Peer{
		NodeKey: "nodekey:real-ov",
		Host:    "trellis-overlord-real",
		Tags:    []string{TagOverlord},
		Online:  true,
	})
	minion := fn.AddNode(Peer{
		Host:   "trellis-m-1",
		Tags:   []string{TagMinion},
		Online: true,
	})

	otherLn, err := otherOv.Listen("tcp", ":4222")
	if err != nil {
		t.Fatalf("other Listen: %v", err)
	}
	defer otherLn.Close()
	otherDialed := make(chan struct{}, 2)
	go func() {
		for {
			c, err := otherLn.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
			otherDialed <- struct{}{}
		}
	}()

	realLn, err := realOv.Listen("tcp", ":4222")
	if err != nil {
		t.Fatalf("real Listen: %v", err)
	}
	defer realLn.Close()
	go func() {
		for {
			c, err := realLn.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()

	otherAddr, _ := otherOv.Self().Addr()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	// Case 1: cached.RealmID != pin.RealmID
	cache, err := NewOverlordCache(t.TempDir())
	if err != nil {
		t.Fatalf("NewOverlordCache: %v", err)
	}
	if err := cache.Save(CachedOverlord{
		NodeKey:  otherOv.Self().NodeKey,
		RealmID:  "realm-foreign",
		Epoch:    99,
		LastAddr: otherAddr.String(),
		Host:     otherOv.Self().Host,
	}); err != nil {
		t.Fatalf("Save: %v", err)
	}
	res, err := Reconnect(ctx, ReconnectRequest{
		Node:  minion,
		Cache: cache,
		Epoch: 1,
		Port:  "4222",
		Pin: OverlordPin{
			RealmID: "realm-local",
			Verify: func(_ context.Context, p Peer) error {
				if p.NodeKey == realOv.Self().NodeKey {
					return nil
				}
				return ErrForeignRealm
			},
		},
	})
	if err != nil {
		t.Fatalf("Reconnect realm mismatch: %v", err)
	}
	_ = res.Conn.Close()
	if res.Source != SourceDiscovery || res.Peer.NodeKey != realOv.Self().NodeKey {
		t.Fatalf("got (%q, %q), want (%q, %q)", res.Source, res.Peer.NodeKey, SourceDiscovery, realOv.Self().NodeKey)
	}
	saved, ok, err := cache.Load()
	if err != nil || !ok || saved.Epoch != 1 || saved.RealmID != "realm-local" {
		t.Fatalf("saved cache = (%+v, %v, %v), want epoch=1 realm=realm-local", saved, ok, err)
	}

	// Case 2: cached.NodeKey != pin.OverlordNodeKey
	if err := cache.Save(CachedOverlord{
		NodeKey:  otherOv.Self().NodeKey,
		RealmID:  "realm-local",
		LastAddr: otherAddr.String(),
		Host:     otherOv.Self().Host,
	}); err != nil {
		t.Fatalf("Save: %v", err)
	}
	res, err = Reconnect(ctx, ReconnectRequest{
		Node:  minion,
		Cache: cache,
		Port:  "4222",
		Pin:   OverlordPin{RealmID: "realm-local", OverlordNodeKey: realOv.Self().NodeKey},
	})
	if err != nil {
		t.Fatalf("Reconnect key mismatch: %v", err)
	}
	_ = res.Conn.Close()
	if res.Source != SourceNodeKey || res.Peer.NodeKey != realOv.Self().NodeKey {
		t.Fatalf("got (%q, %q), want (%q, %q)", res.Source, res.Peer.NodeKey, SourceNodeKey, realOv.Self().NodeKey)
	}

	select {
	case <-otherDialed:
		t.Fatalf("mismatched cached overlord address was dialed")
	default:
	}
}

type failingAtomicFile struct {
	name     string
	writeN   int
	writeErr error
	syncErr  error
	chmodErr error
	closeErr error
	synced   bool
	chmodded bool
	closed   bool
}

func (f *failingAtomicFile) Write(p []byte) (int, error) {
	if f.writeErr != nil {
		return f.writeN, f.writeErr
	}
	if f.writeN > 0 {
		return f.writeN, nil
	}
	return len(p), nil
}

func (f *failingAtomicFile) Sync() error             { f.synced = true; return f.syncErr }
func (f *failingAtomicFile) Chmod(os.FileMode) error { f.chmodded = true; return f.chmodErr }
func (f *failingAtomicFile) Close() error            { f.closed = true; return f.closeErr }
func (f *failingAtomicFile) Name() string            { return f.name }

func TestWriteAtomicFilePropagatesWriteAndSyncErrors(t *testing.T) {
	cases := []struct {
		name    string
		file    failingAtomicFile
		wantErr error
		wantSyn bool
	}{
		{
			name:    "write error",
			file:    failingAtomicFile{writeN: 2, writeErr: errors.New("disk full")},
			wantErr: errors.New("disk full"),
		},
		{
			name:    "short write",
			file:    failingAtomicFile{writeN: 2},
			wantErr: io.ErrShortWrite,
		},
		{
			name:    "sync error",
			file:    failingAtomicFile{syncErr: errors.New("sync failed")},
			wantErr: errors.New("sync failed"),
			wantSyn: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			target := filepath.Join(dir, OverlordCacheFile)
			const orig = "{\"node_key\":\"keep\"}\n"
			if err := os.WriteFile(target, []byte(orig), 0o600); err != nil {
				t.Fatalf("WriteFile: %v", err)
			}
			tmpPath := filepath.Join(dir, "overlord-test.json.tmp")
			if err := os.WriteFile(tmpPath, []byte("corrupt"), 0o600); err != nil {
				t.Fatalf("WriteFile tmp: %v", err)
			}
			f := tc.file
			f.name = tmpPath

			err := writeAtomicFile(dir, target, []byte("{\"node_key\":\"new\"}\n"), func(string, string) (atomicFile, error) {
				return &f, nil
			})
			if err == nil {
				t.Fatalf("expected error %v, got nil", tc.wantErr)
			}
			if errors.Is(tc.wantErr, io.ErrShortWrite) && !errors.Is(err, io.ErrShortWrite) {
				t.Fatalf("err = %v, want %v", err, io.ErrShortWrite)
			}
			if f.synced != tc.wantSyn {
				t.Fatalf("synced = %v, want %v", f.synced, tc.wantSyn)
			}
			if f.chmodded {
				t.Fatalf("chmod should not be called after write/sync failure")
			}
			if !f.closed {
				t.Fatalf("temp file should be closed on failure")
			}
			if _, statErr := os.Stat(tmpPath); !errors.Is(statErr, os.ErrNotExist) {
				t.Fatalf("temp file %q should be removed, stat err = %v", tmpPath, statErr)
			}
			got, readErr := os.ReadFile(target)
			if readErr != nil || string(got) != orig {
				t.Fatalf("target file = %q (err=%v), want original %q", string(got), readErr, orig)
			}
		})
	}
}

func acceptOneAndClose(ln net.Listener) {
	if c, err := ln.Accept(); err == nil {
		_ = c.Close()
	}
}
