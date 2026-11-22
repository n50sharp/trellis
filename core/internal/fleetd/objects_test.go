package fleetd

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleetobj"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
)

func objMod(max int64) func(*Config) {
	return func(c *Config) {
		st, err := blob.New(filepath.Join(c.StateDir, "blobs"))
		if err != nil {
			panic(err)
		}
		c.Blobs, c.MaxObjectBytes, c.Heartbeat = st, max, Heartbeats(nil, nil)
	}
}

func putBlob(t *testing.T, s *side, n int, seed uint64) (blob.Hash, []byte) {
	t.Helper()
	data := make([]byte, n)
	_, _ = rand.NewChaCha8([32]byte{byte(seed)}).Read(data)
	ref, err := s.rt.cfg.Blobs.Put(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	return ref, data
}

func errCode(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

// counter counts deliveries per kind and chunk index on one runtime.
type counter struct {
	mu    sync.Mutex
	n     map[string]int
	ready map[string]bool
}

func countOn(t *testing.T, r *Runtime) *counter {
	c := &counter{n: map[string]int{}, ready: map[string]bool{}}
	ch, cancel := r.Subscribe(nil)
	t.Cleanup(cancel)
	go func() {
		for d := range ch {
			var p struct {
				Ref   string `json:"ref"`
				Index int    `json:"index"`
			}
			_ = json.Unmarshal(d.Envelope.Payload, &p)
			c.mu.Lock()
			if d.Envelope.Kind == "obj.ready" {
				c.ready[p.Ref] = true
			} else if strings.HasSuffix(d.Envelope.Kind, "chunk") {
				c.n[fmt.Sprintf("%s#%d", p.Ref, p.Index)]++
			}
			c.mu.Unlock()
		}
	}()
	return c
}

func (c *counter) check(t *testing.T) {
	t.Helper()
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, n := range c.n {
		if n != 1 {
			t.Fatalf("chunk %s delivered %d times", k, n)
		}
	}
}

func waitLong(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(150 * time.Second) // a chunk lost with the overlord comes back after AckWait (30 s)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func haveCount(dir string, ref blob.Hash) int {
	b, _ := os.ReadFile(filepath.Join(dir, "objects", ref.Hex()+".part.have"))
	return bytes.Count(b, []byte{1})
}

// T083 (spec 007 decision 10, scenario 8): 64 MiB overlord to minion and back over FakeNet and natsx,
// the overlord restarted mid-transfer each way; same SHA-256, obj.ready on fleet.subscribe, every chunk once.
func TestObject64MiBBothWaysOverlordRestart(t *testing.T) {
	ov, mn := fleetPair(t, tailnet.NewFakeNet(), objMod(0))
	ctx := context.Background()
	id := selfID(mn)
	if err := ov.rt.reg.SetScopes(ctx, id, []string{"view", "pause_kill", "work"}); err != nil {
		t.Fatal(err)
	}
	ref, data := putBlob(t, ov, fleetobj.DefaultMax, 1)

	// Down: queue the whole object on the durable command stream while the minion is away.
	mn.stop()
	waitFor(t, "no waiting pulls", func() bool { // a stale pull would hold the first chunk for AckWait
		c, err := ov.rt.ovd.js.Consumer(ctx, natsx.StreamName(id), natsx.ConsumerName(id))
		if err != nil {
			return false
		}
		info, err := c.Info(ctx)
		return err == nil && info.NumWaiting == 0
	})
	m, err := ov.rt.SendObject(ctx, id, ref)
	if err != nil || m.Chunks != 512 || m.Size != int64(len(data)) {
		t.Fatalf("send %+v %v", m, err)
	}
	if err := mn.start(t, realm.RoleMinion, objMod(0)); err != nil {
		t.Fatal(err)
	}
	mc := countOn(t, mn.rt)
	waitLong(t, "first chunks", func() bool { return haveCount(mn.dir, ref) > 0 || mn.rt.cfg.Blobs.Has(ref) })
	t.Logf("overlord restart with %d/512 chunks staged", haveCount(mn.dir, ref))
	ov.stop()
	if err := ov.start(t, realm.RoleOverlord, objMod(0)); err != nil {
		t.Fatal(err)
	}
	waitLong(t, "object on the minion", func() bool { return mn.rt.cfg.Blobs.Has(ref) })
	got, _ := os.ReadFile(mustPath(t, mn.rt.cfg.Blobs, ref))
	if !bytes.Equal(got, data) {
		t.Fatal("minion copy differs")
	}
	mc.check(t)

	// Up: obj.up.* through the outbox while the overlord is down; drained after it is back.
	ref2, data2 := putBlob(t, mn, fleetobj.DefaultMax, 2)
	ov.stop()
	if _, err := mn.rt.SendObject(ctx, "", ref2); err != nil {
		t.Fatal(err)
	}
	if err := ov.start(t, realm.RoleOverlord, objMod(0)); err != nil {
		t.Fatal(err)
	}
	oc := countOn(t, ov.rt)
	waitLong(t, "obj.ready on the overlord", func() bool { oc.mu.Lock(); defer oc.mu.Unlock(); return oc.ready[string(ref2)] })
	got, _ = os.ReadFile(mustPath(t, ov.rt.cfg.Blobs, ref2))
	if !bytes.Equal(got, data2) {
		t.Fatal("overlord copy differs")
	}
	oc.check(t)
	if n := mn.count(t, events.KindPeerRejected) + ov.count(t, events.KindPeerRejected); n != 0 {
		t.Fatalf("%d peer_rejected", n)
	}
}

func mustPath(t *testing.T, s *blob.Store, h blob.Hash) string {
	t.Helper()
	p, err := s.Path(h)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func rejectedReasons(t *testing.T, s *side) string {
	t.Helper()
	evs, err := s.led.Read(1, 100000)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range evs {
		if e.Kind == events.KindPeerRejected {
			out = append(out, string(e.Payload))
		}
	}
	return strings.Join(out, "\n")
}

// T083: no work scope refuses both ways (out_of_scope), an object over max_object_mb is refused, and a
// tampered obj.done from the admin console is peer_rejected {bad_hash} with nothing stored.
func TestObjectScopeLimitBadHash(t *testing.T) {
	ov, mn := fleetPair(t, tailnet.NewFakeNet(), objMod(1<<20))
	ctx := context.Background()
	id := selfID(mn)
	ref, _ := putBlob(t, ov, 1000, 3)
	if _, err := ov.rt.SendObject(ctx, id, ref); errCode(err) != errs.E_FORBIDDEN {
		t.Fatalf("send without scope work: %v", err)
	}
	up, _ := putBlob(t, mn, 1000, 4)
	if _, err := mn.rt.SendObject(ctx, "", up); err != nil {
		t.Fatal(err)
	}
	// A download (obj.chunk/obj.done) needs no work scope, so only the upload direction is refused here.
	waitFor(t, "out_of_scope for the upload", func() bool { return strings.Count(rejectedReasons(t, ov), ReasonOutOfScope) >= 1 })
	if ov.rt.cfg.Blobs.Has(up) {
		t.Fatal("overlord stored an object from a node without scope work")
	}

	if err := ov.rt.reg.SetScopes(ctx, id, []string{"view", "pause_kill", "work"}); err != nil {
		t.Fatal(err)
	}
	big, _ := putBlob(t, ov, 1<<20+1, 5)
	if _, err := ov.rt.SendObject(ctx, id, big); errCode(err) != errs.E_BAD_REQUEST {
		t.Fatalf("send over max: %v", err)
	}

	_, body := putBlob(t, ov, 1000, 6)
	fake := blob.Sum256(append([]byte("x"), body[1:]...))
	send := func(kind string, p any) {
		raw, _ := json.Marshal(p)
		if _, err := ov.rt.Send(ctx, "admin", SendParams{Kind: kind, To: id, Payload: raw}); err != nil {
			t.Fatal(err)
		}
	}
	send("obj.chunk", fleetobj.Chunk{Ref: fake, Index: 0, Data: body})
	send("obj.done", fleetobj.Manifest{Ref: fake, Size: 1000, Chunks: 1, ChunkSize: fleetobj.ChunkSize})
	waitFor(t, "bad_hash", func() bool { return strings.Contains(rejectedReasons(t, mn), ReasonBadHash) })
	if mn.rt.cfg.Blobs.Has(fake) || haveCount(mn.dir, fake) != 0 {
		t.Fatal("a bad_hash object was stored")
	}
	if _, err := ov.rt.SendObject(ctx, id, ref); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "object after scope grant", func() bool { return mn.rt.cfg.Blobs.Has(ref) })
}
