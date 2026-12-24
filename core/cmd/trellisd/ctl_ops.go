// Operational admin ctl subcommands: status, rollback, quarantine, stop, flight-recorder
// (docs/spec/01-prd.md E15-S06, E15-S07, E27-S03; docs/spec/05-design.md 2.2).
package main

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/stop"
)

func defaultReleaseRoot() string {
	return filepath.Dir(accounts.DefaultConfig().StateDir)
}

func defaultCtlEndpoints() (socketPath, pipePath string) {
	if runtime.GOOS == "windows" {
		return "", `\\.\pipe\trellis-core`
	}
	return "/run/trellis/core/aux.sock", ""
}

type ctlDegradedReport struct {
	Orphan      bool           `json:"orphan,omitempty"`
	OrphanSince string         `json:"orphan_since,omitempty"`
	Policy      string         `json:"policy,omitempty"`
	Stop        bool           `json:"stop,omitempty"`
	StopSince   string         `json:"stop_since,omitempty"`
	Items       []audit.Health `json:"items,omitempty"`
}

type ctlStatusReport struct {
	Core       string                `json:"core,omitempty"`
	Release    release.State         `json:"release"`
	Stop       stop.Status           `json:"stop"`
	LedgerHead *api.LedgerHeadResult `json:"ledger_head,omitempty"`
	Agents     []accounts.Agent      `json:"agents"`
	Degraded   ctlDegradedReport     `json:"degraded"`
}

func runCtlStatus(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("ctl status", flag.ContinueOnError)
	fs.SetOutput(stderr)

	defAcc := accounts.DefaultConfig()
	defSock, defPipe := defaultCtlEndpoints()
	var (
		releaseRoot   string
		stateDir      string
		homesDir      string
		workspacesDir string
		archiveDir    string
		socketPath    string
		pipeName      string
		textMode      bool
	)
	fs.StringVar(&releaseRoot, "release-root", defaultReleaseRoot(), "aux release root directory")
	fs.StringVar(&stateDir, "state-dir", defAcc.StateDir, "core state directory")
	fs.StringVar(&homesDir, "homes-dir", defAcc.HomesDir, "parent directory for agent homes")
	fs.StringVar(&workspacesDir, "workspaces-dir", defAcc.WorkspacesDir, "parent directory for agent workspaces")
	fs.StringVar(&archiveDir, "archive-dir", defAcc.ArchiveDir, "directory for archived agent homes")
	fs.StringVar(&socketPath, "socket", defSock, "Unix domain socket path (Linux)")
	fs.StringVar(&pipeName, "pipe", defPipe, "named pipe name or path (Windows)")
	fs.BoolVar(&textMode, "text", false, "print human-readable status with degraded banner")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintln(stderr, ctlUsageText)
		return 2
	}
	if !flagVisited(fs, "release-root") && flagVisited(fs, "state-dir") {
		releaseRoot = filepath.Dir(filepath.Clean(stateDir))
	}

	relSt, err := release.ReadStatus(releaseRoot)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		fmt.Fprintf(stderr, "trellisd ctl status: read release status: %v\n", err)
		return 1
	}
	stopStore, err := stop.NewStore(stop.Config{StateDir: stateDir})
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl status: %v\n", err)
		return 1
	}
	stopSt, err := stopStore.Status()
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl status: read stop status: %v\n", err)
		return 1
	}
	mgr, err := accounts.NewManager(accounts.Config{
		HomesDir:      homesDir,
		WorkspacesDir: workspacesDir,
		ArchiveDir:    archiveDir,
		StateDir:      stateDir,
	})
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl status: %v\n", err)
		return 1
	}
	agents, err := mgr.List(ctx)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl status: list agents: %v\n", err)
		return 1
	}
	if agents == nil {
		agents = []accounts.Agent{}
	}

	rep := ctlStatusReport{Release: relSt, Stop: stopSt, Agents: agents}
	fillCtlDegraded(&rep, stopSt, socketPath, pipeName)
	if textMode {
		for _, d := range rep.Degraded.Items {
			fmt.Fprintf(stdout, "DEGRADED: %s since %s", d.What, cmp.Or(d.Since, "start"))
			if d.Detail != "" {
				fmt.Fprintf(stdout, " (%s)", d.Detail)
			}
			fmt.Fprintln(stdout)
		}
		fmt.Fprintf(stdout, "core: %s  agents: %d  stop: %v\n", cmp.Or(rep.Core, "ok"), len(rep.Agents), rep.Degraded.Stop)
		return 0
	}
	return writeJSONOut(stdout, stderr, "ctl status", rep)
}

