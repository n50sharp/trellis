// Doctor config, aux health/readiness, agents (including background), and warning-group checks
// (docs/spec/01-prd.md E05-S05, docs/spec/03-architecture.md section 3.3, docs/spec/05-design.md
// section 8, v1.1.1 D9 V5).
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
	"strconv"
	"strings"
	"time"

	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/errs"
)

const (
	defaultAuxLinuxSocket  = "/run/trellis/aux/aux.sock"
	defaultAuxWindowsPipe  = `\\.\pipe\trellis-aux`
	defaultAuxLinuxDir     = "/etc/trellis/aux"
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
			Detail: strings.Join(errsList, "; "),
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
		Detail: fmt.Sprintf("core config ok (%s); aux config ok (%s)", coreDesc, auxDesc),
	}
}

func defaultAuxConfigDir(goos string) string {
	if goos == "windows" {
		pd := cmp.Or(strings.TrimSpace(os.Getenv("ProgramData")), `C:\ProgramData`)
		return filepath.Join(pd, "Trellis", "config", "aux")
	}
	return defaultAuxLinuxDir
}

func resolveAuxConfigPath(flagVal, goos string) (path string, explicit bool) {
	v := strings.TrimSpace(flagVal)
	if v != "" {
		explicit = true
	} else if env := strings.TrimSpace(os.Getenv("TRELLIS_AUX_CONFIG")); env != "" {
		v = env
		explicit = true
	} else {
		return filepath.Join(defaultAuxConfigDir(goos), "aux.toml"), false
	}
	if strings.HasSuffix(strings.ToLower(v), ".toml") {
		return v, explicit
	}
	if info, err := os.Stat(v); err == nil && !info.IsDir() {
		return v, explicit
	}
	return filepath.Join(v, "aux.toml"), explicit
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
	return defaultAuxLinuxSocket, false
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
	if _, err := parseTomlSubset(data, path); err != nil {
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
		if strings.TrimSpace(stripTomlInlineComment(raw)) == want {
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
	doc, err := parseTomlSubset(data, path)
	if err != nil {
		res.OK = false
		res.Error = err.Error()
		return res
	}
	if err := validateAuxConfigValues(doc, path); err != nil {
		res.OK = false
		res.Error = err.Error()
		return res
	}
	return res
}

type tomlValue struct {
	val  any
	line int
}

type tomlDoc struct {
	tables map[string]map[string]tomlValue
}

func parseTomlSubset(data []byte, path string) (*tomlDoc, error) {
	doc := &tomlDoc{tables: map[string]map[string]tomlValue{"": {}}}
	section := ""
	lines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")

	bad := func(line int, format string, args ...any) error {
		return fmt.Errorf("%s line %d: %s", path, line, fmt.Sprintf(format, args...))
	}

	for idx := 0; idx < len(lines); idx++ {
		lineNum := idx + 1
		noComment := strings.TrimSpace(stripTomlInlineComment(lines[idx]))
		if noComment == "" {
			continue
		}
		if strings.HasPrefix(noComment, "[") {
			if !strings.HasSuffix(noComment, "]") {
				return nil, bad(lineNum, "unterminated table header")
			}
			sec, err := parseTomlTableHeader(noComment[1 : len(noComment)-1])
			if err != nil {
				return nil, bad(lineNum, "%v", err)
			}
			section = sec
			if _, ok := doc.tables[section]; !ok {
				doc.tables[section] = map[string]tomlValue{}
			}
			continue
		}
		eqIdx := findTomlAssignment(noComment)
		if eqIdx <= 0 {
			return nil, bad(lineNum, "expected key = value")
		}
		key, err := parseTomlKey(noComment[:eqIdx])
		if err != nil {
			return nil, bad(lineNum, "%v", err)
		}
		rawLine := lines[idx]
		rawEq := strings.IndexByte(rawLine, '=')
		if rawEq < 0 {
			return nil, bad(lineNum, "expected key = value")
		}
		valPart := rawLine[rawEq+1:]
		trimmedVal := strings.TrimLeft(valPart, " \t")

		var parsed any
		switch {
		case strings.HasPrefix(trimmedVal, `"""`) || strings.HasPrefix(trimmedVal, `'''`):
			delim := trimmedVal[:3]
			acc := trimmedVal[3:]
			acc = strings.TrimPrefix(acc, "\n")
			closeIdx := strings.Index(acc, delim)
			for closeIdx == -1 {
				idx++
				if idx >= len(lines) {
					return nil, bad(lineNum, "unterminated multiline string for key %q", key)
				}
				if len(acc) > 0 {
					acc += "\n" + lines[idx]
				} else {
					acc = lines[idx]
				}
				closeIdx = strings.Index(acc, delim)
			}
			after := strings.TrimSpace(stripTomlInlineComment(acc[closeIdx+3:]))
			if after != "" {
				return nil, bad(idx+1, "unexpected trailing content after multiline string")
			}
			parsed = acc[:closeIdx]
		case strings.HasPrefix(trimmedVal, "["):
			acc := trimmedVal
			for !isTomlArrayBalanced(acc) {
				idx++
				if idx >= len(lines) {
					return nil, bad(lineNum, "unterminated array for key %q", key)
				}
				acc += "\n" + lines[idx]
			}
			arr, err := parseTomlStringArray(acc)
			if err != nil {
				return nil, bad(lineNum, "%v", err)
			}
			parsed = arr
		default:
			v, err := parseTomlScalar(stripTomlInlineComment(valPart))
			if err != nil {
				return nil, bad(lineNum, "%v", err)
			}
			parsed = v
		}
		doc.tables[section][key] = tomlValue{val: parsed, line: lineNum}
	}
	return doc, nil
}

func validateAuxConfigValues(doc *tomlDoc, path string) error {
	bad := func(line int, msg string) error {
		return fmt.Errorf("%s line %d: %s", path, line, msg)
	}
	if mem, ok := doc.tables["memory"]; ok {
		if emb, exists := mem["embedder"]; exists {
			s, ok := emb.val.(string)
			if !ok || (s != "minilm" && s != "hash" && s != "off") {
				return bad(emb.line, fmt.Sprintf("memory.embedder must be \"minilm\", \"hash\" or \"off\", got %v", emb.val))
			}
		}
	}
	for _, lane := range []string{"compaction", "curation", "search"} {
		tbl, ok := doc.tables["lanes."+lane]
		if !ok {
			continue
		}
		if m, exists := tbl["model"]; exists {
			if _, ok := m.val.(string); !ok {
				return bad(m.line, fmt.Sprintf("lanes.%s.model must be a string", lane))
			}
		}
		if fb, exists := tbl["fallback"]; exists {
			if _, ok := fb.val.([]string); !ok {
				return bad(fb.line, fmt.Sprintf("lanes.%s.fallback must be an array of strings", lane))
			}
		}
	}
	if bg, ok := doc.tables["background"]; ok {
		for _, k := range []string{"settle_s", "cpu_pct"} {
			if v, exists := bg[k]; exists {
				n, ok := v.val.(float64)
				if !ok || n < 0 {
					return bad(v.line, fmt.Sprintf("background.%s must be a non-negative number", k))
				}
			}
		}
	}
	if mp, ok := doc.tables["minion_pages"]; ok {
		if v, exists := mp["enabled"]; exists {
			if _, ok := v.val.(bool); !ok {
				return bad(v.line, "minion_pages.enabled must be a boolean")
			}
		}
		if v, exists := mp["port"]; exists {
			n, ok := v.val.(float64)
			if !ok || n < 0 || n > 65535 || n != float64(int(n)) {
				return bad(v.line, "minion_pages.port must be an integer between 0 and 65535")
			}
		}
	}
	return nil
}

func stripTomlInlineComment(raw string) string {
	inBasic, inLiteral, escaped := false, false, false
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if inBasic {
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == '"' {
				inBasic = false
			}
			continue
		}
		if inLiteral {
			if ch == '\'' {
				inLiteral = false
			}
			continue
		}
		switch ch {
		case '"':
			inBasic = true
		case '\'':
			inLiteral = true
		case '#':
			return raw[:i]
		}
	}
	return raw
}

func parseTomlTableHeader(body string) (string, error) {
	s := strings.TrimSpace(body)
	if s == "" {
		return "", errors.New("empty TOML table header")
	}
	var parts []string
	i := 0
	for i < len(s) {
		for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
			i++
		}
		if i >= len(s) {
			break
		}
		switch s[i] {
		case '"':
			end := findClosingBasicQuote(s, i+1)
			if end < 0 {
				return "", errors.New("unterminated quoted table key")
			}
			unq, err := strconv.Unquote(s[i : end+1])
			if err != nil {
				return "", err
			}
			parts = append(parts, unq)
			i = end + 1
		case '\'':
			end := strings.IndexByte(s[i+1:], '\'')
			if end < 0 {
				return "", errors.New("unterminated literal table key")
			}
			parts = append(parts, s[i+1:i+1+end])
			i += end + 2
		default:
			start := i
			for i < len(s) && isTomlBareKeyChar(s[i]) {
				i++
			}
			if i == start {
				return "", fmt.Errorf("unexpected character %q in table header", s[i])
			}
			parts = append(parts, s[start:i])
		}
		for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
			i++
		}
		if i < len(s) {
			if s[i] != '.' {
				return "", fmt.Errorf("expected '.' in table header near %q", s[i:])
			}
			i++
			if i >= len(s) {
				return "", errors.New("trailing '.' in table header")
			}
		}
	}
	return strings.Join(parts, "."), nil
}

