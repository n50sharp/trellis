// Package policy implements the Cedar policy decision engine for the Trellis core.
//
// Spec references:
//   - docs/spec/01-prd.md: E05 (workspace boundary, escalations), E10 (E10-S01, E10-S03, E10-S05), E26-S02
//   - docs/spec/03-architecture.md: section 5.1 K4, section 9.4, section 12 ADR-003, section 14 spike N S5
//   - docs/spec/05-design.md: section 2.2 (policy.decide), section 6.3 (Engine.Decide, Engine.Swap)
//   - specs/007-m2-join-and-trust/spec.md: design decisions 2, 12, 13
package policy

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"

	"github.com/cedar-policy/cedar-go"
	expast "github.com/cedar-policy/cedar-go/x/exp/ast"
	"github.com/cedar-policy/cedar-go/x/exp/schema"
	"github.com/cedar-policy/cedar-go/x/exp/schema/resolved"
	"github.com/cedar-policy/cedar-go/x/exp/schema/validate"
)

// Effect represents the deterministic three-way outcome of a policy check.
type Effect string

// Outcome is an alias for Effect.
type Outcome = Effect

const (
	// Permit indicates at least one Cedar permit policy matched and no forbid policy matched.
	Permit Effect = "permit"
	// Forbid indicates at least one Cedar forbid policy matched.
	Forbid Effect = "forbid"
	// Ask indicates neither a permit nor a forbid policy matched (default-deny turns into approval required).
	Ask Effect = "ask"
)

// Bundle holds a Cedar schema and policy set document to be validated, compiled,
// and atomically swapped into an Engine.
type Bundle struct {
	Version  string `json:"version,omitempty"`
	Schema   []byte `json:"schema,omitempty"`
	Policies []byte `json:"policies"`
}

// Resource describes the target resource of a policy authorization request.
type Resource struct {
	Type  string            `json:"type,omitempty"`
	ID    string            `json:"id,omitempty"`
	Path  string            `json:"path,omitempty"`
	Host  string            `json:"host,omitempty"`
	Attrs map[string]string `json:"attrs,omitempty"`
}

// Context carries request-scoped attributes such as risk level (1-5) and the agent's workspace root.
type Context struct {
	Risk          int    `json:"risk"`
	WorkspaceRoot string `json:"workspace_root,omitempty"`
}

// Request represents a policy check input for Engine.Decide.
type Request struct {
	Principal string   `json:"principal"`
	Action    string   `json:"action"`
	Resource  Resource `json:"resource"`
	Context   Context  `json:"context"`
}

