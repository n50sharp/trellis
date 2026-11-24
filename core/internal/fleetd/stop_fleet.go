// Fleet stop (specs/010-ops-setup/spec.md design decision 3, scenario 5; tasks.md "HTTP shapes"; card T122):
// stop.set / stop.clear scope "fleet" and /ops/stop fan-out on the overlord.
package fleetd

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/heartbeat"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
)

// FleetStopNode is one active minion's send result recorded for /ops/stop.
type FleetStopNode struct {
	NodeID string `json:"node_id"`
	Host   string `json:"host"`
	Sent   bool   `json:"sent"`
	Error  string `json:"error,omitempty"`
}

// FleetStopStatus is the /ops/stop response payload.
type FleetStopStatus struct {
	Stopped      bool            `json:"stopped"`
	By           string          `json:"by,omitempty"`
	At           string          `json:"at,omitempty"`
	KillInflight bool            `json:"kill_inflight"`
	Local        bool            `json:"local"`
	Nodes        []FleetStopNode `json:"nodes"`
}

type fleetStopState struct {
	mu sync.Mutex
	st FleetStopStatus
}

var fleetStops sync.Map // *Runtime -> *fleetStopState

func (r *Runtime) fleetStop() *fleetStopState {
	v, _ := fleetStops.LoadOrStore(r, &fleetStopState{})
	return v.(*fleetStopState)
}

func (r *Runtime) fleetStopStatus() FleetStopStatus {
	fs := r.fleetStop()
	fs.mu.Lock()
	out := fs.st
	out.Nodes = slices.Clone(fs.st.Nodes)
	fs.mu.Unlock()
	if out.Nodes == nil {
		out.Nodes = []FleetStopNode{}
	}
	if r.cfg.Stop != nil {
		if st, err := r.cfg.Stop.Status(); err == nil {
			out.Local = st.Local
		}
	}
	return out
}

// StopFleet stops (set) or resumes (!set) the overlord and every active minion on behalf of principal.
func (r *Runtime) StopFleet(ctx context.Context, principal string, set, killInflight bool) error {
	_, fatalErr, sendErr := r.stopFleet(ctx, principal, set, killInflight)
	return errors.Join(fatalErr, sendErr)
}

func (r *Runtime) stopFleet(ctx context.Context, principal string, set, killInflight bool) (FleetStopStatus, error, error) {
	if (r.cfg.Role != "" && r.cfg.Role != realm.RoleOverlord) || r.reg == nil || r.Link() == nil {
		return FleetStopStatus{}, errs.New(errs.EUnavailable, "fleetd: fleet stop requires an active overlord link"), nil
	}
	if r.ov != nil && !r.ov.Active() {
		return FleetStopStatus{}, errs.New(errs.EConflict, errNotActive.Error()), nil
	}
	if strings.TrimSpace(principal) == "" {
		principal = "admin"
	}
	nodes, err := r.reg.List(ctx)
	if err != nil {
		return FleetStopStatus{}, err, nil
	}
	var joined []error
	if r.cfg.Stop != nil {
		if set {
			err = r.cfg.Stop.Set(ctx, principal, killInflight)
		} else {
			err = r.cfg.Stop.Clear(ctx, principal)
		}
		if err != nil {
			joined = append(joined, err)
		}
	}
	kind, reason := "node.resume", "owner resume by "+principal
	if set {
		kind, reason = "node.pause", "owner stop by "+principal
		if killInflight {
			kind = "node.kill"
		}
	}
	payload := map[string]string{"reason": reason}
	results := make([]FleetStopNode, 0, len(nodes))
	for _, n := range nodes {
		if n.State != registry.StateActive {
			continue
		}
		err := r.sendStopToNode(ctx, n, kind, payload)
		row := FleetStopNode{NodeID: n.NodeID, Host: n.Host, Sent: err == nil}
		if err != nil {
			row.Error = err.Error()
			joined = append(joined, fmt.Errorf("%s: %w", n.NodeID, err))
		}
		results = append(results, row)
	}
	fs := r.fleetStop()
	fs.mu.Lock()
	fs.st = FleetStopStatus{Stopped: set, Nodes: results}
	if set {
		fs.st.By, fs.st.At, fs.st.KillInflight = principal, time.Now().UTC().Format(time.RFC3339Nano), killInflight
	}
	fs.mu.Unlock()
	return r.fleetStopStatus(), nil, errors.Join(joined...)
}

func (r *Runtime) sendStopToNode(ctx context.Context, n registry.Node, kind string, payload map[string]string) error {
	if !slices.Contains(n.Scopes, "pause_kill") {
		return errs.New(errs.EForbidden, "fleetd: node "+n.NodeID+" lacks scope pause_kill")
	}
	if r.ovd != nil {
		if err := r.ensureNode(ctx, n.NodeID); err != nil {
			return err
		}
	}
	if err := r.Link().SendTo(kind, n.NodeID, payload); err != nil {
		return err
	}
	if tr := r.tracker.Load(); tr != nil {
		if st, ok := tr.State(n.NodeID); ok && st.State == heartbeat.StateUnhealthy {
			return errs.New(errs.EUnavailable, "node "+n.NodeID+" is offline")
		}
	}
	return nil
}
