// T1 gate checks: skill lint, skill test cases, prompt snapshot test (card T138).
// Implements docs/spec/03-architecture.md K11 (gate runner), docs/spec/05-design.md rows gate.run / gate.report,
// and specs/011-mission-changes-code/spec.md design decision 3, scenario 3 and scenario 4.

import { createHash } from "node:crypto";
import { parseSkillText } from "./loader.ts";
import { parseYaml, splitFrontmatter } from "./yaml.ts";
import { scanText } from "./scan.ts";
import { SKILL_NAME_RE } from "./skills.ts";

export interface CandidateFile {
  path: string;
  content: string;
}

export interface GateCandidate {
  kind: "skill" | "prompt" | "config";
  name: string;
  files: CandidateFile[];
}

export interface GateFile {
  name: string;
  content: string;
  sha256?: string;
}

export interface GateRunResult {
  run_id: string;
  kind?: string;
  files: GateFile[];
}

export interface GateCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface GateReportParams {
  run_id: string;
  result: "pass" | "fail";
  checks: GateCheck[];
  candidate_hash: string;
}

export interface CoreGatePort {
  gateRun?(kind: string, ref: string): Promise<GateRunResult>;
  run?(kind: string, ref: string): Promise<GateRunResult>;
  gateReport?(report: GateReportParams): Promise<{ ok: boolean } | unknown>;
  report?(report: GateReportParams): Promise<{ ok: boolean } | unknown>;
}

export interface GateResult {
  result: "pass" | "fail";
  checks: GateCheck[];
  candidate_hash: string;
  run_id?: string;
}

/** Computes sha256 hex digest over sorted path+content pairs. Stable under file order. */
export function candidateHash(files: { path: string; content: string }[]): string {
  if (!Array.isArray(files) || files.length === 0) {
    return createHash("sha256").digest("hex");
  }
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const h = createHash("sha256");
  for (const f of sorted) {
    h.update(f.path);
    h.update(f.content);
  }
  return h.digest("hex");
}

interface LintConfig {
  name_re?: string;
  max_bytes?: number;
  forbid_patterns?: string[];
  required_frontmatter?: string[];
}

