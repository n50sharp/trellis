// Fleet wiring and commands of trellisd (docs/spec/03-architecture.md K12, K13;
// docs/v1.5.0/ax20-tailscale-optional.md section D4, card ax27). The runtime itself lives in
// core/internal/fleetd; this file starts it from `trellisd serve` when [fleet] enabled = true and
// implements the admin commands `trellisd role|realm|node`.
package main

import (
	"cmp"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"text/tabwriter"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/heartbeat"
	"trellis.dev/core/internal/lannet"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/netpolicy"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/supervisor"
	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/version"
)

// newFleetNode builds the tailnet node, or the lannet node of a local group; tests replace it.
var newFleetNode func(tailnet.Config) (tailnet.Node, error)

// serveFleet starts the fleet runtime when the core config enables it. It returns nil, nil when
// the fleet is off, so no fleet code runs.
func serveFleet(ctx context.Context, srv *api.Server, launcher *supervisor.Launcher, w *ledger.Writer,
	fc budget.FleetConfig, stateDir, releaseRoot, nodeID, roleFlag string, forceRealm bool) (*fleetd.Runtime, error) {
	if !fc.Enabled {
		return nil, nil
	}
	role, err := realm.LoadRole(stateDir)
	var e *errs.Error
	if errors.As(err, &e) && e.Code == errs.E_NOT_FOUND {
		role = realm.Role(roleFlag)
		err = realm.SetRole(ctx, stateDir, role, "core", "first fleet start", false, w)
	}
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(releaseRoot) == "" {
		releaseRoot = filepath.Dir(filepath.Clean(stateDir))
	}
	srv.Role = string(role)
	var auditRec *audit.Recorder
	if r, err := audit.NewRecorder(w); err == nil {
		auditRec = r
	}
	pol := srv.Policy
	if pol == nil {
		pol = policy.NewNoBundleEngine()
	}
	cfg := fleetd.Config{
		StateDir: stateDir, LedgerNode: nodeID, Role: role, Host: fc.Hostname, Ledger: w,
		Tailnet: tailnet.Config{AuthKey: fc.AuthKeyFile, ControlURL: fc.ControlURL},
		NewNode: newFleetNode, ForceRealm: forceRealm, HeartbeatS: fc.HeartbeatS,
		CoreVersion: version.Version, OS: runtime.GOOS, Logf: srv.Logf,
		Heartbeat:      fleetd.Heartbeats(heartbeatInfo(releaseRoot, launcher, srv), nil),
		Policy:         pol,
		Recorder:       auditRec,
		PolicySource:   srv.PolicySource,
		GetDir:         fc.GetDir,
		CredTTLS:       fc.CredTTLS,
		RequireCred:    fc.RequireCred,
		KeyRotateDays:  fc.KeyRotateDays,
		LeaseS:         fc.LeaseS,
		Blobs:          srv.Blobs,
		Stop:           srv.Stop,
		MaxObjectBytes: int64(fc.MaxObjectMB) << 20,
	}
	if fc.Local {
		subnets := slices.DeleteFunc(fc.LocalSubnets[:], func(p netip.Prefix) bool { return !p.IsValid() })
		if err := localGroup(&cfg, subnets); err != nil {
			return nil, fmt.Errorf("local network ([fleet] network, local_subnets): %w", err)
		}
	}
	rt, err := fleetd.New(cfg)
	if err != nil {
		return nil, err
	}
	if err := rt.Start(ctx); err != nil {
		return nil, err
	}
	srv.Fleet = rt
	return rt, nil
}

// localGroup gives cfg what a group on a plain local network has in place of Tailscale
// (docs/v1.5.0/ax20-tailscale-optional.md D1 and D3): the computer's own name, a lannet node and, on the main machine,
// the certificate of its pages.
func localGroup(cfg *fleetd.Config, subnets []netip.Prefix) error {
	host, _ := os.Hostname() // lannet.New refuses an empty name
	cfg.Local, cfg.Host, cfg.Tailnet = true, lannet.MachineName(host), tailnet.Config{}
	lc := lannet.Config{StateDir: cfg.StateDir, Name: cfg.Host, Networks: subnets, Main: cfg.Role == realm.RoleOverlord}
	if !lc.Main {
		lc.Pin, lc.Port = fleetd.LocalPin(cfg.StateDir), fleetd.PortFrontDoor
	}
	node, err := lannet.New(lc)
	if err == nil && lc.Main {
		cfg.PageCert, err = lannet.NewCert(cfg.StateDir, cfg.Host, subnets, nil)
	}
	if cfg.NewNode == nil {
		cfg.NewNode = func(tailnet.Config) (tailnet.Node, error) { return node, nil }
	}
	return err
}

