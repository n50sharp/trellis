// Doctor config, aux health/readiness, agents (including background), and warning-group checks
// (docs/spec/01-prd.md E05-S05, docs/spec/03-architecture.md section 3.3, docs/spec/05-design.md
// section 8). v1.5.0 ax5 (docs/v1.5.0/ax13-linux-folders.md L8, 5.2, 5.9): the folders, the socket and the settings
// file under their new names, else the old ones.
//
// Report assembly and health-vs-ready probing are adapted from VAOS vaos_doctor.py
// (build_report, probe_service).
package main

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"trellis.dev/core/internal/backup"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/tomlsub"
)

const (
	defaultAuxWindowsPipe  = `\\.\pipe\trellis-aux`
	defaultAuxProbeTimeout = 2 * time.Second
	maxDoctorWarningGroups = 5
)

type doctorConfigFile struct {
	Path    string `json:"path"`
	Present bool   `json:"present"`
	OK      bool   `json:"ok"`
	Error   string `json:"error,omitempty"`
}

type doctorConfigReport struct {
	OK   bool             `json:"ok"`
	Core doctorConfigFile `json:"core"`
	Aux  doctorConfigFile `json:"aux"`
}

type doctorAgentRow struct {
	Agent  string `json:"agent"`
	State  string `json:"state"`
	Model  string `json:"model,omitempty"`
	Label  string `json:"label,omitempty"`
	Status string `json:"status,omitempty"`
}

type doctorBackgroundStatus struct {
	Present bool     `json:"present"`
	State   string   `json:"state"` // sleeping | running | issues | missing | unknown
	Status  string   `json:"status,omitempty"`
	Issues  []string `json:"issues,omitempty"`
}

type doctorWarningGroup struct {
	FP        string `json:"fp"`
	Level     string `json:"level"`
	Component string `json:"component"`
	Code      string `json:"code"`
	Count     int    `json:"count"`
	FirstAt   string `json:"first_at"`
	LastAt    string `json:"last_at"`
	Message   string `json:"message,omitempty"`
}

type doctorAuxReport struct {
	Endpoint   string                 `json:"endpoint"`
	Reachable  bool                   `json:"reachable"`
	Ready      bool                   `json:"ready"`
	Note       string                 `json:"note,omitempty"`
	Agents     []doctorAgentRow       `json:"agents,omitempty"`
	Background doctorBackgroundStatus `json:"background"`
	Warnings   []doctorWarningGroup   `json:"warnings,omitempty"`
}

type doctorAuxInput struct {
	goos           string
	coreConfigPath string
	coreConfigSet  bool
	auxConfigFlag  string
	auxConfigSet   bool
	auxSocketFlag  string
	auxSocketSet   bool
	jsonMode       bool
	timeout        time.Duration
}

type doctorAuxResult struct {
	showConfig bool
	showAux    bool
	config     *doctorConfigReport
	aux        *doctorAuxReport
	checks     []doctorCheck
}

