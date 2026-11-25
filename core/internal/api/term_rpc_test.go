package api_test

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/supervisor"
	"trellis.dev/core/internal/term"
)

type rpcAccts struct{}

func (rpcAccts) List(context.Context) ([]accounts.Agent, error) {
	return []accounts.Agent{{Name: "coder", OSUser: "agent-coder", Home: "/h", Workspace: "/w"}}, nil
}

// rpcLauncher answers every launch with fixed output and exit 0.
type rpcLauncher struct {
	out string
	mu  sync.Mutex
	ch  chan supervisor.ExitEvent
}

func (f *rpcLauncher) Launch(_ context.Context, s supervisor.Spec) (*supervisor.Launch, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ch = make(chan supervisor.ExitEvent, 1)
	_, _ = s.Stdout.Write([]byte(f.out))
	f.ch <- supervisor.ExitEvent{}
	return &supervisor.Launch{ID: "l-1"}, nil
}
func (f *rpcLauncher) Lookup(int) (*supervisor.Launch, bool)  { return nil, false }
func (f *rpcLauncher) Signal(string, supervisor.Signal) error { return nil }
func (f *rpcLauncher) List() []*supervisor.Launch             { return nil }
func (f *rpcLauncher) Watch(string) (<-chan supervisor.ExitEvent, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.ch, nil
}

// Spec 015 T195 entry test: term.run over the real api server: permitted, forbidden, stopped, capped.
func TestTermRunOverRPC(t *testing.T) {
	w, err := ledger.Open(filepath.Join(t.TempDir(), "term.db"), "n-term")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	st, err := stop.NewStore(stop.Config{StateDir: t.TempDir(), Ledger: w})
	if err != nil {
		t.Fatal(err)
	}
	srv := &api.Server{Term: term.New(term.Config{
		Policy: testPolicyEngine(t), Launcher: &rpcLauncher{out: strings.Repeat("o", 50)}, Accounts: rpcAccts{},
		Stop: st, Ledger: w, NodeID: "n-term",
		BuildSpec: func(accounts.Agent, string) (supervisor.Spec, error) { return supervisor.Spec{}, nil },
	})}
	conn := dialAPIEndpoint(t, startHTTPServer(t, "aux", srv))
	defer conn.Close()
	rd := bufio.NewReader(conn)
	id := 0
	call := func(cmd string, maxBytes int) (map[string]any, string) {
		id++
		params := map[string]any{"request_id": fmt.Sprintf("r%d", id), "command": cmd, "approved_by": "human:owner@example.test", "max_bytes": maxBytes}
		r := sendRPC(t, conn, rd, map[string]any{"jsonrpc": "2.0", "id": id, "method": "term.run", "params": params,
			"request_id": fmt.Sprintf("transport-%d", id)}) // the aux client sends its own idempotency key too
		if r.Error != nil {
			t.Fatalf("term.run %q: %+v", cmd, r.Error)
		}
		var out map[string]any
		if err := json.Unmarshal(r.Result, &out); err != nil {
			t.Fatal(err)
		}
		return out, out["decision"].(string)
	}
	if out, dec := call("echo hi", 0); dec == "forbid" || dec == "stopped" || out["exit_code"].(float64) != 0 || out["bytes"].(float64) != 50 {
		t.Fatalf("permitted command: %v", out)
	}
	if out, _ := call("echo hi", 8); out["truncated"] != true || out["bytes"].(float64) != 8 {
		t.Fatalf("cap: %v", out)
	}
	if out, dec := call("mkfs.ext4 /dev/sdb1", 0); dec != "forbid" || out["exit_code"].(float64) != -1 {
		t.Fatalf("forbidden: %v", out)
	}
	if err := st.Set(context.Background(), "human:owner@example.test", false); err != nil {
		t.Fatal(err)
	}
	if _, dec := call("echo hi", 0); dec != "stopped" {
		t.Fatalf("stop switch: decision %q", dec)
	}
	evs, _ := w.Read(0, 100)
	n := 0
	ids := map[string]bool{}
	for _, e := range evs {
		if e.Kind == "terminal_result" {
			n++
			var pl struct {
				RequestID string `json:"request_id"`
			}
			_ = json.Unmarshal(e.Payload, &pl)
			ids[pl.RequestID] = true
		}
	}
	if n != 4 {
		t.Fatalf("want 4 terminal_result events, got %d", n)
	}
	// The result is recorded under the caller's request id, so terminal_requested, terminal_decided and terminal_result
	// of one command can be matched in the ledger.
	for _, want := range []string{"r1", "r2", "r3", "r4"} {
		if !ids[want] {
			t.Fatalf("no terminal_result carries request_id %s: %v", want, ids)
		}
	}
}
