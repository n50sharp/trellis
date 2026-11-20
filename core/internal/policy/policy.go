// Package policy implements the Cedar policy decision engine for the Trellis core.
//
// Spec references:
//   - docs/spec/01-prd.md: E05 (workspace boundary, escalations), E10 (E10-S01, E10-S03, E10-S05)
//   - docs/spec/03-architecture.md: section 5.1 K4, section 9.4, section 12 ADR-003, section 14 spike N S5
//   - docs/spec/05-design.md: section 2.2 (policy.decide), section 6.3 (Engine.Decide, Engine.Swap)
package policy

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"slices"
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
}

// IsPermit reports whether the decision is Permit.
func (d Decision) IsPermit() bool { return d.Effect == Permit }

// IsForbid reports whether the decision is Forbid.
func (d Decision) IsForbid() bool { return d.Effect == Forbid }

// IsAsk reports whether the decision is Ask.
func (d Decision) IsAsk() bool { return d.Effect == Ask }

// String returns the string form of the decision effect ("permit", "forbid", or "ask").
func (d Decision) String() string { return string(d.Effect) }

type compiledBundle struct {
	version        string
	schemaBytes    []byte
	resolvedSchema *resolved.Schema
	policySet      *cedar.PolicySet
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

// Swap validates and compiles the new bundle before performing an atomic pointer swap.
// If validation or compilation fails, the previous bundle remains active and an error is returned.
func (e *Engine) Swap(b Bundle) error {
	if len(bytes.TrimSpace(b.Policies)) == 0 {
		return errors.New("policy: bundle contains empty policies")
	}

	var (
		rs          *resolved.Schema
		schemaBytes []byte
	)

	if b.Schema != nil {
		if len(bytes.TrimSpace(b.Schema)) == 0 {
			return errors.New("policy: bundle contains empty schema")
		}
		var s schema.Schema
		s.SetFilename("schema.cedarschema")
		if err := s.UnmarshalCedar(b.Schema); err != nil {
			return fmt.Errorf("policy: parse schema: %w", err)
		}
		resolvedSchema, err := s.Resolve()
		if err != nil {
			return fmt.Errorf("policy: resolve schema: %w", err)
		}
		rs = resolvedSchema
		schemaBytes = bytes.Clone(b.Schema)
	} else if cur := e.active.Load(); cur != nil && cur.resolvedSchema != nil {
		rs = cur.resolvedSchema
		schemaBytes = cur.schemaBytes
	} else {
		return errors.New("policy: bundle missing schema and engine has no active schema")
	}

	list, err := cedar.NewPolicyListFromBytes("bundle.cedar", b.Policies)
	if err != nil {
		return fmt.Errorf("policy: parse policies: %w", err)
	}
	if len(list) == 0 {
		return errors.New("policy: bundle parsed zero policies")
	}

	ps := cedar.NewPolicySet()
	for i, p := range list {
		id := cedar.PolicyID(fmt.Sprintf("policy%d", i))
		if annID, ok := p.Annotations()["id"]; ok {
			trimmed := strings.TrimSpace(string(annID))
			if trimmed == "" {
				return fmt.Errorf("policy: empty @id annotation on policy %d", i)
			}
			id = cedar.PolicyID(trimmed)
		}
		if ps.Get(id) != nil {
			return fmt.Errorf("policy: duplicate policy id %q", id)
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
		return fmt.Errorf("policy: schema validation failed: %w", errors.Join(valErrs...))
	}

	compiled := &compiledBundle{
		version:        b.Version,
		schemaBytes:    schemaBytes,
		resolvedSchema: rs,
		policySet:      ps,
	}
	e.active.Store(compiled)
	return nil
}

// Decide evaluates req against the active policy bundle and returns Permit, Forbid, or Ask
// along with the sorted matching policy IDs.
func (e *Engine) Decide(req Request) Decision {
	cur := e.active.Load()
	if cur == nil || cur.policySet == nil {
		return Decision{
			Effect:    Ask,
			Reasons:   []string{},
			PolicyIDs: []string{},
		}
	}

	cedarReq, entities := buildCedarInput(req)
	cedarDec, diag := cur.policySet.IsAuthorized(entities, cedarReq)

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
			p := cur.policySet.Get(e.PolicyID)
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
		BundleVersion: cur.version,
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

	normPath, normWS, inWorkspace := evaluateWorkspacePath(rawPath, req.Context.WorkspaceRoot)
	normHost := strings.ToLower(strings.TrimSpace(rawHost))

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
		"host":         cedar.String(normHost),
		"in_workspace": cedar.Boolean(inWorkspace),
	}
	for k, v := range req.Resource.Attrs {
		ck := cedar.String(k)
		if _, exists := resAttrs[ck]; !exists {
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
	default:
		return cedar.EntityType("Unknown")
	}
}

type parsedPath struct {
	cleaned   string
	isWindows bool
	isAbs     bool
	valid     bool
}

// cleanWindowsSegments strips trailing dots and spaces from each Windows path component
// (matching Win32 path canonicalization) while preserving "." and ".." traversal semantics.
func cleanWindowsSegments(p string) string {
	parts := strings.Split(p, "/")
	for i, seg := range parts {
		if seg == "" || seg == "." || seg == ".." {
			continue
		}
		ts := strings.TrimRight(seg, " ")
		if ts == "." || ts == ".." {
			parts[i] = ts
			continue
		}
		trimmed := strings.TrimRight(seg, ". ")
		if trimmed == "" {
			parts[i] = ".."
			continue
		}
		parts[i] = trimmed
	}
	return strings.Join(parts, "/")
}

// cleanCrossPlatformPath normalizes a POSIX or Windows path into a forward-slash canonical form,
// resolving all "." and ".." segments deterministically regardless of host OS.
func cleanCrossPlatformPath(raw string) parsedPath {
	if raw == "" || strings.ContainsRune(raw, '\x00') {
		return parsedPath{}
	}
	s := strings.TrimSpace(raw)
	if s == "" {
		return parsedPath{}
	}

	hasBackslash := strings.ContainsRune(s, '\\')
	slashed := strings.ReplaceAll(s, "\\", "/")

	// Check for Windows drive letter prefix: e.g. "C:/..." or "C:"
	if len(slashed) >= 2 && isASCIIAlpha(slashed[0]) && slashed[1] == ':' {
		drive := strings.ToUpper(slashed[:1]) + ":"
		rest := cleanWindowsSegments(slashed[2:])
		if rest == "" {
			return parsedPath{
				cleaned:   drive,
				isWindows: true,
				isAbs:     false,
				valid:     true,
			}
		}
		isAbs := strings.HasPrefix(rest, "/")
		if isAbs {
			cleanedRest := path.Clean(rest)
			if cleanedRest == "/" {
				return parsedPath{
					cleaned:   drive + "/",
					isWindows: true,
					isAbs:     true,
					valid:     true,
				}
			}
			return parsedPath{
				cleaned:   drive + cleanedRest,
				isWindows: true,
				isAbs:     true,
				valid:     true,
			}
		}
		// Drive-relative path like "C:foo/bar"
		return parsedPath{
			cleaned:   drive + path.Clean(rest),
			isWindows: true,
			isAbs:     false,
			valid:     true,
		}
	}

	// Check for Windows UNC path: "\\server\share\..." -> "//server/share/..."
	if strings.HasPrefix(slashed, "//") && hasBackslash {
		cleaned := "/" + path.Clean(cleanWindowsSegments(slashed))
		return parsedPath{
			cleaned:   cleaned,
			isWindows: true,
			isAbs:     true,
			valid:     true,
		}
	}

	// POSIX absolute path
	if strings.HasPrefix(slashed, "/") {
		return parsedPath{
			cleaned:   path.Clean(slashed),
			isWindows: false,
			isAbs:     true,
			valid:     true,
		}
	}

	// Relative path
	if hasBackslash {
		slashed = cleanWindowsSegments(slashed)
	}
	return parsedPath{
		cleaned:   path.Clean(slashed),
		isWindows: hasBackslash,
		isAbs:     false,
		valid:     true,
	}
}

func isASCIIAlpha(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

// evaluateWorkspacePath returns the normalized resource path, the normalized workspace root,
// and whether the resource path resides within the workspace root after resolving ".." and Windows separators.
func evaluateWorkspacePath(rawPath, rawWorkspace string) (normPath string, normWS string, inWorkspace bool) {
	ws := cleanCrossPlatformPath(rawWorkspace)
	if ws.valid {
		normWS = strings.ToLower(ws.cleaned)
	}

	target := cleanCrossPlatformPath(rawPath)
	if !target.valid {
		return "", normWS, false
	}

	// If target is a relative path and workspace root is a valid absolute path,
	// resolve the relative path against the workspace root using the raw slashed form
	// so any leading ".." segments can escape the workspace root rather than being clamped.
	if !target.isAbs && ws.valid && ws.isAbs {
		rawSlashed := strings.ReplaceAll(strings.TrimSpace(rawPath), "\\", "/")
		joined := cleanCrossPlatformPath(ws.cleaned + "/" + rawSlashed)
		if joined.valid {
			target = joined
		}
	}

	normPath = strings.ToLower(target.cleaned)

	if !ws.valid || !ws.isAbs || !target.isAbs {
		return normPath, normWS, false
	}
	if ws.isWindows != target.isWindows {
		return normPath, normWS, false
	}
	// Never treat bare filesystem root ("/" or "C:/") as a valid workspace boundary.
	if ws.cleaned == "/" || (len(ws.cleaned) == 3 && ws.cleaned[1] == ':' && ws.cleaned[2] == '/') {
		return normPath, normWS, false
	}

	wsCmp := ws.cleaned
	targetCmp := target.cleaned
	if ws.isWindows {
		wsCmp = strings.ToLower(wsCmp)
		targetCmp = strings.ToLower(targetCmp)
	}

	if targetCmp == wsCmp || strings.HasPrefix(targetCmp, wsCmp+"/") {
		return normPath, normWS, true
	}
	return normPath, normWS, false
}