func runDoctorAux(ctx context.Context, in doctorAuxInput) doctorAuxResult {
	goos := cmp.Or(in.goos, runtime.GOOS)
	timeout := in.timeout
	if timeout <= 0 {
		timeout = defaultAuxProbeTimeout
	}

	auxCfgPath, explicitAuxCfg := resolveAuxConfigPath(in.auxConfigFlag, goos)
	coreFile := validateCoreConfigFile(in.coreConfigPath)
	auxFile := validateAuxConfigFile(auxCfgPath)
	cfgRep := &doctorConfigReport{
		OK:   coreFile.OK && auxFile.OK,
		Core: coreFile,
		Aux:  auxFile,
	}
	cfgCheck := buildConfigCheck(cfgRep)

	auxEP, explicitAuxEP := resolveAuxEndpoint(in.auxSocketFlag, goos)
	shouldProbeAux := explicitAuxEP || in.auxSocketSet || auxEndpointExists(auxEP, goos)

	var auxRep *doctorAuxReport
	var auxChecks []doctorCheck
	if shouldProbeAux {
		auxRep, auxChecks = probeAuxService(ctx, auxEP, goos, timeout)
	} else {
		auxRep = &doctorAuxReport{
			Endpoint:   auxEP,
			Reachable:  false,
			Ready:      false,
			Note:       "aux is not running",
			Background: doctorBackgroundStatus{State: "unknown"},
		}
		auxChecks = []doctorCheck{
			{Name: "aux_health", OK: true, Detail: "skipped: aux is not running"},
			{Name: "aux_ready", OK: true, Detail: "skipped: aux is not running"},
		}
	}

	anyFailure := !cfgCheck.OK
	for _, c := range auxChecks {
		if !c.OK {
			anyFailure = true
			break
		}
	}

	// Preserve the 3-check pin when no config/aux flags were passed, no files/socket exist, and nothing failed.
	showAll := in.jsonMode ||
		in.coreConfigSet || coreFile.Present ||
		in.auxConfigSet || explicitAuxCfg || auxFile.Present ||
		shouldProbeAux ||
		anyFailure

	if !showAll {
		return doctorAuxResult{}
	}

	checks := make([]doctorCheck, 0, 1+len(auxChecks))
	checks = append(checks, cfgCheck)
	checks = append(checks, auxChecks...)
	return doctorAuxResult{
		showConfig: true,
		showAux:    true,
		config:     cfgRep,
		aux:        auxRep,
		checks:     checks,
	}
}

func buildConfigCheck(rep *doctorConfigReport) doctorCheck {
	var errsList []string
	if !rep.Core.OK && rep.Core.Error != "" {
		errsList = append(errsList, rep.Core.Error)
	}
	if !rep.Aux.OK && rep.Aux.Error != "" {
		errsList = append(errsList, rep.Aux.Error)
	}
	if len(errsList) > 0 {
		return doctorCheck{
			Name:   "config",
			OK:     false,
			Detail: strings.Join(errsList, "; ") + ignoredSettings(rep.Aux),
			Fix:    "Fix the configuration syntax or value at the named file and line.",
		}
	}
	coreDesc := "default"
	if rep.Core.Present {
		coreDesc = rep.Core.Path
	}
	auxDesc := "default"
	if rep.Aux.Present {
		auxDesc = rep.Aux.Path
	}
	return doctorCheck{
		Name:   "config",
		OK:     true,
		Detail: fmt.Sprintf("core config ok (%s); aux config ok (%s)", coreDesc, auxDesc) + ignoredSettings(rep.Aux),
	}
}

// auxSettingsFile is auxiliary.toml in dir, else aux.toml when only that one exists.
func auxSettingsFile(dir string) string {
	file, was := filepath.Join(dir, "auxiliary.toml"), filepath.Join(dir, "aux.toml")
	if _, err := os.Stat(file); errors.Is(err, os.ErrNotExist) {
		if _, err := os.Stat(was); err == nil {
			return was
		}
	}
	return file
}

// ignoredSettings says that an aux.toml beside the auxiliary.toml that was checked has no effect.
func ignoredSettings(f doctorConfigFile) string {
	was := filepath.Join(filepath.Dir(f.Path), "aux.toml")
	if !f.Present || filepath.Base(f.Path) != "auxiliary.toml" {
		return ""
	}
	if _, err := os.Stat(was); err != nil {
		return ""
	}
	return "; " + was + " is ignored, auxiliary.toml is read"
}

func resolveAuxConfigPath(flagVal, goos string) (path string, explicit bool) {
	v := strings.TrimSpace(flagVal)
	if v != "" {
		explicit = true
	} else if env := strings.TrimSpace(os.Getenv("TRELLIS_AUX_CONFIG")); env != "" {
		v = env
		explicit = true
	} else {
		return auxSettingsFile(backup.DefaultAuxConfig(goos, "")), false
	}
	if strings.HasSuffix(strings.ToLower(v), ".toml") {
		return v, explicit
	}
	if info, err := os.Stat(v); err == nil && !info.IsDir() {
		return v, explicit
	}
	return auxSettingsFile(v), explicit
}

