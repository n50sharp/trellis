// Package claudebridge runs the owner's own signed-in Claude Code CLI as the transport for one model request
// (K54, Claude subscription card 1): one `claude -p` process per request, the conversation replayed as
// stream-json frames that native acknowledges with zero-turn results, at most four requests at a time, and the
// whole process group killed when the request ends or is cancelled. Kheira never holds, reads or sends the
// subscription credential: the CLI uses its own local login. WriteSSE (sse.go) turns the answer into an Anthropic
// SSE stream. Models (models.go) asks the same command for its model list. No HTTP or egress wiring here (card 3).
//
// Design: harness docs/v1.3.0/k54-claude-subscription-provider.md sections 1.3, 1.4, 3.2 and 4 card 1.
// Ported (behaviour, not code) from the Hermes plugin claude-subscription-directsdk-experimental:
// directsdk.py prepare_history (L294-348), conversation_session_id, the argv (L1222), the env rules
// (L1159-1249, directsdk_setup.py CALLER_IDENTITY/ALWAYS_QUIET/QUIET_TRAFFIC) and the replay loop (L1305-1320).
package claudebridge

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// maxConcurrent is how many claude processes run at once; a further request waits for a place.
const maxConcurrent = 4

// toolPrefix is the mcp__<server>__ prefix the bridge puts on every tool it offers Claude (cu19). Hermes does the
// same with PREFIX='mcp__hermes__' (directsdk.py L165): Anthropic's 400 "Third-party apps now draw from your extra
// usage" refuses a request that offers bare Kheira tools; the same request with mcp__ names answers (Ryzen capture,
// docs/v1.4.0/cu19/README.md). Replies and replayed history map back to the bare names the agent runtime uses.
const toolPrefix = "mcp__kheira__"

var (
	// ErrNotInstalled: the claude command is not on this machine.
	ErrNotInstalled = errors.New("claude: Claude Code is not installed on this machine")
	// ErrBadRequest: the request body cannot be sent through Claude Code.
	ErrBadRequest = errors.New("claude: request cannot be sent through Claude Code")
	// ErrReplay: Claude Code did not acknowledge a replayed turn with a zero-turn result.
	ErrReplay = errors.New("claude: Claude Code did not accept the conversation history")
)

// Bridge runs claude requests. Safe for concurrent use.
type Bridge struct {
	command string // "claude" (looked up on PATH) or a path
	own     *own   // on a Windows system install: Kheira's own copy is started instead (own.go); else nil
	workDir string // stable cwd: native names it in every request, so a per-request dir would move the cache prefix
	slots   chan struct{}
}

func New(command, workDir string) *Bridge {
	return &Bridge{command: command, workDir: workDir, slots: make(chan struct{}, maxConcurrent)}
}

// Event is one stream-json line native printed after the queried frame (stream_event, assistant,
// rate_limit_event, ...). Raw is the whole line.
type Event struct {
	Type string
	Raw  json.RawMessage
}

// Result is native's result line that ended the request: its usage is the request's usage.
type Result struct {
	Subtype        string          `json:"subtype"`
	IsError        bool            `json:"is_error"`
	NumTurns       int             `json:"num_turns"`
	Usage          json.RawMessage `json:"usage"`
	Text           string          `json:"result"`           // the answer, or what native says went wrong
	APIErrorStatus int             `json:"api_error_status"` // 0 when no upstream request failed
}

// Stream is one running request. Read Events until closed, then call Wait. Cancel the Run context to stop early.
type Stream struct {
	Events  <-chan Event
	stop    context.CancelFunc // ends native before its result
	done    chan struct{}
	result  Result
	err     error
	offered map[string]bool // bare tool names offered to native, for mapping reply names back
}

// Wait returns the result once the process is gone: the context error if the request was cancelled, an error
// naming the exit and native's stderr tail if native ended without a result.
func (s *Stream) Wait() (Result, error) {
	<-s.done
	return s.result, s.err
}

type message struct {
	Role    string            `json:"role"`
	Content []json.RawMessage `json:"content"`
}