// auxSupervisorState returns whether aux is currently running and its restart count.
// When the process launcher tracks KindAux launches, it is authoritative; otherwise aux's
// live health.ping connection state on the core API server is used.
func auxSupervisorState(launcher *supervisor.Launcher, srv *api.Server) (running bool, restarts int) {
	if launcher != nil {
		auxTotal := 0
		for _, l := range launcher.List() {
			if l.Kind == supervisor.KindAux {
				auxTotal++
				if l.State == supervisor.StateRunning {
					running = true
				}
			}
		}
		if auxTotal > 0 {
			return running, auxTotal - 1
		}
	}
	if srv != nil {
		return srv.AuxStatus()
	}
	return false, 0
}

// heartbeatInfo reports the minion heartbeat Info from the supervisor (launcher or API server)
// and release state under releaseRoot: core_version, aux_version ("" when aux is stopped),
// restarts, and probation.
func heartbeatInfo(releaseRoot string, launcher *supervisor.Launcher, srv *api.Server) func() heartbeat.Info {
	return func() heartbeat.Info {
		running, restarts := auxSupervisorState(launcher, srv)
		in := heartbeat.Info{CoreVersion: version.Version, Restarts: restarts}
		st, err := release.ReadStatus(releaseRoot)
		if err != nil {
			return in
		}
		if running {
			switch st.Current {
			case "a":
				in.AuxVersion = st.Slots.A.Version
			case "b":
				in.AuxVersion = st.Slots.B.Version
			}
		}
		in.Probation = st.ProbationUntil != nil && time.Now().Before(*st.ProbationUntil)
		return in
	}
}

const fleetUsage = `usage: trellisd role set <overlord|minion> [--reason r]
       trellisd realm export-pin <file> | pin <file> [--force] | promote | set-address <address> | status
       trellisd node invite [--os linux|windows] [--ttl 24h] [--get-url URL] [--authkey-file F]
       trellisd node approve <id> | revoke <id> [--reason r] | scope <id> add|remove <scope> | list | add <tailnet-key> <pub> | pubkey | rotate-key
Common flags: --state-dir, --ledger, --node-id, --core-config, --admin-socket (Linux) / --admin-pipe (Windows)`

// errNotUsedLocal / errNotUsedTailscale answer a command or switch used in the wrong kind of group.
var (
	errNotUsedLocal     = errors.New("not used in a group on a local network")
	errNotUsedTailscale = errors.New("not used in a Tailscale group")
)

type fleetCmd struct {
	stateDir, ledgerPath, nodeID string
	admin                        adminFlags
	fs                           *flag.FlagSet
	stdout, stderr               io.Writer
	name                         string
	ttl                          time.Duration
	releaseRoot                  string
	getURL, authKeyFile, cfgPath string
}

