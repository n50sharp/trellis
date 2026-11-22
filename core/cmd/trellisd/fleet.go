// Fleet wiring and commands of trellisd (T067, T069 heartbeat; specs/006-m2-the-fleet/spec.md
// scenarios 1 to 11, design decisions 1, 2, 7, 8; docs/spec/03-architecture.md K12, K13). The runtime itself lives in
// core/internal/fleetd; this file starts it from `trellisd serve` when [fleet] enabled = true and
// implements the admin commands `trellisd role|realm|node`.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"text/tabwriter"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/heartbeat"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/netpolicy"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/supervisor"
	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/version"
)

// newFleetNode builds the tailnet node; tests replace it with a FakeNet node.
var newFleetNode func(tailnet.Config) (tailnet.Node, error)

// serveFleet starts the fleet runtime when the core config enables it. It returns nil, nil when
// the fleet is off, so no fleet code runs (sprint-4/5 behaviour).
func serveFleet(ctx context.Context, srv *api.Server, launcher *supervisor.Launcher, w *ledger.Writer,
	configPath, stateDir, releaseRoot, nodeID, roleFlag string, forceRealm bool) (*fleetd.Runtime, error) {
	fc, err := budget.LoadFleetConfig(configPath)
	if err != nil || !fc.Enabled {
		return nil, err
	}
	role, err := realm.LoadRole(stateDir)
	var e *errs.Error
	if errors.As(err, &e) && e.Code == errs.ENotFound {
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
	rt, err := fleetd.New(fleetd.Config{
		StateDir: stateDir, LedgerNode: nodeID, Role: role, Host: fc.Hostname, Ledger: w,
		Tailnet: tailnet.Config{AuthKey: fc.AuthKeyFile, ControlURL: fc.ControlURL},
		NewNode: newFleetNode, ForceRealm: forceRealm, HeartbeatS: fc.HeartbeatS,
		CoreVersion: version.Version, OS: runtime.GOOS, Logf: srv.Logf,
		Heartbeat: fleetd.Heartbeats(heartbeatInfo(releaseRoot, launcher, srv), nil),
	})
	if err != nil {
		return nil, err
	}
	if err := rt.Start(ctx); err != nil {
		return nil, err
	}
	srv.Fleet = rt
	return rt, nil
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
       trellisd realm export-pin <file> | pin <file> [--force] | promote | status
       trellisd node add <tailnet-node-key> <node-pubkey> [--host h] [--os o] | list | revoke <id> | pubkey
Common flags: --state-dir, --ledger, --node-id, --admin-socket (Linux) / --admin-pipe (Windows)`

type fleetCmd struct {
	stateDir, ledgerPath, nodeID string
	admin                        adminFlags
	fs                           *flag.FlagSet
	stdout, stderr               io.Writer
	name                         string
}

// runFleetCmd implements `trellisd role|realm|node <sub>`: admin-only, like ctl.
func runFleetCmd(ctx context.Context, group string, args []string, stdout, stderr io.Writer) int {
	if !currentIsAdmin() {
		fmt.Fprintf(stderr, "trellisd %s: %s: admin command requires root or Administrator privileges\n", group, errs.EForbidden)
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
	c.admin = addAdminFlags(c.fs)
	reason := c.fs.String("reason", "", "role set: why")
	force := c.fs.Bool("force", false, "realm pin: replace a pin of another realm")
	host := c.fs.String("host", "", "node add: host name")
	osName := c.fs.String("os", "", "node add: linux|windows")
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
	want := map[string]int{"role set": 1, "realm export-pin": 1, "realm pin": 1, "realm promote": 0, "realm status": 0,
		"node add": 2, "node list": 0, "node revoke": 1, "node pubkey": 0}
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
	case "realm status":
		err = c.realmStatus()
	case "node pubkey":
		var pub string
		if pub, err = fleetd.NodePub(c.stateDir); err == nil {
			fmt.Fprintln(stdout, pub)
		}
	default:
		err = c.node(ctx, pos, *host, *osName, *asJSON)
	}
	if err != nil {
		fmt.Fprintf(stderr, "trellisd %s: %v\n", c.name, err)
		return 1
	}
	return 0
}

// rpc calls the running core's admin endpoint; ok is false when no core answers there.
func (c *fleetCmd) rpc(method string, out any) (bool, error) {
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
	return true, callCoreRPC(sock, pipe, method, nil, out)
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
		return errs.New(errs.EBadRequest, "role must be overlord or minion")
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

func (c *fleetCmd) exportPin(file string) error {
	id, err := realm.LoadIdentity(c.stateDir)
	if err != nil {
		return err
	}
	var st fleetd.RealmStatus
	up, err := c.rpc("realm.status", &st)
	if err != nil {
		return err
	}
	if !up || st.NodeKey == "" {
		return errs.New(errs.EUnavailable, "the overlord core must be running (its tailnet node key goes into the pin)")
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

func (c *fleetCmd) node(ctx context.Context, pos []string, host, osName string, asJSON bool) error {
	reg, err := registry.Open(c.stateDir)
	if err != nil {
		return err
	}
	defer reg.Close()
	switch c.name {
	case "node add":
		n, err := reg.Add(ctx, pos[0], pos[1], host, osName)
		if err != nil {
			return err
		}
		return json.NewEncoder(c.stdout).Encode(n)
	case "node revoke":
		if err := reg.Revoke(ctx, pos[0]); err != nil {
			return err
		}
		fmt.Fprintf(c.stdout, "revoked %s\n", pos[0])
		return nil
	}
	nodes, err := reg.List(ctx)
	if err != nil {
		return err
	}
	if asJSON {
		return json.NewEncoder(c.stdout).Encode(nodes)
	}
	tw := tabwriter.NewWriter(c.stdout, 2, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "NODE\tSTATE\tHOST\tOS\tTAILNET KEY")
	for _, n := range nodes {
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", n.NodeID, n.State, n.Host, n.OS, n.TailnetNodeKey)
	}
	return tw.Flush()
}

// doctorFleet is the fleet section of `trellisd doctor` (scenario 11).
type doctorFleet struct {
	Enabled  bool                `json:"enabled"`
	Probe    string              `json:"probe"` // ran|skipped: <why>
	Findings []netpolicy.Finding `json:"findings"`
}

// runDoctorFleet runs netpolicy.Check on policyFile (when given) and, on a fleet-enabled node,
// the live netpolicy.Probe in the running core (fleet.doctor). Every Finding is printed with its
// exact Fix on stderr.
func runDoctorFleet(configPath, policyFile, adminSock, adminPipe string, stderr io.Writer) (*doctorFleet, error) {
	fc, err := budget.LoadFleetConfig(configPath)
	if err != nil {
		return nil, err
	}
	if !fc.Enabled && policyFile == "" {
		return nil, nil
	}
	rep := &doctorFleet{Enabled: fc.Enabled, Probe: "skipped: fleet disabled", Findings: []netpolicy.Finding{}}
	if policyFile != "" {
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
	if fc.Enabled {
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
