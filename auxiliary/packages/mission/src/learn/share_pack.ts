// See docs/design/2026-12-06-r134-use-source-code.md 1.2-1.4. A learned skill or an
// app-driver skill as a package another machine can install. Pure: no network, and nothing is written to disk; the
// caller (SHARE-2/3) stores and installs what unpackSkill() returns.
//
// Taken from Hermes Agent (tools/), translated:
//   skills_guard.py _content_digest / skills_hub_install.py bundle_content_hash: sha256 over (path, NUL, content),
//     files ordered by plain string order of the path, so every OS gets the same hash.
//   skills_hub_models.py _normalize_bundle_path + skills_hub_install.py quarantine_bundle: every path and every check
//     passes before a single file is handed out; here the paths are an allow list, which is stricter.
//   skills_hub_install.py install_from_quarantine and skills_guard.py _check_structure: no symlinks, a file-count cap.
//   skills_sync.py _matches_origin_hash: a copy whose hash no longer matches the one it arrived with was changed here.
// The scan of an incoming skill is Trellis's own scanText (skills/src/scan.ts), which the skill store also runs.
//
// Everything in a package is untrusted: it is checked again on arrival, and SKILL.md is rebuilt from the checked
// values instead of being copied.

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isWindowsReservedName, windowsReservedNameMessage } from "@trellis/aux-sdk";
import { ownOriginCheck, proposeDriverChange, serializeAppOp, validateAppOp, type AppOp } from "../../../skills/src/driver.ts";
import { parseSkillText as parseFrontmatter } from "../../../skills/src/loader.ts";
import { scanText } from "../../../skills/src/scan.ts";
import { objectiveKey } from "./objective.ts";
import { buildSkillText, JSON_FENCE, LEARNED_PREFIX, parseSkillText, shareFields, skillJson, slug } from "./skillfile.ts";
import { LearnError, type LearnedSkillData, type MadeBy, type SkillShareFields } from "./types.ts";

/** The most a package may be, as the JSON that goes over the fleet channel. */
export const SHARE_MAX_BYTES = 256 * 1024;
export const SHARE_MAX_FILES = 50;
/** Stands for the app's origin inside a package; the receiving machine writes its own. */
export const APP_KEY_TOKEN = "{app_key}";
/** Stands for an app-driver skill's name, which is made from the host and so differs between machines. */
const DRIVER_TOKEN = "{driver_name}";
/** The origin a package is checked against where there is no target (the overlord). */
const CHECK_ORIGIN = "https://share-check.invalid";
const DRIVER_PREFIX = "app-driver-";
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** The only files that travel: never recordings, screenshots or captured bodies. */
const SHARED_PATHS = [/^SKILL\.md$/, /^ops\/[a-z0-9][a-z0-9_-]{0,63}\.json$/, /^references\/steps-v\d{1,4}\.json$/, /^references\/test-[A-Za-z0-9_.-]{1,64}\.json$/];
const shared = (p: string): boolean => SHARED_PATHS.some((re) => re.test(p));

export interface ShareFile {
  path: string;
  content: string;
}

export interface SharePackage {
  v: 1;
  kind: "learned" | "app-driver";
  /** The folder name on the machine that packed it (an app-driver skill is renamed for the target's host). */
  skill: string;
  uid: string;
  app_key: string;
  app_name: string;
  mcp_server?: string;
  content_sha: string;
  version: string;
  steps_version: number;
  made_on?: string;
  made_by?: MadeBy;
  files: ShareFile[];
}

export interface PackInput {
  /** The skill's folder name. */
  skill: string;
  /** readSkillFolder(); anything that does not travel is left out. */
  files: ShareFile[];
  /** The app's origin on this machine (needed for an app-driver skill that lists more than one). */
  origin?: string;
  /** The app's name and MCP server name, for an app-driver skill that does not record them. */
  appName?: string;
  mcpServer?: string;
  /** This machine, and how the skill was made; used when the skill does not already say. */
  madeOn?: string;
  madeBy?: MadeBy;
}

