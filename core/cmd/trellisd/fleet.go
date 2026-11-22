// Fleet wiring and commands of trellisd (T067, T069 heartbeat; specs/006-m2-the-fleet/spec.md
// scenarios 1 to 11, design decisions 1, 2, 7, 8; docs/spec/03-architecture.md K12, K13). The runtime itself lives in
// core/internal/fleetd; this file starts it from `trellisd serve` when [fleet] enabled = true and
// implements the admin commands `trellisd role|realm|node`.
package main

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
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
	var auditRec *audit.Recorder
	if r, err := audit.NewRecorder(w); err == nil {
		auditRec = r
	}
	pol := srv.Policy
	if pol == nil {
		pol = policy.NewNoBundleEngine()
	}
	rt, err := fleetd.New(fleetd.Config{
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
       trellisd node invite [--os linux|windows] [--ttl 24h] [--get-url URL] [--authkey-file F]
       trellisd node approve <id> | revoke <id> [--reason r] | scope <id> add|remove <scope> | list | add <tailnet-key> <pub> | pubkey | rotate-key
Common flags: --state-dir, --ledger, --node-id, --core-config, --admin-socket (Linux) / --admin-pipe (Windows)`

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
	want := map[string]int{"role set": 1, "realm export-pin": 1, "realm pin": 1, "realm promote": 0, "realm status": 0,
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
			return errs.New(errs.EUnavailable, "the minion core must be running (key rotation needs the link up)")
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
				return errs.New(errs.EConflict, "node "+pos[0]+" is "+n.State+", not quarantined")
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
			return errs.New(errs.EBadRequest, "usage: node scope <id> add|remove <view|pause_kill|work>")
		}
		var lr api.NodeListResult
		if up, err := c.rpcCall("node.list", nil, &lr); err != nil {
			return err
		} else if !up {
			return errs.New(errs.EUnavailable, "the overlord core must be running")
		}
		idx := slices.IndexFunc(lr.Nodes, func(n registry.Node) bool { return n.NodeID == pos[0] })
		if idx < 0 {
			return errs.New(errs.ENotFound, "no such node "+pos[0])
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
		tw := tabwriter.NewWriter(c.stdout, 2, 4, 2, ' ', 0)
		fmt.Fprintln(tw, "NODE\tSTATE\tSCOPES\tDUPLICATE_OF\tHOST\tOS\tTAILNET KEY")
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
		return errs.New(errs.EBadRequest, "os must be linux or windows")
	}
	if c.ttl <= 0 {
		return errs.New(errs.EBadRequest, "ttl must be positive")
	}
	fc, err := budget.LoadFleetConfig(c.cfgPath)
	if err != nil {
		return err
	}
	// get_dir is unset by default. It is resolved without configuration (spec 007 decision 4): <release root>/get
	// (the layout scripts/release.sh produces) or, failing that, <parent of state dir>/get.
	if strings.TrimSpace(fc.GetDir) == "" {
		candidates := []string{filepath.Join(filepath.Dir(filepath.Clean(c.stateDir)), "get")}
		if root := strings.TrimSpace(c.releaseRoot); root != "" {
			candidates = append([]string{filepath.Join(root, "get")}, candidates...)
		}
		for _, cand := range candidates {
			if info, err := os.Stat(cand); err == nil && info.IsDir() {
				fc.GetDir = cand
				break
			}
		}
	}
	if info, err := os.Stat(fc.GetDir); err != nil || !info.IsDir() {
		return errs.New(errs.EBadRequest, fmt.Sprintf("fleet.get_dir %q is not a directory (build one with scripts/release.sh, or set fleet.get_dir)", fc.GetDir))
	}
	akPath := strings.TrimSpace(c.authKeyFile)
	if akPath == "" {
		if runtime.GOOS == "windows" {
			pd := cmp.Or(os.Getenv("ProgramData"), `C:\ProgramData`)
			akPath = filepath.Join(pd, "Trellis", "config", "pending.authkey")
		} else {
			akPath = "/etc/trellis/pending.authkey"
		}
	}
	if info, err := os.Stat(akPath); err != nil {
		return err
	} else if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return errs.New(errs.EForbidden, fmt.Sprintf("authkey file %q has mode %04o (must not be group- or world-readable)", akPath, info.Mode().Perm()))
	}
	akBytes, err := os.ReadFile(akPath)
	if err != nil {
		return err
	}
	authKey := strings.TrimSpace(string(akBytes))
	if authKey == "" {
		return errs.New(errs.EBadRequest, "authkey file is empty")
	}
	var st fleetd.RealmStatus
	if up, err := c.rpc("realm.status", &st); err != nil {
		return err
	} else if !up || st.NodeKey == "" || st.Host == "" {
		return errs.New(errs.EUnavailable, "the overlord core must be running (realm.status unavailable)")
	}
	if st.RealmID == "" || st.RealmPub == "" {
		id, err := realm.LoadIdentity(c.stateDir)
		if err != nil {
			return err
		}
		st.RealmID, st.RealmPub, st.Epoch = id.RealmID(), hex.EncodeToString(id.PublicKey()), id.Epoch()
	}
	sumsSHA, err := fileSHA256Hex(filepath.Join(fc.GetDir, "SHA256SUMS"))
	if err != nil {
		return err
	}
	scriptName := map[string]string{"linux": "install.sh", "windows": "install.ps1"}[targetOS]
	scriptSHA, err := fileSHA256Hex(filepath.Join(fc.GetDir, scriptName))
	if err != nil {
		return err
	}
	u := strings.TrimRight(strings.TrimSpace(c.getURL), "/")
	if u == "" {
		u = fmt.Sprintf("http://%s:%s/get", st.Host, fleetd.PortFrontDoor)
	}
	reg, err := registry.Open(c.stateDir)
	if err != nil {
		return err
	}
	defer reg.Close()
	tok, err := reg.MintInvite(ctx, c.ttl)
	if err != nil {
		return err
	}
	argJSON, err := json.Marshal(struct {
		V               int    `json:"v"`
		GetURL          string `json:"get_url"`
		OverlordHost    string `json:"overlord_host"`
		OverlordNodeKey string `json:"overlord_node_key"`
		RealmID         string `json:"realm_id"`
		RealmPub        string `json:"realm_pub"`
		Epoch           int64  `json:"epoch"`
		SumsSHA256      string `json:"sums_sha256"`
		Invite          string `json:"invite"`
		AuthKey         string `json:"authkey"`
		OS              string `json:"os"`
	}{1, u, st.Host, st.NodeKey, st.RealmID, st.RealmPub, st.Epoch, sumsSHA, tok, authKey, targetOS})
	if err != nil {
		return err
	}
	joinArg := "t7." + base64.RawURLEncoding.EncodeToString(argJSON)
	if targetOS == "windows" {
		fmt.Fprintf(c.stdout, "$f = \"$env:TEMP\\trellis-install.ps1\"; Invoke-WebRequest -UseBasicParsing -Uri '%s/install.ps1' -OutFile $f; if ((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash -ne '%s') { Remove-Item -LiteralPath $f; throw 'trellis: install.ps1 checksum mismatch' }; powershell -NoProfile -ExecutionPolicy Bypass -File $f '%s'\n", u, scriptSHA, joinArg)
		return nil
	}
	fmt.Fprintf(c.stdout, "curl -fsSL %s/install.sh -o /tmp/trellis-install.sh && echo \"%s  /tmp/trellis-install.sh\" | sha256sum -c - && sudo sh /tmp/trellis-install.sh %s\n", u, scriptSHA, joinArg)
	return nil
}

func fileSHA256Hex(p string) (string, error) {
	b, err := os.ReadFile(p)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), nil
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