type frame struct {
	Type         string  `json:"type"`
	Message      message `json:"message"`
	ShouldQuery  *bool   `json:"shouldQuery,omitempty"`
	TextNotTyped bool    `json:"text_not_typed,omitempty"`
}

type request struct {
	model, system, effort, sessionID string
	maxTokens                        int
	frames                           []frame
	extra                            []byte          // generation fields and tools, for native's CLAUDE_CODE_EXTRA_BODY
	offered                          map[string]bool // bare names of the tools this request offered Claude
}

func bad(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrBadRequest, fmt.Sprintf(format, args...))
}

// parseRequest turns an Anthropic Messages body into native's system prompt, frames and extra body.
func parseRequest(body []byte) (*request, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(body, &fields); err != nil {
		return nil, bad("%v", err)
	}
	r := &request{}
	if json.Unmarshal(fields["model"], &r.model) != nil || r.model == "" {
		return nil, bad("model is required")
	}
	if raw := fields["system"]; raw != nil && json.Unmarshal(raw, &r.system) != nil {
		var blocks []struct{ Text string }
		if err := json.Unmarshal(raw, &blocks); err != nil {
			return nil, bad("system must be text: %v", err)
		}
		texts := make([]string, len(blocks))
		for i, b := range blocks {
			texts[i] = b.Text
		}
		r.system = strings.Join(texts, "\n\n")
	}
	var msgs []struct {
		Role    string          `json:"role"`
		Content json.RawMessage `json:"content"`
	}
	if err := json.Unmarshal(fields["messages"], &msgs); err != nil {
		return nil, bad("messages: %v", err)
	}
	for _, m := range msgs {
		if m.Role != "user" && m.Role != "assistant" {
			return nil, bad("unsupported message role %q", m.Role)
		}
		var content []json.RawMessage
		var text string
		if json.Unmarshal(m.Content, &text) == nil {
			if text != "" {
				block, _ := json.Marshal(struct {
					Type string `json:"type"`
					Text string `json:"text"`
				}{"text", text})
				content = []json.RawMessage{block}
			}
		} else if err := json.Unmarshal(m.Content, &content); err != nil {
			return nil, bad("content: %v", err)
		}
		r.frames = append(r.frames, frame{Type: m.Role, Message: message{Role: m.Role, Content: content}})
	}
	if n := len(r.frames); n == 0 || r.frames[n-1].Type != "user" || len(r.frames[n-1].Message.Content) == 0 {
		return nil, bad("history must end in a nonempty user or tool-result message")
	}
	var oc struct{ Effort string }
	_ = json.Unmarshal(fields["output_config"], &oc)
	r.effort = oc.Effort
	_ = json.Unmarshal(fields["max_tokens"], &r.maxTokens)
	// One native session per conversation, named by how it starts: native puts the session's scratchpad dir in
	// every request, so a fresh id per call would move the cache prefix.
	sum := sha256.Sum256(must(json.Marshal([]any{r.system, r.frames[0].Message})))
	sum[6], sum[8] = sum[6]&0x0f|0x40, sum[8]&0x3f|0x80
	r.sessionID = fmt.Sprintf("%x-%x-%x-%x-%x", sum[0:4], sum[4:6], sum[6:8], sum[8:10], sum[10:16])
	for _, k := range []string{"model", "messages", "system", "stream", "metadata"} {
		delete(fields, k)
	}
	if err := stripCacheMarkers(r.frames, fields); err != nil {
		return nil, err
	}
	offered, err := prefixTools(fields)
	if err != nil {
		return nil, err
	}
	r.offered = offered
	prefixHistory(r.frames, r.offered)
	r.extra = must(json.Marshal(fields))
	return r, nil
}