/** What to write into the skills folder of the receiving machine. */
export interface UnpackedSkill {
  skill: string;
  uid: string;
  app_key: string;
  content_sha: string;
  files: ShareFile[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function bad(why: string): never {
  throw new LearnError("E_SHARE_FORMAT", `This shared skill is not accepted: ${why}.`);
}
function offSite(why: string): never {
  throw new LearnError("E_SHARE_OFF_SITE", `This shared skill is not accepted, because it points outside the app's own site: ${why}.`);
}
/** A name Windows keeps for itself: the plain line alone (docs/v1.5.0/ax13-linux-folders.md 5.10). */
function refuseKeptName(name: string): void {
  if (isWindowsReservedName(name)) throw new LearnError("E_SHARE_FORMAT", windowsReservedNameMessage(name));
}
function tooBig(): never {
  throw new LearnError("E_SHARE_TOO_BIG", `This skill is too big to share (the limit is ${SHARE_MAX_BYTES / 1024} KB and ${SHARE_MAX_FILES} files).`);
}

const sha = (text: string): string => crypto.createHash("sha256").update(text).digest("hex");

function contentSha(files: ShareFile[]): string {
  const h = crypto.createHash("sha256");
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) h.update(`${f.path}\0${f.content}`);
  return h.digest("hex");
}

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (!isObj(v)) return JSON.stringify(v) ?? "null";
  const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(",")}}`;
}

/** Every string of `v` passed through `f` (keys stay). */
function mapStrings(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === "string") return f(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f));
  if (!isObj(v)) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, f)]));
}

/** The app's origin out, the token in. "http://box:4200" is not taken out of "http://box:42003". */
function tokenise(origin: string): (s: string) => string {
  const re = new RegExp(`${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9]|:\\d|@)`, "g");
  return (s) => s.replace(re, () => APP_KEY_TOKEN);
}

function webOrigin(origin: unknown): string {
  try {
    const u = new URL(String(origin));
    if (u.origin === origin && (u.protocol === "http:" || u.protocol === "https:")) return u.origin;
  } catch {
    // refused below
  }
  return bad("the app's address is not a web origin");
}

/** Refuses an address that does not stay on `origin`. */
function onSite(url: unknown, origin: string, what: string): void {
  if (typeof url !== "string") bad(`${what} is not an address`);
  let u: URL | undefined;
  try {
    u = /[\\\u0000-\u001f]/.test(url) ? undefined : new URL(url, origin);
  } catch {
    u = undefined;
  }
  if (!u || u.origin !== origin || u.protocol !== new URL(origin).protocol || u.username || u.password) offSite(what);
}

/** A path on the app's own site ("/mcp"), not a full address. */
function sitePath(url: unknown, origin: string, what: string): void {
  if (typeof url !== "string" || !url.startsWith("/") || url.startsWith("//")) offSite(what);
  onSite(url, origin, what);
}

// ---- identity -----------------------------------------------------------------------------------------------------

/** The app, by name (and MCP server name), never by origin: the same app has another address on another machine. */
export function appKey(appName: string, mcpServer?: string): string {
  const part = (s: string, max: number): string => slug(s).slice(0, max).replace(/-+$/, "") || `app-${sha(s.trim().toLowerCase()).slice(0, 12)}`;
  return mcpServer ? `${part(appName, 60)}--${part(mcpServer, 40)}` : part(appName, 60);
}

const uidOf = (key: string, what: string): string => sha(`${key}\n${what}`).slice(0, 32);

/** The same skill on any machine: its app and its objective; a skill that is only a command and has no objective, its tool names. */
export function skillUid(key: string, data: LearnedSkillData): string {
  const objective = data.goal?.objective?.trim();
  if (!objective && data.steps.length === 0 && !data.direct && data.tool?.steps.length) return uidOf(key, `tool\n${data.tool.steps.map((s) => s.tool).join("\n")}`);
  const words = (objective || data.name).normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  // objectiveKey keeps a-z and 0-9 only: words in another script stay as written, or they would all be one skill
  return uidOf(key, `objective\n${(/^[\x20-\x7e]*$/.test(words) && objectiveKey(words)) || words}`);
}

// ---- reading a skill folder ----------------------------------------------------------------------------------------

/** The files of a skill folder that may travel. Symlinks and everything else are left where they are. */
export async function readSkillFolder(dir: string): Promise<ShareFile[]> {
  const out: ShareFile[] = [];
  let bytes = 0;
  for (const sub of ["", "ops", "references"]) {
    const at = path.join(dir, sub);
    if (!(await fs.lstat(at).catch(() => null))?.isDirectory()) continue;
    for (const name of (await fs.readdir(at)).sort()) {
      const rel = sub ? `${sub}/${name}` : name;
      if (!shared(rel)) continue;
      const st = await fs.lstat(path.join(at, name));
      if (!st.isFile()) continue;
      bytes += st.size;
      if (bytes > SHARE_MAX_BYTES || out.length >= SHARE_MAX_FILES) tooBig();
      out.push({ path: rel, content: await fs.readFile(path.join(at, name), "utf8") });
    }
  }
  return out;
}

// ---- what a learned skill may hold ---------------------------------------------------------------------------------

const DATA_KEYS = new Set(["v", "app", "name", "start_url", "steps", "goal", "direct", "tool", "test", "steps_version", "repaired", "aliases", "inputs", "read_ops", "uid", "content_sha", "made_on", "made_by"]);
const STEP_KINDS = new Set(["click", "select", "type", "key", "scroll", "navigate"]);
const CHECK_KINDS = new Set(["address", "text", "switch", "data"]);

const oneLine = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !/[\u0000-\u001f]/.test(v);

/** The parts of a skill (or of a kept older version of its steps) that say where a run goes and what it calls. */
function checkRunParts(d: Obj, origin: string): void {
  if (d["start_url"] !== undefined && d["start_url"] !== "") onSite(d["start_url"], origin, "the start page");
  if (d["steps"] !== undefined) {
    const steps = d["steps"];
    if (!Array.isArray(steps) || steps.length > 1000) bad("the steps are not a list");
    for (const s of steps as unknown[]) {
      if (!isObj(s) || !STEP_KINDS.has(s["kind"] as string)) bad("it has a step of an unknown kind");
      if (s["kind"] === "navigate") onSite(s["url"], origin, "a step goes to another site");
      if (s["kind"] === "click" || s["kind"] === "select") {
        const t = s["target"];
        if (!isObj(t) || typeof t["role"] !== "string" || typeof t["name"] !== "string") bad("a step does not say what to click");
      }
    }
  }
  const direct = d["direct"];
  if (direct !== undefined) {
    const also = isObj(direct) ? (direct["also"] ?? []) : null;
    if (!isObj(direct) || !Array.isArray(also) || also.length > 2) bad("the address way is not one");
    for (const p of [direct, ...(also as unknown[])]) if (!isObj(p) || (p["in"] !== "query" && p["in"] !== "hash") || typeof p["key"] !== "string") bad("the address way is not one");
  }
  const tool = d["tool"];
  if (tool !== undefined) {
    if (!isObj(tool) || (tool["via"] !== "mcp" && tool["via"] !== "api") || !Array.isArray(tool["steps"]) || tool["steps"].length > 50) bad("the tool way is not one");
    sitePath(tool["endpoint"], origin, "the tool address");
    for (const s of tool["steps"] as unknown[]) {
      // a kind that is not "change" runs without asking, so nothing but these two words is taken
      if (!isObj(s) || !oneLine(s["tool"], 300) || !isObj(s["args"]) || (s["kind"] !== "read" && s["kind"] !== "change")) bad("a tool call is not well formed");
      if (tool["via"] === "api") sitePath(s["tool"], origin, "a data call");
    }
  }
}

function checkData(d: unknown, origin: string): asserts d is Obj {
  if (!isObj(d) || d["v"] !== 1) bad("the machine steps cannot be read");
  for (const k of Object.keys(d)) if (!DATA_KEYS.has(k)) bad(`it has a field this version does not know ("${k.slice(0, 40)}")`);
  const app = d["app"];
  if (!isObj(app) || Object.keys(app).some((k) => k !== "name" && k !== "origin" && k !== "mcp_server")) bad("the app is not described");
  if (!oneLine(app["name"], 120) || (app["mcp_server"] !== undefined && !oneLine(app["mcp_server"], 120))) bad("the app has no usable name");
  if (app["origin"] !== origin) offSite("the app's own address");
  if (!oneLine(d["name"], 200) || typeof d["start_url"] !== "string" || !Array.isArray(d["steps"])) bad("the skill has no name, start page or steps");
  const goal = d["goal"];
  if (goal !== undefined) {
    if (!isObj(goal) || !oneLine(goal["text"], 300)) bad("the goal is not one");
    const check = goal["check"];
    if (check !== undefined && (!isObj(check) || !CHECK_KINDS.has(check["kind"] as string))) bad("the done check is not one");
  }
  const list = (k: string): unknown[] => {
    const v = d[k] ?? [];
    return Array.isArray(v) && v.length <= 100 ? v : bad(`"${k}" is not a list`);
  };
  if (!list("aliases").every((a) => oneLine(a, 200))) bad("an other name is not a name");
  if (!list("inputs").every((i) => isObj(i) && oneLine(i["name"], 100) && typeof i["example"] === "string")) bad("a blank is not well formed");
  list("read_ops");
  checkRunParts(d, origin);
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return bad(`${what} is not valid JSON`);
  }
}

/** What the content hash of a learned skill covers: not the test result, the version number or where it came from. */
function learnedSha(tokenData: Obj): string {
  const { test: _t, uid: _u, content_sha: _c, made_on: _o, made_by: _b, ...d } = tokenData;
  for (const k of ["inputs", "aliases", "read_ops"]) if (Array.isArray(d[k]) && (d[k] as unknown[]).length === 0) delete d[k];
  return contentSha([{ path: "SKILL.md", content: stableStringify(d) }]);
}

// ---- pack ----------------------------------------------------------------------------------------------------------

/** Who made the content: what the skill says, unless it was changed here since it arrived. */
function madeFields(stored: SkillShareFields, contentNow: string, input: PackInput, repaired: boolean): Pick<SharePackage, "made_on" | "made_by"> {
  const changed = stored.content_sha !== undefined && stored.content_sha !== contentNow;
  const on = changed ? input.madeOn : (stored.made_on ?? input.madeOn);
  const by = changed ? (input.madeBy ?? (repaired ? "repair" : stored.made_by)) : (stored.made_by ?? input.madeBy);
  return { ...(on ? { made_on: on } : {}), ...(by ? { made_by: by } : {}) };
}

/**
 * The skill's version: top level (old form) or under `metadata` (Agent Skills form, metadata wins), read by the skills loader
 * (skills/src/spec.ts liftMetadata); "0.1.0" when there is none or it is not a usable version.
 */
function versionOf(md: string): string {
  let v: unknown;
  try {
    v = parseFrontmatter(md).frontmatter["version"];
  } catch {
    return "0.1.0";
  }
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  return /^[0-9A-Za-z.-]{1,32}$/.test(s) ? s : "0.1.0";
}

function packLearned(input: PackInput, md: string, files: ShareFile[]): SharePackage {
  const parsed = parseSkillText({ id: input.skill, text: md });
  if (!parsed) return bad("it is not a learned skill");
  const data = parsed.data;
  const origin = webOrigin(data.app.origin);
  if (input.origin !== undefined && input.origin !== origin) bad("the skill belongs to another address of the app");
  checkData(data, origin);
  const server = data.app.mcp_server ?? input.mcpServer;
  const app = { ...data.app, ...(server ? { mcp_server: server } : {}) };
  const key = appKey(app.name, server);
  const { test: _t, uid, content_sha, made_on, made_by, ...rest } = { ...data, app };
  const token = mapStrings(rest, tokenise(origin)) as LearnedSkillData;
  const hash = learnedSha(token as unknown as Obj);
  const version = versionOf(md);
  const stored = shareFields({ uid, content_sha, made_on, made_by });
  return {
    v: 1,
    kind: "learned",
    skill: input.skill,
    uid: stored.uid ?? skillUid(key, data),
    app_key: key,
    app_name: app.name,
    ...(server ? { mcp_server: server } : {}),
    content_sha: hash,
    version,
    steps_version: data.steps_version ?? 1,
    ...madeFields(stored, hash, input, !!data.repaired),
    files: [{ path: "SKILL.md", content: buildSkillText(token, { version, id: input.skill }) }, ...files.filter((f) => f.path.startsWith("references/")).map((f) => ({ path: f.path, content: tokenise(origin)(f.content) }))],
  };
}

interface DriverMd {
  name: string;
  description: string;
  fm: Obj;
  origins: string[];
  steps: string;
}

function readDriverMd(text: string): DriverMd {
  let parsed: ReturnType<typeof parseFrontmatter>;
  try {
    parsed = parseFrontmatter(text);
  } catch {
    return bad("the skill file cannot be read");
  }
  const fm = parsed.frontmatter as Obj;
  const raw = fm["app_origins"];
  const origins = (Array.isArray(raw) ? raw : [raw]).filter((o): o is string => typeof o === "string").map((o) => o.trim());
  const at = /^## Steps[ \t]*\r?\n/m.exec(text);
  const steps = at ? text.slice(at.index + at[0].length).trim() : "";
  return { name: parsed.name, description: parsed.description.replace(/\s+/g, " ").trim(), fm, origins, steps };
}

/** One op file: a plain http read of a path on the app's own site, through the same gate as a learned op. */
function checkOp(file: ShareFile, raw: unknown, origin: string): AppOp {
  if (!isObj(raw)) bad(`${file.path} is not an op`);
  if (raw["kind"] !== "http") offSite(`${file.path} runs a program or drives a window; only reads of the app's own site are shared`);
  sitePath(isObj(raw["request"]) ? raw["request"]["url"] : undefined, origin, `${file.path} calls another address`);
  const r = validateAppOp(raw, { isOwnOrigin: ownOriginCheck([origin]) });
  if (!r.ok) return r.code === "E_OP_HOST" ? offSite(`${file.path}: ${r.reason}`) : bad(`${file.path}: ${r.reason}`);
  if (file.path !== `ops/${r.op.name}.json`) bad(`${file.path} is named differently from its op`);
  refuseKeptName(r.op.name);
  return r.op;
}