// UnmarshalJSON supports both string principals ("agent:coder", "agent") and object principals
// ({"type":"agent","id":"coder"} or {"kind":"agent","id":"coder"}).
func (r *Request) UnmarshalJSON(data []byte) error {
	var raw struct {
		Principal json.RawMessage `json:"principal"`
		Action    string          `json:"action"`
		Resource  Resource        `json:"resource"`
		Context   Context         `json:"context"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	r.Action = raw.Action
	r.Resource = raw.Resource
	r.Context = raw.Context

	if len(raw.Principal) == 0 {
		r.Principal = ""
		return nil
	}
	var s string
	if err := json.Unmarshal(raw.Principal, &s); err == nil {
		r.Principal = s
		return nil
	}
	var obj struct {
		Type string `json:"type"`
		Kind string `json:"kind"`
		ID   string `json:"id"`
	}
	if err := json.Unmarshal(raw.Principal, &obj); err != nil {
		return fmt.Errorf("invalid principal %s: %w", string(raw.Principal), err)
	}
	kind := obj.Kind
	if kind == "" {
		kind = obj.Type
	}
	if obj.ID != "" {
		r.Principal = kind + ":" + obj.ID
	} else {
		r.Principal = kind
	}
	return nil
}

// Decision holds the three-way policy decision and the matching policy IDs for audit logging.
type Decision struct {
	Effect        Effect   `json:"decision"`
	Reasons       []string `json:"reasons"`
	PolicyIDs     []string `json:"policy_ids"`
	Errors        []string `json:"errors,omitempty"`
	BundleVersion string   `json:"bundle_version,omitempty"`
	Hardline      bool     `json:"hardline,omitempty"`
}

// IsPermit reports whether the decision is Permit.
func (d Decision) IsPermit() bool { return d.Effect == Permit }

// IsForbid reports whether the decision is Forbid.
func (d Decision) IsForbid() bool { return d.Effect == Forbid }

// IsAsk reports whether the decision is Ask.
func (d Decision) IsAsk() bool { return d.Effect == Ask }

// String returns the string form of the decision effect ("permit", "forbid", or "ask").
func (d Decision) String() string { return string(d.Effect) }

//go:embed builtin/schema.cedarschema
var builtinSchemaBytes []byte

//go:embed builtin/hardline.cedar
var builtinHardlineBytes []byte

//go:embed builtin/nobundle.cedar
var builtinNoBundleBytes []byte

// K6b (C17, docs/78-v110-design.md 6.2): the background agent never writes to a remote repository. Compiled into the
// hard line set, so a match is forbid with hardline=true whatever bundle is active.
//
//go:embed builtin/background.cedar
var builtinBackgroundBytes []byte

// hardlineSource is the hard line plus the built-in background forbid, compiled as one set.
func hardlineSource() []byte {
	out := make([]byte, 0, len(builtinHardlineBytes)+len(builtinBackgroundBytes)+1)
	out = append(out, builtinHardlineBytes...)
	out = append(out, '\n')
	return append(out, builtinBackgroundBytes...)
}

var (
	hardlineSet      *cedar.PolicySet
	noBundleCompiled *compiledBundle
)

func init() {
	rs, err := compileSchema(builtinSchemaBytes)
	if err == nil {
		hardlineSet, err = compilePolicySet(rs, "hardline.cedar", hardlineSource())
	}
	var nbSet *cedar.PolicySet
	if err == nil {
		nbSet, err = compilePolicySet(rs, "nobundle.cedar", builtinNoBundleBytes)
	}
	if err != nil {
		panic(err)
	}
	noBundleCompiled = &compiledBundle{
		version: "none", schemaBytes: builtinSchemaBytes,
		resolvedSchema: rs, policySet: nbSet, noBundle: true,
	}
}

type compiledBundle struct {
	version        string
	schemaBytes    []byte
	resolvedSchema *resolved.Schema
	policySet      *cedar.PolicySet
	noBundle       bool
}

// Engine evaluates Requests against an atomically swappable Cedar policy Bundle.
type Engine struct {
	active atomic.Pointer[compiledBundle]
}

// NewEngine creates a new Engine initialized with the provided Bundle.
func NewEngine(b Bundle) (*Engine, error) {
	e := &Engine{}
	if err := e.Swap(b); err != nil {
		return nil, err
	}
	return e, nil
}

// NewNoBundleEngine returns an Engine loaded with the built-in no-bundle policy set.
func NewNoBundleEngine() *Engine {
	e := &Engine{}
	e.active.Store(noBundleCompiled)
	return e
}

// NoBundle reports whether the engine is using the built-in no-bundle fallback.
func (e *Engine) NoBundle() bool {
	if e == nil {
		return false
	}
	cur := e.active.Load()
	return cur != nil && cur.noBundle
}

// LoadBundleFromDir loads schema.cedarschema and default.cedar from the given policy directory.
func LoadBundleFromDir(dir string) (Bundle, error) {
	schemaPath := filepath.Join(dir, "schema.cedarschema")
	schemaBytes, err := os.ReadFile(schemaPath)
	if err != nil {
		return Bundle{}, fmt.Errorf("read %s: %w", schemaPath, err)
	}
	policyPath := filepath.Join(dir, "default.cedar")
	policyBytes, err := os.ReadFile(policyPath)
	if err != nil {
		return Bundle{}, fmt.Errorf("read %s: %w", policyPath, err)
	}
	return Bundle{
		Version:  "default",
		Schema:   schemaBytes,
		Policies: policyBytes,
	}, nil
}

func compileSchema(raw []byte) (*resolved.Schema, error) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil, errors.New("policy: bundle contains empty schema")
	}
	var s schema.Schema
	s.SetFilename("schema.cedarschema")
	if err := s.UnmarshalCedar(raw); err != nil {
		return nil, fmt.Errorf("policy: parse schema: %w", err)
	}
	rs, err := s.Resolve()
	if err != nil {
		return nil, fmt.Errorf("policy: resolve schema: %w", err)
	}
	return rs, nil
}

func compilePolicySet(rs *resolved.Schema, name string, raw []byte) (*cedar.PolicySet, error) {
	list, err := cedar.NewPolicyListFromBytes(name, raw)
	if err != nil {
		return nil, fmt.Errorf("policy: parse policies: %w", err)
	}
	if len(list) == 0 {
		return nil, errors.New("policy: bundle parsed zero policies")
	}
	ps := cedar.NewPolicySet()
	for i, p := range list {
		id := cedar.PolicyID(fmt.Sprintf("policy%d", i))
		if annID, ok := p.Annotations()["id"]; ok {
			trimmed := strings.TrimSpace(string(annID))
			if trimmed == "" {
				return nil, fmt.Errorf("policy: empty @id annotation on policy %d", i)
			}
			id = cedar.PolicyID(trimmed)
		}
		if ps.Get(id) != nil {
			return nil, fmt.Errorf("policy: duplicate policy id %q", id)
		}
		ps.Add(id, p)
	}
	validator := validate.New(rs, validate.WithStrict())
	var valErrs []error
	for id, p := range ps.All() {
		if err := validator.Policy(string(id), (*expast.Policy)(p.AST())); err != nil {
			valErrs = append(valErrs, err)
		}
	}
	if len(valErrs) > 0 {
		return nil, fmt.Errorf("policy: schema validation failed: %w", errors.Join(valErrs...))
	}
	return ps, nil
}

// Swap validates and compiles the new bundle before performing an atomic pointer swap.
// If validation or compilation fails, the previous bundle remains active and an error is returned.
func (e *Engine) Swap(b Bundle) error {
	if len(bytes.TrimSpace(b.Policies)) == 0 {
		return errors.New("policy: bundle contains empty policies")
	}

	var (
		rs          *resolved.Schema
		schemaBytes []byte
		err         error
	)

	if b.Schema != nil {
		if rs, err = compileSchema(b.Schema); err != nil {
			return err
		}
		schemaBytes = bytes.Clone(b.Schema)
	} else if cur := e.active.Load(); cur != nil && cur.resolvedSchema != nil {
		rs = cur.resolvedSchema
		schemaBytes = cur.schemaBytes
	} else {
		return errors.New("policy: bundle missing schema and engine has no active schema")
	}

	ps, err := compilePolicySet(rs, "bundle.cedar", b.Policies)
	if err != nil {
		return err
	}

	e.active.Store(&compiledBundle{
		version:        b.Version,
		schemaBytes:    schemaBytes,
		resolvedSchema: rs,
		policySet:      ps,
	})
	return nil
}

// Decide evaluates req against the embedded hard line first, then the active policy bundle,
// returning Permit, Forbid, or Ask along with the sorted matching policy IDs.
func (e *Engine) Decide(req Request) Decision {
	cur := e.active.Load()
	ver := ""
	if cur != nil {
		ver = cur.version
	}
	cedarReq, entities := buildCedarInput(req)
	if hl := evalPolicySet(hardlineSet, entities, cedarReq, ver); hl.Effect == Forbid {
		hl.Hardline = true
		return hl
	}
	if cur == nil || cur.policySet == nil {
		return Decision{Effect: Ask, Reasons: []string{}, PolicyIDs: []string{}}
	}
	return evalPolicySet(cur.policySet, entities, cedarReq, cur.version)
}

func evalPolicySet(ps *cedar.PolicySet, entities cedar.EntityMap, cedarReq cedar.Request, version string) Decision {
	cedarDec, diag := ps.IsAuthorized(entities, cedarReq)

	reasons := make([]string, 0, len(diag.Reasons)+len(diag.Errors))
	for _, r := range diag.Reasons {
		reasons = append(reasons, string(r.PolicyID))
	}

	var (
		diagErrs      []string
		forbidErrored bool
	)
	if len(diag.Errors) > 0 {
		diagErrs = make([]string, 0, len(diag.Errors))
		for _, e := range diag.Errors {
			diagErrs = append(diagErrs, fmt.Sprintf("%s: %s", e.PolicyID, e.Message))
			p := ps.Get(e.PolicyID)
			if p == nil || p.Effect() == cedar.Forbid {
				forbidErrored = true
				if !slices.Contains(reasons, string(e.PolicyID)) {
					reasons = append(reasons, string(e.PolicyID))
				}
			}
		}
	}

	slices.Sort(reasons)

	var effect Effect
	switch {
	case forbidErrored:
		// Fail closed if any forbid policy raised a runtime evaluation error.
		effect = Forbid
	case cedarDec == cedar.Allow:
		effect = Permit
	case len(diag.Reasons) > 0:
		// In cedar-go, Deny with non-empty diag.Reasons means at least one forbid policy matched.
		effect = Forbid
	default:
		// In cedar-go, Deny with empty diag.Reasons means no policy matched (default-deny -> Ask).
		effect = Ask
	}

	return Decision{
		Effect:        effect,
		Reasons:       reasons,
		PolicyIDs:     slices.Clone(reasons),
		Errors:        diagErrs,
		BundleVersion: version,
	}
}

func buildCedarInput(req Request) (cedar.Request, cedar.EntityMap) {
	principalType, principalID := parsePrincipal(req.Principal)
	principalUID := cedar.NewEntityUID(principalType, cedar.String(principalID))

	actionUID := cedar.NewEntityUID(cedar.EntityType("Action"), cedar.String(strings.TrimSpace(req.Action)))

	rawPath := req.Resource.Path
	if rawPath == "" && req.Resource.Attrs != nil {
		rawPath = req.Resource.Attrs["path"]
	}
	rawHost := req.Resource.Host
	if rawHost == "" && req.Resource.Attrs != nil {
		rawHost = req.Resource.Attrs["host"]
	}

	normPath, normPathLC, normWS, inWorkspace := evaluateWorkspacePath(rawPath, req.Context.WorkspaceRoot)
	normHost, hostClass := normalizeAndClassifyHost(rawHost)

	resID := req.Resource.ID
	if resID == "" {
		switch {
		case normPath != "":
			resID = normPath
		case normHost != "":
			resID = normHost
		default:
			resID = "default"
		}
	}
	resourceUID := cedar.NewEntityUID(cedar.EntityType("Resource"), cedar.String(resID))

	resAttrs := cedar.RecordMap{
		"path":         cedar.String(normPath),
		"path_lc":      cedar.String(normPathLC),
		"host":         cedar.String(normHost),
		"host_class":   cedar.String(hostClass),
		"in_workspace": cedar.Boolean(inWorkspace),
	}
	for k, v := range req.Resource.Attrs {
		ck := cedar.String(k)
		if _, exists := resAttrs[ck]; !exists {
			if k == "argv" {
				v = normalizeArgv(v)
			}
			resAttrs[ck] = cedar.String(v)
		}
	}

	ctxRecord := cedar.NewRecord(cedar.RecordMap{
		"risk":           cedar.Long(req.Context.Risk),
		"workspace_root": cedar.String(normWS),
	})

	entities := cedar.EntityMap{
		principalUID: cedar.Entity{
			UID: principalUID,
			Attributes: cedar.NewRecord(cedar.RecordMap{
				"id": cedar.String(principalID),
			}),
		},
		resourceUID: cedar.Entity{
			UID:        resourceUID,
			Attributes: cedar.NewRecord(resAttrs),
		},
	}

	return cedar.Request{
		Principal: principalUID,
		Action:    actionUID,
		Resource:  resourceUID,
		Context:   ctxRecord,
	}, entities
}

var argvReplacer = strings.NewReplacer(`\`, "/", `"`, "", `'`, "", "`", "", ";", " ", "&", " ", "|", " ", "(", " ", ")", " ")

func normalizeArgv(raw string) string {
	fields := strings.Fields(argvReplacer.Replace(strings.ToLower(raw)))
	if len(fields) == 0 {
		return ""
	}
	return " " + strings.Join(fields, " ") + " "
}

func parsePrincipal(raw string) (cedar.EntityType, string) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return cedar.EntityType("Unknown"), "anonymous"
	}

	// Support Cedar-style Entity::"id" if passed directly.
	if idx := strings.Index(s, "::"); idx > 0 {
		kind := strings.TrimSpace(s[:idx])
		id := strings.Trim(strings.TrimSpace(s[idx+2:]), `"`)
		if id == "" {
			id = "default"
		}
		return mapPrincipalEntityType(kind), id
	}

	kind := s
	id := "default"
	if idx := strings.IndexByte(s, ':'); idx >= 0 {
		kind = s[:idx]
		if rest := strings.TrimSpace(s[idx+1:]); rest != "" {
			id = rest
		}
	}
	return mapPrincipalEntityType(kind), id
}

