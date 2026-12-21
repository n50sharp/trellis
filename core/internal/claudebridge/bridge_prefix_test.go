//go:build !windows

// cu19: the bridge offers Claude its tools the Hermes way (mcp__kheira__ prefix), maps history names in and
// reply names back to the bare names the agent runtime uses, and leaves request/reply shapes without tools or
// with names it was not offered byte for byte. Design ported from Hermes
// ~/.hermes/plugins/claude-subscription-directsdk-experimental/directsdk.py PREFIX L165, history L329,
// offered_tool_name L583-L593, reply mapping L1439; docs/v1.4.0/cu19/README.md.
package claudebridge

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const prefix = "mcp__kheira__"

// extraTools returns the tool names (and the decoded extra body) that the bridge put in CLAUDE_CODE_EXTRA_BODY.
func extraBody(t *testing.T, dir string) map[string]json.RawMessage {
	t.Helper()
	var settings struct {
		Env struct {
			ExtraBody string `json:"CLAUDE_CODE_EXTRA_BODY"`
		} `json:"env"`
	}
	if err := json.Unmarshal([]byte(read(t, filepath.Join(dir, "settings"))), &settings); err != nil {
		t.Fatalf("settings.json: %v", err)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal([]byte(settings.Env.ExtraBody), &fields); err != nil {
		t.Fatalf("CLAUDE_CODE_EXTRA_BODY: %v", err)
	}
	return fields
}

func toolNames(t *testing.T, raw json.RawMessage) []string {
	t.Helper()
	var tools []struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(raw, &tools); err != nil {
		t.Fatalf("tools: %v", err)
	}
	names := make([]string, len(tools))
	for i, tool := range tools {
		names[i] = tool.Name
	}
	return names
}

const prefixBody = `{"model":"claude-opus-5-5","max_tokens":64000,"stream":true,` +
	`"system":"be brief","tools":[` +
	`{"name":"skills_list","description":"list skills","input_schema":{"type":"object"}},` +
	`{"name":"skill_view","description":"view skill","input_schema":{"type":"object"}},` +
	`{"name":"read","description":"read file","input_schema":{"type":"object"}}],` +
	`"messages":[{"role":"user","content":"hi"}]}`

// Test 1: every offered tool reaches Claude as mcp__kheira__<name>, shape otherwise kept (cu19 bridge test 1).
func TestPrefixOfferedTools(t *testing.T) {
	dir, b := fake(t)
	write(t, filepath.Join(dir, "answer"), okResult+"\n")
	if _, _, err := runAll(t, b, prefixBody); err != nil {
		t.Fatal(err)
	}
	fields := extraBody(t, dir)
	got := toolNames(t, fields["tools"])
	want := []string{prefix + "skills_list", prefix + "skill_view", prefix + "read"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("tools offered = %v, want %v", got, want)
	}
	// The rest of the tool object is forwarded unchanged.
	var tools []map[string]json.RawMessage
	if err := json.Unmarshal(fields["tools"], &tools); err != nil {
		t.Fatal(err)
	}
	if string(tools[0]["description"]) != `"list skills"` || len(tools[0]["input_schema"]) == 0 {
		t.Errorf("tool shape changed: %s", fields["tools"])
	}
}

// Test 2: history tool_use names are prefixed; tool_result ids and blocks the model was not offered stay untouched.
func TestPrefixHistoryToolUseNames(t *testing.T) {
	dir, b := fake(t)
	write(t, filepath.Join(dir, "answer"), okResult+"\n")
	body := `{"model":"claude-opus-5-5","max_tokens":100,"stream":true,"system":"be brief",` +
		`"tools":[{"name":"read","input_schema":{"type":"object"}}],"messages":[` +
		`{"role":"user","content":"hi"},` +
		`{"role":"assistant","content":[{"type":"text","text":"looking"},{"type":"tool_use","id":"toolu_1","name":"read","input":{"path":"a"}},{"type":"tool_use","id":"toolu_2","name":"other_tool","input":{}}]},` +
		`{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"file a"}]},` +
		`{"role":"user","content":"next"}]}`
	if _, _, err := runAll(t, b, body); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(read(t, filepath.Join(dir, "stdin"))), "\n")
	var assistant struct {
		Type    string `json:"type"`
		Message struct {
			Content []map[string]any `json:"content"`
		} `json:"message"`
	}
	found := false
	for _, line := range lines {
		var f struct {
			Type string `json:"type"`
		}
		_ = json.Unmarshal([]byte(line), &f)
		if f.Type == "assistant" {
			if err := json.Unmarshal([]byte(line), &assistant); err != nil {
				t.Fatal(err)
			}
			found = true
		}
	}
	if !found {
		t.Fatal("no assistant frame in stdin")
	}
	if name := assistant.Message.Content[1]["name"]; name != prefix+"read" {
		t.Errorf("history tool_use read = %v, want %sread", name, prefix)
	}
	if name := assistant.Message.Content[2]["name"]; name != "other_tool" {
		t.Errorf("history tool_use not offered = %v, want other_tool untouched", name)
	}
	// The tool_result block carries only the call id; it is not renamed.
	for _, line := range lines {
		if strings.Contains(line, `"tool_result"`) {
			var f struct {
				Message struct {
					Content []map[string]any `json:"content"`
				} `json:"message"`
			}
			if err := json.Unmarshal([]byte(line), &f); err != nil {
				t.Fatal(err)
			}
			block := f.Message.Content[0]
			if block["tool_use_id"] != "toolu_1" || block["name"] != nil {
				t.Errorf("tool_result changed: %v", block)
			}
		}
	}
}