// runFleetCmd implements `trellisd role|realm|node <sub>`: admin-only, like ctl.
func runFleetCmd(ctx context.Context, group string, args []string, stdout, stderr io.Writer) int {
	if !currentIsAdmin() {
		fmt.Fprintf(stderr, "trellisd %s: %s: admin command requires root or Administrator privileges\n", group, errs.E_FORBIDDEN)
		return 1
	}
	if len(args) == 0 {
		fmt.Fprintln(stderr, fleetUsage)
		return 2
	}
	c := &fleetCmd{stdout: stdout, stderr: stderr, name: group + " " + args[0]}
	c.fs = flag.NewFlagSet(c.name, flag.ContinueOnError)
	c.fs.SetOutput(stderr)
	def := accounts.DefaultConfig().StateDir
	c.fs.StringVar(&c.stateDir, "state-dir", def, "core state directory")
	c.fs.StringVar(&c.ledgerPath, "ledger", "", "ledger.db (default <state-dir>/ledger.db)")
	c.fs.StringVar(&c.nodeID, "node-id", "n-local", "local node identifier")
	c.fs.StringVar(&c.cfgPath, "core-config", budget.DefaultConfigPath(), "core config file ([fleet] get_dir)")
	c.fs.StringVar(&c.releaseRoot, "release-root", "", "release root (default: parent of --state-dir); get_dir defaults to <root>/get")
	c.fs.DurationVar(&c.ttl, "ttl", 24*time.Hour, "node invite: invite TTL")
	c.fs.StringVar(&c.getURL, "get-url", "", "node invite: /get/ base URL")
	c.fs.StringVar(&c.authKeyFile, "authkey-file", "", "node invite: pending tailnet auth key file")
	c.admin = addAdminFlags(c.fs)
	reason := c.fs.String("reason", "", "role set / node revoke: why")
	force := c.fs.Bool("force", false, "realm pin: replace a pin of another realm")
	host := c.fs.String("host", "", "node add: host name")
	osName := c.fs.String("os", "", "node add / invite: linux|windows")
	asJSON := c.fs.Bool("json", false, "print JSON")
	var pos []string
	for rest := args[1:]; ; {
		if err := c.fs.Parse(rest); err != nil {
			return 2
		}
		if c.fs.NArg() == 0 {
			break
		}
		pos, rest = append(pos, c.fs.Arg(0)), c.fs.Args()[1:]
	}
	if c.ledgerPath == "" {
		c.ledgerPath = filepath.Join(c.stateDir, "ledger.db")
	}
	want := map[string]int{"role set": 1, "realm export-pin": 1, "realm pin": 1, "realm promote": 0, "realm set-address": 1, "realm status": 0,
		"node add": 2, "node list": 0, "node revoke": 1, "node pubkey": 0,
		"node invite": 0, "node approve": 1, "node scope": 3, "node rotate-key": 0}
	n, ok := want[c.name]
	if !ok || len(pos) != n {
		fmt.Fprintln(stderr, fleetUsage)
		return 2
	}
	var err error
	switch c.name {
	case "role set":
		err = c.roleSet(ctx, realm.Role(pos[0]), *reason)
	case "realm export-pin":
		err = c.exportPin(pos[0])
	case "realm pin":
		var ps *realm.PinStore
		if ps, err = realm.Install(c.stateDir, pos[0], *force); err == nil {
			fmt.Fprintf(stdout, "pinned realm %s epoch %d (restart trellisd serve to connect)\n", ps.Pin().RealmID, ps.Highest())
		}
	case "realm promote":
		err = c.promote(ctx)
	case "realm set-address":
		err = c.setAddress(pos[0])
	case "realm status":
		err = c.realmStatus()
	case "node pubkey":
		var pub string
		if pub, err = fleetd.NodePub(c.stateDir); err == nil {
			fmt.Fprintln(stdout, pub)
		}
	default:
		err = c.node(ctx, pos, *host, *osName, *reason, *asJSON)
	}
	if errors.Is(err, errNotUsedLocal) || errors.Is(err, errNotUsedTailscale) {
		fmt.Fprintln(stderr, err)
		return 2
	}
	if err != nil {
		fmt.Fprintf(stderr, "trellisd %s: %v\n", c.name, err)
		return 1
	}
	return 0
}

// rpc calls the running core's admin endpoint; ok is false when no core answers there.
func (c *fleetCmd) rpc(method string, out any) (bool, error) { return c.rpcCall(method, nil, out) }

func (c *fleetCmd) rpcCall(method string, params, out any) (bool, error) {
	ep, _, err := adminEndpoint(*c.admin.socket, *c.admin.pipe)
	if err != nil || ep == "" {
		return false, err
	}
	sock, pipe := ep, ""
	if runtime.GOOS == "windows" {
		sock, pipe = "", ep
	}
	if _, err := dialProbe(sock, pipe); err != nil {
		return false, nil
	}
	return true, callCoreRPC(sock, pipe, method, params, out)
}

func dialProbe(sock, pipe string) (bool, error) {
	c, err := dialCoreEndpoint(sock, pipe)
	if err != nil {
		return false, err
	}
	_ = c.Close()
	return true, nil
}

