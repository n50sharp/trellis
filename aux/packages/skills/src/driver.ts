// App driver skills (spec 011 sprint 12, E16-S07, T141).
// Keyed by app origin, loaded for a task's app, proposable as a T1 change.
// Specification: specs/011-mission-changes-code/spec.md (Design decision 5, Scenario 5),
// docs/spec/01-prd.md E16-S07, E16-S20.
// All matching is data-driven: no app name or origin appears in code.

import { parseSkillText, SKILL_FILE, type Skill, type YamlValue } from "./loader.ts";
import { loadAppOps, opFilePath, OPS_DIR, validateAppOp, serializeAppOp, type AppOp, type OpProblem } from "./ops.ts";

// Learned ops (R75-1, docs/app-ops.md): the format and the save-time refusals live in ops.ts.
export * from "./ops.ts";

export type AppKind = "web" | "desktop";

export interface DriverSkill extends Skill {
  app_origins: string[];
  app_kind?: AppKind;
  /**
   * The app's read ops. Inline objects of an older skill stay as written; the names listed in the frontmatter
   * `read_ops` (and any other file in ops/) are replaced by the parsed, re-checked AppOp from ops/<name>.json.
   */
  read_ops: unknown[];
  /** ops/ files that failed the save-time rules on load (left out of read_ops). */
  op_problems?: OpProblem[];
}

export interface ProposeDriverChangeInput {
  name?: string;
  app_origin: string;
  steps: string | string[];
  read_ops?: unknown[];
  /** Learned ops (raw objects). Each one passes validateAppOp for this app's origin or the proposal is refused. */
  ops?: unknown[];
  app_kind?: AppKind;
  description?: string;
}

export interface DriverProposalCandidate {
  kind: "skill";
  name: string;
  files: { path: string; content: string }[];
  skillMd: string;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function fmVersion(fm: Record<string, YamlValue>): string | null {
  const v = fm["version"];
  if (typeof v === "string" && v.trim() !== "") return v.trim();
  if (typeof v === "number") return String(v);
  return null;
}

function extractOrigins(fm: Record<string, YamlValue>): string[] {
  const raw = fm["app_origins"];
  if (Array.isArray(raw)) {
    return raw
      .filter((x): x is string => typeof x === "string")
      .map((s) => s.trim())
      .filter((s) => s !== "");
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    return [raw.trim()];
  }
  return [];
}

function extractKind(fm: Record<string, YamlValue>): AppKind | undefined {
  const k = fm["app_kind"];
  if (k === "web" || k === "desktop") return k;
  return undefined;
}

function extractReadOps(fm: Record<string, YamlValue>): unknown[] {
  const ops = fm["read_ops"];
  if (Array.isArray(ops)) return [...ops];
  return [];
}

/** True for an origin (scheme://host[:port]) that one of the app's own origin patterns matches. */
export function ownOriginCheck(appOrigins: readonly string[]): (origin: string) => boolean {
  return (origin: string) => appOrigins.some((p) => matchOrigin(p, origin));
}

/** The read_ops of a skill directory: frontmatter order first, then any other ops file; bad files are reported. */
function resolveOps(listed: unknown[], dir: string, origins: string[]): { read_ops: unknown[]; op_problems: OpProblem[] } {
  const loaded = loadAppOps(dir, { isOwnOrigin: ownOriginCheck(origins) });
  const byName = new Map(loaded.ops.map((o) => [o.name, o]));
  const problems = [...loaded.problems];
  const out: unknown[] = [];
  const used = new Set<string>();
  for (const e of listed) {
    if (typeof e !== "string") {
      out.push(e);
      continue;
    }
    const op = byName.get(e);
    if (op) {
      out.push(op);
      used.add(e);
    } else if (!problems.some((p) => p.file === opFilePath(e))) {
      problems.push({ file: opFilePath(e), code: "E_OP_FORMAT", reason: "listed in read_ops but the ops file is missing" });
    }
  }
  for (const op of loaded.ops) if (!used.has(op.name)) out.push(op);
  return { read_ops: out, op_problems: problems };
}

/** Parses a skill or SKILL.md text into a DriverSkill record. */
export function parseDriverSkill(skill: unknown): DriverSkill {
  if (typeof skill === "string") {
    const parsed = parseSkillText(skill);
    const fm = parsed.frontmatter;
    return {
      name: parsed.name,
      description: parsed.description,
      version: fmVersion(fm),
      pinned: fm["pinned"] === true,
      path: "",
      files: [SKILL_FILE],
      frontmatter: fm,
      app_origins: extractOrigins(fm),
      app_kind: extractKind(fm),
      read_ops: extractReadOps(fm),
    };
  }

  if (typeof skill === "object" && skill !== null) {
    const s = skill as Partial<Skill> & {
      app_origins?: string[];
      app_kind?: AppKind;
      read_ops?: unknown[];
    };
    const fm = (s.frontmatter ?? {}) as Record<string, YamlValue>;
    const origins = s.app_origins ?? extractOrigins(fm);
    const kind = s.app_kind ?? extractKind(fm);
    let readOps: unknown[] = s.read_ops ?? extractReadOps(fm);
    let opProblems: OpProblem[] | undefined = (s as Partial<DriverSkill>).op_problems;
    const files = s.files ?? [SKILL_FILE];
    if (s.read_ops === undefined && s.path && files.some((f) => f.startsWith(OPS_DIR + "/"))) {
      const r = resolveOps(readOps, s.path, origins);
      readOps = r.read_ops;
      opProblems = r.op_problems;
    }
    const driver: DriverSkill = {
      name: s.name ?? (typeof fm["name"] === "string" ? fm["name"] : ""),
      description: s.description ?? (typeof fm["description"] === "string" ? fm["description"] : ""),
      version: s.version ?? fmVersion(fm),
      pinned: s.pinned ?? (fm["pinned"] === true),
      path: s.path ?? "",
      files,
      frontmatter: fm,
      app_origins: origins,
      app_kind: kind,
      read_ops: readOps,
    };
    if (opProblems) driver.op_problems = opProblems;
    return driver;
  }

  throw new Error("invalid skill: expected string or object");
}

function parseSemver(v: string | null | undefined): number[] {
  if (!v) return [0, 0, 0];
  const parts = v.split(/[\.-]/).map((p) => {
    const n = parseInt(p, 10);
    return isNaN(n) ? 0 : n;
  });
  while (parts.length < 3) parts.push(0);
  return parts;
}

export function compareDriverVersions(a: string | null | undefined, b: string | null | undefined): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na !== nb) return nb - na; // descending: newest version first
  }
  return (b ?? "").localeCompare(a ?? "");
}

