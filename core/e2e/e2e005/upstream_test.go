//go:build e2e && privileged

// Scripted fake model upstreams (anthropic-messages, openai-completions) and fake web server for e2e005.
// Extends the sprint 3/4 fake upstream with per-reply token usage (for priced budget tests), HTTP 429/5xx
// responses, Retry-After headers, credential header capture (for pool rotation verification), and dynamic
// per-marker handlers.
// Spec: specs/005-m1-agent-works-unattended/spec.md scenarios 1 to 8.
package e2e005_test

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

type upstreamUsage struct {
	In         int
	Out        int
	CacheRead  int
	CacheWrite int
}

type upstreamReply struct {
	Status  int               // 0 = 200 SSE stream
	Body    string            // error body when Status != 0
	Headers map[string]string // extra headers on error responses
	Text    []string          // streamed text deltas
	Calls   []upstreamCall    // tool calls
	Usage   *upstreamUsage    // nil = default (120 in, 9 out, 7 cache_read, 3 cache_write)
	Delay   time.Duration     // optional delay before replying (used to hold a dispatch for kill -9)
}

type upstreamRequest struct {
	Format        string
	At            time.Time
	Host          string
	Path          string
	Key           string // X-Api-Key (anthropic) or Authorization (openai)
	Model         string
	Marker        string
	Step          int
	ToolResultIDs []string
	LastUserText  string
	AllText       string
	RawBody       string
	Status        int
}

type scriptFunc func(format string, req *upstreamRequest, nth int) upstreamReply

type fakeUpstream struct {
	format string
	ln     net.Listener
	srv    *http.Server

	mu     sync.Mutex
	script scriptFunc
	reqs   []upstreamRequest
	counts map[string]int
}

var markerRE = regexp.MustCompile(`E2E\[([a-z0-9_-]+)\]`)

func startFakeUpstream(t *testing.T, format, ip string, script scriptFunc) *fakeUpstream {
	t.Helper()
	ln, err := net.Listen("tcp4", net.JoinHostPort(ip, "0"))
	if err != nil {
		t.Fatalf("fake %s upstream: listen on %s:0 failed: %v", format, ip, err)
	}
	u := &fakeUpstream{format: format, ln: ln, script: script, counts: map[string]int{}}
	u.srv = &http.Server{Handler: u, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = u.srv.Serve(ln) }()
	t.Cleanup(func() { _ = u.srv.Close() })
	return u
}

func (u *fakeUpstream) port() int    { return u.ln.Addr().(*net.TCPAddr).Port }
func (u *fakeUpstream) addr() string { return u.ln.Addr().String() }

func (u *fakeUpstream) setScript(fn scriptFunc) {
	u.mu.Lock()
	u.script = fn
	u.mu.Unlock()
}

func (u *fakeUpstream) requests() []upstreamRequest {
	u.mu.Lock()
	defer u.mu.Unlock()
	return append([]upstreamRequest(nil), u.reqs...)
}

func (u *fakeUpstream) byMarker(marker string) []upstreamRequest {
	var out []upstreamRequest
	for _, r := range u.requests() {
		if r.Marker == marker {
			out = append(out, r)
		}
	}
	return out
}

