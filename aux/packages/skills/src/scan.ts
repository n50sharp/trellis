// Injection and exfiltration scanner for memory, notes and skill writes. v1.1.0 R1: the code moved to @trellis/aux-sdk
// (aux-sdk/src/scan.ts) so @trellis/tools (mcp.ts) can import it by package name (tools cannot import skills: skills
// depends on tools). Re-exported here so every importer of this file and of @trellis/skills is unchanged. One source: edit
// aux-sdk/src/scan.ts, never copy it. The measured test set stays in skills/src/testdata/injection-cases.json.
export {
  formatScanReport,
  INSTALL_POLICY,
  SCAN_RULES,
  scanPackage,
  scanText,
  shouldAllowInstall,
  type Finding,
  type FindingCategory,
  type PackageScanResult,
  type ScanResult,
  type Severity,
  type TrustLevel,
  type Verdict,
} from "@trellis/aux-sdk";