export function matchOrigin(pattern: string, target: string): boolean {
  if (!pattern || !target) return false;
  const p = pattern.trim();
  const t = target.trim();
  if (p === t) return true;

  try {
    const pHasScheme = p.includes("://");
    const tHasScheme = t.includes("://");

    const pUrl = pHasScheme ? new URL(p) : new URL("app://" + p);
    const tUrl = tHasScheme ? new URL(t) : new URL("app://" + t);

    if (pHasScheme && tHasScheme) {
      if (pUrl.protocol.toLowerCase() !== tUrl.protocol.toLowerCase()) {
        return false;
      }
    }

    if (pUrl.port && pUrl.port !== tUrl.port) {
      return false;
    }

    const pHost = pUrl.hostname.toLowerCase();
    const tHost = tUrl.hostname.toLowerCase();

    if (pHost === tHost) {
      return true;
    }

    if (pHost.startsWith("*.")) {
      const suffix = pHost.slice(1);
      if (tHost.endsWith(suffix) && tHost.length > suffix.length) {
        return true;
      }
    }
  } catch {
    if (p.startsWith("*.")) {
      const suffix = p.slice(1).toLowerCase();
      if (t.toLowerCase().endsWith(suffix) && t.length > suffix.length) {
        return true;
      }
    }
  }

  return false;
}

function resolveAppOrigin(app: unknown): string {
  if (typeof app === "string") return app.trim();
  if (typeof app === "object" && app !== null) {
    const a = app as Record<string, unknown>;
    if (typeof a.origin === "string") return a.origin.trim();
    if (typeof a.app_origin === "string") return a.app_origin.trim();
    if (typeof a.app === "string") return a.app.trim();
  }
  return "";
}

/**
 * Returns driver skills whose app_origins match the task's app origin (exact or host wildcard),
 * sorted by version (newest first).
 */
