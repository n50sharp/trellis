package telemetry

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestRecorderAgeEviction(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	var mu sync.Mutex
	clock := func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}

	r := NewRecorder(Config{
		MaxAge: 10 * time.Minute,
		Now:    clock,
	})
	r.Record("core", "msg-0")

	mu.Lock()
	now = now.Add(5 * time.Minute)
	mu.Unlock()
	r.Record("aux", "msg-5")

	mu.Lock()
	now = now.Add(6 * time.Minute) // total +11m: msg-0 expired, msg-5 still valid (6m old)
	mu.Unlock()

	snap := r.Snapshot()
	if len(snap) != 1 || snap[0].Source != "aux" || snap[0].Text != "msg-5" {
		t.Fatalf("Snapshot after age eviction = %+v, want [aux:msg-5]", snap)
	}

	mu.Lock()
	now = now.Add(5 * time.Minute) // total +16m: msg-5 is 11m old -> expired
	mu.Unlock()
	if snap := r.Snapshot(); len(snap) != 0 {
		t.Fatalf("Snapshot after all expired = %+v, want empty", snap)
	}
}

func TestRecorderSizeEvictionAndCap(t *testing.T) {
	t.Parallel()
	r := NewRecorder(Config{
		MaxBytes: 25,
		Now:      func() time.Time { return time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC) },
	})
	// Each entry size = len(source) + len(text): "core"(4) + "123456"(6) = 10 bytes.
	r.Record("core", "123456") // total 10
	r.Record("core", "abcdef") // total 20
	r.Record("core", "ghijkl") // 30 > 25 -> evicts first, total 20

	snap := r.Snapshot()
	if len(snap) != 2 {
		t.Fatalf("len(Snapshot) = %d, want 2 (%+v)", len(snap), snap)
	}
	if snap[0].Text != "abcdef" || snap[1].Text != "ghijkl" {
		t.Fatalf("Snapshot = %+v, want [abcdef ghijkl]", snap)
	}

	// Single oversized entry must be bounded by MaxBytes and not blow past cap.
	r.Record("core", strings.Repeat("x", 100))
	snap = r.Snapshot()
	if len(snap) != 1 {
		t.Fatalf("len(Snapshot) after oversized = %d, want 1", len(snap))
	}
	if got := len(snap[0].Source) + len(snap[0].Text); got > 25 {
		t.Fatalf("oversized entry bytes = %d, want <= 25", got)
	}
}

func TestRecorderWriterLineSplittingAndJSONL(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	r := NewRecorder(Config{Now: func() time.Time { return now }})

	w := r.Writer("aux")
	for _, chunk := range []string{"hel", "lo\r\nwor", "ld\nthird line\npartial"} {
		if _, err := w.Write([]byte(chunk)); err != nil {
			t.Fatalf("Write(%q): %v", chunk, err)
		}
	}

	snap := r.Snapshot()
	want := []string{"hello", "world", "third line"}
	if len(snap) != len(want) {
		t.Fatalf("Snapshot = %+v, want %v", snap, want)
	}
	for i, w := range want {
		if snap[i].Text != w || snap[i].Source != "aux" {
			t.Errorf("snap[%d] = %+v, want source=aux text=%q", i, snap[i], w)
		}
	}

	// Trailing partial completes on next newline.
	if _, err := w.Write([]byte("-done\n")); err != nil {
		t.Fatal(err)
	}

	var buf bytes.Buffer
	if err := r.WriteJSONL(&buf); err != nil {
		t.Fatalf("WriteJSONL: %v", err)
	}

	sc := bufio.NewScanner(&buf)
	var lines []Entry
	for sc.Scan() {
		var e Entry
		if err := json.Unmarshal(sc.Bytes(), &e); err != nil {
			t.Fatalf("Unmarshal JSONL %q: %v", sc.Text(), err)
		}
		lines = append(lines, e)
	}
	if err := sc.Err(); err != nil {
		t.Fatal(err)
	}
	if len(lines) != 4 || lines[3].Text != "partial-done" {
		t.Fatalf("JSONL entries = %+v, want 4 entries ending in partial-done", lines)
	}
}

func TestRecorderConcurrentWrites(t *testing.T) {
	t.Parallel()
	r := NewRecorder(Config{MaxBytes: 4096})
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			w := r.Writer(fmt.Sprintf("worker-%d", id))
			for i := 0; i < 50; i++ {
				_, _ = fmt.Fprintf(w, "line-%d-%d\n", id, i)
				r.Record("core", fmt.Sprintf("rec-%d-%d", id, i))
			}
		}(g)
	}
	wg.Wait()
	if snap := r.Snapshot(); len(snap) == 0 {
		t.Fatal("expected non-empty snapshot after concurrent writes")
	}
}