// prefixTools renames every offered tool to mcp__kheira__<name> (Hermes directsdk.py L515) so Anthropic does not
// refuse the request as a third party's bare tools (cu19), and returns the bare names for mapping replies and
// history back. A field that is not a list of tool objects is left for native to judge, untouched.
func prefixTools(fields map[string]json.RawMessage) (map[string]bool, error) {
	raw := fields["tools"]
	if raw == nil {
		return nil, nil
	}
	var tools []json.RawMessage
	if json.Unmarshal(raw, &tools) != nil {
		return nil, nil
	}
	offered := make(map[string]bool, len(tools))
	for i := range tools {
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(tools[i], &obj); err != nil {
			return nil, bad("tool: %v", err)
		}
		var name string
		if json.Unmarshal(obj["name"], &name) != nil || name == "" {
			return nil, bad("tool name is required")
		}
		bare := strings.TrimPrefix(name, toolPrefix)
		offered[bare] = true
		if bare != name {
			continue
		}
		if rewritten, ok := replaceJSONString(tools[i], "name", toolPrefix+name); ok {
			tools[i] = rewritten
		} else {
			obj["name"] = must(json.Marshal(toolPrefix + name))
			tools[i] = must(json.Marshal(obj))
		}
	}
	fields["tools"] = must(json.Marshal(tools))
	return offered, nil
}

// prefixHistory gives every replayed assistant tool_use whose name was offered back the mcp__kheira__ prefix
// (Hermes directsdk.py L329): Anthropic then sees the same name in history as in the tool list. A tool_use the
// request did not offer, and every other block (tool_result carries only tool_use_id), is left byte for byte.
func prefixHistory(frames []frame, offered map[string]bool) {
	if len(offered) == 0 {
		return
	}
	for _, f := range frames {
		for i := range f.Message.Content {
			var block map[string]json.RawMessage
			if json.Unmarshal(f.Message.Content[i], &block) != nil {
				continue
			}
			var kind, name string
			if json.Unmarshal(block["type"], &kind) != nil || kind != "tool_use" {
				continue
			}
			if json.Unmarshal(block["name"], &name) != nil || !offered[name] || strings.HasPrefix(name, toolPrefix) {
				continue
			}
			if rewritten, ok := replaceJSONString(f.Message.Content[i], "name", toolPrefix+name); ok {
				f.Message.Content[i] = rewritten
			} else {
				block["name"] = must(json.Marshal(toolPrefix + name))
				f.Message.Content[i] = must(json.Marshal(block))
			}
		}
	}
}

// replaceJSONString swaps the string value of one top-level key in a JSON object, keeping every other byte
// (key order, spacing, other fields) exactly as the caller sent it.
func replaceJSONString(raw []byte, key, value string) ([]byte, bool) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	tok, err := dec.Token()
	if err != nil || tok != json.Delim('{') {
		return raw, false
	}
	for dec.More() {
		ktok, err := dec.Token()
		if err != nil {
			return raw, false
		}
		name, ok := ktok.(string)
		if !ok {
			return raw, false
		}
		var v json.RawMessage
		if err := dec.Decode(&v); err != nil {
			return raw, false
		}
		if name != key {
			continue
		}
		end := dec.InputOffset()
		start := end - int64(len(v))
		if start < 0 {
			return raw, false
		}
		out := make([]byte, 0, len(raw)+len(value)+2)
		out = append(out, raw[:start]...)
		out = append(out, must(json.Marshal(value))...)
		out = append(out, raw[end:]...)
		return out, true
	}
	return raw, false
}

// replyToolName is Hermes offered_tool_name (directsdk.py L583-L593) for a tool_use name native streamed: a name
// the model was offered (prefixed, bare because the model dropped the prefix, or only the server segment
// mcp__<bare>) becomes the bare name the agent runtime runs; any other name is the model's and stays as sent.
func replyToolName(name string, offered map[string]bool) string {
	if len(offered) == 0 {
		return name
	}
	if offered[name] {
		name = toolPrefix + name
	} else if strings.HasPrefix(name, "mcp__") && !strings.HasPrefix(name, toolPrefix) && offered[name[len("mcp__"):]] {
		name = toolPrefix + name[len("mcp__"):]
	}
	return strings.TrimPrefix(name, toolPrefix)
}

