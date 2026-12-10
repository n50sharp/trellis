// Doctor and sandbox-exec subcommands for trellisd (docs/spec/01-prd.md E05-S05,
// docs/spec/03-architecture.md section 3.3, docs/spec/05-design.md section 8).
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"runtime"
	"sort"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/fence"
	"trellis.dev/core/internal/sandbox"
)

// DoctorReport is the JSON output schema of `trellisd doctor`.
type DoctorReport struct {
	OK      bool                `json:"ok"`
	Sandbox doctorSandbox       `json:"sandbox"`
	Fence   fence.Status        `json:"fence"`
	Fleet   *doctorFleet        `json:"fleet,omitempty"`  // T067 scenario 11 (fleet.go)
	Config  *doctorConfigReport `json:"config,omitempty"` // V5 (doctor_aux.go)
	Aux     *doctorAuxReport    `json:"aux,omitempty"`    // V5 (doctor_aux.go)
	Checks  []doctorCheck       `json:"checks"`
}

type doctorSandbox struct {
	Mechanism string `json:"mechanism"`
	Reason    string `json:"reason"`
}

type doctorDeps struct {
	goos         string
	probeSandbox func(sandbox.Mode) sandbox.Mechanism
	checkFence   func(users []fence.UserRange, base int, hasUsers bool) (fence.Status, error)
	listAgents   func(context.Context) ([]accounts.Agent, error)
	lookupSID    func(string) (string, error)
	checks       checkDeps
	verifySig    verifySigFn
	auxTimeout   time.Duration
}

func runDoctor(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	return runDoctorWithDeps(ctx, args, stdout, stderr, doctorDeps{})
}