func mapPrincipalEntityType(kind string) cedar.EntityType {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "agent":
		return cedar.EntityType("Agent")
	case "plugin":
		return cedar.EntityType("Plugin")
	case "human", "owner", "admin":
		return cedar.EntityType("Human")
	case "node": // fleet join principal node:<host> (spec 007 design decision 2)
		return cedar.EntityType("Node")
	default:
		return cedar.EntityType("Unknown")
	}
}

type pathKind int

const (
	pathInvalid pathKind = iota
	pathPosixAbs
	pathWindowsAbs
	pathRelative
	pathDisallowed
)

type classifiedPath struct {
	kind         pathKind
	drive        string // lowercase drive letter ("c") for pathWindowsAbs
	cleaned      string // normalized lowercase path (or relative body for pathRelative)
	normBody     string // normalized segment body without leading root
	hasBackslash bool
	plainValid   bool // true only if every segment and prefix satisfies fail-closed workspace rules
	valid        bool // true if non-empty
}

func hasControlChars(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] == 0x7f {
			return true
		}
	}
	for _, r := range s {
		if r < 0x20 || (r >= 0x7f && r <= 0x9f) {
			return true
		}
	}
	return false
}

func isShortNameSegment(seg string) bool {
	return shortNameTildeIndex(seg) >= 0
}