func fillCtlDegraded(rep *ctlStatusReport, stopSt stop.Status, socketPath, pipeName string) {
	if stopSt.Local || stopSt.Fleet {
		since := ""
		if stopSt.Since != nil {
			since = stopSt.Since.UTC().Format(time.RFC3339Nano)
		}
		rep.Degraded.Stop, rep.Degraded.StopSince = true, since
		rep.Degraded.Items = append(rep.Degraded.Items, audit.Health{What: "stop", Since: since, Detail: "by " + stopSt.By})
	}
	var head api.LedgerHeadResult
	if callCoreRPC(socketPath, pipeName, "ledger.head", nil, &head) != nil {
		rep.Core = "unreachable"
		return
	}
	rep.LedgerHead = &head
	var fst fleetd.Status
	if callCoreRPC(socketPath, pipeName, "fleet.status", nil, &fst) == nil {
		rep.Degraded.Orphan = fst.Orphan
		for _, d := range fst.Degraded {
			if d.What == "lease" && rep.Degraded.OrphanSince == "" {
				rep.Degraded.OrphanSince = d.Since
			} else if d.What == "policy" {
				rep.Degraded.Policy = "none"
			}
			rep.Degraded.Items = append(rep.Degraded.Items, d)
		}
	}
	var pst api.PolicyStatusResult
	if callCoreRPC(socketPath, pipeName, "policy.status", nil, &pst) == nil && pst.Source == "none" && rep.Degraded.Policy == "" {
		rep.Degraded.Policy = "none"
		rep.Degraded.Items = append(rep.Degraded.Items, audit.Health{What: "policy", Detail: "source none"})
	}
}

// runCtlSlotDir tells a starter where the active agent slot is (docs/v1.5.0/ax13-linux-folders.md 5.2). It only reads.
func runCtlSlotDir(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("ctl slot-dir", flag.ContinueOnError)
	fs.SetOutput(stderr)
	releaseRoot := fs.String("release-root", defaultReleaseRoot(), "aux release root directory")
	stateDir := fs.String("state-dir", accounts.DefaultConfig().StateDir, "core state directory")
	cmdForm := fs.Bool("cmd", false, "print set SLOT= and set SLOTDIR= for a Windows starter")
	shForm := fs.Bool("sh", false, "print the agent folders and sockets for a Linux starter")
	starter := fs.Bool("starter", false, "print the start file of the agent part on Linux")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 || (*cmdForm && *shForm) || (*starter && (*cmdForm || *shForm)) {
		fmt.Fprintln(stderr, ctlUsageText)
		return 2
	}
	if (*shForm || *starter) && runtime.GOOS == "windows" {
		fmt.Fprintln(stderr, "trellisd ctl slot-dir: --sh and --starter are for Linux; use --cmd")
		return 2
	}
	if *starter { // the same text on every machine: it needs no active slot
		fmt.Fprint(stdout, release.LinuxStarter)
		return 0
	}
	root := *releaseRoot
	if !flagVisited(fs, "release-root") && flagVisited(fs, "state-dir") {
		root = filepath.Dir(filepath.Clean(*stateDir))
	}
	if _, err := release.ReadStatus(root); err != nil && !errors.Is(err, os.ErrNotExist) {
		fmt.Fprintf(stderr, "trellisd ctl slot-dir: read release status: %v\n", err)
		return 1
	}
	dir := activeAuxSlot(root)
	if dir == "" {
		fmt.Fprintf(stderr, "trellisd ctl slot-dir: no agent slot is active under %s\n", root)
		return 1
	}
	switch {
	case *cmdForm:
		fmt.Fprintf(stdout, "set SLOT=%s\nset SLOTDIR=%s\n", filepath.Base(dir), dir)
	case *shForm:
		p := release.PlacesOf(root, release.SystemSettings, release.SystemRun)
		// The core dials $TRELLIS_PANE_SOCKET when it is set (internal/api paneSocketPath).
		paneSock := cmp.Or(strings.TrimSpace(os.Getenv("TRELLIS_PANE_SOCKET")), p.PaneSocket())
		for _, kv := range [][2]string{{"SLOTDIR", dir}, {"AGENT_STATE", p.State}, {"AGENT_CONF", p.Settings}, {"AGENT_RUN", p.Run},
			{"TRELLIS_PANE_SOCKET", paneSock}, {"TRELLIS_CANVAS_SOCKET", p.CanvasSocket()}} {
			fmt.Fprintf(stdout, "%s='%s'\n", kv[0], strings.ReplaceAll(kv[1], "'", `'\''`))
		}
	default:
		fmt.Fprintln(stdout, dir)
	}
	return 0
}

