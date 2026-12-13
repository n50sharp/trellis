package term_test

import (
	"context"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/supervisor"
	"trellis.dev/core/internal/term"
)

const secret = "s3cret-vault-value"

type accts struct{}

func (accts) List(context.Context) ([]accounts.Agent, error) {
	return []accounts.Agent{{Name: "coder", OSUser: "agent-coder", Home: "/h", Workspace: "/w"}}, nil
}

var _ term.AgentLister = (*accts)(nil)

// fakeLauncher "runs" a command by writing out to the spec's stdout and exiting with code.
type fakeLauncher struct {
	out  string
	code int
	ran  int
	mu   sync.Mutex
	ch   chan supervisor.ExitEvent
}

func (f *fakeLauncher) Launch(_ context.Context, s supervisor.Spec) (*supervisor.Launch, error) {
	f.mu.Lock()
	f.ran++
	f.ch = make(chan supervisor.ExitEvent, 1)
	f.mu.Unlock()
	_, _ = s.Stdout.Write([]byte(f.out))
	f.ch <- supervisor.ExitEvent{ExitCode: f.code}
	return &supervisor.Launch{ID: "l-1"}, nil
}
func (f *fakeLauncher) Lookup(int) (*supervisor.Launch, bool)             { return nil, false }
func (f *fakeLauncher) Signal(string, supervisor.Signal) error            { return nil }
func (f *fakeLauncher) List() []*supervisor.Launch                        { return nil }
func (f *fakeLauncher) Watch(string) (<-chan supervisor.ExitEvent, error) { return f.ch, nil }

func engine(t *testing.T, policies string) *policy.Engine {
	t.Helper()
	b, err := policy.LoadBundleFromDir(filepath.Join("..", "..", "..", "policy"))
	if err != nil {
		t.Fatal(err)
	}
	if policies != "" {
		b = policy.Bundle{Version: "t", Schema: b.Schema, Policies: []byte(policies)}
	}
	e, err := policy.NewEngine(b)
	if err != nil {
		t.Fatal(err)
	}
	return e
}

const permitAll = `@id("p") permit (principal, action, resource);`
const permitRead = `@id("p") permit (principal, action == Action::"fs.read", resource);`

func setup(t *testing.T, pol string, fl *fakeLauncher) (*term.Runner, *ledger.Writer, *stop.Store) {
	t.Helper()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "l.db"), "n-test01")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	st, err := stop.NewStore(stop.Config{StateDir: t.TempDir(), Ledger: w})
	if err != nil {
		t.Fatal(err)
	}
	r := term.New(term.Config{Policy: engine(t, pol), Launcher: fl, Accounts: accts{}, Stop: st, Ledger: w, NodeID: "n-test01",
		Redact:    func(b []byte) []byte { return []byte(strings.ReplaceAll(string(b), secret, "[redacted]")) },
		BuildSpec: func(accounts.Agent, string) (supervisor.Spec, error) { return supervisor.Spec{}, nil }})
	return r, w, st
}

func events(t *testing.T, w *ledger.Writer) []ledger.Event {
	t.Helper()
	evs, err := w.Read(0, 100)
	if err != nil {
		t.Fatal(err)
	}
	var out []ledger.Event
	for _, e := range evs {
		if e.Kind == "terminal_result" {
			out = append(out, e)
		}
	}
	return out
}

func p(cmd string) term.Params {
	return term.Params{RequestID: "r1", Command: cmd, ApprovedBy: "human:owner@example.test"}
}

func TestPermittedOutputExitAndEvent(t *testing.T) {
	fl := &fakeLauncher{out: "hi " + secret + "\n", code: 3}
	r, w, _ := setup(t, permitAll, fl)
	res, err := r.Run(context.Background(), p("echo hi; exit 3"))
	if err != nil {
		t.Fatal(err)
	}
	if res.Decision != "permit" || res.ExitCode != 3 || res.Output != "hi [redacted]\n" || res.Truncated {
		t.Fatalf("result %+v", res)
	}
	evs := events(t, w)
	if len(evs) != 1 {
		t.Fatalf("want one terminal_result, got %d", len(evs))
	}
	pl := string(evs[0].Payload)
	for _, bad := range []string{"echo hi", secret, "redacted", "hi "} {
		if strings.Contains(pl, bad) {
			t.Fatalf("event holds %q: %s", bad, pl)
		}
	}
	if !strings.Contains(pl, `"output_sha256"`) || !strings.Contains(pl, `"exit_code":3`) {
		t.Fatalf("event %s", pl)
	}
}

func TestForbidRunsNothing(t *testing.T) {
	fl := &fakeLauncher{out: "x"}
	r, w, _ := setup(t, "", fl)
	res, err := r.Run(context.Background(), p("mkfs.ext4 /dev/sdb1"))
	if err != nil || res.Decision != "forbid" || res.ExitCode != -1 || fl.ran != 0 {
		t.Fatalf("res %+v err %v ran %d", res, err, fl.ran)
	}
	if evs := events(t, w); len(evs) != 1 || !strings.Contains(string(evs[0].Payload), `"decision":"forbid"`) {
		t.Fatalf("events %v", evs)
	}
}

func TestAskNeedsHumanApprover(t *testing.T) {
	fl := &fakeLauncher{out: "ok"}
	r, _, _ := setup(t, permitRead, fl)
	bad := p("ls")
	bad.ApprovedBy = "agent:coder"
	if _, err := r.Run(context.Background(), bad); err == nil || err.(*errs.Error).Code != errs.E_BAD_REQUEST || fl.ran != 0 {
		t.Fatalf("agent approver accepted: %v", err)
	}
	res, err := r.Run(context.Background(), p("ls"))
	if err != nil || res.Decision != "ask_approved" || res.Output != "ok" {
		t.Fatalf("res %+v err %v", res, err)
	}
}

func TestStopSwitchRefuses(t *testing.T) {
	fl := &fakeLauncher{}
	r, w, st := setup(t, permitAll, fl)
	if err := st.Set(context.Background(), "human:owner@example.test", false); err != nil {
		t.Fatal(err)
	}
	res, err := r.Run(context.Background(), p("echo hi"))
	if err != nil || res.Decision != "stopped" || res.ExitCode != -1 || fl.ran != 0 {
		t.Fatalf("res %+v err %v", res, err)
	}
	if len(events(t, w)) != 1 {
		t.Fatal("stopped refusal not recorded")
	}
}

func TestOutputCapAndUnknownAgent(t *testing.T) {
	fl := &fakeLauncher{out: strings.Repeat("a", 100)}
	r, _, _ := setup(t, permitAll, fl)
	q := p("yes")
	q.MaxBytes = 10
	res, err := r.Run(context.Background(), q)
	if err != nil || !res.Truncated || res.Bytes != 10 || len(res.Output) != 10 {
		t.Fatalf("res %+v err %v", res, err)
	}
	q.Agent = "nobody"
	if _, err := r.Run(context.Background(), q); err == nil || err.(*errs.Error).Code != errs.E_BAD_REQUEST {
		t.Fatalf("unknown agent: %v", err)
	}
}
