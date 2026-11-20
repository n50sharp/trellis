//go:build linux

package main

import (
	"strings"
	"testing"
)

func TestParseProcStatusRSS(t *testing.T) {
	sample := `Name:	probe
Umask:	0022
State:	S (sleeping)
Tgid:	12345
VmPeak:	  120000 kB
VmSize:	  110000 kB
VmHWM:	   65536 kB
VmRSS:	   49152 kB
Threads:	8
`
	idle, peak, err := parseProcStatusRSS(strings.NewReader(sample))
	if err != nil {
		t.Fatalf("parseProcStatusRSS returned error: %v", err)
	}
	wantIdle := int64(49152) * 1024
	wantPeak := int64(65536) * 1024
	if idle != wantIdle {
		t.Errorf("idle=%d, want %d", idle, wantIdle)
	}
	if peak != wantPeak {
		t.Errorf("peak=%d, want %d", peak, wantPeak)
	}
}

func TestParseProcStatusRSSMissingFields(t *testing.T) {
	sample := "Name:\tprobe\nVmRSS:\t1024 kB\n"
	if _, _, err := parseProcStatusRSS(strings.NewReader(sample)); err == nil {
		t.Fatalf("expected error when VmHWM is missing")
	}
}
