// Pane config, serve wiring and tunnel factory (spec 008 T096,
// design decisions 2-4, 6; docs/spec/05-design.md 2.2, 10.1-10.8).
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/live"
	"trellis.dev/core/internal/pane"
	"trellis.dev/core/internal/proc"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/release"
)

const defaultCanvasAuxPipe = `\\.\pipe\trellis-canvas`

func loadPaneConfig(path string) (paneConfig, error) {
	data, err := budget.ReadCore(path)
	if err != nil {
		return paneConfig{}, err
	}
	return parsePaneConfig(data)
}

func parsePaneConfig(data []byte) (paneConfig, error) {
	return paneTable(budget.ParseCore(data))
}

func paneTable(doc budget.CoreDoc) (paneConfig, error) {
	var c paneConfig
	nonNeg := func(e budget.CoreEntry) (int, error) {
		n, err := e.Int()
		if err != nil || n < 0 {
			return 0, fmt.Errorf("want non-negative int, got %v", e.Value)
		}
		return n, nil
	}
	err := doc.Each("pane", "[pane] ", func(e budget.CoreEntry) (err error) {
		switch e.Key {
		case "enabled":
			c.Enabled, err = e.Bool()
		case "chromium_path":
			c.Browser, err = e.Str()
		case "chromium_sha256":
			c.BrowserSHA256, err = e.Str()
		case "replay_days":
			c.ReplayDays, err = nonNeg(e)
		case "replay_irreversible_days":
			c.ReplayIrreversibleDays, err = nonNeg(e)
		case "replay_max_gb":
			c.ReplayMaxGB, err = nonNeg(e)
		default:
			err = fmt.Errorf("unknown key %q", e.Key)
		}
		return err
	})
	if err != nil {
		return paneConfig{}, err
	}
	if c.Enabled {
		if strings.TrimSpace(c.Browser) == "" {
			return paneConfig{}, errs.New(errs.E_BAD_REQUEST, "core config: [pane] enabled requires chromium_path")
		}
		h := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(c.BrowserSHA256)), "sha256:")
		if raw, err := hex.DecodeString(h); err != nil || len(raw) != sha256.Size {
			return paneConfig{}, errs.New(errs.E_BAD_REQUEST, "core config: [pane] enabled requires valid chromium_sha256")
		}
	}
	return c, nil
}

func newPaneTunnel(agent, paneID string, port int, pol egress.Decider, aud *egress.TunnelAudit) (*egress.Tunnel, string, error) {
	var b [24]byte
	if _, err := rand.Read(b[:]); err != nil {
		return nil, "", err
	}
	tok := hex.EncodeToString(b[:])
	tun := &egress.Tunnel{Agent: agent, PaneID: paneID, Port: port, Token: tok, Policy: pol, Audit: aud}
	return tun, tok, tun.Start()
}

// paneTunnelHook starts one loopback CONNECT tunnel per pane on an ephemeral port, under the
// egress policy and audit path; bind sets its PaneID to the launch id (e2e008).
func paneTunnelHook(pol egress.Decider, aud *egress.TunnelAudit) func(agent, origin string) (int, string, func(string), func(), error) {
	return func(agent, _ string) (int, string, func(string), func(), error) {
		tun, tok, err := newPaneTunnel(agent, "", 0, pol, aud)
		if err != nil {
			return 0, "", nil, nil, err
		}
		return tun.Port, tok, tun.SetPaneID, func() { _ = tun.Close() }, nil
	}
}

// paneLiveConfig takes the live realm identity from the fleet runtime: the realm id, epoch and the
// pinned realm key (sender = its fingerprint); the overlord also signs with the realm key from its state dir.
// nil when there is no fleet runtime or no realm yet (servePane then skips the live service).
func paneLiveConfig(rt *fleetd.Runtime, role, nodeID, stateDir string) *live.Config {
	if rt == nil {
		return nil
	}
	st := rt.RealmStatus()
	if st.Role != "" { // the fleet's role from state; the serve --role flag is empty on an installed node (e2e008)
		role = st.Role
	}
	pub, err := hex.DecodeString(st.RealmPub)
	if st.RealmID == "" || err != nil || len(pub) != ed25519.PublicKeySize {
		return nil
	}
	pins := envelope.Pins{Realm: st.RealmID, Senders: map[string]ed25519.PublicKey{realm.KeyFingerprint(pub): pub}}
	cfg := &live.Config{Role: role, NodeID: nodeID, Realm: st.RealmID,
		Epoch: func() int64 { return rt.RealmStatus().Epoch },
		// Fleet pins (minion sender keys on the overlord) plus the realm key fingerprint the live path signs with.
		Pins: func() envelope.Pins {
			p := rt.LivePins()
			if p.Realm == "" {
				return pins
			}
			if p.Senders == nil {
				p.Senders = map[string]ed25519.PublicKey{}
			} else {
				p.Senders = maps.Clone(p.Senders)
			}
			p.Senders[realm.KeyFingerprint(pub)] = pub
			return p
		}}
	if id, key := rt.LiveNode(); id != "" && len(key) == ed25519.PrivateKeySize { // minion: its fleet identity
		cfg.NodeID, cfg.NodeKey = id, key
	}
	// A minion that joined quarantined has no fleet node id yet: the live service asks again on every publish.
	cfg.Node = rt.LiveNode
	if b, err := os.ReadFile(filepath.Join(stateDir, realm.Dir, realm.RealmKeyFile)); err == nil {
		if seed, err := hex.DecodeString(strings.TrimSpace(string(b))); err == nil && len(seed) == ed25519.SeedSize {
			cfg.RealmKey = ed25519.NewKeyFromSeed(seed)
		}
	}
	return cfg
}

