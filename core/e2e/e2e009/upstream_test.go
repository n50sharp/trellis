//go:build e2e && privileged

// Scripted fake Anthropic SSE model upstream for e2e009, running on the host's LXD bridge IP so
// LXD minion containers reach it through core egress + Cedar policy without external network access.
package e2e009_test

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

type upstreamCall struct {
	ID   string
	Name string
	Args map[string]any
}

type upstreamReply struct {
	Status  int
	Body    string
	Headers map[string]string
	Text    []string
	Calls   []upstreamCall
	Delay   time.Duration
}

type upstreamRequest struct {
	At           time.Time
	Model        string
	Marker       string
	LastUserText string
	AllText      string
	ToolResults  []string
	RawBody      string
}

type scriptFunc func(req *upstreamRequest, nth int) upstreamReply

type fakeUpstream struct {
	ln     net.Listener
	srv    *http.Server
	mu     sync.Mutex
	script scriptFunc
	reqs   []upstreamRequest
	counts map[string]int
}

var e9MarkerRE = regexp.MustCompile(`E9\[([a-z0-9_-]+)\]`)

func startFakeUpstream(t *testing.T, ip string, script scriptFunc) *fakeUpstream {
	t.Helper()
	ln, err := net.Listen("tcp4", net.JoinHostPort(ip, "0"))
	if err != nil {
		t.Fatalf("fake upstream listen %s:0: %v", ip, err)
	}
	u := &fakeUpstream{ln: ln, script: script, counts: map[string]int{}}
	u.srv = &http.Server{Handler: u, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = u.srv.Serve(ln) }()
	t.Cleanup(func() { _ = u.srv.Close() })
	return u
}

func (u *fakeUpstream) port() int { return u.ln.Addr().(*net.TCPAddr).Port }

func (u *fakeUpstream) setScript(fn scriptFunc) {
	u.mu.Lock()
	u.script = fn
	u.mu.Unlock()
}

// tail describes the last n requests: model, marker, size and the start of the last user text (diagnostics).
func (u *fakeUpstream) tail(n int) []string {
	u.mu.Lock()
	defer u.mu.Unlock()
	from := max(0, len(u.reqs)-n)
	var out []string
	for _, r := range u.reqs[from:] {
		out = append(out, fmt.Sprintf("%s model=%s marker=%q all=%d last=%.100q", r.At.Format("15:04:05"), r.Model, r.Marker, len(r.AllText), r.LastUserText))
	}
	return out
}

func (u *fakeUpstream) byMarker(marker string) []upstreamRequest {
	u.mu.Lock()
	defer u.mu.Unlock()
	var out []upstreamRequest
	for _, r := range u.reqs {
		if r.Marker == marker {
			out = append(out, r)
		}
	}
	return out
}

func (u *fakeUpstream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(io.LimitReader(r.Body, 16<<20))
	req := parseAnthropicRequest(body)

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
		writeOpenAISSE(w, req.Model, reply)
		return
	}
	writeAnthropicSSE(w, req.Model, reply)
}

// writeOpenAISSE answers a streamed chat completion with the scripted text and calls (the shape the openai-completions
// adapter reads: delta chunks, a finish chunk with usage, [DONE]).
func writeOpenAISSE(w http.ResponseWriter, model string, reply upstreamReply) {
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

func parseAnthropicRequest(body []byte) upstreamRequest {
	req := upstreamRequest{At: time.Now(), RawBody: string(body)}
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
	if m := e9MarkerRE.FindStringSubmatch(req.AllText); len(m) == 2 {
		req.Marker = m[1]
	}
	return req
}

func writeAnthropicSSE(w http.ResponseWriter, model string, reply upstreamReply) {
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

// extractSnapshotRef finds the `[eN]` ref on the first snapshot line containing all substrings in mustContain.
func extractSnapshotRef(text string, mustContain ...string) string {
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

// extractPaneID finds `pane p-...` from a pane_open tool result.
func extractPaneID(text string) string {
	re := regexp.MustCompile(`\b(p-[A-Za-z0-9_-]+)\b`)
	m := re.FindStringSubmatch(text)
	if len(m) == 2 {
		return m[1]
	}
	return ""
}