func findTomlAssignment(line string) int {
	if line == "" {
		return -1
	}
	if line[0] == '"' {
		end := findClosingBasicQuote(line, 1)
		if end < 0 {
			return -1
		}
		rest := strings.TrimLeft(line[end+1:], " \t")
		if !strings.HasPrefix(rest, "=") {
			return -1
		}
		return strings.IndexByte(line[end+1:], '=') + end + 1
	}
	if line[0] == '\'' {
		end := strings.IndexByte(line[1:], '\'')
		if end < 0 {
			return -1
		}
		end += 1
		rest := strings.TrimLeft(line[end+1:], " \t")
		if !strings.HasPrefix(rest, "=") {
			return -1
		}
		return strings.IndexByte(line[end+1:], '=') + end + 1
	}
	return strings.IndexByte(line, '=')
}

func parseTomlKey(raw string) (string, error) {
	k := strings.TrimSpace(raw)
	if len(k) >= 2 && k[0] == '"' && k[len(k)-1] == '"' {
		return strconv.Unquote(k)
	}
	if len(k) >= 2 && k[0] == '\'' && k[len(k)-1] == '\'' {
		return k[1 : len(k)-1], nil
	}
	if k == "" {
		return "", errors.New("empty TOML key")
	}
	for i := 0; i < len(k); i++ {
		if !isTomlBareKeyChar(k[i]) {
			return "", fmt.Errorf("invalid TOML key %q", k)
		}
	}
	return k, nil
}

