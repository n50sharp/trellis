// Command gen generates schema/v1/core-api.json from core/internal/api's
// MethodPermissions table and Go params/result struct types.
//
// Specification references:
//   - docs/spec/05-design.md section 2.2 (Methods and permission table)
//   - docs/spec/05-design.md section 6.3 (internal/api method table generated from schema/v1/core-api.json)
//   - docs/spec/01-prd.md story E15-S05 (Additive-only core API compatibility)
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/fleetobj"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/proc"
	"trellis.dev/core/internal/term"
)

type methodBinding struct {
	params any
	result any
}

// implementedMethods maps every method handled by (*Server).dispatch in
// core/internal/api/api.go to its Go params (nil if none) and result types.
var implementedMethods = map[string]methodBinding{
	"core.hello":    {params: api.HelloParams{}, result: api.HelloResult{}},
	"health.ping":   {params: api.PingParams{}, result: api.PingResult{}},
	"ledger.append": {params: api.LedgerAppendParams{}, result: []ledger.Receipt{}},
	"ledger.read":   {params: api.LedgerReadParams{}, result: api.LedgerReadResult{}},
	"ledger.query":  {params: api.LedgerQueryParams{}, result: api.LedgerQueryResult{}},
	"audit.export":  {params: api.AuditExportParams{}, result: api.AuditExportResult{}},
	"blob.get":      {params: api.BlobGetParams{}, result: api.BlobGetResult{}},
	"blob.put":      {params: api.BlobPutParams{}, result: api.BlobPutResult{}},
	"ledger.head":   {params: nil, result: api.LedgerHeadResult{}},
	"ledger.verify": {params: api.LedgerVerifyParams{}, result: api.LedgerVerifyResult{}},
	"policy.decide": {params: policy.Request{}, result: api.PolicyDecideResult{}},
	"policy.status": {params: nil, result: api.PolicyStatusResult{}},
	// Broker (T038, internal/api/broker.go).
	"escalate":          {params: api.EscalateParams{}, result: api.EscalateResult{}},
	"escalation.status": {params: api.EscalationStatusParams{}, result: api.EscalateResult{}},
	"approvals.list":    {params: api.ApprovalsListParams{}, result: api.ApprovalsListResult{}},
	"approvals.show":    {params: api.ApprovalsShowParams{}, result: api.ApprovalView{}},
	"approvals.decide":  {params: api.ApprovalsDecideParams{}, result: api.EscalateResult{}},
	"budget.status":     {params: api.BudgetStatusParams{}, result: budget.Status{}},
	"budget.set":        {params: budget.SetParams{}, result: budget.Status{}},
	// Fleet (T067, internal/api/fleet.go; T084 node.*, fleet.send_object).
	"fleet.status":      {params: nil, result: fleetd.Status{}},
	"term.run":          {params: term.Params{}, result: term.Result{}},                              // spec 015
	"fleet.invites":     {params: nil, result: fleetd.InvitesResult{}},                               // spec 015
	"provider.setup":    {params: fleetd.ProviderSetupInput{}, result: fleetd.ProviderSetupResult{}}, // R30
	"fleet.send":        {params: fleetd.SendParams{}, result: fleetd.SendResult{}},
	"fleet.request":     {params: fleetd.SendParams{}, result: fleetd.RequestResult{}},
	"fleet.subscribe":   {params: api.FleetSubscribeParams{}, result: api.FleetSubscribeResult{}},
	"realm.status":      {params: nil, result: fleetd.RealmStatus{}},
	"realm.promote":     {params: nil, result: fleetd.RealmStatus{}},
	"fleet.doctor":      {params: nil, result: api.FleetDoctorResult{}},
	"node.list":         {params: api.NodeListParams{}, result: api.NodeListResult{}},
	"node.approve":      {params: api.NodeApproveParams{}, result: api.OKResult{}},
	"node.revoke":       {params: api.NodeRevokeParams{}, result: api.OKResult{}},
	"node.scope_set":    {params: api.NodeScopeSetParams{}, result: api.OKResult{}},
	"node.restart":      {params: api.RestartParams{}, result: api.RestartResult{}},
	"fleet.send_object": {params: api.FleetSendObjectParams{}, result: fleetobj.Manifest{}},
	// Agent pane tools, proxied to the aux-node A10 controller (internal/api/pane_tools.go).
	"pane.open":        {params: api.PaneOpenParams{}, result: api.PaneOpenResult{}},
	"pane.snapshot":    {params: api.PaneSnapshotParams{}, result: api.PaneSnapshotResult{}},
	"pane.act":         {params: api.PaneActParams{}, result: api.PaneActResult{}},
	"pane.lease":       {params: api.PaneLeaseParams{}, result: api.PaneLeaseView{}},
	"pane.list":        {params: api.PaneListParams{}, result: api.PaneListResult{}},
	"pane.canvas_show": {params: api.PaneCanvasShowParams{}, result: api.PaneCanvasShowResult{}},
}

