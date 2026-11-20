package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEvaluateMeasurementAllPass(t *testing.T) {
	stripped := ProbeSample{
		OS:           "linux",
		Arch:         "amd64",
		BinaryBytes:  52 * MiB,
		RSSBytesIdle: 48 * MiB,
		PeakRSSBytes: 64 * MiB,
		GoVersion:    "go1.27.4",
	}
	unstripped := ProbeSample{
		OS:           "linux",
		Arch:         "amd64",
		BinaryBytes:  74 * MiB,
		RSSBytesIdle: 49 * MiB,
		PeakRSSBytes: 65 * MiB,
		GoVersion:    "go1.27.4",
	}
	node := NodeSample{
		NodeVersion:  "v26.8.1",
		RSSBytesIdle: 85 * MiB,
		HeapUsed:     12 * MiB,
	}

	rep := EvaluateMeasurement(stripped, unstripped, node)
	if !rep.Passed {
		t.Fatalf("expected Passed=true, got false; checks=%+v", rep.Checks)
	}
	if len(rep.Checks) == 0 {
		t.Fatalf("expected non-empty checks")
	}
	for _, c := range rep.Checks {
		if !c.Pass {
			t.Errorf("expected check %q to pass, got fail (%d > %d)", c.Name, c.ActualBytes, c.LimitBytes)
		}
	}

	table := FormatReportTable(rep, stripped, unstripped, node)
	if !strings.Contains(table, "PASS") || strings.Contains(table, "FAIL") {
		t.Errorf("unexpected table output:\n%s", table)
	}
}

func TestEvaluateMeasurementBoundaryAndFailures(t *testing.T) {
	baseStripped := ProbeSample{
		OS:           "linux",
		Arch:         "amd64",
		BinaryBytes:  MaxCoreBinaryBytes,
		RSSBytesIdle: MaxCoreRSSBytes,
		PeakRSSBytes: MaxCoreRSSBytes,
		GoVersion:    "go1.27.4",
	}
	baseUnstripped := ProbeSample{
		OS:           "linux",
		Arch:         "amd64",
		BinaryBytes:  MaxCoreBinaryBytes,
		RSSBytesIdle: MaxCoreRSSBytes,
		PeakRSSBytes: MaxCoreRSSBytes,
		GoVersion:    "go1.27.4",
	}
	baseNode := NodeSample{
		NodeVersion:  "v26.8.1",
		RSSBytesIdle: MaxIdleAgentRSSBytes,
		HeapUsed:     10 * MiB,
	}

	// Exact boundary values must pass (<= target).
	if rep := EvaluateMeasurement(baseStripped, baseUnstripped, baseNode); !rep.Passed {
		t.Fatalf("expected exact boundary values to pass, got %+v", rep.Checks)
	}

	cases := []struct {
		name      string
		mutate    func(s, u *ProbeSample, n *NodeSample)
		wantCheck string
	}{
		{
			name: "stripped binary exceeds 80 MiB",
			mutate: func(s, u *ProbeSample, n *NodeSample) {
				s.BinaryBytes = MaxCoreBinaryBytes + 1
			},
			wantCheck: "core binary (stripped)",
		},
		{
			name: "stripped core RSS exceeds 150 MiB",
			mutate: func(s, u *ProbeSample, n *NodeSample) {
				s.RSSBytesIdle = MaxCoreRSSBytes + 1
			},
			wantCheck: "core RSS idle (stripped)",
		},
		{
			name: "unstripped core RSS exceeds 150 MiB",
			mutate: func(s, u *ProbeSample, n *NodeSample) {
				u.RSSBytesIdle = MaxCoreRSSBytes + 1
			},
			wantCheck: "core RSS idle (unstripped)",
		},
		{
			name: "node idle RSS exceeds 120 MiB",
			mutate: func(s, u *ProbeSample, n *NodeSample) {
				n.RSSBytesIdle = MaxIdleAgentRSSBytes + 1
			},
			wantCheck: "idle agent RSS (Node)",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s, u, n := baseStripped, baseUnstripped, baseNode
			tc.mutate(&s, &u, &n)
			rep := EvaluateMeasurement(s, u, n)
			if rep.Passed {
				t.Fatalf("expected Passed=false for %s", tc.name)
			}
			found := false
			for _, c := range rep.Checks {
				if c.Name == tc.wantCheck {
					found = true
					if c.Pass {
						t.Errorf("expected check %q to fail", tc.wantCheck)
					}
				}
			}
			if !found {
				t.Errorf("check %q not found in %+v", tc.wantCheck, rep.Checks)
			}
			table := FormatReportTable(rep, s, u, n)
			if !strings.Contains(table, "FAIL") {
				t.Errorf("expected FAIL in formatted table:\n%s", table)
			}
		})
	}
}

func TestReadJSONFileWithBOM(t *testing.T) {
	path := filepath.Join(t.TempDir(), "probe.json")
	payload := append([]byte{0xEF, 0xBB, 0xBF}, []byte(`{"os":"windows","arch":"amd64","binary_bytes":100,"rss_bytes_idle":200,"peak_rss_bytes":300,"go_version":"go1.27.4"}`+"\r\n")...)
	if err := os.WriteFile(path, payload, 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := readJSONFile[ProbeSample](path)
	if err != nil {
		t.Fatalf("readJSONFile failed: %v", err)
	}
	if got.OS != "windows" || got.BinaryBytes != 100 || got.RSSBytesIdle != 200 {
		t.Fatalf("unexpected decoded sample: %+v", got)
	}
}
