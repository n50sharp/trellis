// R34 (v0.10.5): Overlord front door /ops/restart (main machine or chosen minion).
package fleetd

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/registry"
)

// RestartHandler executes a local node restart (checking probation, auditing, and invoking supervisor.ServiceManager).
type RestartHandler func(ctx context.Context, target, principal, reason string) (RestartResponse, error)

// MinionRestartSender forwards a restart request to an active minion node.
type MinionRestartSender func(ctx context.Context, n registry.Node, target, principal, reason string) error

// RestartResponse is returned by GET/POST /ops/restart.
type RestartResponse struct {
	OK      bool   `json:"ok"`
	Target  string `json:"target"`
	Node    string `json:"node,omitempty"`
	Message string `json:"message"`
}

// RestartNodeInfo describes a node selectable in the Operation page Restart dialog.
type RestartNodeInfo struct {
	NodeID string `json:"node_id"`
	Host   string `json:"host"`
	State  string `json:"state"`
}

var (
	frontdoorRestarts    sync.Map // *Runtime -> RestartHandler
	minionRestartSenders sync.Map // *Runtime -> MinionRestartSender
)

// RegisterRestart binds the local restart handler for r (overlord /ops/restart and minion node.restart receiver).
func RegisterRestart(r *Runtime, fn RestartHandler) {
	if r == nil || fn == nil {
		return
	}
	frontdoorRestarts.Store(r, fn)
	r.mu.Lock()
	if r.handlers == nil {
		r.handlers = make(map[string]fleet.KindHandler)
	}
	r.mu.Unlock()
	r.OnKind("node.restart", r.handleMinionRestart)
}

func (r *Runtime) handleMinionRestart(env envelope.Envelope, _ fleet.Msg) error {
	var p struct {
		Target string `json:"target"`
		Reason string `json:"reason"`
		By     string `json:"by"`
	}
	if err := json.Unmarshal(env.Payload, &p); err != nil {
		return err
	}
	target := strings.TrimSpace(strings.ToLower(p.Target))
	if target != "aux" && target != "all" {
		return errs.New(errs.EBadRequest, "node.restart: target must be aux or all")
	}
	v, exists := frontdoorRestarts.Load(r)
	if !exists {
		r.cfg.Logf("fleetd: node.restart: restart is not configured on this node")
		return nil
	}
	principal := strings.TrimSpace(p.By)
	if principal == "" {
		principal = "overlord"
	}
	if _, err := v.(RestartHandler)(context.Background(), target, principal, p.Reason); err != nil {
		r.cfg.Logf("fleetd: node.restart target=%s refused/failed: %v", target, err)
	}
	return nil
}

// RegisterMinionRestartSender overrides how r forwards restarts to a minion (used in tests).
func RegisterMinionRestartSender(r *Runtime, fn MinionRestartSender) {
	if r == nil || fn == nil {
		return
	}
	minionRestartSenders.Store(r, fn)
}

// RestartNode restarts the local node (when node is empty, "overlord", or self) or forwards
// a node.restart command to the named active minion.
func (r *Runtime) RestartNode(ctx context.Context, node, target, principal, reason string) (RestartResponse, error) {
	target = strings.TrimSpace(strings.ToLower(target))
	if target != "aux" && target != "all" {
		return RestartResponse{}, errs.New(errs.EBadRequest, "restart: target must be aux or all")
	}
	node = strings.TrimSpace(node)
	if node == "" || node == "overlord" || (r.node != nil && node == r.node.Self().NodeKey) {
		v, exists := frontdoorRestarts.Load(r)
		if !exists {
			return RestartResponse{}, errs.New(errs.EUnavailable, "restart is not configured on this node")
		}
		return v.(RestartHandler)(ctx, target, principal, reason)
	}

	if r.reg == nil {
		return RestartResponse{}, errs.New(errs.EUnavailable, "fleet registry is not available")
	}
	list, err := r.reg.List(ctx)
	if err != nil {
		return RestartResponse{}, err
	}
	var found *registry.Node
	for i := range list {
		if list[i].NodeID == node {
			found = &list[i]
			break
		}
	}
	if found == nil {
		return RestartResponse{}, errs.New(errs.ENotFound, "unknown minion "+node)
	}
	if found.State != registry.StateActive {
		return RestartResponse{}, errs.New(errs.EConflict, "minion "+node+" is "+found.State+", not active")
	}

	if v, exists := minionRestartSenders.Load(r); exists {
		if err := v.(MinionRestartSender)(ctx, *found, target, principal, reason); err != nil {
			return RestartResponse{}, err
		}
	} else if r.Link() == nil {
		return RestartResponse{}, errs.New(errs.EUnavailable, "fleet link is not active")
	} else if err := r.Link().SendTo("node.restart", found.NodeID, map[string]string{
		"target": target,
		"reason": reason,
		"by":     principal,
	}); err != nil {
		return RestartResponse{}, err
	}

	label := found.Host
	if label == "" {
		label = found.NodeID
	}
	return RestartResponse{
		OK:      true,
		Target:  target,
		Node:    found.NodeID,
		Message: "Restarting " + target + " on " + label + ".",
	}, nil
}

func (r *Runtime) restartRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /ops/restart", func(w http.ResponseWriter, q *http.Request) {
		if _, ok := r.missionOwner(w, q); !ok {
			return
		}
		nodes := []RestartNodeInfo{}
		if r.reg != nil {
			if list, err := r.reg.List(q.Context()); err == nil {
				for _, n := range list {
					if n.State == registry.StateActive {
						nodes = append(nodes, RestartNodeInfo{NodeID: n.NodeID, Host: n.Host, State: n.State})
					}
				}
			}
		}
		selfID := ""
		if r.node != nil {
			selfID = r.node.Self().NodeKey
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"self_node_id": selfID,
			"nodes":        nodes,
		})
	})

	mux.HandleFunc("POST /ops/restart", func(w http.ResponseWriter, q *http.Request) {
		login, ok := r.missionOwner(w, q)
		if !ok {
			return
		}
		var in struct {
			Target string `json:"target"`
			Node   string `json:"node,omitempty"`
			Reason string `json:"reason,omitempty"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, q.Body, 4<<10)).Decode(&in); err != nil && !errors.Is(err, io.EOF) {
			canvasErr(w, errs.New(errs.EBadRequest, "restart: bad JSON body"))
			return
		}
		res, err := r.RestartNode(q.Context(), in.Node, in.Target, "human:"+login, in.Reason)
		if err != nil {
			canvasErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, res)
	})
}