// plannedMethods stay "implemented": false but fix their params and result types (spec 008 O8c).
var plannedMethods = map[string]methodBinding{
	"proc.launch":        {params: proc.LaunchParams{}, result: proc.LaunchResult{}},
	"escalation.consume": {params: api.EscalationConsumeParams{}, result: api.EscalateResult{}},
}

type coreAPISchema struct {
	Schema        string                       `json:"$schema"`
	ID            string                       `json:"$id"`
	Title         string                       `json:"title"`
	Description   string                       `json:"description"`
	SchemaVersion int                          `json:"schema_version"`
	APIVersion    string                       `json:"api_version"`
	Methods       map[string]methodSpec        `json:"methods"`
	Types         map[string]map[string]string `json:"types"`
}

type methodSpec struct {
	Implemented bool                `json:"implemented"`
	Permissions []string            `json:"permissions"`
	ParamsType  string              `json:"params_type"`
	ResultType  string              `json:"result_type"`
	Params      map[string]string   `json:"params"`
	Result      map[string]string   `json:"result"`
	OpPerms     map[string][]string `json:"op_permissions,omitempty"` // api.OpPermissions
}

var canonicalPermOrder = []api.PrincipalType{
	api.PermAux,
	api.PermAgent,
	api.PermPlugin,
	api.PermAdmin,
}

func canonicalPermissions(perms []api.PrincipalType) []string {
	seen := make(map[api.PrincipalType]bool, len(perms))
	for _, p := range perms {
		seen[p] = true
	}
	out := make([]string, 0, len(perms))
	for _, p := range canonicalPermOrder {
		if seen[p] {
			out = append(out, string(p))
			delete(seen, p)
		}
	}
	if len(seen) > 0 {
		var extra []string
		for p := range seen {
			extra = append(extra, string(p))
		}
		sort.Strings(extra)
		out = append(out, extra...)
	}
	return out
}

func goTypeName(t reflect.Type) string {
	if t == nil {
		return ""
	}
	if t.Name() != "" {
		pkg := t.PkgPath()
		switch {
		case pkg == "" || pkg == "trellis.dev/core/internal/api":
			return t.Name()
		case strings.HasPrefix(pkg, "trellis.dev/core/internal/"):
			shortPkg := strings.TrimPrefix(pkg, "trellis.dev/core/internal/")
			return shortPkg + "." + t.Name()
		case pkg == "encoding/json":
			return "json." + t.Name()
		default:
			return pkg + "." + t.Name()
		}
	}
	switch t.Kind() {
	case reflect.Pointer:
		return "*" + goTypeName(t.Elem())
	case reflect.Slice:
		if t.Elem().Kind() == reflect.Uint8 && t.Elem().Name() == "uint8" {
			return "[]byte"
		}
		return "[]" + goTypeName(t.Elem())
	case reflect.Array:
		return fmt.Sprintf("[%d]%s", t.Len(), goTypeName(t.Elem()))
	case reflect.Map:
		return "map[" + goTypeName(t.Key()) + "]" + goTypeName(t.Elem())
	default:
		return t.String()
	}
}