/** An op whose full address is on the app's own origin is written as a path. */
function asPath(raw: unknown, origin: string): unknown {
  if (!isObj(raw) || !isObj(raw["request"])) return raw;
  const url = raw["request"]["url"];
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return raw;
  onSite(url, origin, "an op calls another address");
  const rest = url.replace(/^https?:\/\/[^/?#]*/i, "");
  return { ...raw, request: { ...raw["request"], url: rest.startsWith("/") ? rest : `/${rest}` } };
}

const driverName = async (origin: string): Promise<string> => (await proposeDriverChange({ app_origin: origin, steps: ["x"] })).name;

/**
 * A driver SKILL.md with the version and, after the version, extra frontmatter lines. The lines replaced here are those of
 * proposeDriverChange's own text (always the old top-level form); what an installed driver holds is read through readDriverMd
 * and versionOf, which take both forms.
 */
async function driverText(o: { origin: string; name: string; description: string; steps: string; appKind: unknown; version: string; opNames: string[]; extra?: Obj }): Promise<string> {
  const cand = await proposeDriverChange({ app_origin: o.origin, name: o.name, description: o.description, steps: o.steps, app_kind: o.appKind === "desktop" ? "desktop" : "web" });
  const lines = [`version: ${o.version}`, ...Object.entries(o.extra ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${JSON.stringify(v)}`)];
  return cand.skillMd
    .replace(/^description: .*$/m, () => `description: ${JSON.stringify(o.description)}`)
    .replace(/^version: .*$/m, () => lines.join("\n"))
    .replace(/^read_ops: .*$/m, () => `read_ops: ${JSON.stringify(o.opNames)}`);
}

const driverSha = (files: ShareFile[]): string =>
  contentSha(files.filter((f) => f.path === "SKILL.md" || f.path.startsWith("ops/")).map((f) => (f.path === "SKILL.md" ? { path: f.path, content: f.content.replace(/^version: .*\n/m, "") } : f)));

async function packDriver(input: PackInput, md: string, files: ShareFile[]): Promise<SharePackage> {
  const d = readDriverMd(md);
  const origin = webOrigin(input.origin ?? d.origins[0]);
  if (!d.origins.includes(origin)) bad("the skill does not belong to that address");
  const text = (k: string): string | undefined => (typeof d.fm[k] === "string" && d.fm[k] !== "" ? (d.fm[k] as string) : undefined);
  const described = /^Driver skill for (.+)$/.exec(d.description)?.[1];
  const hostName = (await driverName(origin)).slice(DRIVER_PREFIX.length);
  const appName = text("app_name") ?? input.appName ?? (described !== hostName ? described : undefined);
  if (!appName) bad("the app's name is not known, so it cannot be matched on another machine");
  const server = text("mcp_server") ?? input.mcpServer;
  const key = appKey(appName, server);
  const token = tokenise(origin);
  const ops = files
    .filter((f) => f.path.startsWith("ops/"))
    .map((f) => ({ path: f.path, content: token(serializeAppOp(checkOp(f, asPath(parseJson(f.content, f.path), origin), origin))) }));
  const version = versionOf(md);
  const skillMd = await driverText({ origin: APP_KEY_TOKEN, name: DRIVER_TOKEN, description: token(d.description), steps: token(d.steps), appKind: d.fm["app_kind"], version, opNames: ops.map((f) => f.path.slice(4, -5)) });
  const out: ShareFile[] = [{ path: "SKILL.md", content: skillMd }, ...ops, ...files.filter((f) => f.path.startsWith("references/")).map((f) => ({ path: f.path, content: token(f.content) }))];
  const hash = driverSha(out);
  return {
    v: 1,
    kind: "app-driver",
    skill: input.skill,
    uid: uidOf(key, "app-driver"),
    app_key: key,
    app_name: appName,
    ...(server ? { mcp_server: server } : {}),
    content_sha: hash,
    version,
    steps_version: 1,
    ...madeFields(shareFields(d.fm), hash, input, false),
    files: out,
  };
}

/** A skill folder as a package: origin-relative, without this machine's test result, refused if it would be refused on arrival. */
export async function packSkill(input: PackInput): Promise<SharePackage> {
  const files = input.files.filter((f) => shared(f.path));
  if (files.length > SHARE_MAX_FILES || files.reduce((n, f) => n + Buffer.byteLength(f.content), 0) > SHARE_MAX_BYTES) tooBig();
  const md = files.find((f) => f.path === "SKILL.md")?.content;
  if (md === undefined) bad("there is no SKILL.md");
  if (files.some((f) => f.content.includes(APP_KEY_TOKEN) || f.content.includes(DRIVER_TOKEN))) bad("it holds a word that sharing uses for the app's address");
  const pkg = input.skill.startsWith(LEARNED_PREFIX) ? packLearned(input, md, files) : await packDriver(input, md, files);
  return validatePackage(pkg);
}

// ---- unpack --------------------------------------------------------------------------------------------------------

const PACKAGE_KEYS = new Set(["v", "kind", "skill", "uid", "app_key", "app_name", "mcp_server", "content_sha", "version", "steps_version", "made_on", "made_by", "files"]);

/** The shape of a package, before anything in it is looked at. */
function checkShape(raw: unknown): SharePackage {
  if (!isObj(raw)) bad("it is not a package");
  if (Buffer.byteLength(JSON.stringify(raw)) > SHARE_MAX_BYTES) tooBig();
  for (const k of Object.keys(raw)) if (!PACKAGE_KEYS.has(k)) bad(`it has a field this version does not know ("${k.slice(0, 40)}")`);
  const p = raw as unknown as SharePackage;
  if (p.v !== 1 || (p.kind !== "learned" && p.kind !== "app-driver")) bad("it is a kind of package this version does not know");
  if (typeof p.skill !== "string" || !SKILL_NAME.test(p.skill) || !p.skill.startsWith(p.kind === "learned" ? LEARNED_PREFIX : "")) bad("the skill's folder name is not usable");
  refuseKeptName(p.skill);
  if (!oneLine(p.app_name, 120) || (p.mcp_server !== undefined && !oneLine(p.mcp_server, 120)) || p.app_key !== appKey(p.app_name, p.mcp_server)) bad("the app key does not match the app's name");
  const given = Object.fromEntries(["uid", "content_sha", "made_on", "made_by"].filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]]));
  if (p.uid === undefined || p.content_sha === undefined || Object.keys(shareFields(given)).length !== Object.keys(given).length) bad("its identity is not well formed");
  if (typeof p.version !== "string" || !/^[0-9A-Za-z.-]{1,32}$/.test(p.version) || !Number.isInteger(p.steps_version) || p.steps_version < 1) bad("its version is not well formed");
  if (!Array.isArray(p.files)) bad("it has no list of files");
  if (p.files.length > SHARE_MAX_FILES) tooBig();
  const seen = new Set<string>();
  for (const f of p.files as unknown[]) {
    if (!isObj(f) || Object.keys(f).length !== 2 || typeof f["path"] !== "string" || typeof f["content"] !== "string") bad("a file is not well formed");
    if (!shared(f["path"]) || seen.has(f["path"])) bad(`a file that is not shared ("${f["path"].slice(0, 80)}")`);
    seen.add(f["path"]);
  }
  if (!seen.has("SKILL.md")) bad("there is no SKILL.md");
  return p;
}

function scan(f: ShareFile): void {
  const r = scanText(f.content);
  if (!r.ok) bad(`the safety check refused ${f.path}: ${r.reason}`);
}

/** The checked package written for the machine that has the app at `origin`. Throws LearnError (E_SHARE_*); writes nothing. */
export async function unpackSkill(raw: unknown, target: { origin: string }): Promise<UnpackedSkill> {
  const p = checkShape(raw);
  const origin = webOrigin(target.origin);
  p.files.forEach(scan);
  const fill = (s: string): string => s.split(APP_KEY_TOKEN).join(origin);
  const md = p.files.find((f) => f.path === "SKILL.md")!.content;
  const refs = p.files
    .filter((f) => f.path.startsWith("references/"))
    .map((f) => {
      const value = mapStrings(parseJson(f.content, f.path), fill);
      if (isObj(value) && f.path.startsWith("references/steps-")) checkRunParts(value, origin);
      return { path: f.path, content: fill(f.content) };
    });
  const meta = shareFields(p as unknown as Obj);
  const result = (skill: string, files: ShareFile[]): UnpackedSkill => ({ skill, uid: p.uid, app_key: p.app_key, content_sha: p.content_sha, files: [...files, ...refs] });

  if (p.kind === "learned") {
    if (p.files.some((f) => f.path.startsWith("ops/"))) bad("a learned skill has no op files");
    const token = parseJson(skillJson(md) ?? "", "the machine steps");
    const data = mapStrings(token, fill);
    checkData(data, origin);
    const app = data["app"] as Obj;
    if (app["name"] !== p.app_name || app["mcp_server"] !== p.mcp_server || (data["steps_version"] ?? 1) !== p.steps_version) bad("the package and the skill disagree");
    if (learnedSha(token as Obj) !== p.content_sha) bad("the content does not match its hash");
    const installed = { ...data, test: { status: "untested", reason: "it arrived from another machine and has not been tested here yet" }, ...meta } as unknown as LearnedSkillData;
    const text = buildSkillText(installed, { version: p.version, id: p.skill });
    // exactly one machine block, holding exactly what was checked
    if (text.split(JSON_FENCE).length !== 2 || skillJson(text) !== JSON.stringify(installed)) bad("its words would change the machine steps");
    scan({ path: "SKILL.md", content: text });
    return result(p.skill, [{ path: "SKILL.md", content: text }]);
  }

  const name = await driverName(origin);
  const d = readDriverMd(fill(md).split(DRIVER_TOKEN).join(name));
  if (d.origins.length !== 1 || d.origins[0] !== origin) offSite("the skill lists another address");
  const ops = p.files.filter((f) => f.path.startsWith("ops/")).map((f) => checkOp(f, parseJson(fill(f.content), f.path), origin));
  if (d.name !== name || p.uid !== uidOf(p.app_key, "app-driver")) bad("the package and the skill disagree");
  if (driverSha(p.files) !== p.content_sha) bad("the content does not match its hash");
  const text = await driverText({
    origin,
    name,
    description: d.description,
    steps: d.steps,
    appKind: d.fm["app_kind"],
    version: p.version,
    opNames: ops.map((o) => o.name),
    extra: { app_name: p.app_name, mcp_server: p.mcp_server, ...meta },
  });
  scan({ path: "SKILL.md", content: text });
  return result(name, [{ path: "SKILL.md", content: text }, ...ops.map((o) => ({ path: `ops/${o.name}.json`, content: serializeAppOp(o) }))]);
}

/** The same checks where there is no target machine yet (the overlord, before it keeps a realm copy). */
export async function validatePackage(raw: unknown): Promise<SharePackage> {
  await unpackSkill(raw, { origin: CHECK_ORIGIN });
  return raw as SharePackage;
}
