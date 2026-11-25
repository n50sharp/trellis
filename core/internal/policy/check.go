// Spec 013 (specs/013-fleet-safety-tail/tasks.md Contracts): policy.check, policy.versions, BundleHash.
package policy

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"

	"trellis.dev/core/internal/errs"
)

// GoldenCase is one golden case as in policy/golden/*.json.
type GoldenCase struct {
	Name     string          `json:"name"`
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

// Check compiles the request and runs the golden cases. STUB(T170).
func Check(stateDir string, req CheckRequest) (CheckResult, error) {
	return CheckResult{}, errs.New(errs.EUnavailable, "policy.check is not implemented yet")
}

// Versions lists the published bundle versions. STUB(T170).
func Versions(stateDir, version string) (VersionsResult, error) {
	return VersionsResult{}, errs.New(errs.EUnavailable, "policy.versions is not implemented yet")
}