func shortNameTildeIndex(seg string) int {
	for i := 0; i+1 < len(seg); i++ {
		if seg[i] == '~' && seg[i+1] >= '0' && seg[i+1] <= '9' {
			return i
		}
	}
	return -1
}

func expandShortNamePrefix(prefix string) string {
	lc := strings.ToLower(prefix)
	if strings.HasPrefix(lc, ".") && len(lc) >= 3 {
		for _, sens := range []string{".ssh", ".aws", ".gnupg"} {
			if strings.HasPrefix(sens, lc) {
				return sens
			}
		}
	}
	if len(lc) >= 6 {
		for _, sens := range []string{"tailscaled.sock", "system32", "trellis"} {
			if strings.HasPrefix(sens, lc) {
				return sens
			}
		}
	}
	return prefix
}

var (
	metadataIPv4  = netip.MustParseAddr("169.254.169.254")
	metadataIPv6  = netip.MustParseAddr("fd00:ec2::254")
	loopbackV4Net = netip.MustParsePrefix("127.0.0.0/8")
	loopbackV6    = netip.MustParseAddr("::1")
	linkLocalV4   = netip.MustParsePrefix("169.254.0.0/16")
	linkLocalV6   = netip.MustParsePrefix("fe80::/10")
)

func normalizeAndClassifyHost(raw string) (normHost string, hostClass string) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", "invalid"
	}
	if hasControlChars(raw) {
		return strings.ToLower(s), "invalid"
	}
	s = strings.ToLower(s)

	bracketed := false
	badSyntax := false

	if strings.HasPrefix(s, "[") {
		bracketed = true
		closeIdx := strings.IndexByte(s, ']')
		if closeIdx < 0 {
			return s, "invalid"
		}
		inner := s[1:closeIdx]
		rest := strings.TrimSuffix(s[closeIdx+1:], ".")
		if rest != "" {
			if !strings.HasPrefix(rest, ":") || !isValidPort(rest[1:]) {
				badSyntax = true
			}
		}
		s = strings.TrimSuffix(inner, ".")
	} else {
		if strings.ContainsAny(s, "[]") {
			return s, "invalid"
		}
		// Unbracketed IPv6 literals always contain at least two colons; a single colon is host:port.
		if strings.Count(s, ":") == 1 {
			idx := strings.IndexByte(s, ':')
			hostPart := s[:idx]
			portPart := s[idx+1:]
			if !isValidPort(portPart) {
				badSyntax = true
			}
			s = hostPart
		}
		// Strip one trailing dot.
		s = strings.TrimSuffix(s, ".")
	}

	if s == "" {
		return "", "invalid"
	}

	if addr, err := netip.ParseAddr(s); err == nil {
		if bracketed && !addr.Is6() {
			badSyntax = true
		}
		unmapped := addr.Unmap().WithZone("")
		normHost = unmapped.String()
		class := classifyIP(unmapped)
		if badSyntax && class != "metadata" && class != "loopback" && class != "link_local" {
			return normHost, "invalid"
		}
		return normHost, class
	}

	if bracketed || !isValidDNSName(s) {
		return s, "invalid"
	}
	if s == "metadata.google.internal" || strings.HasSuffix(s, ".metadata.google.internal") {
		return s, "metadata"
	}
	if s == "localhost" || strings.HasSuffix(s, ".localhost") {
		return s, "loopback"
	}
	if badSyntax {
		return s, "invalid"
	}
	return s, "public"
}