func servePane(srv *api.Server, procSvc *proc.Service, eg *egress.Handler, fleetRT *fleetd.Runtime, brokerSvc *broker.Service,
	liveCfg *live.Config, core coreConfig, configPath, auxSocket string) (*live.Service, paneConfig, error) {
	if core.PaneErr != nil { // a bad [pane] table leaves the whole app-control slice off
		return nil, paneConfig{}, core.PaneErr
	}
	pc, fc := core.Pane, core.Fleet
	pc.OwnerLogin = fc.OwnerLogin
	var err error
	if procSvc != nil {
		procSvc.SetPaneConfig(pane.Config{Enabled: pc.Enabled, ChromiumPath: pc.Browser, ChromiumSHA256: pc.BrowserSHA256})
		if pc.Enabled && srv != nil {
			procSvc.RegisterPaneCDP(srv)
		}
		if pc.Enabled && eg != nil {
			procSvc.PaneTunnel = paneTunnelHook(eg.Policy, eg.TunnelAudit())
		}
	}
	var lv *live.Service
	// The overlord drives panes it does not host: its canvas (owner login set) needs the live service for
	// lease, input and frames even when its own [pane] is off (e2e008 S04-S06 panicked on a nil Live).
	canvasOV := fleetRT != nil && srv != nil && strings.EqualFold(srv.Role, "overlord") && fc.OwnerLogin != ""
	if (pc.Enabled || canvasOV) && liveCfg != nil && srv != nil {
		if liveCfg.Logf == nil {
			liveCfg.Logf = srv.Logf
		}
		if brokerSvc != nil && liveCfg.Approve == nil {
			liveCfg.Approve = func(ctx context.Context, approver, id string, approve bool, reason string) ([]byte, error) {
				v, err := brokerSvc.Show(ctx, id)
				if err == nil && v.Op != broker.OpAppAct {
					err = errs.New(errs.E_FORBIDDEN, "canvas: only app.act approvals")
				}
				if err != nil {
					return nil, err
				}
				t, err := brokerSvc.Decide(ctx, approver, id, approve, reason)
				if err != nil {
					return nil, err
				}
				return json.Marshal(t)
			}
		}
		if lv, err = live.New(*liveCfg); err != nil {
			return nil, paneConfig{}, err
		}
		srv.RegisterLive(lv)
		if fleetRT != nil { // the live channel rides the fleet NATS link (e2e008: it never got a bus)
			fleetRT.OnNATS(lv.SetConn)
		}
	}
	// Every overlord mounts the canvas state, owner or not: the first-run setup page needs the
	// config path and get dir before an owner exists; the canvas gates already refuse an empty owner.
	if fleetRT != nil && srv != nil && strings.EqualFold(srv.Role, "overlord") {
		if strings.TrimSpace(auxSocket) == "" {
			auxSocket = release.SystemPlaces(srv.Tail.StateDir).CanvasSocket()
			if runtime.GOOS == "windows" { // aux's own Windows default (auxiliary/packages/canvas/src/server/config.ts)
				auxSocket = defaultCanvasAuxPipe
			}
		}
		c := fleetd.Canvas{OwnerLogin: fc.OwnerLogin, AuxSocket: auxSocket, ConfigPath: configPath, GetDir: fc.GetDir}
		if lv != nil {
			c.Live = lv
		}
		if brokerSvc != nil {
			c.Approvals = brokerSvc
		}
		fleetRT.SetCanvas(c)
	}
	return lv, pc, nil
}