func extractStructFields(t reflect.Type, typesMap map[string]map[string]string) map[string]string {
	fields := make(map[string]string)
	if t == nil {
		return fields
	}
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t.Kind() != reflect.Struct {
		collectReferencedTypes(t, typesMap)
		return fields
	}
	collectStructFieldsInto(t, fields, typesMap)
	if name := goTypeName(t); name != "" && strings.HasPrefix(t.PkgPath(), "trellis.dev/core/") {
		if _, exists := typesMap[name]; !exists {
			typesMap[name] = fields
		}
	}
	return fields
}

func collectStructFieldsInto(t reflect.Type, dst map[string]string, typesMap map[string]map[string]string) {
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		if !f.IsExported() {
			continue
		}
		tag := f.Tag.Get("json")
		if tag == "-" {
			continue
		}
		jsonName := strings.Split(tag, ",")[0]
		if f.Anonymous && jsonName == "" {
			ft := f.Type
			for ft.Kind() == reflect.Pointer {
				ft = ft.Elem()
			}
			if ft.Kind() == reflect.Struct {
				collectStructFieldsInto(ft, dst, typesMap)
				continue
			}
		}
		if jsonName == "" {
			jsonName = f.Name
		}
		dst[jsonName] = goTypeName(f.Type)
		collectReferencedTypes(f.Type, typesMap)
	}
}

func collectReferencedTypes(t reflect.Type, typesMap map[string]map[string]string) {
	for {
		switch t.Kind() {
		case reflect.Pointer, reflect.Slice, reflect.Array:
			t = t.Elem()
		case reflect.Map:
			collectReferencedTypes(t.Key(), typesMap)
			t = t.Elem()
		default:
			if t.Kind() != reflect.Struct || !strings.HasPrefix(t.PkgPath(), "trellis.dev/core/") {
				return
			}
			name := goTypeName(t)
			if _, exists := typesMap[name]; exists {
				return
			}
			fields := make(map[string]string)
			// Pre-register to break any hypothetical recursive struct cycles.
			typesMap[name] = fields
			collectStructFieldsInto(t, fields, typesMap)
			return
		}
	}
}

func generateCoreAPISchema(root string) ([]byte, error) {
	if err := verifyDispatchCoverage(root); err != nil {
		return nil, err
	}

	methods := make(map[string]methodSpec, len(api.MethodPermissions))
	typesMap := make(map[string]map[string]string)

	for method, perms := range api.MethodPermissions {
		spec := methodSpec{
			Permissions: canonicalPermissions(perms),
			Params:      map[string]string{},
			Result:      map[string]string{},
		}
		binding, ok := implementedMethods[method]
		spec.Implemented = ok
		if !ok {
			binding, ok = plannedMethods[method]
		}
		if ok {
			if binding.params != nil {
				pt := reflect.TypeOf(binding.params)
				spec.ParamsType = goTypeName(pt)
				spec.Params = extractStructFields(pt, typesMap)
			}
			if binding.result != nil {
				rt := reflect.TypeOf(binding.result)
				spec.ResultType = goTypeName(rt)
				spec.Result = extractStructFields(rt, typesMap)
			}
		}
		for op, perms := range api.OpPermissions[method] {
			spec.OpPerms = map[string][]string{op: canonicalPermissions(perms)} // one op per method today
		}
		methods[method] = spec
	}

	doc := coreAPISchema{
		Schema:        "https://json-schema.org/draft/2020-12/schema",
		ID:            "https://trellis.dev/schema/v1/core-api.json",
		Title:         "Trellis v1 Core API",
		Description:   "Core API (core.v1) method table generated from core/internal/api (docs/spec/05-design.md section 2.2).",
		SchemaVersion: 1,
		APIVersion:    api.APIVersionV1,
		Methods:       methods,
		Types:         typesMap,
	}

	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(doc); err != nil {
		return nil, fmt.Errorf("encode core-api schema: %w", err)
	}
	return buf.Bytes(), nil
}

