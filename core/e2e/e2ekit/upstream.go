//go:build e2e

// Scripted fake Anthropic (and openai-completions) SSE model upstream of the shared e2e harness (e2e009 version),
// running on the host's LXD bridge IP so LXD minion containers reach it through core egress + Cedar policy
// without external network access.
package e2ekit

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

type UpstreamCall struct {
	ID   string
	Name string
	Args map[string]any
}

type UpstreamReply struct {
	Status  int
	Body    string
	Headers map[string]string
	Text    []string
	Calls   []UpstreamCall
	Delay   time.Duration
}

type UpstreamRequest struct {
	At           time.Time
	Model        string
	Marker       string
	LastUserText string
	AllText      string
	ToolResults  []string
	RawBody      string
}

type ScriptFunc func(req *UpstreamRequest, nth int) UpstreamReply

// MarkerRule says how a request's script marker (for example E9[s1]) is found: RE has one group; LatestTurn takes
// the last match in the latest user prompt (else the last in all text), as e2e008 does; otherwise the first match
// in all text, as e2e009 does.
type MarkerRule struct {
	RE         *regexp.Regexp
	LatestTurn bool
}

type FakeUpstream struct {
	rule   MarkerRule
	ln     net.Listener
	srv    *http.Server
	mu     sync.Mutex
	script ScriptFunc
	reqs   []UpstreamRequest
	counts map[string]int
}

func StartFakeUpstream(t *testing.T, ip string, rule MarkerRule, script ScriptFunc) *FakeUpstream {
	t.Helper()
	ln, err := net.Listen("tcp4", net.JoinHostPort(ip, "0"))
	if err != nil {
		t.Fatalf("fake upstream listen %s:0: %v", ip, err)
	}
	u := &FakeUpstream{rule: rule, ln: ln, script: script, counts: map[string]int{}}
	u.srv = &http.Server{Handler: u, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = u.srv.Serve(ln) }()
	t.Cleanup(func() { _ = u.srv.Close() })
	return u
}

func (u *FakeUpstream) Port() int { return u.ln.Addr().(*net.TCPAddr).Port }

func (u *FakeUpstream) SetScript(fn ScriptFunc) {
	u.mu.Lock()
	u.script = fn
	u.mu.Unlock()
}

func (u *FakeUpstream) Tail(n int) []string {
	u.mu.Lock()
	defer u.mu.Unlock()
	from := max(0, len(u.reqs)-n)
	var out []string
	for _, r := range u.reqs[from:] {
		out = append(out, fmt.Sprintf("%s model=%s marker=%q all=%d last=%.100q", r.At.Format("15:04:05"), r.Model, r.Marker, len(r.AllText), r.LastUserText))
	}
	return out
}

func (u *FakeUpstream) ByMarker(marker string) []UpstreamRequest {
	u.mu.Lock()
	defer u.mu.Unlock()
	var out []UpstreamRequest
	for _, r := range u.reqs {
		if r.Marker == marker {
			out = append(out, r)
		}
	}
	return out
}

func (u *FakeUpstream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(io.LimitReader(r.Body, 16<<20))
	req := ParseAnthropicRequest(body, u.rule)

	u.mu.Lock()
	key := req.Model + ":" + req.Marker
	u.counts[key]++
	nth := u.counts[key]
	fn := u.script
	u.reqs = append(u.reqs, req)
	u.mu.Unlock()

	reply := fn(&req, nth)
	if reply.Delay > 0 {
		select {
		case <-time.After(reply.Delay):
		case <-r.Context().Done():
			return
		}
	}
	if reply.Status != 0 {
		for k, v := range reply.Headers {
			w.Header().Set(k, v)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(reply.Status)
		_, _ = io.WriteString(w, reply.Body)
		return
	}
	if strings.HasSuffix(r.URL.Path, "/chat/completions") { // an openai-completions model (the Welcome preset for nous)
		WriteOpenAISSE(w, req.Model, reply)
		return
	}
	WriteAnthropicSSE(w, req.Model, reply)
}

func WriteOpenAISSE(w http.ResponseWriter, model string, reply UpstreamReply) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	fl, _ := w.(http.Flusher)
	emit := func(delta map[string]any, finish any, usage any) {
		chunk := map[string]any{
			"id": "chatcmpl-e9", "object": "chat.completion.chunk", "created": time.Now().Unix(), "model": model,
			"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
		}
		if usage != nil {
			chunk["usage"] = usage
		}
		b, _ := json.Marshal(chunk)
		_, _ = fmt.Fprintf(w, "data: %s\n\n", string(b))
		if fl != nil {
			fl.Flush()
		}
	}
	emit(map[string]any{"role": "assistant", "content": ""}, nil, nil)
	for _, txt := range reply.Text {
		emit(map[string]any{"content": txt}, nil, nil)
	}
	finish := "stop"
	for i, c := range reply.Calls {
		argsJSON, _ := json.Marshal(c.Args)
		emit(map[string]any{"tool_calls": []any{map[string]any{
			"index": i, "id": c.ID, "type": "function", "function": map[string]any{"name": c.Name, "arguments": string(argsJSON)},
		}}}, nil, nil)
		finish = "tool_calls"
	}
	emit(map[string]any{}, finish, map[string]any{"prompt_tokens": 120, "completion_tokens": 35, "total_tokens": 155})
	_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	if fl != nil {
		fl.Flush()
	}
}