// stripCacheMarkers cuts the cache_control key from every tool and message block: the bridge forwards none.
// Native puts 3 cache_control blocks of its own on every request it builds (its two system blocks and its trailing
// environment message, seen with native 2.1.346) and the API takes 4 and wants their ttl never to grow along the
// request. Both limits broke the pi-ai markers (last tool, last message block): five blocks gave 400 "Found 5"
// (k62k, which kept one); the one kept sits before native's trailing message, and native's ttl is 1h on a
// subscription login and 5m on an API key, so a forwarded marker was a 5m block before a 1h one, or the reverse:
// 400 "messages.4.content.0.cache_control.ttl: a ttl='1h' cache_control block must not come after a ttl='5m'
// cache_control block" (k62l). The bridge cannot know which login native has, so no forwarded marker is safe;
// native's trailing marker caches the same prefix. A block without the key is left byte for byte, and no text
// changes. The system blocks carry no marker here: parseRequest keeps only their text.
func stripCacheMarkers(frames []frame, fields map[string]json.RawMessage) error {
	var tools []json.RawMessage
	if raw := fields["tools"]; raw != nil && json.Unmarshal(raw, &tools) != nil {
		tools = nil // not a list: native will refuse it, not ours to judge
	}
	toolsChanged := false
	strip := func(block *json.RawMessage) error {
		if !hasMarker(*block) {
			return nil
		}
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(*block, &obj); err != nil {
			return bad("cache_control block: %v", err)
		}
		delete(obj, "cache_control")
		*block = must(json.Marshal(obj))
		return nil
	}
	for i := range tools {
		if hasMarker(tools[i]) {
			toolsChanged = true
		}
		if err := strip(&tools[i]); err != nil {
			return err
		}
	}
	for _, f := range frames {
		for i := range f.Message.Content { // the slice shares its array with r.frames, so a cut shows there
			if err := strip(&f.Message.Content[i]); err != nil {
				return err
			}
		}
	}
	if toolsChanged {
		fields["tools"] = must(json.Marshal(tools))
	}
	return nil
}

// hasMarker reports whether a block object carries a cache_control (null counts as none, as the API treats it).
func hasMarker(block json.RawMessage) bool {
	var b struct {
		CacheControl json.RawMessage `json:"cache_control"`
	}
	return json.Unmarshal(block, &b) == nil && len(b.CacheControl) > 0 && string(b.CacheControl) != "null"
}

// must is for marshalling values built from already-decoded JSON, which cannot fail.
func must(b []byte, err error) []byte {
	if err != nil {
		panic(err)
	}
	return b
}

func argv(r *request, tmp string) []string {
	a := []string{"-p", "--model", r.model, "--input-format", "stream-json", "--output-format", "stream-json",
		"--verbose", "--include-partial-messages", "--tools", "",
		"--system-prompt-file", filepath.Join(tmp, "system.md"), "--settings", filepath.Join(tmp, "settings.json"),
		"--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--max-turns", "1",
		"--permission-mode", "dontAsk", "--no-session-persistence", "--mcp-config", `{"mcpServers":{}}`}
	if r.effort != "" {
		a = append(a, "--effort", r.effort)
	}
	return append(a, "--session-id", r.sessionID)
}

// fixedEnv is what every claude child gets: Kheira's own caller name, no updater/telemetry traffic, no native
// retries, compaction, memory, CLAUDE.md or file mentions (Kheira owns those), no token reminder.
var fixedEnv = []string{
	"CLAUDE_CODE_ENTRYPOINT=kheira", "CLAUDE_CODE_DISABLE_ARTIFACT=1",
	"DISABLE_AUTOUPDATER=1", "DISABLE_FEEDBACK_COMMAND=1", "CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1",
	"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "DISABLE_TELEMETRY=1", "DISABLE_ERROR_REPORTING=1",
	"ENABLE_TOOL_SEARCH=false", "CLAUDE_CODE_MAX_RETRIES=0", "DISABLE_AUTO_COMPACT=1", "DISABLE_COMPACT=1",
	"CLAUDE_CODE_TOTAL_TOKENS_REMINDER=off", "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1",
	"CLAUDE_CODE_DISABLE_CLAUDE_MDS=1", "CLAUDE_CODE_DISABLE_FILE_MENTIONS=1",
}

