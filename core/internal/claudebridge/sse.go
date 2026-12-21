// The answer of one request as an Anthropic Messages SSE stream (K54, Claude subscription card 2), which pi-ai
// parses like a keyed Anthropic provider. Native's stream_event lines already hold the upstream events, so they
// are re-emitted as they are; only the end of the message is decided here.
//
// Design: harness docs/v1.3.0/k54-claude-subscription-provider.md sections 1.5, 3.2, 3.7 and 4 card 2.
// Behaviour from the Hermes plugin claude-subscription-directsdk-experimental: directsdk.py L1336-1431 (event loop,
// keep-alive for events with nothing to show) and L155-161 (NATIVE_ERROR_STATUS).
package claudebridge

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

// Error is a request Claude Code did not answer.
type Error struct {
	Status   int    // the HTTP status it stands for: the API's own, else the one for Code, else 502
	Code     string // native's error code (authentication_failed, rate_limit, ...), empty if it gave none
	Message  string
	ResetsAt int64 // unix seconds when the plan window reopens, 0 unless native reported it as used up
}

func (e *Error) Error() string { return e.Message }

// nativeStatus is for the errors native answers without an upstream HTTP status.
var nativeStatus = map[string]int{
	"rate_limit": 429, "billing_error": 402, "authentication_failed": 401, "overloaded": 529, "server_error": 503,
}

// stripToolPrefixEvent maps a streamed tool_use name back to the bare name the agent runtime runs (cu19, Hermes
// offered_tool_name L583-L593). Only content_block_start of a tool_use whose name changes is re-encoded; every
// other event is returned byte for byte, and no offered tools means no change at all.
func stripToolPrefixEvent(raw []byte, offered map[string]bool) []byte {
	var ev struct {
		Type         string          `json:"type"`
		ContentBlock json.RawMessage `json:"content_block"`
	}
	if json.Unmarshal(raw, &ev) != nil || ev.Type != "content_block_start" || len(ev.ContentBlock) == 0 {
		return raw
	}
	var block map[string]json.RawMessage
	if json.Unmarshal(ev.ContentBlock, &block) != nil {
		return raw
	}
	var kind, name string
	if json.Unmarshal(block["type"], &kind) != nil || kind != "tool_use" {
		return raw
	}
	if json.Unmarshal(block["name"], &name) != nil {
		return raw
	}
	mapped := replyToolName(name, offered)
	if mapped == name {
		return raw
	}
	block["name"] = must(json.Marshal(mapped))
	var full map[string]json.RawMessage
	if json.Unmarshal(raw, &full) != nil {
		return raw
	}
	full["content_block"] = must(json.Marshal(block))
	return must(json.Marshal(full))
}

func writeEvent(w io.Writer, name string, data []byte) error {
	_, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", name, data)
	return err
}

// WriteSSE writes the answer of s to w and returns once native is gone. The answer is the first message native
// streams: its usage is the result's, or the message's own when native goes on to another generation (it re-sends
// a reply cut at max_tokens despite --max-turns 1), which is stopped there.
//
// A request native did not answer returns an *Error, or the context error if it was cancelled. Nothing is written
// before message_start, so an earlier *Error can still be sent as an HTTP status; a later one also ends the stream
// as an SSE error event.
func WriteSSE(w io.Writer, s *Stream) error {
	defer func() {
		s.stop()
		for range s.Events {
		}
		<-s.done
	}()
	var (
		started     bool
		delta, stop json.RawMessage // message_delta and message_stop, held until the usage is known
		stopReason  string
		code        string
		resetsAt    int64
	)
	finish := func() error {
		if err := writeEvent(w, "message_delta", delta); err != nil {
			return err
		}
		return writeEvent(w, "message_stop", stop)
	}
	for ev := range s.Events {
		// Fields of different line types; a line that has none of them leaves all empty.
		var line struct {
			Event json.RawMessage `json:"event"`
			Error string          `json:"error"`
			Limit struct {
				Status   string `json:"status"`
				ResetsAt int64  `json:"resetsAt"`
			} `json:"rate_limit_info"`
		}
		_ = json.Unmarshal(ev.Raw, &line)
		var event struct {
			Type  string `json:"type"`
			Delta struct {
				StopReason string `json:"stop_reason"`
			} `json:"delta"`
		}
		switch ev.Type {
		case "stream_event":
			_ = json.Unmarshal(line.Event, &event)
			if len(s.offered) > 0 {
				line.Event = stripToolPrefixEvent(line.Event, s.offered)
				_ = json.Unmarshal(line.Event, &event)
			}
		case "assistant":
			code = cmp.Or(line.Error, code)
		case "rate_limit_event":
			if line.Limit.Status == "rejected" {
				resetsAt = line.Limit.ResetsAt
			}
		}
		var err error
		switch event.Type {
		case "message_start", "content_block_start", "content_block_delta", "content_block_stop":
			if stop != nil { // native is generating again
				s.stop()
				return finish()
			}
			started = true
			err = writeEvent(w, event.Type, line.Event)
		case "message_delta":
			delta, stopReason = line.Event, event.Delta.StopReason
		case "message_stop":
			if delta == nil {
				break
			}
			stop = line.Event
			if stopReason == "max_tokens" { // native would now ask the model to resume
				s.stop()
				return finish()
			}
		default:
			if started {
				err = writeEvent(w, "ping", []byte(`{"type":"ping"}`))
			}
		}
		if err != nil {
			return err
		}
	}
	res, err := s.Wait()
	var failed *Error
	switch {
	case errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded):
		return err
	case err != nil:
		failed = &Error{Status: 502, Message: err.Error()}
	// A tool call ends the one allowed turn, which native reports as error_max_turns.
	case res.IsError && !(res.Subtype == "error_max_turns" && stopReason == "tool_use"):
		failed = &Error{Status: cmp.Or(res.APIErrorStatus, nativeStatus[code], 502), Code: code,
			Message: cmp.Or(res.Text, "claude: "+res.Subtype), ResetsAt: resetsAt}
	case stop == nil:
		failed = &Error{Status: 502, Message: "claude: the answer ended before it was complete"}
	default:
		var fields map[string]json.RawMessage
		_ = json.Unmarshal(delta, &fields) // delta parsed above
		fields["usage"] = res.Usage
		delta = must(json.Marshal(fields))
		return finish()
	}
	if started {
		body := map[string]any{"type": "error", "error": map[string]string{"type": cmp.Or(failed.Code, "api_error"), "message": failed.Message}}
		_ = writeEvent(w, "error", must(json.Marshal(body))) // the request has failed either way
	}
	return failed
}