func (c *fleetCmd) roleSet(ctx context.Context, role realm.Role, reason string) error {
	if !role.Valid() {
		return errs.New(errs.E_BAD_REQUEST, "role must be overlord or minion")
	}
	w, lock, err := openCtlLedger(c.ledgerPath, c.nodeID, false)
	if err != nil {
		return fmt.Errorf("%w (stop trellisd serve first; the role applies on its next start)", err)
	}
	defer lock.Close()
	defer w.Close()
	if err := realm.SetRole(ctx, c.stateDir, role, "admin", reason, true, w); err != nil {
		return err
	}
	fmt.Fprintf(c.stdout, "role %s (restart trellisd serve to apply)\n", role)
	return nil
}

func (c *fleetCmd) setAddress(raw string) error {
	fc, err := budget.LoadFleetConfig(c.cfgPath)
	if err != nil {
		return err
	}
	if !fc.Local {
		return errNotUsedTailscale
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(raw))
	if err == nil {
		addr = addr.Unmap()
	}
	if err != nil || addr.Zone() != "" || !addr.IsPrivate() {
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("%q is not a private IP address", raw))
	}
	ps, err := realm.OpenPinStore(c.stateDir)
	if err != nil {
		return err
	}
	if err := ps.UpdateOverlord("", addr.String(), ""); err != nil {
		return err
	}
	fmt.Fprintf(c.stdout, "main machine address set to %s (no restart is needed; Kheira tries it within a minute)\n", addr)
	return nil
}

func (c *fleetCmd) exportPin(file string) error {
	id, err := realm.LoadIdentity(c.stateDir)
	if err != nil {
		return err
	}
	fc, err := budget.LoadFleetConfig(c.cfgPath)
	if err != nil {
		return err
	}
	var st fleetd.RealmStatus
	up, err := c.rpc("realm.status", &st)
	if err != nil {
		return err
	}
	if !up || st.NodeKey == "" {
		if fc.Local {
			return errs.New(errs.E_UNAVAILABLE, "the main machine's Kheira must be running (its key goes into the pin)")
		}
		return errs.New(errs.E_UNAVAILABLE, "the overlord core must be running (its tailnet node key goes into the pin)")
	}
	if err := realm.Export(file, id, st.NodeKey, st.Addr, st.Host); err != nil {
		return err
	}
	fmt.Fprintf(c.stdout, "wrote pin of realm %s epoch %d to %s\n", id.RealmID(), id.Epoch(), file)
	return nil
}

func (c *fleetCmd) promote(ctx context.Context) error {
	var st fleetd.RealmStatus
	up, err := c.rpc("realm.promote", &st)
	if err != nil {
		return err
	}
	if !up { // core stopped: bump on disk; the next start announces it
		id, err := realm.LoadIdentity(c.stateDir)
		if err != nil {
			return err
		}
		w, lock, err := openCtlLedger(c.ledgerPath, c.nodeID, false)
		if err != nil {
			return err
		}
		defer lock.Close()
		defer w.Close()
		if st.Epoch, err = realm.NewOverlord(id, w).Promote(ctx); err != nil {
			return err
		}
		st.RealmID, st.State = id.RealmID(), string(realm.StateActive)
	}
	return json.NewEncoder(c.stdout).Encode(st)
}

func (c *fleetCmd) realmStatus() error {
	var st fleetd.RealmStatus
	up, err := c.rpc("realm.status", &st)
	if err != nil {
		return err
	}
	if !up {
		role, _ := realm.LoadRole(c.stateDir)
		st = fleetd.RealmStatus{Role: string(role), State: "stopped"}
		if id, err := realm.LoadIdentity(c.stateDir); err == nil {
			st.RealmID, st.Epoch = id.RealmID(), id.Epoch()
		} else if ps, err := realm.OpenPinStore(c.stateDir); err == nil {
			st.RealmID, st.Epoch = ps.Pin().RealmID, ps.Highest()
		}
	}
	return json.NewEncoder(c.stdout).Encode(st)
}

func (c *fleetCmd) withReg(fn func(*registry.Registry) error) error {
	reg, err := registry.Open(c.stateDir)
	if err != nil {
		return err
	}
	defer reg.Close()
	return fn(reg)
}