/** Runs T1 gate checks against candidate and reports the result to the core. */
export async function runT1Gate(input: {
  core: CoreGatePort;
  candidate: GateCandidate;
}): Promise<GateResult> {
  const { core, candidate } = input;
  const candHash = candidateHash(candidate.files ?? []);

  const gateRunFn = core.gateRun?.bind(core) ?? core.run?.bind(core);
  if (!gateRunFn) throw new Error("core port missing gateRun method");

  const runRes = await gateRunFn("t1", candidate.name);
  const runId = runRes.run_id;

  let lintConfig: LintConfig = {};
  let promptSnapshots: Record<string, string> = {};

  for (const f of runRes.files ?? []) {
    const base = f.name?.split("/").pop();
    if (base === "lint.json" && f.content) {
      try {
        lintConfig = JSON.parse(f.content);
      } catch {
        // use defaults
      }
    } else if (base === "prompt_snapshots.json" && f.content) {
      try {
        promptSnapshots = JSON.parse(f.content);
      } catch {
        // use defaults
      }
    }
  }

  const checks: GateCheck[] = [];

  // (a) Lint checks
  // 1. Name matches name_re
  const namePattern = lintConfig.name_re || SKILL_NAME_RE.source;
  let nameRe: RegExp;
  try {
    nameRe = new RegExp(namePattern);
  } catch {
    nameRe = SKILL_NAME_RE;
  }
  if (nameRe.test(candidate.name)) {
    checks.push({
      name: "lint:name",
      ok: true,
      detail: `candidate name "${candidate.name}" matches ${namePattern}`,
    });
  } else {
    checks.push({
      name: "lint:name",
      ok: false,
      detail: `candidate name "${candidate.name}" does not match ${namePattern}`,
    });
  }

  // 2. SKILL.md has required frontmatter (for skill candidates)
  if (candidate.kind === "skill") {
    const skillFile = (candidate.files ?? []).find(
      (f) => f.path === "SKILL.md" || f.path === "./SKILL.md" || f.path.endsWith("/SKILL.md")
    );
    if (!skillFile) {
      checks.push({
        name: "lint:frontmatter",
        ok: false,
        detail: "SKILL.md missing from candidate files",
      });
    } else {
      const split = splitFrontmatter(skillFile.content);
      if (!split) {
        checks.push({
          name: "lint:frontmatter",
          ok: false,
          detail: "SKILL.md has no YAML frontmatter (--- ... ---)",
        });
      } else {
        let fm: Record<string, unknown> = {};
        let parseErr: Error | null = null;
        try {
          fm = (parseYaml(split.yaml) as Record<string, unknown>) ?? {};
        } catch (err) {
          parseErr = err as Error;
        }
        if (parseErr || !fm || typeof fm !== "object") {
          checks.push({
            name: "lint:frontmatter",
            ok: false,
            detail: `SKILL.md frontmatter parse error: ${parseErr?.message ?? "not an object"}`,
          });
        } else {
          const reqFm =
            Array.isArray(lintConfig.required_frontmatter) && lintConfig.required_frontmatter.length > 0
              ? lintConfig.required_frontmatter
              : ["name", "description"];
          const missing = reqFm.filter(
            (k) =>
              fm[k] === undefined ||
              fm[k] === null ||
              (typeof fm[k] === "string" && (fm[k] as string).trim() === "")
          );
          if (missing.length > 0) {
            checks.push({
              name: "lint:frontmatter",
              ok: false,
              detail: `missing required frontmatter: ${missing.join(", ")}`,
            });
          } else {
            checks.push({
              name: "lint:frontmatter",
              ok: true,
              detail: "SKILL.md has required frontmatter",
            });
          }
        }
      }
    }
  } else {
    checks.push({
      name: "lint:frontmatter",
      ok: true,
      detail: `not a skill candidate (${candidate.kind})`,
    });
  }

  // 3. Size under max_bytes
  const totalBytes = (candidate.files ?? []).reduce(
    (sum, f) => sum + Buffer.byteLength(f.content ?? "", "utf8"),
    0
  );
  const maxBytes = typeof lintConfig.max_bytes === "number" ? lintConfig.max_bytes : 64 * 1024;
  if (totalBytes > maxBytes) {
    checks.push({
      name: "lint:size",
      ok: false,
      detail: `candidate total size (${totalBytes} bytes) exceeds max_bytes (${maxBytes} bytes)`,
    });
  } else {
    checks.push({
      name: "lint:size",
      ok: true,
      detail: `candidate size (${totalBytes} bytes) <= ${maxBytes} bytes`,
    });
  }

  // 4. No forbid_patterns
  const forbid = Array.isArray(lintConfig.forbid_patterns) ? lintConfig.forbid_patterns : [];
  let forbidHit: { pattern: string; path: string } | null = null;
  for (const pat of forbid) {
    let re: RegExp;
    try {
      re = new RegExp(pat);
    } catch {
      continue;
    }
    for (const f of candidate.files ?? []) {
      if (re.test(f.content ?? "")) {
        forbidHit = { pattern: pat, path: f.path };
        break;
      }
    }
    if (forbidHit) break;
  }
  if (forbidHit) {
    checks.push({
      name: "lint:forbid_patterns",
      ok: false,
      detail: `forbidden pattern "${forbidHit.pattern}" found in ${forbidHit.path}`,
    });
  } else {
    checks.push({
      name: "lint:forbid_patterns",
      ok: true,
      detail: "no forbid_patterns matched",
    });
  }

  // 5. scanText finds no injection
  let injectionHit: { path: string; rule: string; reason: string } | null = null;
  for (const f of candidate.files ?? []) {
    const scan = scanText(f.content ?? "");
    if (!scan.ok) {
      injectionHit = { path: f.path, rule: scan.rule, reason: scan.reason };
      break;
    }
  }
  if (injectionHit) {
    checks.push({
      name: "lint:injection",
      ok: false,
      detail: `injection detected in ${injectionHit.path}: [${injectionHit.rule}] ${injectionHit.reason}`,
    });
  } else {
    checks.push({
      name: "lint:injection",
      ok: true,
      detail: "no injection detected",
    });
  }

  // (b) Test cases
  const caseFiles = (candidate.files ?? []).filter((f) => {
    const p = f.path.replace(/^\.\//, "");
    return p.startsWith("tests/") && p.endsWith(".json");
  });

  if (caseFiles.length === 0) {
    checks.push({
      name: "test_cases",
      ok: true,
      detail: "no cases",
    });
  } else {
    let bodyText = "";
    const skillFile = (candidate.files ?? []).find(
      (f) => f.path === "SKILL.md" || f.path === "./SKILL.md" || f.path.endsWith("/SKILL.md")
    );
    if (skillFile) {
      try {
        bodyText = parseSkillText(skillFile.content).body;
      } catch {
        bodyText = skillFile.content;
      }
    }

    const failures: string[] = [];
    let casesRun = 0;

    for (const cf of caseFiles) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(cf.content);
      } catch (err) {
        failures.push(`${cf.path}: invalid JSON (${(err as Error).message})`);
        continue;
      }

      const testList = Array.isArray(parsedJson) ? parsedJson : [parsedJson];
      for (let i = 0; i < testList.length; i++) {
        const tc = testList[i] as {
          input?: unknown;
          expect_contains?: string[];
          expect_absent?: string[];
        };
        casesRun++;
        let rendered = bodyText;
        if (tc?.input && typeof tc.input === "object") {
          for (const [k, v] of Object.entries(tc.input as Record<string, unknown>)) {
            if (v !== undefined && v !== null) {
              rendered = rendered.replaceAll(`{{${k}}}`, String(v)).replaceAll(`{${k}}`, String(v));
            }
          }
        } else if (typeof tc?.input === "string") {
          rendered = rendered.replaceAll("{{input}}", tc.input).replaceAll("{input}", tc.input);
        }

        if (Array.isArray(tc?.expect_contains)) {
          for (const str of tc.expect_contains) {
            if (typeof str === "string" && !rendered.includes(str)) {
              failures.push(`${cf.path}[${i}]: expected to contain "${str}"`);
            }
          }
        }
        if (Array.isArray(tc?.expect_absent)) {
          for (const str of tc.expect_absent) {
            if (typeof str === "string" && rendered.includes(str)) {
              failures.push(`${cf.path}[${i}]: expected to not contain "${str}"`);
            }
          }
        }
      }
    }

    if (failures.length > 0) {
      checks.push({
        name: "test_cases",
        ok: false,
        detail: failures.join("; "),
      });
    } else {
      checks.push({
        name: "test_cases",
        ok: true,
        detail: `all ${casesRun} test cases passed`,
      });
    }
  }

  // (c) Prompt snapshot
  if (candidate.kind === "prompt") {
    const oldHash = promptSnapshots[candidate.name];
    const fileContent = candidate.files?.[0]?.content ?? "";
    const contentSha = createHash("sha256").update(fileContent).digest("hex");
    const candSha = candHash;

    if (oldHash === undefined || oldHash === null) {
      // New prompt name
      checks.push({
        name: "prompt_snapshot",
        ok: true,
        detail: `new prompt "${candidate.name}"`,
      });
    } else if (oldHash === contentSha || oldHash === candSha) {
      checks.push({
        name: "prompt_snapshot",
        ok: true,
        detail: `prompt matches snapshot hash ${oldHash}`,
      });
    } else {
      checks.push({
        name: "prompt_snapshot",
        ok: false,
        detail: `prompt "${candidate.name}" hash changed: old ${oldHash}, new ${contentSha}`,
      });
    }
  } else {
    checks.push({
      name: "prompt_snapshot",
      ok: true,
      detail: "not a prompt",
    });
  }

  const result: "pass" | "fail" = checks.every((c) => c.ok) ? "pass" : "fail";

  const reportPayload: GateReportParams = {
    run_id: runId,
    result,
    checks,
    candidate_hash: candHash,
  };

  const gateReportFn = core.gateReport?.bind(core) ?? core.report?.bind(core);
  if (!gateReportFn) throw new Error("core port missing gateReport method");

  await gateReportFn(reportPayload);

  return {
    result,
    checks,
    candidate_hash: candHash,
    run_id: runId,
  };
}
