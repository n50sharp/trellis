// Timing test for 100,000 synthetic ledger records filtered by type and actor (T042, E22-S02).
package ledger_test

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
)

func TestQuery100kTiming(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	w, err := ledger.Open(dbPath, "n-timing-100k")
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()

	const (
		totalRecords = 100000
		batchSize    = 10000
	)
	kinds := []string{"tool_call", "tool_result", "user_msg", "assistant_msg", "policy_decision"}
	actors := []string{"aux", "agent:alpha", "agent:beta", "agent:gamma", "core"}

	writeStart := time.Now()
	targetCount := 0
	for base := 0; base < totalRecords; base += batchSize {
		batch := make([]ledger.Event, batchSize)
		for i := 0; i < batchSize; i++ {
			idx := base + i
			kind := kinds[idx%len(kinds)]
			actor := actors[idx%len(actors)]
			// Plant 50 specific target events evenly spread across the 100,000-record ledger.
			if idx%2000 == 1234 {
				kind = "escalation"
				actor = "agent:target"
				targetCount++
			}
			batch[i] = ledger.Event{
				AgentID:     "a-bench",
				SessionID:   fmt.Sprintf("s-%d", idx%20),
				Kind:        kind,
				Principal:   actor,
				Sensitivity: ledger.SensitivityPublic,
				Payload:     []byte(`{"op":"bench","n":1}`),
			}
		}
		if _, err := w.Append(ctx, batch); err != nil {
			t.Fatalf("Append batch at %d: %v", base, err)
		}
	}
	writeElapsed := time.Since(writeStart)

	filterStart := time.Now()
	res, err := w.Query(ctx, ledger.QueryFilter{
		Types: []string{"escalation"},
		Actor: "agent:target",
		Limit: ledger.DefaultMaxQueryLimit,
	})
	filterElapsed := time.Since(filterStart)
	if err != nil {
		t.Fatalf("Query 100k: %v", err)
	}

	t.Logf("100k synthetic ledger: write=%v filter(type+actor)=%v matched=%d/%d",
		writeElapsed, filterElapsed, len(res.Events), targetCount)
	fmt.Printf("T042 100k filter(type+actor): %v (matched %d of %d records; write=%v)\n",
		filterElapsed, len(res.Events), totalRecords, writeElapsed)

	if len(res.Events) != targetCount {
		t.Fatalf("matched %d events, want %d", len(res.Events), targetCount)
	}
	if filterElapsed >= 2*time.Second {
		t.Fatalf("100k filter took %v, want < 2s", filterElapsed)
	}
}
