//go:build !windows

package egress_test

// v1.4.0 cu17b: GET /egress/claude/v1/models answers the model list of Claude Code itself (its `initialize` answer),
// read through the real claudebridge from a fake `claude` on PATH. The recorded answer is step 1 of docs/v1.4.0/cu17b.

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/policy"
)

var modelListAsk = map[string]string{"X-Trellis-Purpose": "model"}

// newModelsEnv serves toml for the aux with a fake claude first on PATH; the returned dir steers and records it.
func newModelsEnv(t *testing.T, toml string) (*env, string) {
	t.Helper()
	dir := t.TempDir()
	for from, to := range map[string]string{"fake-claude-models.sh": "claude", "initialize-models.jsonl": "initialize-models.jsonl"} {
		b, err := os.ReadFile(filepath.Join("../claudebridge/testdata", from))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, to), b, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	e := newEnv(t, "aux", toml, func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "the upstream must not be called", http.StatusTeapot)
	})
	e.h.Bridge = egress.ClaudeBridge(t.TempDir())
	return e, dir
}

func steer(t *testing.T, dir, name string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), nil, 0o600); err != nil {
		t.Fatal(err)
	}
}

func getModels(t *testing.T, e *env) (int, string, string) {
	t.Helper()
	resp := e.do(http.MethodGet, "/egress/claude/v1/models", modelListAsk, "")
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, resp.Header.Get("Content-Type"), string(raw)
}

func checkModelList(t *testing.T, status int, contentType, raw string) {
	t.Helper()
	if status != http.StatusOK || !strings.HasPrefix(contentType, "application/json") {
		t.Fatalf("GET /egress/claude/v1/models = %d %q %s, want 200 application/json", status, contentType, raw)
	}
	type row struct {
		ID             string `json:"id"`
		Name           string `json:"name"`
		SupportsEffort bool   `json:"supports_effort"`
	}
	var list struct {
		Object  string `json:"object"`
		Version string `json:"claude_code_version"`
		Data    []row  `json:"data"`
	}
	if err := json.Unmarshal([]byte(raw), &list); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
	// "default" and "opus" are the same model: one row, at the place of the default, with the name of the other.
	want := []row{
		{"claude-opus-5-5", "Opus (claude-opus-5-5)", true},
		{"claude-fable-5-2", "Fable (claude-fable-5-2)", true},
		{"claude-sonnet-5-5", "Sonnet (claude-sonnet-5-5)", true},
		{"claude-haiku-5-5", "Haiku (claude-haiku-5-5)", true},
	}
	if list.Object != "list" || list.Version != "2.1.351" || len(list.Data) != len(want) {
		t.Fatalf("list = %s", raw)
	}
	for i, w := range want {
		if list.Data[i] != w {
			t.Errorf("data[%d] = %+v, want %+v", i, list.Data[i], w)
		}
	}
}

func TestBridgeModelListComesFromClaudeCode(t *testing.T) {
	e, dir := newModelsEnv(t, strings.Replace(claudeProfile, `"coder"`, `"*"`, 1))
	status, contentType, raw := getModels(t, e)
	checkModelList(t, status, contentType, raw)

	if e.hits.Load() != 0 {
		t.Error("the upstream was called")
	}
	// Only the question went in: no user message, so no model call.
	sent, err := os.ReadFile(filepath.Join(dir, "stdin"))
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(string(sent), "\n"); n != 1 || strings.Contains(string(sent), `"user"`) {
		t.Errorf("claude was sent %q, want the one initialize request", sent)
	}
	// The fake never ends by itself: the bridge must have ended it.
	raws, err := os.ReadFile(filepath.Join(dir, "pids"))
	if err != nil {
		t.Fatal(err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(raws)))
	if err != nil {
		t.Fatalf("want exactly one claude process, got pids %q", raws)
	}
	for end := time.Now().Add(2 * time.Second); syscall.Kill(pid, 0) == nil; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("claude process %d still runs after the answer", pid)
		}
	}
}

// Before the owner's first Claude save there is no [profile.claude]: Welcome must still be able to show the list.
func TestBridgeModelListWithoutAProfile(t *testing.T) {
	e, dir := newModelsEnv(t, "")
	status, contentType, raw := getModels(t, e)
	checkModelList(t, status, contentType, raw)

	resp := e.do(http.MethodPost, "/egress/claude/v1/messages", modelListAsk, `{"model":"m","messages":[{"role":"user","content":"hi"}]}`)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("POST /v1/messages without a profile = %d, want 404", resp.StatusCode)
	}
	if pids, _ := os.ReadFile(filepath.Join(dir, "pids")); strings.Count(string(pids), "\n") != 1 {
		t.Errorf("claude ran %q, want only the list process", pids)
	}
}

func TestBridgeModelListFailsPlainly(t *testing.T) {
	const plain = "Claude Code did not answer with its model list"
	for _, how := range []string{"fail", "refuse"} {
		t.Run(how, func(t *testing.T) {
			e, dir := newModelsEnv(t, strings.Replace(claudeProfile, `"coder"`, `"*"`, 1))
			steer(t, dir, how)
			status, _, raw := getModels(t, e)
			if status != http.StatusBadGateway || !strings.Contains(raw, plain) || strings.Contains(raw, `"data"`) {
				t.Fatalf("a failing claude = %d %s, want 502 saying %q and no list", status, raw, plain)
			}
		})
	}
	t.Run("not installed", func(t *testing.T) {
		e, _ := newModelsEnv(t, strings.Replace(claudeProfile, `"coder"`, `"*"`, 1))
		t.Setenv("PATH", t.TempDir())
		status, _, raw := getModels(t, e)
		if status != http.StatusServiceUnavailable || !strings.Contains(raw, "not installed") {
			t.Fatalf("no claude = %d %s, want 503", status, raw)
		}
	})
}

// The new route is one GET; nothing else is answered (guard: true before and after cu17b).
func TestBridgeModelListIsGetOnly(t *testing.T) {
	e, dir := newModelsEnv(t, strings.Replace(claudeProfile, `"coder"`, `"*"`, 1))
	e.h.Policy = &fakeDecider{effect: policy.Permit} // so that the answer is the bridge's, not the policy's
	resp := e.do(http.MethodPost, "/egress/claude/v1/models", modelListAsk, "{}")
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("POST /v1/models = %d, want 404", resp.StatusCode)
	}
	if _, err := os.Stat(filepath.Join(dir, "pids")); err == nil {
		t.Fatal("claude was started")
	}
}