func classifyIP(addr netip.Addr) string {
	if !addr.IsValid() {
		return "invalid"
	}
	if addr == metadataIPv4 || addr == metadataIPv6 {
		return "metadata"
	}
	if addr == loopbackV6 || loopbackV4Net.Contains(addr) || addr.IsLoopback() {
		return "loopback"
	}
	if linkLocalV4.Contains(addr) || linkLocalV6.Contains(addr) || addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() {
		return "link_local"
	}
	if addr.IsPrivate() {
		return "private"
	}
	if addr.IsGlobalUnicast() {
		return "public"
	}
	return "invalid"
}

func isValidPort(s string) bool {
	if s == "" || len(s) > 5 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	n, err := strconv.Atoi(s)
	return err == nil && n >= 1 && n <= 65535
}

func isValidDNSName(s string) bool {
	if s == "" || len(s) > 253 {
		return false
	}
	labels := strings.Split(s, ".")
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 {
			return false
		}
		if label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for i := 0; i < len(label); i++ {
			c := label[i]
			if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-') {
				return false
			}
		}
	}
	last := labels[len(labels)-1]
	if strings.HasPrefix(last, "xn--") {
		return len(last) > 4
	}
	for i := 0; i < len(last); i++ {
		if last[i] < 'a' || last[i] > 'z' {
			return false
		}
	}
	if len(labels) == 1 && last != "localhost" {
		return false
	}
	return true
}

