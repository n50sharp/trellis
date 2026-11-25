// Spec 013: backup.run and backup.status.
package backup

import "trellis.dev/core/internal/errs"

// RunParams are the backup.run parameters.
type RunParams struct {
	Target string `json:"target,omitempty"`
	Keep   int    `json:"keep,omitempty"`
}

// RunResult is the backup.run answer.
type RunResult struct {
	BackupID  string `json:"backup_id"`
	OK        bool   `json:"ok"`
	Dir       string `json:"dir"`
	Files     int    `json:"files"`
	Bytes     int64  `json:"bytes"`
	Integrity string `json:"integrity"`
	Error     string `json:"error,omitempty"`
}

// StatusResult is the backup.status answer; Last is the last backup_run payload or nil.
type StatusResult struct {
	Last   map[string]any `json:"last"`
	Target string         `json:"target"`
	KeyFP  *string        `json:"key_fp"`
}

// Run writes one backup. STUB(T174).
func Run(stateDir string, p RunParams) (RunResult, error) {
	return RunResult{}, errs.New(errs.EUnavailable, "backup.run is not implemented yet")
}

// Status reports the last backup. STUB(T174).
func Status(stateDir string) (StatusResult, error) {
	return StatusResult{}, errs.New(errs.EUnavailable, "backup.status is not implemented yet")
}
