package fleetd

// v1.2.0 M3 (R206): fleet.subscribe must not pin memory for a client that stopped reading: at most 64
// subscribers, out channel 64 deep.

import (
	"encoding/json"
	"runtime"
	"testing"

	"trellis.dev/core/internal/envelope"
)

func memHeap() uint64 {
	runtime.GC()
	runtime.GC()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	return ms.HeapInuse
}

func TestFleetStalledSubscribersStayBounded(t *testing.T) {
	r := &Runtime{subs: map[int]chan Delivery{}}
	for i := 0; i < 8; i++ {
		_, cancel, err := r.SubscribeCapped(nil)
		if err != nil {
			t.Fatal(err)
		}
		defer cancel()
	}
	before := memHeap()
	for i := 0; i < 300; i++ {
		payload := json.RawMessage(make([]byte, 300<<10))
		d := Delivery{Subject: "x", Envelope: envelope.Envelope{Kind: "fleet.test", Payload: payload}}
		r.mu.Lock() // the same non-blocking fan-out as attach / deliverLocal
		for _, ch := range r.subs {
			select {
			case ch <- d:
			default:
			}
		}
		r.mu.Unlock()
	}
	if grew := int64(memHeap()) - int64(before); grew > 40<<20 {
		t.Fatalf("HeapInuse grew %d MiB with 8 stalled fleet subscribers, want < 40 MiB", grew>>20)
	}
}

func TestFleetSubscribeRefusesThe65th(t *testing.T) {
	r := &Runtime{subs: map[int]chan Delivery{}}
	var cancels []func()
	for i := 0; i < MaxSubscribers; i++ {
		_, cancel, err := r.SubscribeCapped(nil)
		if err != nil {
			t.Fatalf("subscriber %d refused: %v", i+1, err)
		}
		cancels = append(cancels, cancel)
	}
	if _, _, err := r.SubscribeCapped(nil); err == nil {
		t.Fatal("65th fleet subscriber accepted, want E_UNAVAILABLE")
	}
	if n := r.SubscriberCount(); n != MaxSubscribers {
		t.Fatalf("SubscriberCount = %d, want %d", n, MaxSubscribers)
	}
	cancels[0]()
	if _, cancel, err := r.SubscribeCapped(nil); err != nil {
		t.Fatalf("subscribe after one left: %v", err)
	} else {
		cancel()
	}
	for _, c := range cancels[1:] {
		c()
	}
}
