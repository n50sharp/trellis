// Package testkit provides shared test helpers for trellis.dev/core internal tests.
// It is imported only by *_test.go files and is never linked into production binaries.
package testkit

import (
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/testkit/sets"
)

// ReadLedgerEvents reads all events from w starting at sequence 1 and verifies the ledger chain.
func ReadLedgerEvents(t *testing.T, w *ledger.Writer) []ledger.Event {
	t.Helper()
	evs, err := w.Read(1, 0)
	if err != nil {
		t.Fatalf("ledger.Read: %v", err)
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("ledger.Verify: %v", err)
	}
	return evs
}

// DiffSets returns items present in jsonItems but missing from goItems, and items in goItems but not jsonItems.
func DiffSets(goItems, jsonItems []string) (missingInGo, extraInGo []string) {
	return sets.DiffSets(goItems, jsonItems)
}

// PolicyEngine loads the repository policy bundle from ../../../policy and constructs a policy.Engine.
func PolicyEngine(t *testing.T) *policy.Engine {
	t.Helper()
	b, err := policy.LoadBundleFromDir(filepath.Join("..", "..", "..", "policy"))
	if err != nil {
		t.Fatal(err)
	}
	e, err := policy.NewEngine(b)
	if err != nil {
		t.Fatal(err)
	}
	return e
}
