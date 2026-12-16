//go:build !windows

// Tests drive Run with a fake `claude` (a bash script, testdata/fake-claude.sh) that records the argv, env and
// stdin frames the bridge gave it, acknowledges replayed frames, and prints a recorded stream-json answer.
package claudebridge

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

const okResult = `{"type":"result","subtype":"success","num_turns":1,"is_error":false,"usage":{"input_tokens":3,"output_tokens":1}}`

// fake copies the fake claude into a fresh dir and returns the dir (where it records) and a bridge that runs it.
func fake(t *testing.T) (string, *Bridge) {
	t.Helper()
	dir := t.TempDir()
	script, err := os.ReadFile("testdata/fake-claude.sh")
	if err != nil {
		t.Fatal(err)
	}
	cmd := filepath.Join(dir, "claude")
	if err := os.WriteFile(cmd, script, 0o755); err != nil {
		t.Fatal(err)
	}
	return dir, New(cmd, t.TempDir())
}

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// drain reads every event, then the result.
func drain(s *Stream) ([]Event, Result, error) {
	var events []Event
	for ev := range s.Events {
		events = append(events, ev)
	}
	res, err := s.Wait()
	return events, res, err
}

func runAll(t *testing.T, b *Bridge, body string) ([]Event, Result, error) {
	t.Helper()
	s, err := b.Run(context.Background(), []byte(body))
	if err != nil {
		return nil, Result{}, err
	}
	return drain(s)
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(2 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("timed out waiting for %s", what)
}

const historyBody = `{"model":"claude-opus-5-5","max_tokens":100,"stream":true,"system":[{"type":"text","text":"be brief"}],` +
	`"tools":[{"name":"read","input_schema":{"type":"object"}}],"output_config":{"effort":"high"},"messages":[` +
	`{"role":"user","content":"hi"},` +
	`{"role":"assistant","content":[{"type":"text","text":"looking"},{"type":"tool_use","id":"toolu_1","name":"read","input":{"path":"a"}}]},` +
	`{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"file a"}]},` +
	`{"role":"assistant","content":"done"},` +
	`{"role":"user","content":"next"}]}`

func TestFramesReplayAndArgv(t *testing.T) {
	dir, b := fake(t)
	write(t, filepath.Join(dir, "answer"), okResult+"\n")
	if _, _, err := runAll(t, b, historyBody); err != nil {
		t.Fatal(err)
	}
	want := []string{
		`{"type":"user","message":{"role":"user","content":[{"type":"text","text":"hi"}]},"shouldQuery":false}`,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"looking"},{"type":"tool_use","id":"toolu_1","name":"read","input":{"path":"a"}}]}}`,
		`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"file a"}]},"shouldQuery":false}`,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"done"}]}}`,
		`{"type":"user","message":{"role":"user","content":[{"type":"text","text":"next"}]},"text_not_typed":true}`,
	}
	if got := strings.Split(strings.TrimSpace(read(t, filepath.Join(dir, "stdin"))), "\n"); strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("frames:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	// The fake checks, before each acknowledgment, that no next frame is waiting: the bridge must wait for the ack.
	if _, err := os.Stat(filepath.Join(dir, "early")); err == nil {
		t.Fatal("a frame was sent before the previous replayed frame was acknowledged")
	}
	if got := read(t, filepath.Join(dir, "system")); got != "be brief" {
		t.Fatalf("system prompt %q", got)
	}
	var settings struct {
		Env map[string]string `json:"env"`
	}
	if err := json.Unmarshal([]byte(read(t, filepath.Join(dir, "settings"))), &settings); err != nil {
		t.Fatal(err)
	}
	var extra map[string]json.RawMessage
	if err := json.Unmarshal([]byte(settings.Env["CLAUDE_CODE_EXTRA_BODY"]), &extra); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"max_tokens", "tools", "output_config"} {
		if extra[k] == nil {
			t.Errorf("extra body lacks %s: %v", k, settings.Env)
		}
	}
	for _, k := range []string{"model", "messages", "system", "stream"} {
		if extra[k] != nil {
			t.Errorf("extra body carries %s", k)
		}
	}
	argv := strings.Split(strings.TrimSuffix(read(t, filepath.Join(dir, "argv")), "\n"), "\n")
	session := argv[len(argv)-1]
	for i := 1; i < len(argv); i++ {
		if argv[i-1] == "--system-prompt-file" || argv[i-1] == "--settings" {
			argv[i] = "<file>"
		}
	}
	wantArgv := []string{"-p", "--model", "claude-opus-5-5", "--input-format", "stream-json", "--output-format", "stream-json",
		"--verbose", "--include-partial-messages", "--tools", "", "--system-prompt-file", "<file>", "--settings", "<file>",
		"--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--max-turns", "1",
		"--permission-mode", "dontAsk", "--no-session-persistence", "--mcp-config", `{"mcpServers":{}}`,
		"--effort", "high", "--session-id", session}
	if strings.Join(argv, "|") != strings.Join(wantArgv, "|") {
		t.Fatalf("argv:\n%q\nwant:\n%q", argv, wantArgv)
	}
	if !regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(session) {
		t.Fatalf("session id %q is not a v4 uuid", session)
	}
}

