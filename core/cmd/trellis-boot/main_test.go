// Implements tests for trellis-boot CLI (docs/spec/03-architecture.md section 5.1 K0, docs/spec/05-design.md section 6.3 and 9).
package main

import (
	"bytes"
	"fmt"
	"runtime"
	"strings"
	"testing"

	"trellis.dev/core/internal/version"
)

func TestRun(t *testing.T) {
	wantVersion := fmt.Sprintf("trellis-boot %s (%s) %s/%s\n", version.Version, version.Commit, runtime.GOOS, runtime.GOARCH)

	tests := []struct {
		name       string
		args       []string
		wantCode   int
		wantStdout string
		wantStderr string
	}{
		{
			name:       "version subcommand",
			args:       []string{"version"},
			wantCode:   0,
			wantStdout: wantVersion,
		},
		{
			name:       "no arguments prints usage to stderr and exits 2",
			args:       nil,
			wantCode:   2,
			wantStderr: "usage: trellis-boot",
		},
		{
			name:       "unknown command prints usage to stderr and exits 2",
			args:       []string{"bogus"},
			wantCode:   2,
			wantStderr: "usage: trellis-boot",
		},
		{
			name:       "extra arguments to version rejected with exit 2",
			args:       []string{"version", "extra"},
			wantCode:   2,
			wantStderr: "usage: trellis-boot",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			code := run(tc.args, &stdout, &stderr)
			if code != tc.wantCode {
				t.Fatalf("run(%v) code = %d, want %d (stdout=%q, stderr=%q)", tc.args, code, tc.wantCode, stdout.String(), stderr.String())
			}
			if stdout.String() != tc.wantStdout {
				t.Errorf("run(%v) stdout = %q, want %q", tc.args, stdout.String(), tc.wantStdout)
			}
			if tc.wantStderr == "" && stderr.Len() != 0 {
				t.Errorf("run(%v) unexpected stderr = %q", tc.args, stderr.String())
			}
			if tc.wantStderr != "" && !strings.Contains(stderr.String(), tc.wantStderr) {
				t.Errorf("run(%v) stderr = %q, want substring %q", tc.args, stderr.String(), tc.wantStderr)
			}
		})
	}
}