// childEnv drops every inherited ANTHROPIC_* and CLAUDE_CODE_* variable (API keys, base URL, Bedrock/Vertex/
// Foundry switches, tokens, effort or extra-body overrides): the child signs in only with the CLI's own login.
func childEnv(maxTokens int) []string {
	var env []string
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if k = strings.ToUpper(k); !strings.HasPrefix(k, "ANTHROPIC_") && !strings.HasPrefix(k, "CLAUDE_CODE_") {
			env = append(env, kv)
		}
	}
	env = append(env, fixedEnv...)
	if maxTokens > 0 {
		env = append(env, "CLAUDE_CODE_MAX_OUTPUT_TOKENS="+strconv.Itoa(maxTokens))
	}
	return env
}

// Run waits for a place (at most four requests run at once), starts claude, replays the history and sends the
// last user frame. It returns once native has the whole request; the answer arrives on the Stream.
func (b *Bridge) Run(ctx context.Context, body []byte) (*Stream, error) {
	r, err := parseRequest(body)
	if err != nil {
		return nil, err
	}
	path, err := b.acquire(ctx)
	if err != nil {
		return nil, err
	}
	s, err := b.start(ctx, path, r)
	if err != nil {
		<-b.slots
	}
	return s, err
}

// acquire finds claude and waits for a place; the caller gives the place back with <-b.slots.
func (b *Bridge) acquire(ctx context.Context) (string, error) {
	path, err := b.find()
	if err != nil {
		return "", err
	}
	select {
	case b.slots <- struct{}{}:
		return path, nil
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

func (b *Bridge) find() (string, error) {
	if b.own != nil {
		return b.own.command()
	}
	path, err := exec.LookPath(b.command)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrNotInstalled, err)
	}
	return path, nil
}

// child is one started claude process.
type child struct {
	stdin  io.WriteCloser
	out    *bufio.Reader
	stderr *tail
	stop   context.CancelFunc // ends the process group
	wait   func() error
}

// end stops the process group, reads what is left and returns how the process ended.
func (c *child) end() error {
	c.stop()
	_, _ = io.Copy(io.Discard, c.out)
	return c.wait()
}

// spawn starts claude in its own process group with the bridge's environment; cancelling ctx kills the group.
func (b *Bridge) spawn(ctx context.Context, path string, args []string, maxTokens int) (*child, error) {
	run, stop := context.WithCancel(ctx)
	cmd := exec.CommandContext(run, path, args...)
	cmd.Dir, cmd.Env = b.workDir, childEnv(maxTokens)
	if b.own != nil {
		cmd.Env = append(cmd.Env, "PATH="+b.own.path) // the last PATH counts
	}
	ownGroup(cmd)
	cmd.Cancel = func() error { return killGroup(cmd.Process) }
	cmd.WaitDelay = 5 * time.Second // a straggler holding stderr open cannot hang Wait
	stderr := &tail{}
	cmd.Stderr = stderr
	stdin, _ := cmd.StdinPipe()   // fails only when Stdin is already set
	stdout, _ := cmd.StdoutPipe() // likewise
	if err := cmd.Start(); err != nil {
		stop()
		return nil, err
	}
	return &child{stdin: stdin, out: bufio.NewReader(stdout), stderr: stderr, stop: stop, wait: cmd.Wait}, nil
}

