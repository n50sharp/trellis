// Spec 013 (specs/013-fleet-safety-tail/tasks.md Contracts): policy.check, policy.versions, BundleHash.
package policy

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
)

// PackagedDir is the shipped policy directory (schema.cedarschema, default.cedar, golden/); trellisd sets it.
var PackagedDir = "policy"

// GoldenCase is one golden case as in policy/golden/*.json.
type GoldenCase struct {
	Name     string          `json:"name"`
	Bundle   string          `json:"bundle,omitempty"` // "" the checked bundle, "broad", "none"
	Request  json.RawMessage `json:"request"`
	Expected json.RawMessage `json:"expected"`
}

// CheckRequest is the policy.check request.
type CheckRequest struct {
	Schema   string       `json:"schema,omitempty"`
	Policies string       `json:"policies"`
	Golden   []GoldenCase `json:"golden,omitempty"`
}

// CheckError is one compile or schema error.
type CheckError struct {
	File string `json:"file"`
	Line int    `json:"line,omitempty"`
	Msg  string `json:"msg"`
}

// GoldenFlip is one golden case whose decision changed.
type GoldenFlip struct {
	Name     string `json:"name"`
	Expected string `json:"expected"`
	Got      string `json:"got"`
}

// GoldenResult counts the golden cases run.
type GoldenResult struct {
	Passed  int          `json:"passed"`
	Total   int          `json:"total"`
	Flipped []GoldenFlip `json:"flipped"`
}

// CheckResult is the policy.check answer.
type CheckResult struct {
	OK     bool         `json:"ok"`
	Errors []CheckError `json:"errors"`
	Golden GoldenResult `json:"golden"`
}

// VersionInfo is one published bundle version.
type VersionInfo struct {
	Version    string `json:"version"`
	Hash       string `json:"hash"`
	By         string `json:"by,omitempty"`
	At         string `json:"at,omitempty"`
	Parent     string `json:"parent,omitempty"`
	Note       string `json:"note,omitempty"`
	RollbackOf string `json:"rollback_of,omitempty"`
}

// VersionsResult is the policy.versions answer; Files is set when a version is asked for.
type VersionsResult struct {
	Current  VersionInfo       `json:"current"`
	Versions []VersionInfo     `json:"versions"`
	Files    map[string]string `json:"files,omitempty"`
}

// BundleHash is the bundle identity serve reports (sha256 over schema, 0, policies).
func BundleHash(b Bundle) string {
	h := sha256.New()
	h.Write(b.Schema)
	h.Write([]byte{0})
	h.Write(b.Policies)
	return "sha256:" + hex.EncodeToString(h.Sum(nil))
}

var lineRe = regexp.MustCompile(`:(\d+):\d+`)

func checkError(file string, err error) CheckError {
	ce := CheckError{File: file, Msg: err.Error()}
	if m := lineRe.FindStringSubmatch(ce.Msg); m != nil {
		ce.Line, _ = strconv.Atoi(m[1])
	}
	return ce
}

// Check compiles the request (schema defaults to the packaged one) and runs its golden cases plus the packaged set.
func Check(stateDir string, req CheckRequest) (CheckResult, error) {
	return CheckIn(req, PackagedDir)
}

// CheckIn is Check with an explicit packaged policy directory. Pure: no ledger, no state.
func CheckIn(req CheckRequest, packagedDir string) (CheckResult, error) {
	res := CheckResult{Errors: []CheckError{}, Golden: GoldenResult{Flipped: []GoldenFlip{}}}
	schema := []byte(req.Schema)
	if req.Schema == "" {
		b, err := os.ReadFile(filepath.Join(packagedDir, "schema.cedarschema"))
		if err != nil {
			return res, err
		}
		schema = b
	}
	rs, err := compileSchema(schema)
	if err != nil {
		res.Errors = append(res.Errors, checkError("schema.cedarschema", err))
		return res, nil
	}
	if _, err := compilePolicySet(rs, "policies.cedar", []byte(req.Policies)); err != nil {
		res.Errors = append(res.Errors, checkError("policies.cedar", err))
		return res, nil
	}
	eng, err := NewEngine(Bundle{Version: "draft", Schema: schema, Policies: []byte(req.Policies)})
	if err != nil {
		res.Errors = append(res.Errors, checkError("policies.cedar", err))
		return res, nil
	}
	cases, err := LoadGolden(filepath.Join(packagedDir, "golden"))
	if err != nil {
		return res, err
	}
	res.Golden = RunGolden(eng, append(cases, req.Golden...))
	res.OK = len(res.Golden.Flipped) == 0
	return res, nil
}
