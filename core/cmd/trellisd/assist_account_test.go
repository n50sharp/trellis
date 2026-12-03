package main

import (
	"bytes"
	"context"
	"errors"
	"testing"

	"trellis.dev/core/internal/accounts"
)

type fakeAcc struct {
	names   []string
	created []string
	failOn  bool
}

func (f *fakeAcc) List(context.Context) ([]accounts.Agent, error) {
	var out []accounts.Agent
	for _, n := range f.names {
		out = append(out, accounts.Agent{Name: n})
	}
	return out, nil
}
func (f *fakeAcc) Create(_ context.Context, n string) (accounts.Agent, error) {
	if f.failOn {
		return accounts.Agent{}, errors.New("boom")
	}
	f.created = append(f.created, n)
	return accounts.Agent{Name: n}, nil
}

func TestEnsureAssistAccount(t *testing.T) {
	var buf bytes.Buffer
	f := &fakeAcc{names: []string{"overlord"}}
	if !ensureAssistAccount(context.Background(), f, &buf) || len(f.created) != 2 || f.created[0] != "overlord-assist" || f.created[1] != "overlord-plan" {
		t.Fatalf("want overlord-assist and overlord-plan created, got %v", f.created)
	}
	// partial: overlord-assist exists, overlord-plan missing
	fPartial := &fakeAcc{names: []string{"overlord", "overlord-assist"}}
	if !ensureAssistAccount(context.Background(), fPartial, &buf) || len(fPartial.created) != 1 || fPartial.created[0] != "overlord-plan" {
		t.Fatalf("want only overlord-plan created, got %v", fPartial.created)
	}
	// already there: nothing
	f2 := &fakeAcc{names: []string{"overlord", "overlord-assist", "overlord-plan"}}
	if ensureAssistAccount(context.Background(), f2, &buf) || len(f2.created) != 0 {
		t.Fatal("must not create twice")
	}
	// a minion (no planner account): nothing
	f3 := &fakeAcc{names: []string{"worker1"}}
	if ensureAssistAccount(context.Background(), f3, &buf) || len(f3.created) != 0 {
		t.Fatal("must not create on a node without the planner")
	}
	// failure is logged, not fatal
	f4 := &fakeAcc{names: []string{"overlord"}, failOn: true}
	if ensureAssistAccount(context.Background(), f4, &buf) {
		t.Fatal("failure must report false")
	}
}
