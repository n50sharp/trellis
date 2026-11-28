// R34 (v0.10.5): core-mediated restart handler (node.restart) with probation guard and ledger audit.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/supervisor"
)

// EventNodeRestart is the ledger event kind recorded for restart attempts and outcomes.
const EventNodeRestart = "node.restart"

type restartAuditPayload struct {
	Target  string `json:"target"`
	Node    string `json:"node,omitempty"`
	Outcome string `json:"outcome"`
	Reason  string `json:"reason,omitempty"`
	Detail  string `json:"detail,omitempty"`
}

// serveRestart wires node.restart onto srv using mgr (systemd / SCM + Task Scheduler),
// refusing restarts while an upgrade probation window is open and auditing every attempt.
func serveRestart(srv *api.Server, stateDir string, w *ledger.Writer, mgr supervisor.ServiceManager) {
	if srv == nil {
		return
	}
	if mgr == nil {
		mgr = supervisor.NewServiceManager(supervisor.ServiceManagerConfig{})
	}
	srv.Restart = newRestartHandler(srv, stateDir, w, mgr, time.Now)
}

func isLocalRestartNode(srv *api.Server, node string) bool {
	if node == "" {
		return true
	}
	if srv != nil && srv.NodeID != "" && node == srv.NodeID {
		return true
	}
	if srv != nil && strings.EqualFold(srv.Role, "overlord") && node == "overlord" {
		return true
	}
	return false
}

func newRestartHandler(srv *api.Server, stateDir string, w *ledger.Writer, mgr supervisor.ServiceManager, now func() time.Time) api.RestartFunc {
	if now == nil {
		now = time.Now
	}
	return func(ctx context.Context, principal string, p api.RestartParams) (api.RestartResult, error) {
		target, err := supervisor.ValidateRestartTarget(p.Target)
		if err != nil {
			return api.RestartResult{}, errs.New(errs.EBadRequest, err.Error())
		}
		node := strings.TrimSpace(p.Node)
		if !isLocalRestartNode(srv, node) {
			auditRestart(ctx, w, principal, restartAuditPayload{
				Target:  string(target),
				Node:    node,
				Outcome: "requested",
				Reason:  p.Reason,
			})
			if srv == nil || srv.RemoteRestart == nil {
				msg := fmt.Sprintf("remote restart of %s is not available on this node", node)
				auditRestart(ctx, w, principal, restartAuditPayload{
					Target:  string(target),
					Node:    node,
					Outcome: "failed",
					Reason:  p.Reason,
					Detail:  msg,
				})
				return api.RestartResult{}, errs.New(errs.EUnavailable, msg)
			}
			res, rerr := srv.RemoteRestart(ctx, node, string(target), principal, p.Reason)
			if rerr != nil {
				auditRestart(ctx, w, principal, restartAuditPayload{
					Target:  string(target),
					Node:    node,
					Outcome: "failed",
					Reason:  p.Reason,
					Detail:  rerr.Error(),
				})
				return api.RestartResult{}, rerr
			}
			return res, nil
		}

		if until, active, rerr := activeProbationWindow(stateDir, now()); rerr != nil {
			return api.RestartResult{}, errs.New(errs.EInternal, fmt.Sprintf("check probation state: %v", rerr))
		} else if active {
			msg := fmt.Sprintf("restart refused: upgrade probation is active until %s", until.UTC().Format(time.RFC3339))
			auditRestart(ctx, w, principal, restartAuditPayload{
				Target:  string(target),
				Node:    node,
				Outcome: "refused_probation",
				Reason:  p.Reason,
				Detail:  msg,
			})
			return api.RestartResult{}, errs.New(errs.EConflict, msg)
		}

		auditRestart(ctx, w, principal, restartAuditPayload{
			Target:  string(target),
			Node:    node,
			Outcome: "requested",
			Reason:  p.Reason,
		})

		if err := mgr.Restart(ctx, target); err != nil {
			auditRestart(ctx, w, principal, restartAuditPayload{
				Target:  string(target),
				Node:    node,
				Outcome: "failed",
				Reason:  p.Reason,
				Detail:  err.Error(),
			})
			return api.RestartResult{}, errs.New(errs.EUnavailable, fmt.Sprintf("restart %s failed: %v", target, err))
		}

		msg := "Restarting agents (aux)."
		if target == supervisor.RestartTargetAll {
			msg = "Restarting Trellis (core + aux)."
		}
		return api.RestartResult{
			OK:      true,
			Target:  string(target),
			Node:    node,
			Message: msg,
		}, nil
	}
}

func activeProbationWindow(stateDir string, now time.Time) (time.Time, bool, error) {
	if stateDir == "" {
		return time.Time{}, false, nil
	}
	root := filepath.Dir(filepath.Clean(stateDir))
	st, err := release.ReadStatus(root)
	if err != nil {
		if os.IsNotExist(err) {
			return time.Time{}, false, nil
		}
		return time.Time{}, false, err
	}
	if st.ProbationUntil != nil && now.Before(*st.ProbationUntil) {
		return *st.ProbationUntil, true, nil
	}
	return time.Time{}, false, nil
}

func auditRestart(ctx context.Context, w *ledger.Writer, principal string, payload restartAuditPayload) {
	if w == nil {
		return
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	if principal == "" {
		principal = "core"
	}
	_, _ = w.Append(ctx, []ledger.Event{{
		Kind:        EventNodeRestart,
		Principal:   principal,
		Sensitivity: ledger.SensitivityInternal,
		Payload:     raw,
	}})
}