func isTomlBareKeyChar(ch byte) bool {
	return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-'
}

func findClosingBasicQuote(s string, start int) int {
	esc := false
	for i := start; i < len(s); i++ {
		if esc {
			esc = false
			continue
		}
		if s[i] == '\\' {
			esc = true
			continue
		}
		if s[i] == '"' {
			return i
		}
	}
	return -1
}

func isTomlArrayBalanced(text string) bool {
	depth, inBasic, inLiteral, esc := 0, false, false, false
	for i := 0; i < len(text); i++ {
		ch := text[i]
		if inBasic {
			if esc {
				esc = false
			} else if ch == '\\' {
				esc = true
			} else if ch == '"' {
				inBasic = false
			}
			continue
		}
		if inLiteral {
			if ch == '\'' {
				inLiteral = false
			}
			continue
		}
		switch ch {
		case '"':
			inBasic = true
		case '\'':
			inLiteral = true
		case '#':
			nl := strings.IndexByte(text[i:], '\n')
			if nl < 0 {
				return false
			}
			i += nl
		case '[':
			depth++
		case ']':
			depth--
			if depth == 0 {
				return true
			}
		}
	}
	return false
}

func parseTomlStringArray(raw string) ([]string, error) {
	items := []string{}
	i := 1
	for i < len(raw) {
		for i < len(raw) && (raw[i] == ' ' || raw[i] == '\t' || raw[i] == '\r' || raw[i] == '\n') {
			i++
		}
		if i < len(raw) && raw[i] == '#' {
			nl := strings.IndexByte(raw[i:], '\n')
			if nl < 0 {
				break
			}
			i += nl + 1
			continue
		}
		if i >= len(raw) {
			return nil, errors.New("unterminated TOML array")
		}
		if raw[i] == ']' {
			if trailing := strings.TrimSpace(stripTomlInlineComment(raw[i+1:])); trailing != "" {
				return nil, fmt.Errorf("unexpected trailing tokens after array: %s", trailing)
			}
			return items, nil
		}
		var elem string
		switch raw[i] {
		case '"':
			end := findClosingBasicQuote(raw, i+1)
			if end < 0 {
				return nil, errors.New("unterminated string in TOML array")
			}
			unq, err := strconv.Unquote(raw[i : end+1])
			if err != nil {
				return nil, err
			}
			elem = unq
			i = end + 1
		case '\'':
			end := strings.IndexByte(raw[i+1:], '\'')
			if end < 0 {
				return nil, errors.New("unterminated literal string in TOML array")
			}
			elem = raw[i+1 : i+1+end]
			i += end + 2
		default:
			return nil, fmt.Errorf("expected string element in TOML array near %q", raw[i:])
		}
		items = append(items, elem)
		for i < len(raw) && (raw[i] == ' ' || raw[i] == '\t' || raw[i] == '\r' || raw[i] == '\n') {
			i++
		}
		if i < len(raw) && raw[i] == '#' {
			nl := strings.IndexByte(raw[i:], '\n')
			if nl < 0 {
				return nil, errors.New("unterminated TOML array")
			}
			i += nl + 1
			for i < len(raw) && (raw[i] == ' ' || raw[i] == '\t' || raw[i] == '\r' || raw[i] == '\n') {
				i++
			}
		}
		if i < len(raw) && raw[i] == ',' {
			i++
			continue
		}
		if i < len(raw) && raw[i] == ']' {
			continue
		}
		return nil, fmt.Errorf("expected ',' or ']' in TOML array near %q", raw[i:])
	}
	return nil, errors.New("unterminated TOML array")
}

func parseTomlScalar(raw string) (any, error) {
	v := strings.TrimSpace(raw)
	if v == "true" {
		return true, nil
	}
	if v == "false" {
		return false, nil
	}
	if strings.HasPrefix(v, `"`) {
		end := findClosingBasicQuote(v, 1)
		if end < 0 {
			return nil, errors.New("unterminated basic string")
		}
		if rest := strings.TrimSpace(v[end+1:]); rest != "" {
			return nil, fmt.Errorf("unexpected trailing content after string: %s", rest)
		}
		return strconv.Unquote(v[:end+1])
	}
	if strings.HasPrefix(v, `'`) {
		end := strings.IndexByte(v[1:], '\'')
		if end < 0 {
			return nil, errors.New("unterminated literal string")
		}
		if rest := strings.TrimSpace(v[end+2:]); rest != "" {
			return nil, fmt.Errorf("unexpected trailing content after literal string: %s", rest)
		}
		return v[1 : end+1], nil
	}
	clean := strings.ReplaceAll(v, "_", "")
	if clean != "" {
		if f, err := strconv.ParseFloat(clean, 64); err == nil && f == f {
			return f, nil
		}
	}
	return nil, fmt.Errorf("unsupported TOML value %q", v)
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