func isReservedDeviceSegment(seg string) bool {
	s := strings.TrimRight(seg, ". ")
	if idx := strings.IndexByte(s, '.'); idx >= 0 {
		s = s[:idx]
	}
	s = strings.ToLower(strings.TrimRight(s, ". "))
	switch s {
	case "con", "prn", "aux", "nul", "conin$", "conout$", "clock$":
		return true
	case "com0", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
		"com\u00b9", "com\u00b2", "com\u00b3":
		return true
	case "lpt0", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
		"lpt\u00b9", "lpt\u00b2", "lpt\u00b3":
		return true
	default:
		return false
	}
}

// normalizeAndValidateSegments collapses empty segments (trailing or doubled separators),
// validates each segment against the fail-closed rules, and normalizes unsafe segment forms
// (":stream" suffixes, 8.3 short-name "~<digit>" suffixes, and trailing dots/spaces) so
// sensitive-path forbids still fire on fail-closed spellings.
// It never invents ".." for all-dots/spaces segments; any segment consisting only of dots and spaces
// other than exact "." and ".." is marked invalid (plainValid=false).
func normalizeAndValidateSegments(body string) (normBody string, plainValid bool) {
	if body == "" {
		return "", true
	}
	parts := strings.Split(body, "/")
	kept := make([]string, 0, len(parts))
	plainValid = true
	for _, seg := range parts {
		if seg == "" {
			// Empty segments from trailing or doubled separators are collapsed before fail-closed checks.
			continue
		}
		if seg == "." || seg == ".." {
			kept = append(kept, seg)
			continue
		}
		// Rule 3: any segment that is only dots and spaces (other than "." and "..") is invalid.
		if strings.Trim(seg, ". ") == "" {
			plainValid = false
			kept = append(kept, seg)
			continue
		}
		// Rule 1: reject ':' after drive position (ADS / drive-relative), 8.3 short names,
		// reserved device names, and Win32 wildcard/device characters.
		if strings.ContainsRune(seg, ':') ||
			isShortNameSegment(seg) ||
			isReservedDeviceSegment(seg) ||
			strings.ContainsAny(seg, "*?<>\"|") {
			plainValid = false
		}
		// Strip trailing dots and spaces for normalized forbid matching,
		// and mark non-canonical trailing dot/space or leading space as fail-closed for in_workspace.
		trimmed := strings.TrimRight(seg, ". ")
		if trimmed != seg || strings.HasPrefix(seg, " ") {
			plainValid = false
		}
		if trimmed != "" {
			// Re-check 8.3 short name and reserved device on the trimmed form as well.
			if isShortNameSegment(trimmed) || isReservedDeviceSegment(trimmed) {
				plainValid = false
			}
		}

		// For sensitive-path forbid matching, also strip ":stream" suffixes and compare
		// 8.3 short-name segments by their prefix before "~<digit>" (e.g. ".ssh~1" -> ".ssh").
		normSeg := seg
		if idx := strings.IndexByte(normSeg, ':'); idx > 0 {
			normSeg = normSeg[:idx]
		}
		normSeg = strings.TrimRight(normSeg, ". ")
		if idx := shortNameTildeIndex(normSeg); idx > 0 {
			normSeg = expandShortNamePrefix(strings.TrimRight(normSeg[:idx], ". "))
		}
		normSeg = strings.TrimRight(normSeg, ". ")

		if normSeg != "" && normSeg != "." && normSeg != ".." {
			kept = append(kept, normSeg)
		} else {
			kept = append(kept, seg)
		}
	}
	return strings.Join(kept, "/"), plainValid
}