func (c *fleetCmd) node(ctx context.Context, pos []string, host, osName, reason string, asJSON bool) error {
	switch c.name {
	case "node invite":
		return c.nodeInvite(ctx, osName)
	case "node rotate-key":
		up, err := c.rpcCall("fleet.request", fleetd.SendParams{Kind: "key.rotate", Payload: json.RawMessage("{}")}, nil)
		if err != nil {
			return err
		}
		if !up {
			return errs.New(errs.E_UNAVAILABLE, "the minion core must be running (key rotation needs the link up)")
		}
		fmt.Fprintln(c.stdout, "rotated node key")
		return nil
	case "node approve":
		if up, err := c.rpcCall("node.approve", api.NodeApproveParams{NodeID: pos[0]}, nil); err != nil || up {
			if err == nil {
				fmt.Fprintf(c.stdout, "approved %s\n", pos[0])
			}
			return err
		}
		return c.withReg(func(reg *registry.Registry) error {
			n, err := reg.GetByID(ctx, pos[0])
			if err != nil {
				return err
			}
			if n.State != registry.StateQuarantined && n.State != registry.StatePending {
				return errs.New(errs.E_CONFLICT, "node "+pos[0]+" is "+n.State+", not quarantined")
			}
			if err := reg.SetState(ctx, pos[0], registry.StateActive, "approved by admin"); err != nil {
				return err
			}
			fmt.Fprintf(c.stdout, "approved %s\n", pos[0])
			return nil
		})
	case "node revoke":
		if up, err := c.rpcCall("node.revoke", api.NodeRevokeParams{NodeID: pos[0], Reason: reason}, nil); err != nil || up {
			if err == nil {
				fmt.Fprintf(c.stdout, "revoked %s\n", pos[0])
			}
			return err
		}
		return c.withReg(func(reg *registry.Registry) error {
			if err := reg.SetState(ctx, pos[0], registry.StateRevoked, reason); err != nil {
				return err
			}
			fmt.Fprintf(c.stdout, "revoked %s\n", pos[0])
			return nil
		})
	case "node scope":
		op, sc := pos[1], pos[2]
		if (op != "add" && op != "remove") || (sc != "view" && sc != "pause_kill" && sc != "work") {
			return errs.New(errs.E_BAD_REQUEST, "usage: node scope <id> add|remove <view|pause_kill|work>")
		}
		var lr api.NodeListResult
		if up, err := c.rpcCall("node.list", nil, &lr); err != nil {
			return err
		} else if !up {
			return errs.New(errs.E_UNAVAILABLE, "the overlord core must be running")
		}
		idx := slices.IndexFunc(lr.Nodes, func(n registry.Node) bool { return n.NodeID == pos[0] })
		if idx < 0 {
			return errs.New(errs.E_NOT_FOUND, "no such node "+pos[0])
		}
		cur := append([]string(nil), lr.Nodes[idx].Scopes...)
		if op == "add" && !slices.Contains(cur, sc) {
			cur = append(cur, sc)
		} else if op == "remove" {
			cur = slices.DeleteFunc(cur, func(s string) bool { return s == sc })
		}
		if _, err := c.rpcCall("node.scope_set", api.NodeScopeSetParams{NodeID: pos[0], Scopes: cur}, nil); err != nil {
			return err
		}
		fmt.Fprintf(c.stdout, "scopes %s: %s\n", pos[0], strings.Join(cur, ","))
		return nil
	case "node list":
		var nodes []registry.Node
		var lr api.NodeListResult
		if up, err := c.rpcCall("node.list", nil, &lr); err != nil {
			return err
		} else if up {
			nodes = lr.Nodes
		} else if err := c.withReg(func(reg *registry.Registry) error { nodes, err = reg.List(ctx); return err }); err != nil {
			return err
		}
		if asJSON {
			return json.NewEncoder(c.stdout).Encode(nodes)
		}
		col := "TAILNET KEY"
		if fc, err := budget.LoadFleetConfig(c.cfgPath); err == nil && fc.Local {
			col = "MACHINE KEY"
		}
		tw := tabwriter.NewWriter(c.stdout, 2, 4, 2, ' ', 0)
		fmt.Fprintf(tw, "NODE\tSTATE\tSCOPES\tDUPLICATE_OF\tHOST\tOS\t%s\n", col)
		for _, n := range nodes {
			fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\n", n.NodeID, n.State, cmp.Or(strings.Join(n.Scopes, ","), "-"),
				cmp.Or(n.DuplicateOf, "-"), n.Host, n.OS, n.TailnetNodeKey)
		}
		return tw.Flush()
	}
	return c.withReg(func(reg *registry.Registry) error {
		n, err := reg.Add(ctx, pos[0], pos[1], host, osName)
		if err != nil {
			return err
		}
		return json.NewEncoder(c.stdout).Encode(n)
	})
}

