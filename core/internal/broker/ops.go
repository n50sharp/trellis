package broker

// Typed operations, strict argument validation and the action digest (architecture K5, plan decision 4).

import (
	"bytes"
	"encoding/json"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/errs"
)

// Op is a typed escalation operation.
type Op string

const (
	OpFSWriteOutside Op = "fs.write_outside"
	OpServiceRestart Op = "service.restart"
	OpPkgInstall     Op = "pkg.install"
	OpExecRaw        Op = "exec.raw"
)

// Size caps for escalation arguments.
const (
	MaxContentBytes = 1 << 20 // fs.write_outside content
	MaxPathBytes    = 4096
	MaxArgv         = 64
	MaxArgBytes     = 4096
	MaxArgvBytes    = 64 << 10
	MaxJustBytes    = 4096
	MaxProvenance   = 64
)

// Ops lists every helper-executed op in a stable order. ApprovalOnlyOps are escalated and decided like
// them but never run: no helper command exists for them (spec 008 decision 8).
var (
	Ops             = []Op{OpFSWriteOutside, OpServiceRestart, OpPkgInstall, OpExecRaw}
	ApprovalOnlyOps = []Op{OpAppAct}
)

// Valid reports whether op is a supported operation.
func (o Op) Valid() bool {
	for _, k := range append(append([]Op{}, Ops...), ApprovalOnlyOps...) {
		if o == k {
			return true
		}
	}
	return false
}

// Risk is the op's risk class (shown in the approval view, recorded on approval_* events) and the
// numeric risk passed to the policy context.
func (o Op) Risk() (string, int) {
	switch o {
	case OpFSWriteOutside, OpServiceRestart:
		return "medium", 3
	case OpPkgInstall:
		return "high", 4
	case OpAppAct:
		return "medium", 2
	default:
		return "critical", 5
	}
}

// FSWriteArgs are the arguments of fs.write_outside: write Content to the absolute Path.
type FSWriteArgs struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

// ServiceRestartArgs are the arguments of service.restart.
type ServiceRestartArgs struct {
	Name string `json:"name"`
}

// PkgInstallArgs are the arguments of pkg.install. Version is optional.
type PkgInstallArgs struct {
	Name    string `json:"name"`
	Version string `json:"version,omitempty"`
}

// ExecRawArgs are the arguments of exec.raw: an argv list whose first element is an absolute binary path.
type ExecRawArgs struct {
	Argv []string `json:"argv"`
}