func runCtlRollback(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	return runCtlRelease(ctx, "rollback", args, stdout, stderr)
}

func runCtlQuarantine(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	return runCtlRelease(ctx, "quarantine", args, stdout, stderr)
}

func runCtlRelease(_ context.Context, op string, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("ctl "+op, flag.ContinueOnError)
	fs.SetOutput(stderr)

	defState := accounts.DefaultConfig().StateDir
	var (
		releaseRoot string
		stateDir    string
		ledgerPath  string
		nodeID      string
	)
	fs.StringVar(&releaseRoot, "release-root", defaultReleaseRoot(), "aux release root directory")
	fs.StringVar(&stateDir, "state-dir", defState, "core state directory")
	fs.StringVar(&ledgerPath, "ledger", filepath.Join(defState, "ledger.db"), "path to SQLite ledger.db")
	fs.StringVar(&nodeID, "node-id", "n-local", "local node identifier")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	wantArgs := 0
	if op == "quarantine" {
		wantArgs = 1
	}
	if fs.NArg() != wantArgs {
		fmt.Fprintln(stderr, ctlUsageText)
		return 2
	}
	if !flagVisited(fs, "ledger") && flagVisited(fs, "state-dir") {
		ledgerPath = filepath.Join(filepath.Clean(stateDir), "ledger.db")
	}
	if !flagVisited(fs, "release-root") && flagVisited(fs, "state-dir") {
		releaseRoot = filepath.Dir(filepath.Clean(stateDir))
	}

	w, lock, err := openCtlLedger(ledgerPath, nodeID, flagVisited(fs, "node-id"))
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl %s: %v\n", op, err)
		return 1
	}
	if lock != nil {
		defer lock.Close()
	}
	if w != nil {
		defer w.Close()
	}
	mgr, err := release.NewManager(release.Config{
		Root:      releaseRoot,
		Ledger:    w,
		Principal: "admin",
	})
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl %s: %v\n", op, err)
		return 1
	}
	if op == "rollback" {
		err = mgr.Rollback()
	} else {
		err = mgr.Quarantine(fs.Arg(0))
	}
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl %s: %v\n", op, err)
		return 1
	}
	return writeJSONOut(stdout, stderr, "ctl "+op, mgr.Status())
}

func runCtlStop(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("ctl stop", flag.ContinueOnError)
	fs.SetOutput(stderr)

	var (
		stateDir     string
		killInflight bool
		clearStop    bool
		by           string
	)
	fs.StringVar(&stateDir, "state-dir", accounts.DefaultConfig().StateDir, "core state directory")
	fs.BoolVar(&killInflight, "kill-inflight", false, "signal/kill running processes when stopping")
	fs.BoolVar(&clearStop, "clear", false, "clear the local stop file")
	fs.StringVar(&by, "by", "admin", "actor recorded in stop file")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 || (clearStop && killInflight) {
		fmt.Fprintln(stderr, ctlUsageText)
		return 2
	}

	st, err := stop.NewStore(stop.Config{StateDir: stateDir})
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl stop: %v\n", err)
		return 1
	}
	if clearStop {
		err = st.Clear(ctx, by)
	} else {
		err = st.Set(ctx, by, killInflight)
	}
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl stop: %v\n", err)
		return 1
	}
	cur, err := st.Status()
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl stop: %v\n", err)
		return 1
	}
	return writeJSONOut(stdout, stderr, "ctl stop", cur)
}