func (c *fleetCmd) nodeInvite(ctx context.Context, osName string) error {
	targetOS := cmp.Or(strings.TrimSpace(osName), "linux")
	if targetOS != "linux" && targetOS != "windows" {
		return errs.New(errs.E_BAD_REQUEST, "os must be linux or windows")
	}
	if c.ttl <= 0 {
		return errs.New(errs.E_BAD_REQUEST, "ttl must be positive")
	}
	fc, err := budget.LoadFleetConfig(c.cfgPath)
	if err != nil {
		return err
	}
	getDir := fleetd.ResolveGetDir(fc.GetDir, c.releaseRoot, c.stateDir)
	akPath := cmp.Or(strings.TrimSpace(c.authKeyFile), fleetd.PendingAuthKeyPath(c.cfgPath))
	var st fleetd.RealmStatus
	if up, err := c.rpc("realm.status", &st); err != nil {
		return err
	} else if !up || st.NodeKey == "" || st.Host == "" {
		return errs.New(errs.E_UNAVAILABLE, "the overlord core must be running (realm.status unavailable)")
	}
	if st.Network == fleetd.NetworkLocal && c.authKeyFile != "" {
		return errNotUsedLocal
	}
	if st.RealmID == "" || st.RealmPub == "" {
		id, err := realm.LoadIdentity(c.stateDir)
		if err != nil {
			return err
		}
		st.RealmID, st.RealmPub, st.Epoch = id.RealmID(), hex.EncodeToString(id.PublicKey()), id.Epoch()
	}
	reg, err := registry.Open(c.stateDir)
	if err != nil {
		return err
	}
	defer reg.Close()
	line, _, err := fleetd.BuildInstallLine(fleetd.InviteInput{
		Ctx: ctx, OS: targetOS, GetDir: getDir, GetURL: c.getURL, Realm: st, AuthKeyFile: akPath, TTL: c.ttl, Registry: reg,
	})
	if err != nil {
		return err
	}
	fmt.Fprintln(c.stdout, line)
	return nil
}

// doctorFleet is the fleet section of `trellisd doctor` (scenario 11).
type doctorFleet struct {
	Enabled  bool                `json:"enabled"`
	Probe    string              `json:"probe"` // ran|skipped: <why>
	Findings []netpolicy.Finding `json:"findings"`
}

// runDoctorFleet runs netpolicy.Check on policyFile (when given) and, on a fleet-enabled node,
// the live netpolicy.Probe in the running core (fleet.doctor). Every Finding is printed with its
// exact Fix on stderr. A group on a local network runs neither; a policy file there gets one line.
func runDoctorFleet(configPath, policyFile, adminSock, adminPipe string, stderr io.Writer) (*doctorFleet, error) {
	fc, err := budget.LoadFleetConfig(configPath)
	if err != nil {
		return nil, err
	}
	if !fc.Enabled && policyFile == "" {
		return nil, nil
	}
	rep := &doctorFleet{Enabled: fc.Enabled, Probe: "skipped: fleet disabled", Findings: []netpolicy.Finding{}}
	switch {
	case fc.Local:
		if fc.Enabled {
			rep.Probe = "skipped: group on a local network"
		}
		if policyFile != "" {
			fmt.Fprintln(stderr, errNotUsedLocal)
		}
	case policyFile != "":
		b, err := os.ReadFile(policyFile)
		if err != nil {
			return nil, err
		}
		f, err := netpolicy.Check(b)
		if err != nil {
			return nil, err
		}
		rep.Findings = append(rep.Findings, f...)
	}
	if fc.Enabled && !fc.Local {
		c := &fleetCmd{admin: adminFlags{socket: &adminSock, pipe: &adminPipe}}
		var res api.FleetDoctorResult
		switch up, err := c.rpc("fleet.doctor", &res); {
		case err != nil:
			rep.Probe = "skipped: " + err.Error()
		case !up:
			rep.Probe = "skipped: trellisd serve is not running"
		default:
			rep.Probe = "ran"
			rep.Findings = append(rep.Findings, res.Findings...)
		}
	}
	for _, f := range rep.Findings {
		fmt.Fprintf(stderr, "tailnet policy: %s: %s\n  fix: %s\n", f.Code, f.Message, f.Fix)
	}
	return rep, nil
}
