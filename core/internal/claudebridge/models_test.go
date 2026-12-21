//go:build !windows

package claudebridge

// v1.4.0 cu17b: Models against testdata/fake-claude-models.sh, which answers `initialize` with a recorded answer and then
// stays running, so every test here also depends on the bridge ending the process.

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

// fakeModels is fake for the model list: a bridge over fake-claude-models.sh, and the dir that steers and records it.
func fakeModels(t *testing.T) (string, *Bridge) {
	t.Helper()
	dir := t.TempDir()
	write(t, filepath.Join(dir, "initialize-models.jsonl"), read(t, "testdata/initialize-models.jsonl"))
	cmd := filepath.Join(dir, "claude")
	if err := os.WriteFile(cmd, []byte(read(t, "testdata/fake-claude-models.sh")), 0o755); err != nil {
		t.Fatal(err)
	}
	return dir, New(cmd, t.TempDir())
}

// checkAllGone fails unless want processes were started and none still runs, and every place is free again.
func checkAllGone(t *testing.T, dir string, b *Bridge, want int) {
	t.Helper()
	pids := strings.Fields(read(t, filepath.Join(dir, "pids")))
	if len(pids) != want {
		t.Fatalf("%d claude processes, want %d", len(pids), want)
	}
	for _, p := range pids {
		pid, err := strconv.Atoi(p)
		if err != nil {
			t.Fatal(err)
		}
		waitFor(t, "claude process "+p+" to be gone", func() bool { return gone(pid) })
	}
	if n := len(b.slots); n != 0 {
		t.Fatalf("%d of %d places still taken", n, maxConcurrent)
	}
}

func TestModelsGivesBackItsPlaceAndLeavesNoProcess(t *testing.T) {
	const calls = maxConcurrent + 2 // a place that is not given back makes the fifth call wait
	for _, how := range []string{"answer", "fail", "refuse"} {
		t.Run(how, func(t *testing.T) {
			dir, b := fakeModels(t)
			if how != "answer" {
				write(t, filepath.Join(dir, how), "")
			}
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			for i := 0; i < calls; i++ {
				list, err := b.Models(ctx)
				if how == "answer" {
					if err != nil || len(list.Data) != 4 || list.Version != "2.1.351" {
						t.Fatalf("call %d: %+v, %v", i+1, list, err)
					}
				} else if !errors.Is(err, ErrNoModels) || list != nil {
					t.Fatalf("call %d: %+v, %v, want ErrNoModels", i+1, list, err)
				}
			}
			checkAllGone(t, dir, b, calls)
		})
	}
	t.Run("cancelled while claude is silent", func(t *testing.T) {
		dir, b := fakeModels(t)
		write(t, filepath.Join(dir, "silent"), "")
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		go func() {
			for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
				if _, err := os.Stat(filepath.Join(dir, "stdin")); err == nil {
					break
				}
			}
			cancel()
		}()
		if list, err := b.Models(ctx); !errors.Is(err, context.Canceled) || list != nil {
			t.Fatalf("%+v, %v, want context.Canceled", list, err)
		}
		checkAllGone(t, dir, b, 1)
	})
}

func TestModelsRows(t *testing.T) {
	const head = `{"type":"control_response","response":{"subtype":"success","request_id":"REQUEST_ID","response":{"claude_code_version":"9.9.9","models":`
	for _, tc := range []struct {
		name, rows string
		want       []Model // nil = ErrNoModels
	}{
		{"a row without resolvedModel is skipped",
			`[{"value":"old","displayName":"Old"},{"value":"a","resolvedModel":"m-a","displayName":"A","supportsEffort":true}]`,
			[]Model{{ID: "m-a", Name: "A (m-a)", SupportsEffort: true}}},
		{"a model only the default row has is named by its id",
			`[{"value":"default","resolvedModel":"m-d","displayName":"Default (recommended)"},{"value":"a","resolvedModel":"m-a","displayName":"A"}]`,
			[]Model{{ID: "m-d", Name: "m-d"}, {ID: "m-a", Name: "A (m-a)"}}},
		{"nothing usable is no list", `[{"value":"old","displayName":"Old"}]`, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir, b := fakeModels(t)
			write(t, filepath.Join(dir, "initialize-models.jsonl"), head+tc.rows+"}}}\n")
			list, err := b.Models(context.Background())
			if tc.want == nil {
				if !errors.Is(err, ErrNoModels) || list != nil {
					t.Fatalf("%+v, %v, want ErrNoModels", list, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(list.Data, tc.want) {
				t.Fatalf("data = %+v, want %+v", list.Data, tc.want)
			}
		})
	}
}

func TestModelsEnvScrubbed(t *testing.T) {
	dir, b := fakeModels(t)
	t.Setenv("ANTHROPIC_API_KEY", "sk-parent")
	t.Setenv("ANTHROPIC_BASE_URL", "http://elsewhere")
	t.Setenv("CLAUDE_CODE_USE_BEDROCK", "1")
	t.Setenv("CLAUDE_CODE_ENTRYPOINT", "someone-else")
	if _, err := b.Models(context.Background()); err != nil {
		t.Fatal(err)
	}
	fixed := map[string]bool{}
	for _, kv := range fixedEnv {
		fixed[kv] = true
	}
	kheira := false
	for _, kv := range strings.Split(read(t, filepath.Join(dir, "env")), "\n") {
		kheira = kheira || kv == "CLAUDE_CODE_ENTRYPOINT=kheira"
		if strings.HasPrefix(kv, "ANTHROPIC_") || strings.HasPrefix(kv, "CLAUDE_CODE_") && !fixed[kv] {
			t.Errorf("the list process inherited %s", kv)
		}
	}
	if !kheira {
		t.Error("the list process does not have the bridge's own environment")
	}
}