func (u *fakeUpstream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(io.LimitReader(r.Body, 16<<20))
	req := parseUpstreamRequest(u.format, r, body)

	u.mu.Lock()
	key := req.Model + ":" + req.Marker
	u.counts[key]++
	nth := u.counts[key]
	fn := u.script
	u.mu.Unlock()

	reply := fn(u.format, &req, nth)
	if reply.Delay > 0 {
		select {
		case <-time.After(reply.Delay):
		case <-r.Context().Done():
			return
		}
	}

	req.Status = reply.Status
	if req.Status == 0 {
		req.Status = http.StatusOK
	}
	u.mu.Lock()
	u.reqs = append(u.reqs, req)
	u.mu.Unlock()

	if reply.Status != 0 {
		for k, v := range reply.Headers {
			w.Header().Set(k, v)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(reply.Status)
		_, _ = io.WriteString(w, reply.Body)
		return
	}
	if u.format == "anthropic" {
		writeAnthropicSSE(w, req.Model, reply)
	} else {
		writeOpenAISSE(w, req.Model, reply)
	}
}

type convMsg struct {
	role       string
	texts      []string
	toolResult []string
}

func parseUpstreamRequest(format string, r *http.Request, body []byte) upstreamRequest {
	req := upstreamRequest{
		Format:  format,
		At:      time.Now(),
		Host:    r.Host,
		Path:    r.URL.Path,
		RawBody: string(body),
	}
	if format == "anthropic" {
		req.Key = r.Header.Get("X-Api-Key")
	} else {
		req.Key = r.Header.Get("Authorization")
	}
	var raw struct {
		Model    string            `json:"model"`
		Messages []json.RawMessage `json:"messages"`
	}
	_ = json.Unmarshal(body, &raw)
	req.Model = raw.Model

	var msgs []convMsg
	for _, m := range raw.Messages {
		var mm struct {
			Role       string          `json:"role"`
			Content    json.RawMessage `json:"content"`
			ToolCallID string          `json:"tool_call_id"`
		}
		if json.Unmarshal(m, &mm) != nil {
			continue
		}
		cm := convMsg{role: mm.Role}
		var s string
		if json.Unmarshal(mm.Content, &s) == nil {
			cm.texts = append(cm.texts, s)
		} else {
			var blocks []map[string]any
			_ = json.Unmarshal(mm.Content, &blocks)
			for _, b := range blocks {
				switch b["type"] {
				case "text":
					if tx, ok := b["text"].(string); ok {
						cm.texts = append(cm.texts, tx)
					}
				case "tool_result":
					if id, ok := b["tool_use_id"].(string); ok {
						cm.toolResult = append(cm.toolResult, id)
					}
					cm.texts = append(cm.texts, blockText(b["content"]))
				}
			}
		}
		if format == "openai" && mm.Role == "tool" {
			cm.toolResult = append(cm.toolResult, mm.ToolCallID)
		}
		msgs = append(msgs, cm)
	}

	var all []string
	lastUser, lastAssistant := -1, -1
	for i, m := range msgs {
		all = append(all, m.texts...)
		switch {
		case m.role == "assistant":
			lastAssistant = i
		case m.role == "user" && len(m.toolResult) == 0 && len(m.texts) > 0:
			lastUser = i
		}
	}
	req.AllText = strings.Join(all, "\n")
	if lastUser >= 0 {
		req.LastUserText = strings.Join(msgs[lastUser].texts, "\n")
		if mt := markerRE.FindStringSubmatch(req.LastUserText); mt != nil {
			req.Marker = mt[1]
		}
		for _, m := range msgs[lastUser+1:] {
			if m.role == "assistant" {
				req.Step++
			}
		}
	}
	if lastAssistant >= 0 {
		for _, m := range msgs[lastAssistant+1:] {
			req.ToolResultIDs = append(req.ToolResultIDs, m.toolResult...)
		}
	}
	return req
}

func blockText(v any) string {
	switch c := v.(type) {
	case string:
		return c
	case []any:
		var parts []string
		for _, b := range c {
			if m, ok := b.(map[string]any); ok {
				if tx, ok := m["text"].(string); ok {
					parts = append(parts, tx)
				}
			}
		}
		return strings.Join(parts, "\n")
	}
	return ""
}

func sseEvent(w http.ResponseWriter, event string, data any) {
	payload := "[DONE]"
	if s, ok := data.(string); !ok || s != "[DONE]" {
		b, _ := json.Marshal(data)
		payload = string(b)
	}
	if event != "" {
		fmt.Fprintf(w, "event: %s\n", event)
	}
	fmt.Fprintf(w, "data: %s\n\n", payload)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
}

func effectiveUsage(u *upstreamUsage) upstreamUsage {
	if u != nil {
		return *u
	}
	return upstreamUsage{In: 120, Out: 9, CacheRead: 7, CacheWrite: 3}
}

func writeAnthropicSSE(w http.ResponseWriter, model string, rep upstreamReply) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	u := effectiveUsage(rep.Usage)
	usage := map[string]any{
		"input_tokens":                u.In,
		"output_tokens":               u.Out,
		"cache_read_input_tokens":     u.CacheRead,
		"cache_creation_input_tokens": u.CacheWrite,
	}
	sseEvent(w, "message_start", map[string]any{
		"type": "message_start",
		"message": map[string]any{
			"id":            fmt.Sprintf("msg_e5_%d", time.Now().UnixNano()),
			"type":          "message",
			"role":          "assistant",
			"model":         model,
			"content":       []any{},
			"stop_reason":   nil,
			"stop_sequence": nil,
			"usage": map[string]any{
				"input_tokens":                u.In,
				"output_tokens":               1,
				"cache_read_input_tokens":     u.CacheRead,
				"cache_creation_input_tokens": u.CacheWrite,
			},
		},
	})
	idx := 0
	if len(rep.Text) > 0 || len(rep.Calls) == 0 {
		sseEvent(w, "content_block_start", map[string]any{
			"type": "content_block_start", "index": idx,
			"content_block": map[string]any{"type": "text", "text": ""},
		})
		for _, tx := range rep.Text {
			sseEvent(w, "content_block_delta", map[string]any{
				"type": "content_block_delta", "index": idx,
				"delta": map[string]any{"type": "text_delta", "text": tx},
			})
			time.Sleep(5 * time.Millisecond)
		}
		sseEvent(w, "content_block_stop", map[string]any{"type": "content_block_stop", "index": idx})
		idx++
	}
	for _, c := range rep.Calls {
		sseEvent(w, "content_block_start", map[string]any{
			"type": "content_block_start", "index": idx,
			"content_block": map[string]any{"type": "tool_use", "id": c.ID, "name": c.Name, "input": map[string]any{}},
		})
		js, _ := json.Marshal(c.Args)
		mid := (len(js) + 1) / 2
		sseEvent(w, "content_block_delta", map[string]any{
			"type": "content_block_delta", "index": idx,
			"delta": map[string]any{"type": "input_json_delta", "partial_json": string(js[:mid])},
		})
		sseEvent(w, "content_block_delta", map[string]any{
			"type": "content_block_delta", "index": idx,
			"delta": map[string]any{"type": "input_json_delta", "partial_json": string(js[mid:])},
		})
		sseEvent(w, "content_block_stop", map[string]any{"type": "content_block_stop", "index": idx})
		idx++
	}
	stop := "end_turn"
	if len(rep.Calls) > 0 {
		stop = "tool_use"
	}
	sseEvent(w, "message_delta", map[string]any{
		"type":  "message_delta",
		"delta": map[string]any{"stop_reason": stop, "stop_sequence": nil},
		"usage": usage,
	})
	sseEvent(w, "message_stop", map[string]any{"type": "message_stop"})
}