var (
	serviceRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}$`)
	pkgRE     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9+._-]{0,127}$`)
	versionRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9+.~:_-]{0,63}$`)
)

func bad(format string, a ...any) error {
	return errs.New(errs.EBadRequest, "broker: "+fmt.Sprintf(format, a...))
}

func hasCtl(s string) bool {
	for _, r := range s {
		if r == 0 || (unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t') {
			return true
		}
	}
	return false
}

// CheckAbsPath validates an absolute, clean path without ".." segments, NUL or control characters.
func CheckAbsPath(field, p string) error {
	switch {
	case p == "":
		return bad("%s is required", field)
	case len(p) > MaxPathBytes:
		return bad("%s longer than %d bytes", field, MaxPathBytes)
	case strings.ContainsAny(p, "\x00\n\r\t") || hasCtl(p):
		return bad("%s contains control characters", field)
	case !filepath.IsAbs(p):
		return bad("%s must be an absolute path", field)
	}
	for _, seg := range strings.FieldsFunc(p, func(r rune) bool { return r == '/' || r == '\\' }) {
		if seg == ".." {
			return bad("%s must not contain '..'", field)
		}
	}
	if filepath.Clean(p) != p {
		return bad("%s must be a clean path (got %q, clean %q)", field, p, filepath.Clean(p))
	}
	return nil
}

func decodeStrict(raw json.RawMessage, v any) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		return bad("args are required")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return bad("invalid args: %v", err)
	}
	if dec.More() {
		return bad("invalid args: trailing data")
	}
	return nil
}

// ParseArgs decodes and validates raw arguments for op and returns the typed value (FSWriteArgs,
// ServiceRestartArgs, PkgInstallArgs or ExecRawArgs). Unknown fields are refused.
func ParseArgs(op Op, raw json.RawMessage) (any, error) {
	switch op {
	case OpFSWriteOutside:
		var a FSWriteArgs
		if err := decodeStrict(raw, &a); err != nil {
			return nil, err
		}
		if err := CheckAbsPath("path", a.Path); err != nil {
			return nil, err
		}
		if len(a.Content) > MaxContentBytes {
			return nil, bad("content longer than %d bytes", MaxContentBytes)
		}
		return a, nil
	case OpServiceRestart:
		var a ServiceRestartArgs
		if err := decodeStrict(raw, &a); err != nil {
			return nil, err
		}
		if !serviceRE.MatchString(a.Name) {
			return nil, bad("service name %q must match %s", a.Name, serviceRE)
		}
		return a, nil
	case OpPkgInstall:
		var a PkgInstallArgs
		if err := decodeStrict(raw, &a); err != nil {
			return nil, err
		}
		if !pkgRE.MatchString(a.Name) {
			return nil, bad("package name %q must match %s", a.Name, pkgRE)
		}
		if a.Version != "" && !versionRE.MatchString(a.Version) {
			return nil, bad("package version %q must match %s", a.Version, versionRE)
		}
		return a, nil
	case OpExecRaw:
		var a ExecRawArgs
		if err := decodeStrict(raw, &a); err != nil {
			return nil, err
		}
		if len(a.Argv) == 0 {
			return nil, bad("argv must not be empty")
		}
		if len(a.Argv) > MaxArgv {
			return nil, bad("argv longer than %d elements", MaxArgv)
		}
		if err := CheckAbsPath("argv[0]", a.Argv[0]); err != nil {
			return nil, err
		}
		total := 0
		for i, s := range a.Argv {
			if len(s) > MaxArgBytes {
				return nil, bad("argv[%d] longer than %d bytes", i, MaxArgBytes)
			}
			if strings.IndexByte(s, 0) >= 0 {
				return nil, bad("argv[%d] contains NUL", i)
			}
			total += len(s)
		}
		if total > MaxArgvBytes {
			return nil, bad("argv longer than %d bytes in total", MaxArgvBytes)
		}
		return a, nil
	case OpAppAct:
		return ParseAppActArgs(raw)
	default:
		return nil, bad("unknown op %q (want one of %v or %v)", op, Ops, ApprovalOnlyOps)
	}
}

// CheckCwd validates the optional working directory (empty or an absolute clean path).
func CheckCwd(cwd string) error {
	if cwd == "" {
		return nil
	}
	return CheckAbsPath("cwd", cwd)
}

// Action is exactly what a grant authorises: the op, the resolved binary and its hash, the typed args
// and the working directory. Its digest is the grant's action_digest.
type Action struct {
	Op           Op              `json:"op"`
	Binary       string          `json:"binary"`
	BinarySHA256 string          `json:"binary_sha256"`
	Args         json.RawMessage `json:"args"`
	Cwd          string          `json:"cwd"`
}

// Digest returns "sha256:<hex>" of the JCS (RFC 8785) of {op, binary, binary_sha256, args, cwd}
// (architecture K5). args is any JSON-encodable value (a typed args struct or raw JSON).
func Digest(op Op, resolvedBinary, binarySHA256 string, args any, cwd string) (string, error) {
	raw, err := json.Marshal(args)
	if err != nil {
		return "", bad("encode args: %v", err)
	}
	return audit.ActionDigest(Action{Op: op, Binary: resolvedBinary, BinarySHA256: binarySHA256, Args: raw, Cwd: cwd})
}

// Digest returns the action's digest.
func (a Action) Digest() (string, error) {
	return Digest(a.Op, a.Binary, a.BinarySHA256, a.Args, a.Cwd)
}

// Target is the policy resource path of an action: the file for fs.write_outside, the binary otherwise.
func targetOf(op Op, args any, binary string) (path string, attrs map[string]string) {
	attrs = map[string]string{"binary": binary}
	switch a := args.(type) {
	case AppActArgs:
		return "", map[string]string{"class": a.Class, "origin": a.Origin}
	case FSWriteArgs:
		return a.Path, attrs
	case ServiceRestartArgs:
		attrs["name"] = a.Name
	case PkgInstallArgs:
		attrs["name"] = a.Name
		if a.Version != "" {
			attrs["version"] = a.Version
		}
	}
	return binary, attrs
}
