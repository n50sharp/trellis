package api

import "testing"

func TestPipeSDDL(t *testing.T) {
	if got, want := PipeSDDL("S-1-5-21-1-2-3-1001"), "D:P(A;;GA;;;SY)(A;;GA;;;S-1-5-21-1-2-3-1001)"; got != want {
		t.Fatalf("PipeSDDL = %q, want %q", got, want)
	}
}