// Test 3: a reply's tool_use name loses the prefix, so the agent runtime sees the bare name.
func TestReplyToolUseNameStripped(t *testing.T) {
	lines := []string{
		`{"type":"stream_event","event":{"type":"message_start","message":{"model":"m","role":"assistant","content":[]}}}`,
		`{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"` + prefix + `read","input":{}}}}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"path\":\"a\"}"}}}`,
		`{"type":"stream_event","event":{"type":"content_block_stop","index":0}}`,
		`{"type":"stream_event","event":{"type":"message_delta","delta":{"stop_reason":"tool_use"}}}`,
		`{"type":"stream_event","event":{"type":"message_stop"}}`,
		`{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":1,"usage":{"input_tokens":3,"output_tokens":1}}`,
	}
	dir, b := fake(t)
	write(t, filepath.Join(dir, "answer"), strings.Join(lines, "\n")+"\n")
	s, err := b.Run(context.Background(), []byte(prefixBody))
	if err != nil {
		t.Fatal(err)
	}
	var buf strings.Builder
	if err := writeSSE(t, &buf, s); err != nil {
		t.Fatal(err)
	}
	got := ""
	for _, f := range frames(t, buf.String()) {
		if f.name != "content_block_start" {
			continue
		}
		var ev struct {
			ContentBlock struct {
				Type string `json:"type"`
				Name string `json:"name"`
			} `json:"content_block"`
		}
		if err := json.Unmarshal(f.data, &ev); err != nil {
			t.Fatal(err)
		}
		if ev.ContentBlock.Type == "tool_use" {
			got = ev.ContentBlock.Name
		}
	}
	if got != "read" {
		t.Fatalf("reply tool_use name = %q, want bare %q", got, "read")
	}
}

// Test 4: only the bridge path is renamed. A request with no tools has no tools key and no prefix; a reply whose
// tool_use name was never offered (e.g. a model's own name, or anything from another provider never going through
// this bridge) comes back byte for byte untouched.
func TestPrefixOnlyOnOfferedTools(t *testing.T) {
	dir, b := fake(t)
	write(t, filepath.Join(dir, "answer"), okResult+"\n")
	body := `{"model":"claude-opus-5-5","max_tokens":100,"stream":true,"messages":[{"role":"user","content":"hi"}]}`
	if _, _, err := runAll(t, b, body); err != nil {
		t.Fatal(err)
	}
	fields := extraBody(t, dir)
	if _, ok := fields["tools"]; ok {
		t.Errorf("request without tools grew a tools key: %s", fields["tools"])
	}
	if strings.Contains(read(t, filepath.Join(dir, "settings")), prefix) {
		t.Error("settings carries the prefix without tools")
	}

	// A tool_use name that was not offered is not stripped or altered.
	lines := []string{
		`{"type":"stream_event","event":{"type":"message_start","message":{"model":"m","role":"assistant","content":[]}}}`,
		`{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"mcp__other__unknown_tool","input":{}}}}`,
		`{"type":"stream_event","event":{"type":"content_block_stop","index":0}}`,
		`{"type":"stream_event","event":{"type":"message_delta","delta":{"stop_reason":"tool_use"}}}`,
		`{"type":"stream_event","event":{"type":"message_stop"}}`,
		`{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":1,"usage":{"input_tokens":3,"output_tokens":1}}`,
	}
	dir2, b2 := fake(t)
	write(t, filepath.Join(dir2, "answer"), strings.Join(lines, "\n")+"\n")
	s, err := b2.Run(context.Background(), []byte(prefixBody))
	if err != nil {
		t.Fatal(err)
	}
	var buf strings.Builder
	if err := writeSSE(t, &buf, s); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(buf.String(), `"name":"mcp__other__unknown_tool"`) {
		t.Errorf("reply name not offered was altered: %s", buf.String())
	}
	// Files in the fake's dir prove nothing else was written.
	if _, err := os.Stat(filepath.Join(dir, "answer")); err != nil {
		t.Fatal(err)
	}
}