func ParseAnthropicRequest(body []byte, rule MarkerRule) UpstreamRequest {
	req := UpstreamRequest{At: time.Now(), RawBody: string(body)}
	var raw struct {
		Model    string            `json:"model"`
		Messages []json.RawMessage `json:"messages"`
	}
	_ = json.Unmarshal(body, &raw)
	req.Model = raw.Model

	var all []string
	for _, m := range raw.Messages {
		var mm struct {
			Role    string          `json:"role"`
			Content json.RawMessage `json:"content"`
		}
		if json.Unmarshal(m, &mm) != nil {
			continue
		}
		var s string
		if json.Unmarshal(mm.Content, &s) == nil {
			all = append(all, s)
			if mm.Role == "user" {
				req.LastUserText = s
			}
			continue
		}
		var blocks []map[string]any
		_ = json.Unmarshal(mm.Content, &blocks)
		for _, b := range blocks {
			switch b["type"] {
			case "text":
				if t, _ := b["text"].(string); t != "" {
					all = append(all, t)
					if mm.Role == "user" {
						req.LastUserText = t
					}
				}
			case "tool_result":
				switch c := b["content"].(type) {
				case string:
					all = append(all, c)
					req.ToolResults = append(req.ToolResults, c)
				case []any:
					var parts []string
					for _, sub := range c {
						if sm, ok := sub.(map[string]any); ok {
							if txt, _ := sm["text"].(string); txt != "" {
								parts = append(parts, txt)
								all = append(all, txt)
							}
						}
					}
					if len(parts) > 0 {
						req.ToolResults = append(req.ToolResults, strings.Join(parts, "\n"))
					}
				}
			}
		}
	}
	req.AllText = strings.Join(all, "\n")
	switch {
	case rule.RE == nil:
	case rule.LatestTurn:
		// The marker of THIS turn is in the latest user prompt; in a continued session AllText also holds every
		// earlier prompt, and its first marker belongs to an older turn (e2e008 S04-S06 answered the wrong script).
		if m := rule.RE.FindAllStringSubmatch(req.LastUserText, -1); len(m) > 0 {
			req.Marker = m[len(m)-1][1]
		} else if m := rule.RE.FindAllStringSubmatch(req.AllText, -1); len(m) > 0 {
			req.Marker = m[len(m)-1][1]
		}
	default:
		if m := rule.RE.FindStringSubmatch(req.AllText); len(m) == 2 {
			req.Marker = m[1]
		}
	}
	return req
}

func WriteAnthropicSSE(w http.ResponseWriter, model string, reply UpstreamReply) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	fl, _ := w.(http.Flusher)
	emit := func(event string, data any) {
		b, _ := json.Marshal(data)
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, string(b))
		if fl != nil {
			fl.Flush()
		}
	}

	stopReason := "end_turn"
	if len(reply.Calls) > 0 {
		stopReason = "tool_use"
	}
	emit("message_start", map[string]any{
		"type": "message_start",
		"message": map[string]any{
			"id": "msg_e9", "type": "message", "role": "assistant", "model": model, "content": []any{},
			"usage": map[string]any{"input_tokens": 120, "output_tokens": 25},
		},
	})
	idx := 0
	for _, txt := range reply.Text {
		emit("content_block_start", map[string]any{"type": "content_block_start", "index": idx, "content_block": map[string]any{"type": "text", "text": ""}})
		emit("content_block_delta", map[string]any{"type": "content_block_delta", "index": idx, "delta": map[string]any{"type": "text_delta", "text": txt}})
		emit("content_block_stop", map[string]any{"type": "content_block_stop", "index": idx})
		idx++
	}
	for _, c := range reply.Calls {
		argsJSON, _ := json.Marshal(c.Args)
		emit("content_block_start", map[string]any{"type": "content_block_start", "index": idx, "content_block": map[string]any{"type": "tool_use", "id": c.ID, "name": c.Name, "input": map[string]any{}}})
		emit("content_block_delta", map[string]any{"type": "content_block_delta", "index": idx, "delta": map[string]any{"type": "input_json_delta", "partial_json": string(argsJSON)}})
		emit("content_block_stop", map[string]any{"type": "content_block_stop", "index": idx})
		idx++
	}
	emit("message_delta", map[string]any{"type": "message_delta", "delta": map[string]any{"stop_reason": stopReason}, "usage": map[string]any{"output_tokens": 35}})
	emit("message_stop", map[string]any{"type": "message_stop"})
}

func ExtractSnapshotRef(text string, mustContain ...string) string {
	re := regexp.MustCompile(`^\[([a-z0-9]+)\]\s+`)
	for _, line := range strings.Split(text, "\n") {
		trim := strings.TrimSpace(line)
		m := re.FindStringSubmatch(trim)
		if len(m) != 2 {
			continue
		}
		ok := true
		for _, sub := range mustContain {
			if !strings.Contains(strings.ToLower(trim), strings.ToLower(sub)) {
				ok = false
				break
			}
		}
		if ok {
			return m[1]
		}
	}
	return ""
}

func ExtractPaneID(text string) string {
	re := regexp.MustCompile(`\b(p-[A-Za-z0-9_-]+)\b`)
	m := re.FindStringSubmatch(text)
	if len(m) == 2 {
		return m[1]
	}
	return ""
}