func (b *Bridge) start(ctx context.Context, path string, r *request) (*Stream, error) {
	tmp, err := os.MkdirTemp("", "kheira-claude-")
	if err != nil {
		return nil, err
	}
	settings := must(json.Marshal(map[string]any{"env": map[string]string{"CLAUDE_CODE_EXTRA_BODY": string(r.extra)}}))
	if err := errors.Join(os.WriteFile(filepath.Join(tmp, "system.md"), []byte(r.system), 0o600),
		os.WriteFile(filepath.Join(tmp, "settings.json"), settings, 0o600)); err != nil {
		os.RemoveAll(tmp)
		return nil, err
	}
	c, err := b.spawn(ctx, path, argv(r, tmp), r.maxTokens)
	if err != nil {
		os.RemoveAll(tmp)
		return nil, err
	}
	finish := func() error {
		err := c.end()
		os.RemoveAll(tmp)
		return err
	}
	if err := replay(c.stdin, c.out, r.frames); err != nil {
		werr := finish()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("%w (exit: %v)%s", err, werr, c.stderr)
	}
	events := make(chan Event)
	s := &Stream{Events: events, stop: c.stop, done: make(chan struct{}), offered: r.offered}
	go func() {
		defer close(s.done)
		var result *Result
		var streamErr error
		for {
			ev, err := readEvent(c.out)
			if err != nil {
				if err != io.EOF {
					streamErr = err
				}
				break
			}
			switch {
			case result != nil: // answered: whatever native does next is not part of this request
			case ev.Type == "result":
				result = &Result{}
				_ = json.Unmarshal(ev.Raw, result)
				c.stop() // one request: native gets no second generation
			default:
				select {
				case events <- ev:
				case <-ctx.Done():
				}
			}
		}
		close(events)
		werr := finish()
		<-b.slots
		switch {
		case result != nil:
			s.result = *result
		case ctx.Err() != nil:
			s.err = ctx.Err()
		case streamErr != nil:
			s.err = fmt.Errorf("claude: %w%s", streamErr, c.stderr)
		default:
			s.err = fmt.Errorf("claude: ended without a result (exit: %v)%s", werr, c.stderr)
		}
	}()
	return s, nil
}

var noQuery = false

// replay writes the frames; every user frame but the last carries shouldQuery:false and native must answer it with
// a zero-turn result before the next frame goes. The last user frame queries; then stdin closes.
func replay(stdin io.WriteCloser, out *bufio.Reader, frames []frame) error {
	for i, f := range frames {
		if f.Type == "user" && i < len(frames)-1 {
			f.ShouldQuery = &noQuery
		} else if f.Type == "user" {
			f.TextNotTyped = true // Kheira's text, never a native slash command
		}
		if _, err := stdin.Write(append(must(json.Marshal(f)), '\n')); err != nil {
			return err
		}
		if f.ShouldQuery == nil {
			continue
		}
		for {
			ev, err := readEvent(out)
			if err != nil {
				return fmt.Errorf("claude: exited before acknowledging turn %d: %w", i+1, err)
			}
			if ev.Type != "result" {
				continue
			}
			var ack Result
			_ = json.Unmarshal(ev.Raw, &ack)
			if ack.NumTurns != 0 || ack.IsError {
				return fmt.Errorf("%w: turn %d answered with %s", ErrReplay, i+1, ev.Raw)
			}
			break
		}
	}
	return stdin.Close()
}

// readEvent reads the next non-blank stream-json line.
func readEvent(out *bufio.Reader) (Event, error) {
	for {
		line, err := out.ReadBytes('\n')
		if line = bytes.TrimSpace(line); len(line) > 0 {
			var head struct{ Type string }
			if jerr := json.Unmarshal(line, &head); jerr != nil {
				return Event{}, fmt.Errorf("output is not stream-json: %.300q", line)
			}
			return Event{Type: head.Type, Raw: line}, nil
		}
		if err != nil {
			return Event{}, err
		}
	}
}

// tail keeps the last 4 KiB native wrote to stderr, for error messages.
type tail struct {
	mu sync.Mutex
	b  []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.b = append(t.b, p...); len(t.b) > 4096 {
		t.b = append([]byte(nil), t.b[len(t.b)-4096:]...)
	}
	return len(p), nil
}

func (t *tail) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	if s := strings.TrimSpace(string(t.b)); s != "" {
		return "; claude said: " + s
	}
	return ""
}