func classifyPath(raw string) classifiedPath {
	if raw == "" {
		return classifiedPath{}
	}
	hasCtrl := hasControlChars(raw)
	s := strings.TrimSpace(raw)
	if s == "" {
		return classifiedPath{}
	}
	hasOuterSpace := raw != s
	hasBackslash := strings.ContainsRune(s, '\\')
	slashed := strings.ReplaceAll(s, "\\", "/")

	// Reject UNC and Win32/NT device prefixes: "\\server\share", "\\?\", "\\.\", "//?/", "\??\"
	if strings.HasPrefix(slashed, "//") || strings.HasPrefix(slashed, "/??/") {
		normBody, _ := normalizeAndValidateSegments(strings.TrimLeft(slashed, "/"))
		cleaned := "/" + path.Clean("/"+normBody)
		return classifiedPath{
			kind:         pathDisallowed,
			cleaned:      strings.ToLower(cleaned),
			normBody:     normBody,
			hasBackslash: hasBackslash,
			plainValid:   false,
			valid:        true,
		}
	}

	// Check for Windows drive letter prefix: "<Drive>:..."
	if len(slashed) >= 2 && isASCIIAlpha(slashed[0]) && slashed[1] == ':' {
		drive := strings.ToLower(slashed[:1])
		rest := slashed[2:]
		// Must be rooted "<Drive>:/..." to be a plain Windows absolute path.
		if strings.HasPrefix(rest, "/") {
			normBody, segsValid := normalizeAndValidateSegments(rest[1:])
			cleanedRest := path.Clean("/" + normBody)
			cleaned := drive + ":" + cleanedRest
			return classifiedPath{
				kind:         pathWindowsAbs,
				drive:        drive,
				cleaned:      strings.ToLower(cleaned),
				normBody:     normBody,
				hasBackslash: hasBackslash,
				plainValid:   !hasCtrl && !hasOuterSpace && segsValid,
				valid:        true,
			}
		}
		// Drive-relative path ("D:foo", "C:.ssh\x", "C:") -> fail closed (in_workspace=false),
		// but normalize as "<drive>:/<cleaned>" so sensitive-path forbids still match.
		normBody, _ := normalizeAndValidateSegments(strings.TrimLeft(rest, "/"))
		cleanedRest := path.Clean("/" + normBody)
		cleaned := drive + ":" + cleanedRest
		return classifiedPath{
			kind:         pathDisallowed,
			drive:        drive,
			cleaned:      strings.ToLower(cleaned),
			normBody:     normBody,
			hasBackslash: hasBackslash,
			plainValid:   false,
			valid:        true,
		}
	}

	// Path starting with "/" (or "\" converted to "/"):
	if strings.HasPrefix(slashed, "/") {
		normBody, segsValid := normalizeAndValidateSegments(slashed[1:])
		cleaned := path.Clean("/" + normBody)
		// A plain POSIX absolute path has no backslashes. A leading "\" without a drive letter
		// is a Windows drive-relative root path and is disallowed for in_workspace.
		if hasBackslash {
			return classifiedPath{
				kind:         pathDisallowed,
				cleaned:      strings.ToLower(cleaned),
				normBody:     normBody,
				hasBackslash: true,
				plainValid:   false,
				valid:        true,
			}
		}
		// Preserve case for POSIX paths (Linux is case-sensitive).
		return classifiedPath{
			kind:         pathPosixAbs,
			cleaned:      cleaned,
			normBody:     normBody,
			hasBackslash: false,
			plainValid:   !hasCtrl && !hasOuterSpace && segsValid,
			valid:        true,
		}
	}

	// Plain relative path (no leading slash/backslash, no drive letter).
	// Preserve case here; Windows workspace join will lowercase it while POSIX workspace join keeps case.
	normBody, segsValid := normalizeAndValidateSegments(slashed)
	cleaned := path.Clean(normBody)
	if hasBackslash {
		cleaned = strings.ToLower(cleaned)
	}
	return classifiedPath{
		kind:         pathRelative,
		cleaned:      cleaned,
		normBody:     normBody,
		hasBackslash: hasBackslash,
		plainValid:   !hasCtrl && !hasOuterSpace && segsValid,
		valid:        true,
	}
}