func resolveAuxEndpoint(flagVal, goos string) (ep string, explicit bool) {
	if v := strings.TrimSpace(flagVal); v != "" {
		return v, true
	}
	if env := strings.TrimSpace(os.Getenv("TRELLIS_AUX_SOCKET")); env != "" {
		return env, true
	}
	if goos == "windows" {
		return defaultAuxWindowsPipe, false
	}
	return filepath.Join(release.SystemPlaces("").Run, "aux.sock"), false
}

func auxEndpointExists(ep, goos string) bool {
	if strings.TrimSpace(ep) == "" {
		return false
	}
	if goos == "windows" || isAuxPipePath(ep) {
		_, err := os.Stat(ep)
		return err == nil
	}
	_, err := os.Stat(ep)
	return err == nil
}

func isAuxPipePath(p string) bool {
	l := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(p), "/", `\`))
	return strings.HasPrefix(l, `\\.\pipe\`) || strings.HasPrefix(l, `\\?\pipe\`)
}

func validateCoreConfigFile(path string) doctorConfigFile {
	res := doctorConfigFile{Path: path, OK: true}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return res
	}
	if err != nil {
		res.Present = true
		res.OK = false
		res.Error = fmt.Sprintf("%s: %v", path, err)
		return res
	}
	res.Present = true
	if _, err := tomlsub.Parse(data, path); err != nil {
		res.OK = false
		res.Error = err.Error()
		return res
	}
	for _, fn := range []func() error{
		func() error { _, err := budget.LoadConfig(path); return err },
		func() error { _, err := budget.LoadFleetConfig(path); return err },
		func() error { _, err := loadPaneConfig(path); return err },
		func() error { _, err := loadPrototype(path); return err },
	} {
		if err := fn(); err != nil {
			res.OK = false
			res.Error = formatCoreConfigErr(path, data, err)
			return res
		}
	}
	return res
}

func formatCoreConfigErr(path string, data []byte, err error) string {
	msg := err.Error()
	if strings.Contains(msg, "line ") {
		if strings.Contains(msg, filepath.Base(path)) {
			return msg
		}
		return fmt.Sprintf("%s: %s", path, msg)
	}
	line := 1
	if strings.Contains(msg, "[pane]") {
		if n := findSectionLine(data, "pane"); n > 0 {
			line = n
		}
	}
	return fmt.Sprintf("%s line %d: %s", path, line, msg)
}

func findSectionLine(data []byte, section string) int {
	want := "[" + section + "]"
	for i, raw := range strings.Split(string(data), "\n") {
		if strings.TrimSpace(tomlsub.StripComment(raw)) == want {
			return i + 1
		}
	}
	return 0
}

func validateAuxConfigFile(path string) doctorConfigFile {
	res := doctorConfigFile{Path: path, OK: true}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return res
	}
	if err != nil {
		res.Present = true
		res.OK = false
		res.Error = fmt.Sprintf("%s: %v", path, err)
		return res
	}
	res.Present = true
	doc, err := tomlsub.Parse(data, path)
	if err != nil {
		res.OK = false
		res.Error = err.Error()
		return res
	}
	if err := validateAuxConfigValues(doc); err != nil {
		res.OK = false
		res.Error = err.Error()
		return res
	}
	return res
}

func validateAuxConfigValues(doc *tomlsub.Doc) error {
	if emb, ok := doc.Table("memory").Get("embedder"); ok {
		if s, _ := emb.Str(); s != "minilm" && s != "hash" && s != "off" {
			return doc.Errorf(emb.Line, "memory.embedder must be \"minilm\", \"hash\" or \"off\", got %v", emb.Value)
		}
	}
	for _, lane := range []string{"compaction", "curation", "search"} {
		tbl := doc.Table("lanes." + lane)
		if m, ok := tbl.Get("model"); ok {
			if _, err := m.Str(); err != nil {
				return doc.Errorf(m.Line, "lanes.%s.model must be a string", lane)
			}
		}
		if fb, ok := tbl.Get("fallback"); ok {
			if _, err := fb.Strings(); err != nil {
				return doc.Errorf(fb.Line, "lanes.%s.fallback must be an array of strings", lane)
			}
		}
	}
	for _, k := range []string{"settle_s", "cpu_pct"} {
		if v, ok := doc.Table("background").Get(k); ok {
			if n, ok := v.Value.(float64); !ok || n < 0 {
				return doc.Errorf(v.Line, "background.%s must be a non-negative number", k)
			}
		}
	}
	pages := doc.Table("minion_pages")
	if v, ok := pages.Get("enabled"); ok {
		if _, err := v.Bool(); err != nil {
			return doc.Errorf(v.Line, "minion_pages.enabled must be a boolean")
		}
	}
	if v, ok := pages.Get("port"); ok {
		if n, err := v.Int(); err != nil || n < 0 || n > 65535 {
			return doc.Errorf(v.Line, "minion_pages.port must be an integer between 0 and 65535")
		}
	}
	return nil
}

func probeAuxService(ctx context.Context, endpoint, goos string, timeout time.Duration) (*doctorAuxReport, []doctorCheck) {
	rep := &doctorAuxReport{
		Endpoint:   endpoint,
		Background: doctorBackgroundStatus{State: "unknown"},
	}

	conn, err := dialAuxEndpoint(ctx, endpoint, goos, timeout)
	if err != nil {
		rep.Note = err.Error()
		checks := []doctorCheck{
			{
				Name:   "aux_health",
				OK:     false,
				Detail: fmt.Sprintf("aux not reachable at %s: %v", endpoint, err),
				Fix:    "Start aux (trellis-boot / aux-node) or pass --aux-socket with the active aux socket.",
			},
			{
				Name:   "aux_ready",
				OK:     false,
				Detail: "aux not ready: socket unreachable",
				Fix:    "Start aux so it listens and answers on the aux socket.",
			},
		}
		return rep, checks
	}
	defer conn.Close()

	rep.Reachable = true
	healthCheck := doctorCheck{
		Name:   "aux_health",
		OK:     true,
		Detail: fmt.Sprintf("aux alive (socket %s accepted connection)", endpoint),
	}

	reader := bufio.NewReader(conn)
	var agentRes struct {
		Agents []doctorAgentRow `json:"agents"`
	}
	if rpcErr := callAuxRPC(ctx, conn, reader, 1, "agent.list", map[string]any{}, timeout, &agentRes); rpcErr != nil {
		rep.Ready = false
		rep.Note = fmt.Sprintf("aux not ready: %v", rpcErr)
		readyCheck := doctorCheck{
			Name:   "aux_ready",
			OK:     false,
			Detail: fmt.Sprintf("aux not ready: agent.list failed: %v", rpcErr),
			Fix:    "Aux accepted the connection but did not answer agent.list; inspect aux logs and restart aux.",
		}
		return rep, []doctorCheck{healthCheck, readyCheck}
	}

	rep.Ready = true
	readyCheck := doctorCheck{
		Name:   "aux_ready",
		OK:     true,
		Detail: "aux ready (agent.list answered)",
	}

	rep.Agents = agentRes.Agents
	agentsCheck, bg := evaluateDoctorAgents(agentRes.Agents)
	rep.Background = bg

	warnings, warnCheck := probeDoctorWarnings(ctx, conn, reader, endpoint, goos, timeout)
	rep.Warnings = warnings

	return rep, []doctorCheck{healthCheck, readyCheck, agentsCheck, warnCheck}
}

func dialAuxEndpoint(ctx context.Context, endpoint, goos string, timeout time.Duration) (io.ReadWriteCloser, error) {
	if goos == "windows" || isAuxPipePath(endpoint) {
		if runtime.GOOS != "windows" {
			return nil, fmt.Errorf("named pipe %s only exists on Windows", endpoint)
		}
		ep := endpoint
		if !isAuxPipePath(ep) {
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
	d := net.Dialer{Timeout: timeout}
	return d.DialContext(ctx, "unix", endpoint)
}

type jsonRPCError struct {
	Code    int         `json:"code"`
	Message string      `json:"message"`
	Data    *errs.Error `json:"data"`
}

func (e *jsonRPCError) Error() string {
	if e.Data != nil && e.Data.Message != "" {
		return e.Data.Error()
	}
	return fmt.Sprintf("rpc error %d: %s", e.Code, e.Message)
}

func callAuxRPC(ctx context.Context, conn io.ReadWriteCloser, reader *bufio.Reader, id int, method string, params any, timeout time.Duration, out any) error {
	req := map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
		"params":  params,
	}
	raw, err := json.Marshal(req)
	if err != nil {
		return err
	}

	type rpcOutcome struct {
		line []byte
		err  error
	}
	ch := make(chan rpcOutcome, 1)
	go func() {
		if _, werr := conn.Write(append(raw, '\n')); werr != nil {
			ch <- rpcOutcome{err: werr}
			return
		}
		for {
			line, rerr := reader.ReadBytes('\n')
			if rerr != nil {
				ch <- rpcOutcome{err: rerr}
				return
			}
			var probe struct {
				ID json.RawMessage `json:"id"`
			}
			if json.Unmarshal(line, &probe) == nil && len(probe.ID) > 0 && string(probe.ID) != "null" {
				ch <- rpcOutcome{line: line}
				return
			}
		}
	}()

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	var res rpcOutcome
	select {
	case res = <-ch:
	case <-timer.C:
		_ = conn.Close()
		return fmt.Errorf("timed out after %s", timeout)
	case <-ctx.Done():
		_ = conn.Close()
		return ctx.Err()
	}

	if res.err != nil {
		return res.err
	}
	var resp struct {
		Result json.RawMessage `json:"result"`
		Error  *jsonRPCError   `json:"error"`
	}
	if err := json.Unmarshal(res.line, &resp); err != nil {
		return err
	}
	if resp.Error != nil {
		return resp.Error
	}
	if out != nil && len(resp.Result) > 0 {
		return json.Unmarshal(resp.Result, out)
	}
	return nil
}

func evaluateDoctorAgents(agents []doctorAgentRow) (doctorCheck, doctorBackgroundStatus) {
	var (
		bgRow *doctorAgentRow
		names = make([]string, 0, len(agents))
	)
	for i := range agents {
		names = append(names, agents[i].Agent)
		if agents[i].Agent == budget.BackgroundAgent {
			bgRow = &agents[i]
		}
	}
	if bgRow == nil {
		return doctorCheck{
			Name:   "agents",
			OK:     false,
			Detail: fmt.Sprintf("found %d agent(s) (%s), but background agent is missing", len(agents), cmp.Or(strings.Join(names, ", "), "none")),
			Fix:    "Ensure agents/background.toml exists and aux background service is running.",
		}, doctorBackgroundStatus{
			Present: false,
			State:   "missing",
		}
	}

	bg := classifyBackgroundAgent(*bgRow)
	bgSummary := bg.State
	if len(bg.Issues) > 0 {
		bgSummary = fmt.Sprintf("issues (%s)", strings.Join(bg.Issues, "; "))
	}
	return doctorCheck{
		Name:   "agents",
		OK:     true,
		Detail: fmt.Sprintf("%d agent(s) found (%s); background: %s", len(agents), strings.Join(names, ", "), bgSummary),
	}, bg
}

func classifyBackgroundAgent(row doctorAgentRow) doctorBackgroundStatus {
	st := doctorBackgroundStatus{
		Present: true,
		Status:  row.Status,
	}
	parts := strings.Split(row.Status, "·")
	head := ""
	if len(parts) > 0 {
		head = strings.ToLower(strings.TrimSpace(parts[0]))
	}
	// background.ts formats status as "<state> · <N> waiting[ · <issue>...]".
	if len(parts) > 2 {
		for _, p := range parts[2:] {
			if t := strings.TrimSpace(p); t != "" {
				st.Issues = append(st.Issues, t)
			}
		}
	}
	if len(st.Issues) > 0 || row.State == "paused" {
		if len(st.Issues) == 0 {
			st.Issues = []string{"background agent is paused"}
		}
		st.State = "issues"
		return st
	}
	if row.State == "running" || head == "working" || head == "idle" {
		st.State = "running"
		return st
	}
	st.State = "sleeping"
	return st
}

func probeDoctorWarnings(ctx context.Context, conn io.ReadWriteCloser, reader *bufio.Reader, endpoint, goos string, timeout time.Duration) ([]doctorWarningGroup, doctorCheck) {
	var reply struct {
		Groups []struct {
			FP        string `json:"fp"`
			Level     string `json:"level"`
			Component string `json:"component"`
			Code      string `json:"code"`
			Count     int    `json:"count"`
			FirstAt   string `json:"first_at"`
			LastAt    string `json:"last_at"`
			Sample    struct {
				Msg string `json:"msg"`
			} `json:"sample"`
		} `json:"groups"`
		Error *struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}

	params := map[string]any{
		"level":   "warn",
		"grouped": true,
		"limit":   maxDoctorWarningGroups,
	}
	err := callAuxRPC(ctx, conn, reader, 2, "log.tail", params, timeout, &reply)
	if err != nil {
		if errors.Is(err, io.EOF) {
			if c2, derr := dialAuxEndpoint(ctx, endpoint, goos, timeout); derr == nil {
				defer c2.Close()
				err = callAuxRPC(ctx, c2, bufio.NewReader(c2), 2, "log.tail", params, timeout, &reply)
			}
		}
	}
	if err != nil {
		var rpcErr *jsonRPCError
		if errors.As(err, &rpcErr) && rpcErr.Code == -32601 {
			return nil, doctorCheck{
				Name:   "warnings",
				OK:     true,
				Detail: "skipped: log.tail not supported on this aux socket",
			}
		}
		return nil, doctorCheck{
			Name:   "warnings",
			OK:     true,
			Detail: fmt.Sprintf("warnings unavailable: %v", err),
		}
	}
	if reply.Error != nil {
		return nil, doctorCheck{
			Name:   "warnings",
			OK:     true,
			Detail: fmt.Sprintf("warnings unavailable: %s: %s", reply.Error.Code, reply.Error.Message),
		}
	}

	groups := make([]doctorWarningGroup, 0, len(reply.Groups))
	for _, g := range reply.Groups {
		groups = append(groups, doctorWarningGroup{
			FP:        g.FP,
			Level:     g.Level,
			Component: g.Component,
			Code:      g.Code,
			Count:     g.Count,
			FirstAt:   g.FirstAt,
			LastAt:    g.LastAt,
			Message:   g.Sample.Msg,
		})
	}
	slices.SortStableFunc(groups, func(a, b doctorWarningGroup) int {
		if c := cmp.Compare(b.Count, a.Count); c != 0 {
			return c
		}
		return cmp.Compare(b.LastAt, a.LastAt)
	})
	if len(groups) > maxDoctorWarningGroups {
		groups = groups[:maxDoctorWarningGroups]
	}

	if len(groups) == 0 {
		return groups, doctorCheck{
			Name:   "warnings",
			OK:     true,
			Detail: "no recent warnings",
		}
	}
	parts := make([]string, 0, len(groups))
	for _, g := range groups {
		label := cmp.Or(g.Message, g.Code, g.Component, g.FP)
		parts = append(parts, fmt.Sprintf("x%d %s", g.Count, label))
	}
	return groups, doctorCheck{
		Name:   "warnings",
		OK:     true,
		Detail: fmt.Sprintf("top %d warning group(s): %s", len(groups), strings.Join(parts, "; ")),
	}
}
