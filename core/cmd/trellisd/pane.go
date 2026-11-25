// Pane config, serve wiring, tunnel factory, and `trellisd pane list` (spec 008 T096,
// design decisions 2-4, 6; docs/spec/05-design.md 2.2, 10.1-10.8).
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"text/tabwriter"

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
)

const defaultCanvasAuxSocket = "/run/trellis/aux/canvas.sock"

const defaultCanvasAuxPipe = `\\.\pipe\trellis-canvas`

func loadPaneConfig(path string) (paneConfig, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return paneConfig{}, nil
	}
	if err != nil {
		return paneConfig{}, fmt.Errorf("read core config %q: %w", path, err)
	}
	return parsePaneConfig(data)
}

func parsePaneConfig(data []byte) (paneConfig, error) {
	var c paneConfig
	sec := ""
	unq := func(s string) (string, error) {
		if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
			return strconv.Unquote(s)
		}
		return "", fmt.Errorf("expected quoted string, got %q", s)
	}
	nonNeg := func(s string) (int, error) {
		n, err := strconv.Atoi(s)
		if err != nil || n < 0 {
			return 0, fmt.Errorf("want non-negative int, got %q", s)
		}
		return n, nil
	}
	for i, raw := range strings.Split(string(data), "\n") {
		if idx := strings.IndexByte(raw, '#'); idx >= 0 && !strings.Contains(raw[:idx], `"`) {
			raw = raw[:idx]
		}
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			sec = strings.TrimSpace(line[1 : len(line)-1])
			continue
		}
		if sec != "pane" {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		var err error
		switch k {
		case "enabled":
			c.Enabled, err = strconv.ParseBool(v)
		case "chromium_path":
			c.Browser, err = unq(v)
		case "chromium_sha256":
			c.BrowserSHA256, err = unq(v)
		case "replay_days":
			c.ReplayDays, err = nonNeg(v)
		case "replay_irreversible_days":
			c.ReplayIrreversibleDays, err = nonNeg(v)
		case "replay_max_gb":
			c.ReplayMaxGB, err = nonNeg(v)
		default:
			err = fmt.Errorf("unknown key %q", k)
			if !ok {
				err = fmt.Errorf("expected key = value")
			}
		}
		if err != nil {
			return paneConfig{}, errs.New(errs.EBadRequest, fmt.Sprintf("core config line %d: [pane] %v", i+1, err))
		}
	}
	if c.Enabled {
		if strings.TrimSpace(c.Browser) == "" {
			return paneConfig{}, errs.New(errs.EBadRequest, "core config: [pane] enabled requires chromium_path")
		}
		h := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(c.BrowserSHA256)), "sha256:")
		if raw, err := hex.DecodeString(h); err != nil || len(raw) != sha256.Size {
			return paneConfig{}, errs.New(errs.EBadRequest, "core config: [pane] enabled requires valid chromium_sha256")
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
	liveCfg *live.Config, configPath, auxSocket string) (*live.Service, paneConfig, error) {
	pc, err := loadPaneConfig(configPath)
	if err != nil {
		return nil, paneConfig{}, err
	}
	fc, err := budget.LoadFleetConfig(configPath)
	if err != nil {
		return nil, paneConfig{}, err
	}
	pc.OwnerLogin = fc.OwnerLogin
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
					err = errs.New(errs.EForbidden, "canvas: only app.act approvals")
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
	// Every overlord mounts the canvas state, owner or not (spec 010 T121): the first-run setup page needs the
	// config path and get dir before an owner exists; the canvas gates already refuse an empty owner.
	if fleetRT != nil && srv != nil && strings.EqualFold(srv.Role, "overlord") {
		if strings.TrimSpace(auxSocket) == "" {
			auxSocket = defaultCanvasAuxSocket
			if runtime.GOOS == "windows" { // aux's own Windows default (aux/packages/canvas/src/server/config.ts)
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

func runPaneCmd(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 || args[0] != "list" {
		fmt.Fprintln(stderr, "usage: trellisd pane list [--json] [--admin-socket <path>|--admin-pipe <name>]")
		return 2
	}
	fs := flag.NewFlagSet("pane list", flag.ContinueOnError)
	fs.SetOutput(stderr)
	adm := addAdminFlags(fs)
	asJSON := fs.Bool("json", false, "print JSON")
	if err := fs.Parse(args[1:]); err != nil || fs.NArg() != 0 {
		return 2
	}
	ep, _, err := adminEndpoint(*adm.socket, *adm.pipe)
	if err != nil || ep == "" {
		fmt.Fprintf(stderr, "trellisd pane list: admin endpoint unavailable: %v\n", err)
		return 1
	}
	sock, pipe := ep, ""
	if runtime.GOOS == "windows" {
		sock, pipe = "", ep
	}
	var res proc.ListResult
	if err := callCoreRPC(sock, pipe, "proc.list", proc.ListParams{Filter: proc.ListFilter{Kind: proc.KindPane}}, &res); err != nil {
		fmt.Fprintf(stderr, "trellisd pane list: %v\n", err)
		return 1
	}
	if *asJSON {
		return writeJSONOut(stdout, stderr, "pane list", res)
	}
	tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "LAUNCH_ID\tPID\tSTATE\tOS_USER")
	for _, l := range res.Launches {
		fmt.Fprintf(tw, "%s\t%d\t%s\t%s\n", l.LaunchID, l.PID, l.State, l.OSUser)
	}
	_ = tw.Flush()
	return 0
}