export function driversForApp(skills: unknown, app: unknown): DriverSkill[] {
  const origin = resolveAppOrigin(app);
  if (!origin) return [];

  const list: unknown[] = Array.isArray(skills) ? skills : [];
  const matched: DriverSkill[] = [];

  for (const s of list) {
    const driver = parseDriverSkill(s);
    if (driver.app_origins.length === 0) continue;
    const matches = driver.app_origins.some((p) => matchOrigin(p, origin));
    if (matches) {
      matched.push(driver);
    }
  }

  matched.sort((a, b) => {
    const vCmp = compareDriverVersions(a.version, b.version);
    if (vCmp !== 0) return vCmp;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  return matched;
}

/**
 * Returns the text added to the turn's skill list (name + description, body on demand as for any skill).
 */
export function driverPromptBlock(skillsOrDrivers: unknown, app?: unknown): string {
  let drivers: DriverSkill[];
  if (app !== undefined) {
    drivers = driversForApp(skillsOrDrivers, app);
  } else if (Array.isArray(skillsOrDrivers)) {
    drivers = skillsOrDrivers.map((s) => parseDriverSkill(s));
  } else {
    return "";
  }

  if (drivers.length === 0) return "";
  const lines = drivers.map((d) => `- ${oneLine(d.name)}: ${oneLine(d.description)}`);
  return lines.join("\n");
}

function slugHost(origin: string): string {
  try {
    const hasScheme = origin.includes("://");
    const u = hasScheme ? new URL(origin) : new URL("app://" + origin);
    const host = u.hostname || u.host || origin;
    return host.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  } catch {
    return origin.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }
}

/**
 * Builds the SKILL.md and candidate {kind: "skill", name, files} that the T1 proposal path submits.
 * The skill name is app-driver-<slug of the origin host>.
 */
export async function proposeDriverChange(input: ProposeDriverChangeInput): Promise<DriverProposalCandidate> {
  if (!input || typeof input !== "object") {
    throw new Error("E_BAD_REQUEST: input must be an object");
  }
  if (!input.app_origin || typeof input.app_origin !== "string") {
    throw new Error("E_BAD_REQUEST: app_origin is required");
  }

  const hostSlug = slugHost(input.app_origin);
  const name = input.name && input.name.trim() !== ""
    ? input.name.trim()
    : `app-driver-${hostSlug}`;
  const description = input.description && input.description.trim() !== ""
    ? input.description.trim()
    : `Driver skill for ${hostSlug}`;
  const appKind: AppKind = input.app_kind === "desktop" ? "desktop" : "web";
  const legacyReadOps = Array.isArray(input.read_ops) ? input.read_ops : [];

  // learned ops: each one passes the save-time rules for this app's origin or nothing is proposed (E16-S20)
  const own = { isOwnOrigin: ownOriginCheck([input.app_origin.trim()]) };
  const opFiles: { path: string; content: string }[] = [];
  const opNames: string[] = [];
  (Array.isArray(input.ops) ? input.ops : []).forEach((raw, i) => {
    const r = validateAppOp(raw, own);
    const label = (raw as { name?: unknown } | null)?.name;
    if (!r.ok) throw new Error(`E_POLICY_FORBID: op ${typeof label === "string" ? label : "#" + (i + 1)}: ${r.code}: ${r.reason}`);
    if (opNames.includes(r.op.name)) throw new Error(`E_BAD_REQUEST: duplicate op name ${r.op.name}`);
    opNames.push(r.op.name);
    opFiles.push({ path: opFilePath(r.op.name), content: serializeAppOp(r.op) });
  });
  const readOps: unknown[] = [...opNames, ...legacyReadOps];

  let stepsBody: string;
  if (Array.isArray(input.steps)) {
    stepsBody = input.steps.map((s, i) => `${i + 1}. ${String(s).trim()}`).join("\n");
  } else if (typeof input.steps === "string" && input.steps.trim() !== "") {
    stepsBody = input.steps.trim();
  } else {
    stepsBody = "1. Navigate to the app origin.\n2. Interact with the application elements.";
  }

  const readOpsYaml = readOps.length > 0 ? JSON.stringify(readOps) : "[]";

  const skillMd = [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    `version: 0.1.0`,
    `app_origins:`,
    `  - ${input.app_origin.trim()}`,
    `app_kind: ${appKind}`,
    `read_ops: ${readOpsYaml}`,
    "---",
    "",
    `# ${name}`,
    "",
    description,
    "",
    "## Steps",
    "",
    stepsBody,
    "",
  ].join("\n");

  return {
    kind: "skill",
    name,
    files: [
      {
        path: SKILL_FILE,
        content: skillMd,
      },
      ...opFiles,
    ],
    skillMd,
  };
}