// One conversation keeps one native session id (system prompt + first message), so the cache prefix stays put.
func TestSessionIDFollowsConversationStart(t *testing.T) {
	id := func(body string) string {
		r, err := parseRequest([]byte(body))
		if err != nil {
			t.Fatal(err)
		}
		return r.sessionID
	}
	short := `{"model":"m","system":"s","messages":[{"role":"user","content":"hi"}]}`
	if id(short) != id(`{"model":"m","system":"s","messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"yo"},{"role":"user","content":"more"}]}`) {
		t.Fatal("a longer history of the same conversation changed the session id")
	}
	if id(short) == id(`{"model":"m","system":"s","messages":[{"role":"user","content":"other"}]}`) {
		t.Fatal("two conversations share a session id")
	}
}

func TestReplayNeedsZeroTurnAck(t *testing.T) {
	dir, b := fake(t)
	write(t, filepath.Join(dir, "ack"), `{"type":"result","subtype":"success","num_turns":1,"is_error":false}`+"\n")
	_, _, err := runAll(t, b, historyBody)
	if !errors.Is(err, ErrReplay) {
		t.Fatalf("err %v, want ErrReplay", err)
	}
}

// One Run is one admitted model request: the answer ends at native's first result, and a second generation
// native attempts afterwards never reaches the caller.
func TestOneRequestAdmission(t *testing.T) {
	dir, b := fake(t)
	first := `{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"one"}}}`
	assistant := `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"one"}]}}`
	write(t, filepath.Join(dir, "answer"), strings.Join([]string{first, assistant, okResult,
		`{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"two"}}}`,
		`{"type":"result","subtype":"success","num_turns":2,"is_error":false,"usage":{"input_tokens":9,"output_tokens":2}}`}, "\n")+"\n")
	events, res, err := runAll(t, b, `{"model":"m","messages":[{"role":"user","content":"hi"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || string(events[0].Raw) != first || events[0].Type != "stream_event" || string(events[1].Raw) != assistant {
		t.Fatalf("events %+v", events)
	}
	if res.NumTurns != 1 || res.Subtype != "success" || string(res.Usage) != `{"input_tokens":3,"output_tokens":1}` {
		t.Fatalf("result %+v usage %s", res, res.Usage)
	}
}

func spawns(t *testing.T, dir string) int {
	b, err := os.ReadFile(filepath.Join(dir, "spawns"))
	if errors.Is(err, os.ErrNotExist) {
		return 0
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.Count(string(b), "\n")
}

func TestConcurrencyCapFour(t *testing.T) {
	dir, b := fake(t)
	write(t, filepath.Join(dir, "answer"), okResult+"\n")
	write(t, filepath.Join(dir, "hold"), "")
	body := []byte(`{"model":"m","messages":[{"role":"user","content":"hi"}]}`)
	var held []*Stream
	for i := 0; i < 4; i++ {
		s, err := b.Run(context.Background(), body)
		if err != nil {
			t.Fatal(err)
		}
		held = append(held, s)
	}
	fifth := make(chan error, 1)
	go func() {
		s, err := b.Run(context.Background(), body)
		if err == nil {
			_, _, err = drain(s)
		}
		fifth <- err
	}()
	select {
	case err := <-fifth:
		t.Fatalf("a fifth request ran while four were admitted (err %v)", err)
	case <-time.After(300 * time.Millisecond):
	}
	if n := spawns(t, dir); n != 4 {
		t.Fatalf("%d claude processes while the cap is 4", n)
	}
	// A request whose context ends while it waits for a place gets the context error and never starts.
	short, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if _, err := b.Run(short, body); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("waiting request: err %v", err)
	}
	if err := os.Remove(filepath.Join(dir, "hold")); err != nil {
		t.Fatal(err)
	}
	for _, s := range held {
		if _, _, err := drain(s); err != nil {
			t.Fatal(err)
		}
	}
	select {
	case err := <-fifth:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the waiting request never got a place")
	}
	if n := spawns(t, dir); n != 5 {
		t.Fatalf("%d claude processes, want 5", n)
	}
}

// gone reports whether pid has exited (no such process, or a zombie its new parent has not reaped yet).
func gone(pid int) bool {
	if errors.Is(syscall.Kill(pid, 0), syscall.ESRCH) {
		return true
	}
	stat, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return true
	}
	fields := strings.Fields(string(stat[strings.LastIndexByte(string(stat), ')')+1:]))
	return len(fields) > 0 && fields[0] == "Z"
}

func TestCancelKillsProcessGroup(t *testing.T) {
	dir, b := fake(t)
	write(t, filepath.Join(dir, "hold"), "")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s, err := b.Run(ctx, []byte(`{"model":"m","messages":[{"role":"user","content":"hi"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	pidOf := func(name string) int {
		n, _ := strconv.Atoi(strings.TrimSpace(read(t, filepath.Join(dir, name))))
		return n
	}
	waitFor(t, "the fake's child", func() bool {
		b, _ := os.ReadFile(filepath.Join(dir, "child"))
		return len(strings.TrimSpace(string(b))) > 0
	})
	leader, child := pidOf("spawns"), pidOf("child")
	cancel()
	if _, _, err := drain(s); !errors.Is(err, context.Canceled) {
		t.Fatalf("err %v, want context.Canceled", err)
	}
	waitFor(t, "claude and its child to be killed", func() bool { return gone(leader) && gone(child) })
}

func TestEnvScrubbed(t *testing.T) {
	dir, b := fake(t)
	write(t, filepath.Join(dir, "answer"), okResult+"\n")
	t.Setenv("ANTHROPIC_API_KEY", "sk-parent")
	t.Setenv("ANTHROPIC_BASE_URL", "http://elsewhere")
	t.Setenv("CLAUDE_CODE_USE_BEDROCK", "1")
	t.Setenv("CLAUDE_CODE_ENTRYPOINT", "someone-else")
	t.Setenv("KHEIRA_KEEP_ME", "yes")
	if _, _, err := runAll(t, b, `{"model":"m","max_tokens":77,"messages":[{"role":"user","content":"hi"}]}`); err != nil {
		t.Fatal(err)
	}
	env := map[string]string{}
	for _, kv := range strings.Split(read(t, filepath.Join(dir, "env")), "\n") {
		if k, v, ok := strings.Cut(kv, "="); ok {
			env[k] = v
		}
	}
	for _, k := range []string{"ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK"} {
		if _, ok := env[k]; ok {
			t.Errorf("child inherited %s", k)
		}
	}
	for k, v := range map[string]string{"CLAUDE_CODE_ENTRYPOINT": "kheira", "CLAUDE_CODE_DISABLE_ARTIFACT": "1",
		"CLAUDE_CODE_MAX_OUTPUT_TOKENS": "77", "CLAUDE_CODE_MAX_RETRIES": "0", "KHEIRA_KEEP_ME": "yes"} {
		if env[k] != v {
			t.Errorf("child %s=%q, want %q", k, env[k], v)
		}
	}
	if env["PATH"] == "" {
		t.Error("child lost PATH")
	}
}

func TestMissingBinary(t *testing.T) {
	body := []byte(`{"model":"m","messages":[{"role":"user","content":"hi"}]}`)
	for _, cmd := range []string{filepath.Join(t.TempDir(), "claude"), "kheira-no-such-claude"} {
		if _, err := New(cmd, t.TempDir()).Run(context.Background(), body); !errors.Is(err, ErrNotInstalled) {
			t.Errorf("%s: err %v, want ErrNotInstalled", cmd, err)
		}
	}
}

func TestBadRequestNeverSpawns(t *testing.T) {
	dir, b := fake(t)
	for _, body := range []string{
		`{"messages":[{"role":"user","content":"hi"}]}`,
		`{"model":"m","messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"prefill"}]}`,
		`{"model":"m","messages":[{"role":"user","content":""}]}`,
		`{"model":"m","messages":[{"role":"tool","content":"x"}]}`,
		`not json`,
	} {
		if _, err := b.Run(context.Background(), []byte(body)); !errors.Is(err, ErrBadRequest) {
			t.Errorf("%s: err %v, want ErrBadRequest", body, err)
		}
	}
	if n := spawns(t, dir); n != 0 {
		t.Fatalf("%d claude processes for refused requests", n)
	}
}
