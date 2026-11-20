// Command l1-footprint evaluates probe and idle Node measurements against
// docs/spec/03-architecture.md section 3.5 footprint targets (Spike L1, section 14).
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"strings"
)

const (
	// MiB is 1024 * 1024 bytes, matching scripts/core_size.sh target units.
	MiB int64 = 1024 * 1024

	// Architecture section 3.5 targets.
	MaxCoreBinaryBytes   int64 = 80 * MiB
	MaxCoreRSSBytes      int64 = 150 * MiB
	MaxIdleAgentRSSBytes int64 = 120 * MiB
)

// ProbeSample is the single JSON line emitted by spikes/l1-footprint/probe.
type ProbeSample struct {
	OS           string `json:"os"`
	Arch         string `json:"arch"`
	BinaryBytes  int64  `json:"binary_bytes"`
	RSSBytesIdle int64  `json:"rss_bytes_idle"`
	PeakRSSBytes int64  `json:"peak_rss_bytes"`
	GoVersion    string `json:"go_version"`
}

// NodeSample is the single JSON line emitted by spikes/l1-footprint/node-idle.mjs.
type NodeSample struct {
	NodeVersion  string `json:"node_version"`
	RSSBytesIdle int64  `json:"rss_bytes_idle"`
	HeapUsed     int64  `json:"heap_used"`
}

// CheckResult records one target check against architecture section 3.5.
type CheckResult struct {
	Name        string
	ActualBytes int64
	LimitBytes  int64
	Pass        bool
}

// Evaluation holds all target checks and the aggregate pass/fail verdict.
type Evaluation struct {
	Checks []CheckResult
	Passed bool
}

// EvaluateMeasurement compares stripped probe, unstripped probe, and idle Node
// measurements against architecture section 3.5 targets.
func EvaluateMeasurement(stripped, unstripped ProbeSample, node NodeSample) Evaluation {
	checks := []CheckResult{
		newCheck("core binary (stripped)", stripped.BinaryBytes, MaxCoreBinaryBytes),
		newCheck("core RSS idle (stripped)", stripped.RSSBytesIdle, MaxCoreRSSBytes),
		newCheck("core RSS idle (unstripped)", unstripped.RSSBytesIdle, MaxCoreRSSBytes),
		newCheck("idle agent RSS (Node)", node.RSSBytesIdle, MaxIdleAgentRSSBytes),
	}
	passed := true
	for _, c := range checks {
		if !c.Pass {
			passed = false
		}
	}
	return Evaluation{
		Checks: checks,
		Passed: passed,
	}
}

func newCheck(name string, actual, limit int64) CheckResult {
	return CheckResult{
		Name:        name,
		ActualBytes: actual,
		LimitBytes:  limit,
		Pass:        actual <= limit,
	}
}

func formatMiB(b int64) string {
	return fmt.Sprintf("%.2f MiB", float64(b)/float64(MiB))
}

// FormatReportTable renders a compact summary table with PASS/FAIL per target.
func FormatReportTable(eval Evaluation, stripped, unstripped ProbeSample, node NodeSample) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Spike L1 Footprint (%s/%s, %s, node %s)\n",
		stripped.OS, stripped.Arch, stripped.GoVersion, node.NodeVersion)
	fmt.Fprintf(&b, "%-30s %-14s %-14s %-12s %s\n",
		"Metric", "Measured", "Bytes", "Target", "Status")
	fmt.Fprintf(&b, "%s\n", strings.Repeat("-", 80))

	for _, c := range eval.Checks {
		status := "PASS"
		if !c.Pass {
			status = "FAIL"
		}
		fmt.Fprintf(&b, "%-30s %-14s %-14d <= %-9s %s\n",
			c.Name, formatMiB(c.ActualBytes), c.ActualBytes, formatMiB(c.LimitBytes), status)
	}

	// Informational measurements from the same run (not hard section 3.5 gates).
	fmt.Fprintf(&b, "%-30s %-14s %-14d %-12s %s\n",
		"core binary (unstripped)", formatMiB(unstripped.BinaryBytes), unstripped.BinaryBytes, "(info)", "INFO")
	fmt.Fprintf(&b, "%-30s %-14s %-14d %-12s %s\n",
		"core peak RSS (stripped)", formatMiB(stripped.PeakRSSBytes), stripped.PeakRSSBytes, "(info)", "INFO")
	fmt.Fprintf(&b, "%-30s %-14s %-14d %-12s %s\n",
		"core peak RSS (unstripped)", formatMiB(unstripped.PeakRSSBytes), unstripped.PeakRSSBytes, "(info)", "INFO")
	fmt.Fprintf(&b, "%-30s %-14s %-14d %-12s %s\n",
		"idle agent heapUsed (Node)", formatMiB(node.HeapUsed), node.HeapUsed, "(info)", "INFO")

	verdict := "PASS"
	if !eval.Passed {
		verdict = "FAIL"
	}
	fmt.Fprintf(&b, "%s\nOverall: %s\n", strings.Repeat("-", 80), verdict)
	return b.String()
}

func readJSONFile[T any](path string) (T, error) {
	var out T
	raw, err := os.ReadFile(path)
	if err != nil {
		return out, fmt.Errorf("read %s: %w", path, err)
	}
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	raw = bytes.TrimSpace(raw)
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, fmt.Errorf("decode %s: %w", path, err)
	}
	return out, nil
}

func main() {
	strippedPath := flag.String("stripped", "", "path to JSON output from stripped probe")
	unstrippedPath := flag.String("unstripped", "", "path to JSON output from unstripped probe")
	nodePath := flag.String("node", "", "path to JSON output from node-idle.mjs")
	flag.Parse()

	if *strippedPath == "" || *unstrippedPath == "" || *nodePath == "" {
		fmt.Fprintln(os.Stderr, "usage: l1-footprint -stripped <file> -unstripped <file> -node <file>")
		os.Exit(2)
	}

	stripped, err := readJSONFile[ProbeSample](*strippedPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	unstripped, err := readJSONFile[ProbeSample](*unstrippedPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	node, err := readJSONFile[NodeSample](*nodePath)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}

	eval := EvaluateMeasurement(stripped, unstripped, node)
	fmt.Print(FormatReportTable(eval, stripped, unstripped, node))
	if !eval.Passed {
		os.Exit(1)
	}
}
