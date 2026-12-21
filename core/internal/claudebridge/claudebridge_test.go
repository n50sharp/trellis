//go:build !windows

// Tests drive Run with a fake `claude` (a bash script, testdata/fake-claude.sh) that records the argv, env and
// stdin frames the bridge gave it, acknowledges replayed frames, and prints a recorded stream-json answer.
package claudebridge

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"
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
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"looking"},{"type":"tool_use","id":"toolu_1","name":"mcp__kheira__read","input":{"path":"a"}}]}}`,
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

// piAIBody is shaped like what the pi-ai Anthropic client sends (cache_control on every system block, on the last
// tool and on the last block of the last message; the older messages carry none).
const piAIBody = `{"model":"claude-opus-5-5","max_tokens":100,"stream":true,` +
	`"system":[{"type":"text","text":"You are Claude Code.","cache_control":{"type":"ephemeral"}},` +
	`{"type":"text","text":"be brief","cache_control":{"type":"ephemeral"}}],` +
	`"tools":[{"name":"read","input_schema":{"type":"object"}},` +
	`{"name":"write","input_schema":{"type":"object"},"cache_control":{"type":"ephemeral"}}],` +
	`"messages":[{"role":"user","content":"hi"},` +
	`{"role":"assistant","content":[{"type":"text","text":"looking"},{"type":"tool_use","id":"toolu_1","name":"read","input":{"path":"a"}}]},` +
	`{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"file a"},` +
	`{"type":"text","text":"next","cache_control":{"type":"ephemeral"}}]}]}`

// sentToNative runs body through the fake claude and returns the stdin frames and the extra body it was given.
func sentToNative(t *testing.T, body string) (frames []string, extra string) {
	t.Helper()
	dir, b := fake(t)
	write(t, filepath.Join(dir, "answer"), okResult+"\n")
	if _, _, err := runAll(t, b, body); err != nil {
		t.Fatal(err)
	}
	var settings struct {
		Env map[string]string `json:"env"`
	}
	if err := json.Unmarshal([]byte(read(t, filepath.Join(dir, "settings"))), &settings); err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(read(t, filepath.Join(dir, "stdin"))), "\n"), settings.Env["CLAUDE_CODE_EXTRA_BODY"]
}

// Native puts 3 cache_control blocks of its own on every request it builds and the API takes 4 (k62k: pi-ai's
// two markers made 5, "Found 5"), and their ttl must not grow along the request (k62l, see the test below), so the
// bridge forwards none. The text and every other field of every frame and tool is unchanged.
func TestForwardsNoCacheMarker(t *testing.T) {
	frames, extra := sentToNative(t, piAIBody)
	if n := strings.Count(strings.Join(frames, "\n"), `"cache_control"`) + strings.Count(extra, `"cache_control"`); n != 0 {
		t.Fatalf("%d cache_control markers forwarded to native, want 0\nframes: %s\nextra: %s", n, strings.Join(frames, "\n"), extra)
	}
	wantLast := `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"file a"},` +
		`{"text":"next","type":"text"}]},"text_not_typed":true}`
	if got := frames[len(frames)-1]; got != wantLast {
		t.Fatalf("last frame\n%s\nwant\n%s", got, wantLast)
	}
	var e struct {
		Tools []map[string]json.RawMessage `json:"tools"`
	}
	if err := json.Unmarshal([]byte(extra), &e); err != nil {
		t.Fatal(err)
	}
	if len(e.Tools) != 2 || string(e.Tools[1]["name"]) != `"mcp__kheira__write"` || string(e.Tools[1]["input_schema"]) != `{"type":"object"}` {
		t.Fatalf("tools %s", extra)
	}
}

// Markers on earlier messages go too, whatever their ttl, and no text is lost.
func TestCutsCacheMarkersOnEveryMessage(t *testing.T) {
	body := `{"model":"m","messages":[` +
		`{"role":"user","content":[{"type":"text","text":"one","cache_control":{"type":"ephemeral"}}]},` +
		`{"role":"assistant","content":[{"type":"text","text":"two","cache_control":{"type":"ephemeral","ttl":"1h"}}]},` +
		`{"role":"user","content":[{"type":"text","text":"three","cache_control":{"type":"ephemeral"}}]}]}`
	frames, extra := sentToNative(t, body)
	joined := strings.Join(frames, "\n")
	if strings.Contains(joined, "cache_control") || strings.Contains(extra, "cache_control") {
		t.Fatalf("frames:\n%s\nextra: %s", joined, extra)
	}
	for _, text := range []string{`"one"`, `"two"`, `"three"`} {
		if !strings.Contains(joined, text) {
			t.Fatalf("text %s lost:\n%s", text, joined)
		}
	}
}

// The API wants the ttl of cache_control blocks never to grow along the request (tools, then system, then messages):
// a ttl "1h" block after a ttl "5m" (also what a marker without a ttl means) is a 400: "messages.4.content.0.
// cache_control.ttl: a ttl='1h' cache_control block must not come after a ttl='5m' cache_control block". Native
// puts its own blocks on every request it builds, and checked with the capture server against native 2.1.346 their
// ttl follows how it is signed in: on a subscription login all three are "1h" (system.1, system.2, and the trailing
// environment message that comes after the last frame), on an API key none carries a ttl, so 5m. The bridge cannot
// know which, so any marker it forwards can land on the wrong side. This is the real captured order, with the
// forwarded marker where native puts it (a forwarded message marker sits on the last frame, before the trailing
// message; a forwarded tools marker comes before the system blocks).
func TestForwardedMarkersNeverBreakTTLOrder(t *testing.T) {
	ttlRank := func(raw json.RawMessage) int { // 2 = 1h, 1 = 5m (no ttl means 5m)
		var c struct{ TTL string }
		_ = json.Unmarshal(raw, &c)
		if c.TTL == "1h" {
			return 2
		}
		return 1
	}
	markers := func(block json.RawMessage) (rank int, ok bool) {
		var b struct {
			CacheControl json.RawMessage `json:"cache_control"`
		}
		if json.Unmarshal(block, &b) != nil || len(b.CacheControl) == 0 || string(b.CacheControl) == "null" {
			return 0, false
		}
		return ttlRank(b.CacheControl), true
	}
	with1h := strings.NewReplacer(`"cache_control":{"type":"ephemeral"}`, `"cache_control":{"type":"ephemeral","ttl":"1h"}`).Replace(piAIBody)
	for name, body := range map[string]string{"pi-ai without ttl (5m)": piAIBody, "pi-ai with ttl 1h": with1h} {
		frames, extra := sentToNative(t, body)
		var e struct{ Tools []json.RawMessage }
		if err := json.Unmarshal([]byte(extra), &e); err != nil {
			t.Fatal(err)
		}
		for mode, native := range map[string]int{"subscription login (native blocks 1h)": 2, "API key (native blocks 5m)": 1} {
			var seq []int // in the API's order: tools, native system.1 and system.2, the frames, native's trailing message
			for _, tool := range e.Tools {
				if r, ok := markers(tool); ok {
					seq = append(seq, r)
				}
			}
			seq = append(seq, native, native)
			for _, f := range frames {
				var fr struct {
					Message struct{ Content []json.RawMessage }
				}
				if err := json.Unmarshal([]byte(f), &fr); err != nil {
					t.Fatal(err)
				}
				for _, block := range fr.Message.Content {
					if r, ok := markers(block); ok {
						seq = append(seq, r)
					}
				}
			}
			seq = append(seq, native)
			for i := 1; i < len(seq); i++ {
				if seq[i] > seq[i-1] {
					t.Errorf("%s, %s: a ttl 1h block comes after a ttl 5m block (ttl ranks in API order %v, 2 = 1h, 1 = 5m)\nframes: %s\nextra: %s",
						name, mode, seq, strings.Join(frames, "\n"), extra)
					break
				}
			}
		}
	}
}

// A body without a marker keeps its fields, key order and spacing; cu19 renames offered tools to mcp__kheira__*.
func TestBodyWithoutCacheMarkerPassesThroughUntouched(t *testing.T) {
	body := `{"model":"m","max_tokens":9,"tools":[{"name":"b","input_schema":{"type":"object"}},{"name":"a"}],` +
		`"messages":[{"role":"user","content":[{"text":"hi","type":"text","cache_control":null}]}]}`
	frames, extra := sentToNative(t, body)
	if want := `{"type":"user","message":{"role":"user","content":[{"text":"hi","type":"text","cache_control":null}]},"text_not_typed":true}`; frames[0] != want {
		t.Fatalf("frame\n%s\nwant\n%s", frames[0], want)
	}
	if want := `{"max_tokens":9,"tools":[{"name":"mcp__kheira__b","input_schema":{"type":"object"}},{"name":"mcp__kheira__a"}]}`; extra != want {
		t.Fatalf("extra\n%s\nwant\n%s", extra, want)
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

// SSE translator tests: WriteSSE over real Runs of the fake claude printing recorded stream-json.

type line struct {
	Type    string
	Event   json.RawMessage
	Usage   json.RawMessage
	Message struct {
		Content []map[string]any
	}
}

func fixture(t *testing.T, name string) []string {
	return strings.Split(strings.TrimSpace(read(t, filepath.Join("testdata", name))), "\n")
}

func parseLine(t *testing.T, raw string) line {
	t.Helper()
	var l line
	if err := json.Unmarshal([]byte(raw), &l); err != nil {
		t.Fatal(err)
	}
	return l
}

func eventType(t *testing.T, raw json.RawMessage) string {
	t.Helper()
	var e struct{ Type string }
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &e); err != nil {
			t.Fatal(err)
		}
	}
	return e.Type
}

// upTo returns the lines up to and including the first stream_event of the given type.
func upTo(t *testing.T, lines []string, event string) []string {
	t.Helper()
	for i, l := range lines {
		if eventType(t, parseLine(t, l).Event) == event {
			return append([]string(nil), lines[:i+1]...)
		}
	}
	t.Fatalf("no %s in the fixture", event)
	return nil
}

func jsonEqual(a, b []byte) bool {
	var x, y any
	return json.Unmarshal(a, &x) == nil && json.Unmarshal(b, &y) == nil && reflect.DeepEqual(x, y)
}

// startSSE runs the fake with the given answer lines.
func startSSE(t *testing.T, ctx context.Context, lines []string, linger bool) *Stream {
	t.Helper()
	dir, b := fake(t)
	write(t, filepath.Join(dir, "answer"), strings.Join(lines, "\n")+"\n")
	if linger {
		write(t, filepath.Join(dir, "linger"), "")
		t.Cleanup(func() { _ = os.Remove(filepath.Join(dir, "linger")) })
	}
	s, err := b.Run(ctx, []byte(`{"model":"m","messages":[{"role":"user","content":"hi"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func writeSSE(t *testing.T, w io.Writer, s *Stream) error {
	t.Helper()
	done := make(chan error, 1)
	go func() { done <- WriteSSE(w, s) }()
	select {
	case err := <-done:
		return err
	case <-time.After(10 * time.Second):
		t.Fatal("WriteSSE did not return within 10s")
		return nil
	}
}

func runSSE(t *testing.T, lines []string, linger bool) (string, error) {
	t.Helper()
	var buf bytes.Buffer
	err := writeSSE(t, &buf, startSSE(t, context.Background(), lines, linger))
	return buf.String(), err
}

type sseFrame struct {
	name string
	data json.RawMessage
}

func frames(t *testing.T, out string) []sseFrame {
	t.Helper()
	var fs []sseFrame
	for out != "" {
		raw, rest, ok := strings.Cut(out, "\n\n")
		head, data, ok2 := strings.Cut(raw, "\ndata: ")
		name, ok3 := strings.CutPrefix(head, "event: ")
		if !ok || !ok2 || !ok3 || strings.ContainsAny(name+data, "\r\n") {
			t.Fatalf("malformed frame %q", raw)
		}
		if got := eventType(t, json.RawMessage(data)); got != name {
			t.Fatalf("frame %s carries data.type %q", name, got)
		}
		fs, out = append(fs, sseFrame{name, json.RawMessage(data)}), rest
	}
	return fs
}

// readMessage is the strict reference parser: it checks event order and accumulates the content blocks.
func readMessage(t *testing.T, fs []sseFrame) (blocks []map[string]any, delta sseFrame) {
	t.Helper()
	state, partial := "start", ""
	for _, f := range fs {
		if state == "done" {
			t.Fatalf("%s after message_stop", f.name)
		}
		if f.name == "ping" {
			continue
		}
		var e struct {
			Index        int
			ContentBlock map[string]any `json:"content_block"`
			Delta        map[string]any
		}
		if err := json.Unmarshal(f.data, &e); err != nil {
			t.Fatal(err)
		}
		switch {
		case state == "start" && f.name == "message_start":
			state = "between"
		case state == "between" && f.name == "content_block_start" && e.Index == len(blocks):
			blocks, partial, state = append(blocks, e.ContentBlock), "", "block"
		case state == "block" && f.name == "content_block_delta" && e.Index == len(blocks)-1:
			b := blocks[e.Index]
			field := map[any]string{"text_delta": "text", "thinking_delta": "thinking", "signature_delta": "signature"}[e.Delta["type"]]
			switch {
			case field != "":
				old, _ := b[field].(string)
				b[field] = old + e.Delta[field].(string)
			case e.Delta["type"] == "input_json_delta":
				partial += e.Delta["partial_json"].(string)
			default:
				t.Fatalf("unknown delta %v", e.Delta)
			}
		case state == "block" && f.name == "content_block_stop" && e.Index == len(blocks)-1:
			if partial != "" {
				var input any
				if err := json.Unmarshal([]byte(partial), &input); err != nil {
					t.Fatalf("tool input %q: %v", partial, err)
				}
				blocks[e.Index]["input"] = input
			}
			state = "between"
		case state == "between" && f.name == "message_delta":
			delta, state = f, "stopping"
		case state == "stopping" && f.name == "message_stop":
			state = "done"
		default:
			t.Fatalf("%s (index %d) out of order in state %s", f.name, e.Index, state)
		}
	}
	if state != "done" {
		t.Fatalf("stream ended in state %s, without message_stop", state)
	}
	return blocks, delta
}

func deltaOf(t *testing.T, data json.RawMessage) (stopReason string, usage json.RawMessage) {
	t.Helper()
	var e struct {
		Delta struct {
			StopReason string `json:"stop_reason"`
		}
		Usage json.RawMessage
	}
	if err := json.Unmarshal(data, &e); err != nil {
		t.Fatal(err)
	}
	return e.Delta.StopReason, e.Usage
}

func TestSSERoundTrip(t *testing.T) {
	for _, tc := range []struct{ file, stop string }{
		{"text.jsonl", "end_turn"}, {"text-tool-use.jsonl", "tool_use"}, {"thinking-text.jsonl", "end_turn"},
	} {
		t.Run(tc.file, func(t *testing.T) {
			lines := fixture(t, tc.file)
			out, err := runSSE(t, lines, false)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasPrefix(out, "event: message_start\n") {
				t.Fatalf("output does not start with message_start: %.200q", out)
			}
			if !strings.Contains(out, "event: ping\ndata: {\"type\":\"ping\"}\n\n") {
				t.Error("no ping for the assistant events")
			}
			fs := frames(t, out)
			blocks, delta := readMessage(t, fs)
			var want []map[string]any
			var upstream []json.RawMessage
			for _, raw := range lines {
				l := parseLine(t, raw)
				if l.Type == "assistant" {
					want = append(want, l.Message.Content...)
				}
				if ty := eventType(t, l.Event); l.Type == "stream_event" && ty != "message_delta" {
					upstream = append(upstream, l.Event)
				}
			}
			if len(blocks) != len(want) {
				t.Fatalf("%d blocks, want %d", len(blocks), len(want))
			}
			for i := range want {
				for _, k := range []string{"type", "text", "thinking", "signature", "id", "name", "input"} {
					if !reflect.DeepEqual(blocks[i][k], want[i][k]) {
						t.Errorf("block %d %s = %#v, want %#v", i, k, blocks[i][k], want[i][k])
					}
				}
			}
			stop, usage := deltaOf(t, delta.data)
			if res := parseLine(t, lines[len(lines)-1]); stop != tc.stop || !jsonEqual(usage, res.Usage) {
				t.Errorf("message_delta stop_reason %q usage %s, want %q %s", stop, usage, tc.stop, res.Usage)
			}
			var got []json.RawMessage
			for _, f := range fs {
				if f.name != "ping" && f.name != "message_delta" {
					got = append(got, f.data)
				}
			}
			if len(got) != len(upstream) {
				t.Fatalf("%d events re-emitted, want %d", len(got), len(upstream))
			}
			for i := range got {
				if !jsonEqual(got[i], upstream[i]) {
					t.Errorf("event %d changed:\n%s\nwant:\n%s", i, got[i], upstream[i])
				}
			}
		})
	}
}

func TestSSEErrorBeforeStream(t *testing.T) {
	limit := func(status string) []string {
		return []string{`{"type":"rate_limit_event","rate_limit_info":{"status":"` + status + `","resetsAt":1797419400}}`,
			`{"type":"assistant","error":"rate_limit","message":{"role":"assistant","content":[]}}`,
			`{"type":"result","subtype":"success","is_error":true,"num_turns":1,"api_error_status":null,"result":"You've hit your session limit"}`}
	}
	for _, tc := range []struct {
		name          string
		lines         []string
		status        int
		code, message string
		resetsAt      int64
	}{
		{"model not found", fixture(t, "error-model-not-found.jsonl"), 404, "model_not_found", "claude-kheira-no-such-model", 0},
		{"not logged in", fixture(t, "error-not-logged-in.jsonl"), 401, "authentication_failed", "Not logged in", 0},
		{"plan limit", limit("rejected"), 429, "rate_limit", "session limit", 1797419400},
		{"plan allowed", limit("allowed"), 429, "rate_limit", "session limit", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			out, err := runSSE(t, tc.lines, false)
			var e *Error
			if !errors.As(err, &e) {
				t.Fatalf("err %v, want *Error", err)
			}
			if e.Status != tc.status || e.Code != tc.code || !strings.Contains(e.Message, tc.message) || e.ResetsAt != tc.resetsAt {
				t.Errorf("error %+v, want %d %s %q resets %d", *e, tc.status, tc.code, tc.message, tc.resetsAt)
			}
			if out != "" {
				t.Errorf("wrote %d bytes before the error: %.200q", len(out), out)
			}
		})
	}
}

func TestSSEBrokenStream(t *testing.T) {
	head := upTo(t, fixture(t, "text.jsonl"), "content_block_delta")
	for name, lines := range map[string][]string{"truncated": head, "result without message_stop": append(head[:len(head):len(head)], okResult)} {
		t.Run(name, func(t *testing.T) {
			out, err := runSSE(t, lines, false)
			var e *Error
			if !errors.As(err, &e) || e.Status != 502 {
				t.Fatalf("err %#v, want *Error with status 502", err)
			}
			fs := frames(t, out)
			if len(fs) == 0 || fs[len(fs)-1].name != "error" {
				t.Fatalf("last frame is not event: error: %q", out)
			}
			var data struct {
				Error struct{ Message string }
			}
			if json.Unmarshal(fs[len(fs)-1].data, &data) != nil || data.Error.Message == "" {
				t.Errorf("error frame has no error.message: %s", fs[len(fs)-1].data)
			}
			if strings.Contains(out, "message_stop") {
				t.Errorf("a broken stream was closed with message_stop: %q", out)
			}
		})
	}
}

func TestSSEMaxTokens(t *testing.T) {
	all := fixture(t, "max-tokens.jsonl")
	first := upTo(t, all, "message_delta")
	_, want := deltaOf(t, parseLine(t, first[len(first)-1]).Event)
	for _, tc := range []struct {
		name   string
		lines  []string
		linger bool
	}{{"native resumes", all, false}, {"does not wait for native", upTo(t, all, "message_stop"), true}} {
		t.Run(tc.name, func(t *testing.T) {
			out, err := runSSE(t, tc.lines, tc.linger)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Count(out, "event: message_start\n") != 1 || strings.Count(out, "event: message_stop\n") != 1 {
				t.Fatalf("want exactly one message_start and message_stop: %.600q", out)
			}
			_, delta := readMessage(t, frames(t, out))
			if stop, usage := deltaOf(t, delta.data); stop != "max_tokens" || !jsonEqual(usage, want) {
				t.Errorf("message_delta stop_reason %q usage %s, want max_tokens %s", stop, usage, want)
			}
		})
	}
}

func TestSSESecondMessageStart(t *testing.T) {
	lines := upTo(t, fixture(t, "text.jsonl"), "message_stop")
	var want json.RawMessage
	var again []string
	for _, raw := range lines {
		if l := parseLine(t, raw); l.Type == "stream_event" {
			again = append(again, raw)
			if eventType(t, l.Event) == "message_delta" {
				_, want = deltaOf(t, l.Event)
			}
		}
	}
	out, err := runSSE(t, append(lines, again...), true)
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(out, "event: message_start\n"); n != 1 {
		t.Fatalf("%d message_start frames, want 1", n)
	}
	_, delta := readMessage(t, frames(t, out))
	if _, usage := deltaOf(t, delta.data); !jsonEqual(usage, want) {
		t.Errorf("message_delta usage %s, want %s", usage, want)
	}
}

type goneWriter struct{}

func (goneWriter) Write([]byte) (int, error) { return 0, errors.New("client gone") }

func TestSSEWriterFails(t *testing.T) {
	s := startSSE(t, context.Background(), fixture(t, "text.jsonl"), true)
	if err := writeSSE(t, goneWriter{}, s); err == nil {
		t.Fatal("WriteSSE returned nil although every Write failed")
	}
	waited := make(chan struct{})
	go func() {
		_, _ = s.Wait()
		close(waited)
	}()
	select {
	case <-waited:
	case <-time.After(2 * time.Second):
		t.Fatal("claude was not stopped and reaped within 2s of WriteSSE returning")
	}
}

func TestSSECancel(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := startSSE(t, ctx, upTo(t, fixture(t, "text.jsonl"), "message_start"), true)
	defer time.AfterFunc(500*time.Millisecond, cancel).Stop()
	if err := writeSSE(t, io.Discard, s); !errors.Is(err, context.Canceled) {
		t.Fatalf("err %v, want context.Canceled", err)
	}
}
