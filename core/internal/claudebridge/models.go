// The model list of the owner's Claude Code (v1.4.0 cu17b). Claude Code answers a control_request "initialize" with
// the models this sign-in may use, without a model call. Seen with 2.1.351 as the service's own account:
// docs/v1.4.0/cu17b/step1-system.log. Nothing here knows a model name: what Claude Code does not list is not listed.
package claudebridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

// ErrNoModels: Claude Code ran but gave no usable model list.
var ErrNoModels = errors.New("Claude Code did not answer with its model list")

// Model is one model Claude Code offers. ID is the full id native names, not its short alias.
type Model struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	SupportsEffort bool   `json:"supports_effort,omitempty"`
}

// ModelList is the GET /v1/models answer.
type ModelList struct {
	Object  string  `json:"object"`
	Version string  `json:"claude_code_version,omitempty"`
	Data    []Model `json:"data"`
}

const initializeRequest = `{"type":"control_request","request_id":"kheira-models","request":{"subtype":"initialize"}}` + "\n"

// modelsArgv is argv without a model, a prompt or a session: the list needs none of them.
var modelsArgv = []string{"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
	"--tools", "", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands",
	"--no-session-persistence", "--mcp-config", `{"mcpServers":{}}`}

// Models asks Claude Code which models it offers. It takes one of the four places and the same environment as Run, so
// the list is the one the service's own sign-in gets. The process is gone when Models returns.
func (b *Bridge) Models(ctx context.Context) (*ModelList, error) {
	path, err := b.acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { <-b.slots }()
	c, err := b.spawn(ctx, path, modelsArgv, 0)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrNoModels, err)
	}
	_, _ = c.stdin.Write([]byte(initializeRequest)) // a claude that is already gone shows as the end of its output
	list, err := readModels(c)
	werr := c.end()
	switch {
	case err == nil:
		return list, nil
	case ctx.Err() != nil:
		return nil, ctx.Err()
	}
	return nil, fmt.Errorf("%w: %v (exit: %v)%s", ErrNoModels, err, werr, c.stderr)
}

func readModels(c *child) (*ModelList, error) {
	for {
		ev, err := readEvent(c.out)
		if err == io.EOF {
			return nil, errors.New("it stopped before answering")
		}
		if err != nil {
			return nil, err
		}
		if ev.Type != "control_response" {
			continue
		}
		var answer struct {
			Response struct {
				Subtype  string
				Error    string
				Response struct {
					Version string `json:"claude_code_version"`
					Models  []struct {
						Value          string
						ResolvedModel  string
						DisplayName    string
						SupportsEffort bool
					}
				}
			}
		}
		if err := json.Unmarshal(ev.Raw, &answer); err != nil {
			return nil, err
		}
		if answer.Response.Subtype != "success" {
			return nil, fmt.Errorf("it refused: %s", answer.Response.Error)
		}
		list := &ModelList{Object: "list", Version: answer.Response.Response.Version, Data: []Model{}}
		at := map[string]int{}
		for _, m := range answer.Response.Response.Models {
			if m.ResolvedModel == "" {
				continue
			}
			i, seen := at[m.ResolvedModel]
			if !seen {
				i = len(list.Data)
				at[m.ResolvedModel] = i
				list.Data = append(list.Data, Model{ID: m.ResolvedModel, Name: m.ResolvedModel, SupportsEffort: m.SupportsEffort})
			}
			// "default" is native's own choice, the same model as a named row: it says nothing about which model it is
			if m.Value != "default" && m.DisplayName != "" && list.Data[i].Name == m.ResolvedModel {
				list.Data[i].Name = m.DisplayName + " (" + m.ResolvedModel + ")"
			}
		}
		if len(list.Data) == 0 {
			return nil, errors.New("the list is empty")
		}
		return list, nil
	}
}
