// Package version holds build-time version metadata injected via -ldflags -X
// as specified in docs/spec/05-design.md section 9 (E24-S06).
package version

var (
	Version = "dev"
	Commit  = "none"
)