func runCtlFlightRecorder(_ context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("ctl flight-recorder", flag.ContinueOnError)
	fs.SetOutput(stderr)

	defState := accounts.DefaultConfig().StateDir
	defSock, defPipe := defaultCtlEndpoints()
	var (
		socketPath string
		pipeName   string
		stateDir   string
		blobsDir   string
		outPath    string
	)
	fs.StringVar(&socketPath, "socket", defSock, "Unix domain socket path (Linux)")
	fs.StringVar(&pipeName, "pipe", defPipe, "named pipe name or path (Windows)")
	fs.StringVar(&stateDir, "state-dir", defState, "core state directory")
	fs.StringVar(&blobsDir, "blobs-dir", filepath.Join(defState, "blobs"), "blob store directory")
	fs.StringVar(&outPath, "out", "", "output file path (default: stdout)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintln(stderr, ctlUsageText)
		return 2
	}
	if !flagVisited(fs, "blobs-dir") && flagVisited(fs, "state-dir") {
		blobsDir = filepath.Join(filepath.Clean(stateDir), "blobs")
	}

	var res api.FlightRecorderResult
	if err := callCoreRPC(socketPath, pipeName, "telemetry.flight_recorder", nil, &res); err != nil {
		fmt.Fprintf(stderr, "trellisd ctl flight-recorder: %v\n", err)
		return 1
	}
	bs, err := blob.New(blobsDir)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl flight-recorder: open blobs: %v\n", err)
		return 1
	}
	rc, err := bs.Get(blob.Hash(res.BlobRef))
	if err != nil {
		fmt.Fprintf(stderr, "trellisd ctl flight-recorder: read blob %s: %v\n", res.BlobRef, err)
		return 1
	}
	defer rc.Close()

	dst := stdout
	var f *os.File
	if strings.TrimSpace(outPath) != "" {
		f, err = os.OpenFile(outPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			fmt.Fprintf(stderr, "trellisd ctl flight-recorder: open %q: %v\n", outPath, err)
			return 1
		}
		dst = f
	}
	if _, err := io.Copy(dst, rc); err != nil {
		if f != nil {
			_ = f.Close()
		}
		fmt.Fprintf(stderr, "trellisd ctl flight-recorder: write output: %v\n", err)
		return 1
	}
	if f != nil {
		if err := f.Close(); err != nil {
			fmt.Fprintf(stderr, "trellisd ctl flight-recorder: close %q: %v\n", outPath, err)
			return 1
		}
	}
	return 0
}

func flagVisited(fs *flag.FlagSet, name string) bool {
	seen := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == name {
			seen = true
		}
	})
	return seen
}

func writeJSONOut(stdout, stderr io.Writer, cmd string, v any) int {
	enc := json.NewEncoder(stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		fmt.Fprintf(stderr, "trellisd %s: encode json: %v\n", cmd, err)
		return 1
	}
	return 0
}

func callCoreRPC(socketPath, pipeName, method string, params any, out any) error {
	conn, err := dialCoreEndpoint(socketPath, pipeName)
	if err != nil {
		return err
	}
	defer conn.Close()

	req := map[string]any{"jsonrpc": "2.0", "id": 1, "method": method}
	if params != nil {
		req["params"] = params
	}
	raw, err := json.Marshal(req)
	if err != nil {
		return err
	}
	if _, err := conn.Write(append(raw, '\n')); err != nil {
		return err
	}
	line, err := bufio.NewReader(conn).ReadBytes('\n')
	if err != nil {
		return err
	}
	var resp struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Message string      `json:"message"`
			Data    *errs.Error `json:"data"`
		} `json:"error"`
	}
	if err := json.Unmarshal(line, &resp); err != nil {
		return err
	}
	if resp.Error != nil {
		if resp.Error.Data != nil {
			return resp.Error.Data
		}
		return errors.New(resp.Error.Message)
	}
	if out != nil && len(resp.Result) > 0 {
		return json.Unmarshal(resp.Result, out)
	}
	return nil
}

func dialCoreEndpoint(socketPath, pipeName string) (io.ReadWriteCloser, error) {
	if runtime.GOOS == "windows" {
		ep := strings.TrimSpace(pipeName)
		if ep == "" {
			ep = `\\.\pipe\trellis-core`
		}
		if !strings.HasPrefix(strings.ToLower(ep), `\\.\pipe\`) {
			ep = `\\.\pipe\` + strings.TrimLeft(ep, `\/`)
		}
		var lastErr error
		for i := 0; i < 5; i++ {
			f, err := os.OpenFile(ep, os.O_RDWR, 0)
			if err == nil {
				return f, nil
			}
			lastErr = err
			if os.IsNotExist(err) {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		return nil, lastErr
	}
	ep := strings.TrimSpace(socketPath)
	if ep == "" {
		return nil, errs.New(errs.E_UNAVAILABLE, "socket path is empty")
	}
	return net.DialTimeout("unix", ep, 2*time.Second)
}