func runDoctorWithDeps(ctx context.Context, args []string, stdout, stderr io.Writer, deps doctorDeps) int {
	fs := flag.NewFlagSet("doctor", flag.ContinueOnError)
	fs.SetOutput(stderr)

	defAcc := accounts.DefaultConfig()
	var (
		cfgPath       string
		stateDir      string
		homesDir      string
		workspacesDir string
		archiveDir    string
	)
	fs.StringVar(&cfgPath, "config", sandbox.DefaultConfigPath, "path to sandbox.toml")
	fs.StringVar(&stateDir, "state-dir", defAcc.StateDir, "core state directory")
	fs.StringVar(&homesDir, "homes-dir", defAcc.HomesDir, "parent directory for agent homes")
	fs.StringVar(&workspacesDir, "workspaces-dir", defAcc.WorkspacesDir, "parent directory for agent workspaces")
	fs.StringVar(&archiveDir, "archive-dir", defAcc.ArchiveDir, "directory for archived agent homes")
	coreConfig := fs.String("core-config", budget.DefaultConfigPath(), "core config file ([fleet] enabled runs the tailnet probe)")
	policyFile := fs.String("tailnet-policy", "", "tailnet policy file (HuJSON) to check against the Trellis rules")
	auxSocket := fs.String("aux-socket", "", "aux.v1 Unix domain socket or Windows named pipe path")
	auxConfig := fs.String("aux-config", "", "aux config directory or aux.toml file")
	jsonOut := fs.Bool("json", false, "include all checks in JSON output")
	adminOpts := addAdminFlags(fs)

	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "trellisd doctor: unexpected arguments: %v\n", fs.Args())
		return 2
	}

	cfg, err := sandbox.LoadConfig(cfgPath)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd doctor: %v\n", err)
		return 1
	}

	if deps.goos == "" {
		deps.goos = runtime.GOOS
	}
	if deps.probeSandbox == nil {
		if deps.goos == "windows" {
			deps.probeSandbox = func(sandbox.Mode) sandbox.Mechanism {
				return sandbox.Mechanism{
					Name:   sandbox.Mode("windows-acl-job-wfp"),
					Reason: "no bwrap/Landlock on Windows; protection = account ACL + Job Object + WFP",
				}
			}
		} else {
			deps.probeSandbox = sandbox.ProbeMode
		}
	}
	if deps.checkFence == nil {
		deps.checkFence = func(users []fence.UserRange, base int, hasUsers bool) (fence.Status, error) {
			if hasUsers {
				return fence.CheckUsers(users, base)
			}
			return fence.Check()
		}
	}
	if deps.listAgents == nil {
		deps.listAgents = func(ctx context.Context) ([]accounts.Agent, error) {
			mgr, err := accounts.NewManager(accounts.Config{
				HomesDir:      homesDir,
				WorkspacesDir: workspacesDir,
				ArchiveDir:    archiveDir,
			})
			if err != nil {
				return nil, err
			}
			return mgr.List(ctx)
		}
	}
	if deps.lookupSID == nil {
		deps.lookupSID = fence.LookupUserSID
	}

	mech := deps.probeSandbox(cfg.Linux.Mode)

	agents, agentsErr := deps.listAgents(ctx)
	var (
		users        []fence.UserRange
		sidLookupErr error
	)
	if deps.goos == "windows" {
		sort.Slice(agents, func(i, j int) bool {
			return agents[i].Name < agents[j].Name
		})
		users = make([]fence.UserRange, 0, len(agents))
		for slot, ag := range agents {
			osUser := ag.OSUser
			if osUser == "" {
				osUser = accounts.OSUserName(ag.Name)
			}
			sid, sidErr := deps.lookupSID(osUser)
			if sidErr != nil {
				sidLookupErr = fmt.Errorf("lookup SID for %s: %w", osUser, sidErr)
				break
			}
			users = append(users, fence.UserRange{
				Name: ag.Name,
				SID:  sid,
				Slot: slot,
			})
		}
	} else {
		sort.Slice(agents, func(i, j int) bool {
			return agents[i].UID < agents[j].UID
		})
		users = make([]fence.UserRange, 0, len(agents))
		for slot, ag := range agents {
			if ag.UID < 0 {
				continue
			}
			users = append(users, fence.UserRange{
				Name: ag.Name,
				UID:  uint32(ag.UID),
				Slot: slot,
			})
		}
	}

	var (
		fenceStatus fence.Status
		fenceErr    error
	)
	if sidLookupErr != nil {
		fenceErr = sidLookupErr
		fenceStatus = fence.Status{Reason: sidLookupErr.Error()}
	} else {
		fenceStatus, fenceErr = deps.checkFence(users, cfg.Linux.LoopbackPortBase, len(users) > 0)
		if fenceErr != nil && fenceStatus.Reason == "" {
			fenceStatus.Reason = fenceErr.Error()
		}
	}

	rep := DoctorReport{
		Sandbox: doctorSandbox{
			Mechanism: string(mech.Name),
			Reason:    mech.Reason,
		},
		Fence: fenceStatus,
	}
	fleetRep, fleetErr := runDoctorFleet(*coreConfig, *policyFile, *adminOpts.socket, *adminOpts.pipe, stderr)
	rep.Fleet = fleetRep
	rep.Checks = runDoctorChecks(ctx, stateDir, *adminOpts.socket, *adminOpts.pipe, deps.goos, deps.checks)
	// Not-applicable results stay out of the JSON so existing 3-check pins hold (non-Windows).
	if sc := checkSignature(runningExe(), deps.verifySig); !sc.OK || deps.verifySig != nil || deps.goos == "windows" {
		rep.Checks = append(rep.Checks, sc)
	}
	if cc, shown := checkCoexist(*coreConfig); shown {
		rep.Checks = append(rep.Checks, cc) // spec 013 coexist.json neighbours
	}
	auxRes := runDoctorAux(ctx, doctorAuxInput{
		goos:           deps.goos,
		coreConfigPath: *coreConfig,
		coreConfigSet:  flagVisited(fs, "core-config"),
		auxConfigFlag:  *auxConfig,
		auxConfigSet:   flagVisited(fs, "aux-config"),
		auxSocketFlag:  *auxSocket,
		auxSocketSet:   flagVisited(fs, "aux-socket"),
		jsonMode:       *jsonOut,
		timeout:        deps.auxTimeout,
	})
	if auxRes.showConfig {
		rep.Config = auxRes.config
	}
	if auxRes.showAux {
		rep.Aux = auxRes.aux
	}
	rep.Checks = append(rep.Checks, auxRes.checks...)

	checksOK := true
	for _, c := range rep.Checks {
		if !c.OK {
			checksOK = false
		}
	}
	rep.OK = checksOK &&
		agentsErr == nil &&
		fleetErr == nil &&
		(fleetRep == nil || len(fleetRep.Findings) == 0) &&
		mech.Name != "" && mech.Name != sandbox.ModeNone &&
		(len(agents) == 0 || (fenceErr == nil && fenceStatus.TablePresent && !fenceStatus.Drift))

	enc := json.NewEncoder(stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(rep); err != nil {
		fmt.Fprintf(stderr, "trellisd doctor: encode json: %v\n", err)
		return 1
	}

	for _, c := range rep.Checks {
		if !c.OK {
			fmt.Fprintf(stderr, "trellisd doctor: %s: %s\n  fix: %s\n", c.Name, c.Detail, c.Fix)
		}
	}

	if agentsErr != nil {
		fmt.Fprintf(stderr, "trellisd doctor: list agents: %v\n", agentsErr)
	}
	if fleetErr != nil {
		fmt.Fprintf(stderr, "trellisd doctor: fleet: %v\n", fleetErr)
	}
	if !rep.OK {
		return 1
	}
	return 0
}

func runSandboxExec(args []string, _ io.Writer, stderr io.Writer) int {
	if err := sandbox.ExecLandlock(args); err != nil {
		fmt.Fprintf(stderr, "trellisd sandbox-exec: %v\n", err)
		return 1
	}
	return 0
}
