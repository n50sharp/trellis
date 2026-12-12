package live_test

// v1.2.0 M3 (R206): live.subscribe must not pin memory for a client that stopped reading.
// Per-subscriber queue: 8 deep for frame kinds (newest wins), 64 for the rest; a write that makes no
// progress for 5 s ends the takeover; at most 64 subscribers.

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"net"
	"runtime"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/live"
)

func memOverlord(t *testing.T) *live.Service {
	t.Helper()
	_, realmPriv, _ := ed25519.GenerateKey(rand.Reader)
	svc, err := live.New(live.Config{
		Role: "overlord", NodeID: "n-ov", Realm: "r_01", Epoch: func() int64 { return 1 }, RealmKey: realmPriv,
		Pins: func() envelope.Pins { return envelope.Pins{Realm: "r_01", MinEpoch: 1} },
		Bus:  newFakeBus(false),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(svc.Close)
	return svc
}

type memPipeConn struct{ net.Conn }

func (memPipeConn) Peer() api.Peer { return api.Peer{PID: 1} }

func heapInuse() uint64 {
	runtime.GC()
	runtime.GC()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	return ms.HeapInuse
}

func TestStalledTakeoversStayBoundedAndEnd(t *testing.T) {
	svc := memOverlord(t)
	srv := &api.Server{Principal: func(api.Peer) (string, error) { return "aux", nil }}
	srv.RegisterLive(svc)

	const subs = 8
	dones := make([]chan struct{}, subs)
	clients := make([]net.Conn, subs)
	for i := 0; i < subs; i++ {
		client, server := net.Pipe()
		clients[i] = client
		done := make(chan struct{})
		dones[i] = done
		go func() { defer close(done); srv.ServeConn(context.Background(), memPipeConn{server}) }()
		if _, err := client.Write([]byte(`{"jsonrpc":"2.0","id":1,"method":"live.subscribe","params":{"kinds":["live.frame"]}}` + "\n")); err != nil {
			t.Fatal(err)
		}
		// Read only the response line, then never read again: a client that stopped reading.
		line, err := bufio.NewReader(client).ReadString('\n')
		if err != nil || len(line) == 0 {
			t.Fatalf("subscribe response: %q %v", line, err)
		}
	}
	t.Cleanup(func() {
		for _, c := range clients {
			_ = c.Close()
		}
	})
	if n := svc.SubscriberCount(); n != subs {
		t.Fatalf("SubscriberCount = %d, want %d", n, subs)
	}

	before := heapInuse()
	start := time.Now()
	for i := 0; i < 300; i++ {
		frame := make([]byte, 300<<10)
		frame[0] = byte(i)
		if _, err := svc.Publish(context.Background(), "", live.Header{Kind: "live.frame", PaneID: "p-1", BodyType: "image/jpeg"}, frame); err != nil {
			t.Fatal(err)
		}
	}
	after := heapInuse()
	if grew := int64(after) - int64(before); grew > 40<<20 {
		t.Fatalf("HeapInuse grew %d MiB with %d stalled subscribers, want < 40 MiB", grew>>20, subs)
	}

	for i, done := range dones {
		select {
		case <-done:
		case <-time.After(6*time.Second - time.Since(start)):
			t.Fatalf("stalled takeover %d still running after 6 s", i)
		}
	}
	// The stalled takeovers unsubscribed themselves.
	deadline := time.Now().Add(time.Second)
	for svc.SubscriberCount() != 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if n := svc.SubscriberCount(); n != 0 {
		t.Fatalf("SubscriberCount after stalled takeovers ended = %d, want 0", n)
	}
}

func TestSubscribeRefusesThe65th(t *testing.T) {
	svc := memOverlord(t)
	var cancels []func()
	for i := 0; i < live.MaxSubscribers; i++ {
		_, cancel, err := svc.Subscribe([]string{"live.frame"})
		if err != nil {
			t.Fatalf("subscriber %d refused: %v", i+1, err)
		}
		cancels = append(cancels, cancel)
	}
	_, _, err := svc.Subscribe([]string{"live.frame"})
	var e *errs.Error
	if err == nil || !asErr(err, &e) || e.Code != errs.E_UNAVAILABLE {
		t.Fatalf("65th subscribe: err = %v, want E_UNAVAILABLE", err)
	}
	cancels[0]()
	if _, cancel, err := svc.Subscribe([]string{"live.frame"}); err != nil {
		t.Fatalf("subscribe after one left: %v", err)
	} else {
		cancel()
	}
}

func TestFrameQueueKeepsNewestOthersKeepOldest(t *testing.T) {
	svc := memOverlord(t)
	frames, cf, err := svc.Subscribe([]string{"live.frame"})
	if err != nil {
		t.Fatal(err)
	}
	defer cf()
	ctrl, cc, err := svc.Subscribe([]string{"live.watch"})
	if err != nil {
		t.Fatal(err)
	}
	defer cc()
	for i := 0; i < 100; i++ {
		if _, err := svc.Publish(context.Background(), "", live.Header{Kind: "live.frame", PaneID: "p-1", BodyType: "image/jpeg"}, []byte(fmt.Sprintf("f%03d", i))); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.Publish(context.Background(), "n-ov", live.Header{Kind: "live.watch", PaneID: "p-1", BodyType: "application/json"}, []byte(fmt.Sprintf(`{"n":%d}`, i))); err != nil {
			t.Fatal(err)
		}
	}
	var gotF []string
	for len(gotF) < 20 {
		select {
		case m := <-frames:
			gotF = append(gotF, string(m.Body))
			continue
		case <-time.After(300 * time.Millisecond):
		}
		break
	}
	if len(gotF) > 9 || len(gotF) == 0 || gotF[len(gotF)-1] != "f099" {
		t.Fatalf("frames kept %v, want at most 9 ending in f099 (newest wins)", gotF)
	}
	var nC int
	var last string
	for {
		select {
		case m := <-ctrl:
			nC++
			last = string(m.Body)
			continue
		case <-time.After(300 * time.Millisecond):
		}
		break
	}
	if nC < 64 || nC > 65 || last == `{"n":99}` {
		t.Fatalf("non-frame kinds kept %d (last %s), want 64-65 oldest (drop newest when full)", nC, last)
	}
}

func asErr(err error, target **errs.Error) bool { return errors.As(err, target) }