// verifyDispatchCoverage parses core/internal/api/api.go to ensure every case
// handled in (*Server).dispatch is registered in implementedMethods and vice versa.
func verifyDispatchCoverage(root string) error {
	apiPath := filepath.Join(root, "core", "internal", "api", "api.go")
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, apiPath, nil, 0)
	if err != nil {
		return fmt.Errorf("parse %s: %w", apiPath, err)
	}

	var dispatchFn *ast.FuncDecl
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if ok && fn.Name != nil && fn.Name.Name == "dispatch" && fn.Recv != nil {
			dispatchFn = fn
			break
		}
	}
	if dispatchFn == nil {
		return fmt.Errorf("(*Server).dispatch not found in %s", apiPath)
	}

	dispatched := make(map[string]bool)
	ast.Inspect(dispatchFn.Body, func(n ast.Node) bool {
		sw, ok := n.(*ast.SwitchStmt)
		if !ok {
			return true
		}
		for _, stmt := range sw.Body.List {
			cc, ok := stmt.(*ast.CaseClause)
			if !ok {
				continue
			}
			for _, expr := range cc.List {
				lit, ok := expr.(*ast.BasicLit)
				if !ok || lit.Kind != token.STRING {
					continue
				}
				val, err := strconv.Unquote(lit.Value)
				if err == nil {
					dispatched[val] = true
				}
			}
		}
		return false
	})

	for method := range dispatched {
		if _, ok := api.MethodPermissions[method]; !ok {
			return fmt.Errorf("dispatch handles %q which is missing from api.MethodPermissions", method)
		}
		if _, ok := implementedMethods[method]; !ok {
			return fmt.Errorf("dispatch handles %q which is missing from internal/api/gen implementedMethods", method)
		}
	}
	for method := range implementedMethods {
		if !dispatched[method] {
			return fmt.Errorf("implementedMethods lists %q which is not handled in (*Server).dispatch", method)
		}
	}
	return nil
}

func findRepoRoot() (string, error) {
	dir, err := os.Getwd()
	if err != nil {
		return "", err
	}
	for {
		coreMod := filepath.Join(dir, "core", "go.mod")
		schemaDir := filepath.Join(dir, "schema", "v1")
		if info, err := os.Stat(coreMod); err == nil && !info.IsDir() {
			if sInfo, err := os.Stat(schemaDir); err == nil && sInfo.IsDir() {
				return dir, nil
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", errors.New("could not locate repository root (expected core/go.mod and schema/v1)")
		}
		dir = parent
	}
}

func main() {
	outFlag := flag.String("out", "", "output path (default: <repo>/schema/v1/core-api.json)")
	stdoutFlag := flag.Bool("stdout", false, "write schema to stdout instead of file")
	flag.Parse()

	root, err := findRepoRoot()
	if err != nil {
		fmt.Fprintf(os.Stderr, "core-api gen: %v\n", err)
		os.Exit(1)
	}

	data, err := generateCoreAPISchema(root)
	if err != nil {
		fmt.Fprintf(os.Stderr, "core-api gen: %v\n", err)
		os.Exit(1)
	}

	if *stdoutFlag {
		if _, err := os.Stdout.Write(data); err != nil {
			fmt.Fprintf(os.Stderr, "core-api gen: write stdout: %v\n", err)
			os.Exit(1)
		}
		return
	}

	outPath := *outFlag
	if outPath == "" {
		outPath = filepath.Join(root, "schema", "v1", "core-api.json")
	}
	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "core-api gen: mkdir: %v\n", err)
		os.Exit(1)
	}
	if err := os.WriteFile(outPath, data, 0o644); err != nil {
		fmt.Fprintf(os.Stderr, "core-api gen: write %s: %v\n", outPath, err)
		os.Exit(1)
	}
}