func writeOpenAISSE(w http.ResponseWriter, model string, rep upstreamReply) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	u := effectiveUsage(rep.Usage)
	id := fmt.Sprintf("chatcmpl-e5-%d", time.Now().UnixNano())
	chunk := func(delta map[string]any, finish any) {
		sseEvent(w, "", map[string]any{
			"id": id, "object": "chat.completion.chunk", "created": 1763700000, "model": model,
			"choices": []any{map[string]any{"index": 0, "delta": delta, "logprobs": nil, "finish_reason": finish}},
		})
	}
	chunk(map[string]any{"role": "assistant", "content": ""}, nil)
	for _, tx := range rep.Text {
		chunk(map[string]any{"content": tx}, nil)
		time.Sleep(5 * time.Millisecond)
	}
	for i, c := range rep.Calls {
		js, _ := json.Marshal(c.Args)
		chunk(map[string]any{"tool_calls": []any{map[string]any{"index": i, "id": c.ID, "type": "function",
			"function": map[string]any{"name": c.Name, "arguments": ""}}}}, nil)
		chunk(map[string]any{"tool_calls": []any{map[string]any{"index": i,
			"function": map[string]any{"arguments": string(js)}}}}, nil)
	}
	if len(rep.Calls) > 0 {
		chunk(map[string]any{}, "tool_calls")
	} else {
		chunk(map[string]any{}, "stop")
	}
	sseEvent(w, "", map[string]any{
		"id": id, "object": "chat.completion.chunk", "created": 1763700000, "model": model,
		"choices": []any{},
		"usage": map[string]any{
			"prompt_tokens":     u.In,
			"completion_tokens": u.Out,
			"total_tokens":      u.In + u.Out,
			"prompt_tokens_details": map[string]any{
				"cached_tokens":      u.CacheRead,
				"cache_write_tokens": u.CacheWrite,
			},
		},
	})
	sseEvent(w, "", "[DONE]")
}

// fakeWebServer serves plain HTTP pages on hostIP:0 for web_fetch (via core egress [profile.web]).
type fakeWebServer struct {
	ln  net.Listener
	srv *http.Server

	mu   sync.Mutex
	body string
}

func startFakeWebServer(t *testing.T, ip, initialBody string) *fakeWebServer {
	t.Helper()
	ln, err := net.Listen("tcp4", net.JoinHostPort(ip, "0"))
	if err != nil {
		t.Fatalf("fake web server: listen on %s:0 failed: %v", ip, err)
	}
	f := &fakeWebServer{ln: ln, body: initialBody}
	f.srv = &http.Server{Handler: f, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = f.srv.Serve(ln) }()
	t.Cleanup(func() { _ = f.srv.Close() })
	return f
}

func (f *fakeWebServer) port() int { return f.ln.Addr().(*net.TCPAddr).Port }

func (f *fakeWebServer) setBody(b string) {
	f.mu.Lock()
	f.body = b
	f.mu.Unlock()
}

func (f *fakeWebServer) ServeHTTP(w http.ResponseWriter, _ *http.Request) {
	f.mu.Lock()
	b := f.body
	f.mu.Unlock()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, b)
}