func isASCIIAlpha(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

// evaluateWorkspacePath returns the normalized resource path (case-preserved for POSIX, lowercase for Windows),
// the lowercased normalized path for sensitive-path forbids (normPathLC), the normalized workspace root,
// and whether the resource path resides within the workspace root under fail-closed rules.
func evaluateWorkspacePath(rawPath, rawWorkspace string) (normPath string, normPathLC string, normWS string, inWorkspace bool) {
	ws := classifyPath(rawWorkspace)
	if ws.valid {
		normWS = ws.cleaned
	}

	target := classifyPath(rawPath)
	if !target.valid {
		return "", "", normWS, false
	}

	// A workspace root is valid ONLY if it is a plain POSIX "/..." or plain Windows "<Drive>:/..." root,
	// and never a bare filesystem root ("/" or "<drive>:/").
	wsValid := ws.plainValid &&
		(ws.kind == pathPosixAbs || ws.kind == pathWindowsAbs) &&
		ws.cleaned != "/" &&
		!(len(ws.cleaned) == 3 && ws.cleaned[1] == ':' && ws.cleaned[2] == '/')

	if target.kind == pathRelative {
		if ws.valid && (ws.kind == pathPosixAbs || ws.kind == pathWindowsAbs) {
			if ws.kind == pathWindowsAbs {
				joinedRest := path.Clean(ws.cleaned[2:] + "/" + target.normBody)
				normPath = strings.ToLower(ws.drive + ":" + joinedRest)
			} else {
				normPath = path.Clean(ws.cleaned + "/" + target.normBody)
			}
		} else {
			normPath = target.cleaned
		}
		normPathLC = strings.ToLower(normPath)

		if !wsValid || !target.plainValid {
			return normPath, normPathLC, normWS, false
		}
		// Backslashes in a relative path are not valid separators for a POSIX workspace root.
		if ws.kind == pathPosixAbs && target.hasBackslash {
			return normPath, normPathLC, normWS, false
		}
		if normPath == normWS || strings.HasPrefix(normPath, normWS+"/") {
			return normPath, normPathLC, normWS, true
		}
		return normPath, normPathLC, normWS, false
	}

	normPath = target.cleaned
	normPathLC = strings.ToLower(normPath)
	if !wsValid || !target.plainValid {
		return normPath, normPathLC, normWS, false
	}

	switch ws.kind {
	case pathPosixAbs:
		if target.kind != pathPosixAbs {
			return normPath, normPathLC, normWS, false
		}
	case pathWindowsAbs:
		if target.kind != pathWindowsAbs || target.drive != ws.drive {
			return normPath, normPathLC, normWS, false
		}
	default:
		return normPath, normPathLC, normWS, false
	}

	if normPath == normWS || strings.HasPrefix(normPath, normWS+"/") {
		return normPath, normPathLC, normWS, true
	}
	return normPath, normPathLC, normWS, false
}
