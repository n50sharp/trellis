// R134 SRC-2 (Kheira v1.0.8): code facts become the SAME skills exploring saves, each tested once on the live app.
// Design: docs/design/2026-12-06-r134-use-source-code.md (sections 3.4, 3.5, 4; card 6 of section 7).
//   app command -> a tool skill (D108h shape); a change command is saved untested, asks before every run, never called here
//   address key -> the app's address vocabulary (R118) and, with a known value, a direct-way skill
//   GET route   -> a read op candidate through the ops review (LearnOpsService -> verifyAll -> propose)
// Two steps: draftSourceSkills() tests and writes nothing; saveSourceSkills() saves what the owner kept.
// New code here is the fact -> skill mapping only. Reused: tool_way.tryTool/guessToolArgs (D108h; the round loop is a port of
// aux-node/src/wire_learn.ts wireExploreReach, which this package cannot import), seed.parseToolList/seedObjectiveName,
// replay.replaySkill (applyDirect + address check), objective.sameObjective/dataFields (R115), skillfile, share_pack uid,
// repair.keptStepsPath/keptStepsText (D97: the old version is kept first), pi-schema through schema_fit.ts.
// From Hermes Agent (MIT) tools/skills_sync.py _update_existing_skill: an unchanged source writes nothing.

import { isSecretOrUnstable, packDirectWay } from "../direct.ts";
import { dataFields, sameObjective, seedObjectiveName } from "../objective.ts";
import type { LearnOpsService, LearnReview } from "../ops_review.ts";
import type { SynthCall } from "../ops_synth.ts";
import { applySkillBlanks } from "../params.ts";
import { keptStepsPath, keptStepsText } from "../repair.ts";
import { replaySkill } from "../replay.ts";
import { humanize, kindOfName, parseToolList, type SeedItem, type SeedList, type SeedParam } from "../seed.ts";
import { appKey, skillUid } from "../share_pack.ts";
import { buildSkillText, cleanName, parseSkillText, repairedText, skillId, skillJson, slug, titleOf } from "../skillfile.ts";
import { guessToolArgs, tryTool, wayFor, type ToolClient, type ToolMemory, type ToolTried } from "../tool_way.ts";
import type { AddressVocabEntry, DirectParam, DoneCheck, LearnedApp, LearnedSkillData, LearnPanePort, LearnStorePort, SkillTest, ToolWay } from "../types.ts";
import type { VocabStore } from "../vocab.ts";
import { redactSourceText, type SourceFacts, type ToolFact } from "./facts.ts";
import { inputFit, normalizeInputSchema } from "./schema_fit.ts";

export interface SourceMakeInput {
  app: LearnedApp;
  /** The address the app's pane is on now (where address skills start). */
  startUrl: string;
  facts: SourceFacts;
  /** What the running app offers (seed.collectSeed): its command list is the live check (E2). */
  seed?: SeedList;
  machine: string;
}

export interface SourceMakeDeps {
  store: LearnStorePort;
  paneId: string;
  sessionId: string;
  client?: ToolClient;
  panes?: LearnPanePort;
  vocab?: VocabStore;
  ops?: LearnOpsService;
  /** Route paths the app's driver skill already reads, so a rerun does not propose them again. */
  knownRoutes?: () => Promise<string[]>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  settleMs?: number;
  checkWaitMs?: number;
  directWaitMs?: number;
  progress?: (line: string) => void;
  signal?: AbortSignal;
}

export type SourceOutcome = "works" | "failed" | "needs_key" | "asks" | "unchecked";

/** What the one test run saw. Names only, never a value (references/test-<machine>.json). */
export interface SourceEvidence {
  at: string;
  machine: string;
  way: "tool" | "address";
  tool?: string;
  args: string[];
  fields: string[];
  ms: number;
  status: "working" | "not_working" | "untested";
  reason?: string;
}

export interface SourceRow {
  id: string;
  kind: "command" | "address";
  title: string;
  outcome: SourceOutcome;
  words: string;
  keep: boolean;
  change: "new" | "update" | "same";
  skill?: string;
  data: LearnedSkillData;
  about?: string;
  evidence: SourceEvidence;
}

export interface SourceDraft {
  app: LearnedApp;
  machine: string;
  rows: SourceRow[];
  skipped: Array<{ name: string; why: string }>;
  vocab: AddressVocabEntry[];
  review?: LearnReview;
}

export interface SourceSaved {
  saved: string[];
  updated: string[];
  unchanged: string[];
  ops: number;
  message: string;
}

const WHY_UPDATED = "read from the app's code";
const MAX_ROUTES = 12;
const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
const aboutLine = (about: string): string => `From the code: ${about}`;
const aboutOf = (text: string): string | undefined => /^From the code: (.*)$/m.exec(text)?.[1];

// ---- the skills already there -----------------------------------------------------------------------------------------

interface Existing {
  id: string;
  text: string;
  data: LearnedSkillData;
}

async function appSkills(store: LearnStorePort, app: LearnedApp): Promise<{ all: Set<string>; mine: Existing[] }> {
  const all = new Set<string>();
  const mine: Existing[] = [];
  for (const s of await store.list()) {
    all.add(s.id);
    const parsed = parseSkillText(s);
    if (!parsed) continue;
    const d = parsed.data;
    if (d.app.origin !== app.origin && appKey(d.app.name, d.app.mcp_server) !== appKey(app.name, app.mcp_server)) continue;
    mine.push({ id: s.id, text: s.text, data: d });
  }
  return { all, mine };
}

const objectiveOf = (d: LearnedSkillData): { objective: string; check?: DoneCheck } => ({ objective: d.goal?.objective ?? d.name, ...(d.goal?.check ? { check: d.goal.check } : {}) });
const directKeys = (d: LearnedSkillData): string => (d.direct ? [d.direct, ...(d.direct.also ?? [])].map((p) => `${p.in}:${p.key}`).sort().join("|") : "");
/** What makes two tool ways the same command: not the values (an id read from another answer differs from run to run). */
const toolShape = (w: ToolWay | undefined): string => (w ? JSON.stringify([w.via, w.endpoint, w.steps.map((s) => [s.tool, s.kind, Object.keys(s.args ?? {}).sort()])]) : "");

/** One skill per objective (R115): the skill this row is another way of, each taken once. */
function matchExisting(row: SourceRow, mine: Existing[], taken: Set<string>): Existing | undefined {
  const free = mine.filter((s) => !taken.has(s.id));
  const byObjective = free.find((s) => sameObjective(objectiveOf(row.data), objectiveOf(s.data)));
  if (byObjective) return byObjective;
  if (row.kind === "address") return free.find((s) => directKeys(s.data) === directKeys(row.data));
  const tool = row.data.tool!.steps[0]!.tool;
  return free.find((s) => s.data.tool?.steps.length === 1 && s.data.tool.steps[0]!.tool === tool);
}

/** Marks each row new / update / same against what is saved. */
function mergeRows(rows: SourceRow[], mine: Existing[]): void {
  const taken = new Set<string>();
  for (const row of rows) {
    const old = matchExisting(row, mine, taken);
    if (!old) continue;
    taken.add(old.id);
    row.skill = old.id;
    const sameWay = row.kind === "command" ? toolShape(old.data.tool) === toolShape(row.data.tool) : directKeys(old.data) === directKeys(row.data);
    const saidBefore = aboutOf(old.text);
    const same = sameWay && (saidBefore === undefined || saidBefore === (row.about ?? ""));
    // a test that did not work never replaces what is there
    const good = row.outcome === "works" || row.outcome === "asks";
    row.change = same || !good ? "same" : "update";
  }
}

// ---- app commands -----------------------------------------------------------------------------------------------------

function commandKind(t: ToolFact, live: SeedItem | undefined): "read" | "change" {
  if (t.kind === "change") return "change";
  // the live list calls a reading name a change only when the app marks it destructive
  if (live?.kind === "change" && kindOfName(t.name) === "read") return "change";
  if (t.declaredRead) return "read";
  return live?.kind ?? kindOfName(t.name);
}

/** The live inputs, with what only the code's schema says about them (an example, a choice, a type) added where the list is silent. */
function inputsOf(t: ToolFact, live: SeedItem | undefined): SeedParam[] {
  const schema = t.inputSchema ? normalizeInputSchema(t.inputSchema) : undefined;
  const fromCode = schema ? (parseToolList(JSON.stringify({ tools: [{ name: "x", inputSchema: schema }] }))[0]?.params ?? []) : [];
  if (!live?.tool) return fromCode;
  const byName = new Map(fromCode.map((p) => [p.name, p]));
  return live.tool.params.map((p) => ({ ...byName.get(p.name), ...p }));
}

function serviceOf(requires: string[]): string {
  const name = (r: string): string => r.replace(/[_\- ]?client[_\- ]?(?:id|secret)$/i, "").replace(/[_\- ]?(?:api[_\- ]?)?(?:key|token|secret)$/i, "").replace(/[_-]+/g, " ").trim().toLowerCase() || r;
  return [...new Set(requires.map(name))].join(" and ");
}

function keyComplaint(why: string, requires: string[]): boolean {
  const flat = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return /\b(key|token|secret|credentials?)\b|api[_ -]?key|_KEY\b|not (configured|set up|set)\b|unauthori[sz]ed|sign-in|\b40[13]\b/i.test(why) || requires.some((r) => flat(why).includes(flat(r)));
}

/** A reason with nothing the app said in it (its words can hold values). */
function plainWhy(why: string): string {
  if (why.startsWith("the tool reported an error")) return "the command reported an error";
  return why.replace(/\s*\(.*\)\s*$/s, "") || "the command did not work";
}

interface Command {
  fact: ToolFact;
  live: SeedItem | undefined;
  name: string;
  kind: "read" | "change";
  params: SeedParam[];
}

function formatInputExample(v: unknown): string {
  if (v === undefined) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function commandInputs(params: SeedParam[], args: Record<string, unknown>): SkillInput[] {
  const out: SkillInput[] = [];
  const seen = new Set<string>();
  for (const p of params) {
    if (!p.required && !(p.name in args)) continue;
    seen.add(p.name);
    const val = p.name in args ? args[p.name] : (p.example ?? p.choice ?? p.hint);
    out.push({ name: p.name, example: formatInputExample(val) });
  }
  for (const [k, v] of Object.entries(args)) {
    if (seen.has(k)) continue;
    out.push({ name: k, example: formatInputExample(v) });
  }
  return out;
}

function commandRow(c: Command, input: SourceMakeInput, at: string, r: { outcome: SourceOutcome; words: string; way: ToolWay; fields: string[]; ms: number; reason?: string }): SourceRow {
  const { fact } = c;
  const status: SkillTest["status"] = r.outcome === "works" ? "working" : r.outcome === "failed" ? "not_working" : "untested";
  const way: ToolWay = r.fields.length > 0 ? { ...r.way, fields: r.fields } : r.way;
  const inputs = commandInputs(c.params, way.steps[0]?.args ?? {});
  const about = redactSourceText(fact.description ?? fact.title ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const title = (fact.title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const check: DoneCheck | undefined = c.kind === "read" ? { kind: "data", op: c.name, fields: r.fields } : undefined;
  const data: LearnedSkillData = {
    v: 1,
    app: input.app,
    name: c.name,
    start_url: input.startUrl,
    steps: [],
    ...(inputs.length > 0 ? { inputs } : {}),
    goal: { text: c.name, objective: c.name, ...(check && r.fields.length > 0 ? { check } : {}) },
    tool: way,
    test: { status, ...(r.reason ? { reason: r.reason } : {}), at },
    ...(title && title.toLowerCase() !== c.name.toLowerCase() ? { aliases: [title] } : {}),
    made_on: input.machine,
    made_by: "source",
  };
  data.uid = skillUid(appKey(input.app.name, input.app.mcp_server), data);
  return {
    id: `command:${fact.name}`,
    kind: "command",
    title: c.name,
    outcome: r.outcome,
    words: r.words,
    // SRC-5: every command the code declares is saved as a skill with its own test result (works, asks, failed, needs a key, or not
    // tried), so a command that did not work today is on the list marked "not working" instead of vanishing. The owner can still Drop it.
    keep: true,
    change: "new",
    data,
    ...(about ? { about } : {}),
    evidence: { at, machine: input.machine, way: "tool", tool: fact.name, args: Object.keys(way.steps[0]!.args), fields: r.fields, ms: r.ms, status, ...(r.reason ? { reason: r.reason } : {}) },
  };
}

async function commandRows(input: SourceMakeInput, deps: SourceMakeDeps, at: string, draft: SourceDraft): Promise<void> {
  const now = deps.now ?? Date.now;
  const live = new Map<string, SeedItem>();
  for (const i of input.seed?.items ?? []) if (i.tool?.via === "mcp") live.set(i.tool.name, i);
  const tools = input.facts.tools;
  if (!deps.client || live.size === 0) {
    for (const t of tools) draft.skipped.push({ name: t.name, why: "the running app did not list its commands, so I cannot test it" });
    return;
  }
  const endpoint = [...live.values()][0]!.tool!.endpoint;
  const fits = new Map(tools.flatMap((t) => (t.inputSchema ? [[t.name, inputFit(t.inputSchema)] as const] : [])));
  const fitArgs = (way: ToolWay): ToolWay => ({ ...way, steps: way.steps.map((s) => ({ ...s, args: fits.get(s.tool)?.coerce(s.args) ?? s.args })) });
  const base = deps.client;
  const client: ToolClient = { origin: base.origin, call: (way, step) => base.call(way, { ...step, args: fits.get(step.tool)?.coerce(step.args) ?? step.args }) };

  const commands: Command[] = [];
  for (const fact of tools) {
    const item = live.get(fact.name);
    const named = item ? seedObjectiveName(item) : undefined;
    const name = cleanName(((named && "name" in named ? named.name : fact.title) || humanize(fact.name)).slice(0, 80));
    commands.push({ fact, live: item, name, kind: commandKind(fact, item), params: inputsOf(fact, item) });
  }
  const itemOf = (c: Command): Pick<SeedItem, "name" | "kind" | "tool"> => ({ name: c.name, kind: c.kind, tool: { via: "mcp", endpoint: c.live?.tool?.endpoint ?? endpoint, name: c.fact.name, params: c.params } });

  // D108h: reads are tried in rounds, so what one answers (an id) fills the same-named input of another. A change is never called.
  const mem: ToolMemory = new Map();
  const tried = new Map<Command, ToolTried & { ms: number }>();
  const callable = commands.filter((c) => c.live);
  if (callable.length > 0) deps.progress?.(`Testing ${plural(callable.length, "command")} on the running app...`);
  const seenAt = new Map<Command, number>();
  for (let round = 0; round < 3; round++) {
    let any = false;
    for (const c of callable) {
      if (deps.signal?.aborted) break;
      const was = tried.get(c);
      if (was && (was.way || !was.retry)) continue;
      if (seenAt.get(c) === mem.size) continue;
      seenAt.set(c, mem.size);
      const from = now();
      const t = await tryTool(client, itemOf(c), mem).catch((e): ToolTried => ({ why: (e as Error)?.message ?? "the call failed" }));
      tried.set(c, { ...t, ms: now() - from });
      any = true;
    }
    if (!any) break;
  }

  for (const c of commands) {
    const requires = c.fact.requires ?? [];
    const needsKey = `needs the app's ${serviceOf(requires)} key`;
    const item = itemOf(c);
    const guessed = guessToolArgs(item.tool!, mem);
    const unsent = (): ToolWay => fitArgs(wayFor(item, guessed.args)!);
    const row = (r: Parameters<typeof commandRow>[3]): void => void draft.rows.push(commandRow(c, input, at, r));
    if (!c.live) {
      if (requires.length > 0) row({ outcome: "needs_key", words: needsKey, way: unsent(), fields: [], ms: 0, reason: needsKey });
      else draft.skipped.push({ name: c.fact.name, why: "the running app does not offer it on its command list, so I cannot run or test it" });
      continue;
    }
    const t = tried.get(c);
    if (!t) {
      draft.skipped.push({ name: c.fact.name, why: "stopped before it was tested" });
    } else if (t.way && c.kind === "change") {
      row({ outcome: "asks", words: "changes something: it asks you before every run", way: fitArgs(t.way), fields: [], ms: 0, reason: "it may change data, so it was not run" });
    } else if (t.way) {
      const fields = dataFields(t.data);
      if (fields.length === 0) row({ outcome: "failed", words: "failed: the command answered with nothing", way: fitArgs(t.way), fields, ms: t.ms, reason: "the command answered with nothing" });
      else row({ outcome: "works", words: "works", way: fitArgs(t.way), fields, ms: t.ms });
    } else if (guessed.missing.length > 0) {
      // SRC-5: it was tried (the app's own answer is the test run) but a required input has no safe value: saved untested, never dropped
      const why = `needs ${guessed.missing.map((m) => `"${m}"`).join(", ")} and I cannot guess a safe value`;
      row({ outcome: "unchecked", words: `not tried: ${why}`, way: unsent(), fields: [], ms: t.ms, reason: why });
    } else if (requires.length > 0 && keyComplaint(t.why ?? "", requires)) {
      row({ outcome: "needs_key", words: needsKey, way: unsent(), fields: [], ms: t.ms, reason: needsKey });
    } else {
      const why = plainWhy(t.why ?? "");
      row({ outcome: "failed", words: `failed: ${why}`, way: unsent(), fields: [], ms: t.ms, reason: why });
    }
  }
}

// ---- address settings -------------------------------------------------------------------------------------------------

interface AddressKey {
  key: string;
  in: "query" | "hash";
  prefix?: string;
  current?: string;
  fallback?: string;
  values: string[];
  /** The page reads it: it is in the address now, or code other than a server file (one that declares routes) reads it. */
  onPage: boolean;
}

function addressKeys(facts: SourceFacts, startUrl: string): AddressKey[] {
  const hashFiles = new Set(facts.addressKeys.filter((k) => k.source === "hash" && k.key === "hash" && !k.enumValues).map((k) => k.sourceFile));
  const serverFiles = new Set(facts.routes.map((r) => r.sourceFile));
  let query = new URLSearchParams();
  let hash = new URLSearchParams();
  let prefix = "#";
  try {
    const u = new URL(startUrl);
    query = u.searchParams;
    const q = u.hash.indexOf("?");
    prefix = q >= 0 ? u.hash.slice(0, q + 1) : "#";
    hash = new URLSearchParams(u.hash.slice(q >= 0 ? q + 1 : 1));
  } catch {
    // no readable address: only what the code says
  }
  const out = new Map<string, AddressKey>();
  for (const k of facts.addressKeys) {
    if (k.enumValues || (k.key === "hash" && k.source === "hash") || !/^[A-Za-z_][\w.-]{0,39}$/.test(k.key) || isSecretOrUnstable(k.key, null)) continue;
    const inHash = hash.has(k.key) || (!query.has(k.key) && hashFiles.has(k.sourceFile));
    const cur = (inHash ? hash : query).get(k.key);
    const was = out.get(k.key);
    out.set(k.key, {
      key: k.key,
      in: inHash || was?.in === "hash" ? "hash" : "query",
      ...(inHash ? { prefix } : {}),
      ...(cur !== null ? { current: cur } : {}),
      ...((k.defaultValue ?? was?.fallback) !== undefined ? { fallback: k.defaultValue ?? was?.fallback } : {}),
      values: was?.values ?? [],
      onPage: Boolean(was?.onPage) || cur !== null || !serverFiles.has(k.sourceFile),
    });
  }
  // an enum map such as URL_TO_STYLE lists the values of the key it is named after
  for (const map of facts.addressKeys.filter((k) => k.enumValues)) {
    const words = map.key.toLowerCase().split("_");
    for (const k of out.values()) {
      if (words.includes(k.key.toLowerCase())) k.values = [...new Set([...k.values, ...map.enumValues!.filter((v) => !isSecretOrUnstable(k.key, v) && redactSourceText(v) === v)])];
    }
  }
  return [...out.values()];
}

function vocabOf(keys: AddressKey[]): AddressVocabEntry[] {
  return keys.map((k) => ({
    in: k.in,
    key: k.key,
    ...(k.prefix !== undefined ? { prefix: k.prefix } : {}),
    values: Object.fromEntries([...k.values, ...(k.fallback ? [k.fallback] : [])].map((v) => [v, v])),
  }));
}

const param = (k: AddressKey, value: string): DirectParam => ({ in: k.in, key: k.key, value: encodeURIComponent(value), ...(k.prefix !== undefined ? { prefix: k.prefix } : {}) });

/** A place a little away from where the page is now, so the test run really moves it. */
function nearby(k: AddressKey, otherwise: number, limit: number): string {
  const from = Number(k.current ?? k.fallback ?? NaN);
  const v = Number.isFinite(from) ? (from + 1 > limit ? from - 1 : from + 1) : otherwise;
  return String(Math.round(v * 10_000) / 10_000);
}

function addressCandidates(keys: AddressKey[]): Array<{ name: string; params: DirectParam[] }> {
  const out: Array<{ name: string; params: DirectParam[] }> = [];
  const usable = keys.filter((k) => k.onPage);
  const lat = usable.find((k) => /^(lat|latitude)$/i.test(k.key));
  const lon = usable.find((k) => /^(lon|lng|long|longitude)$/i.test(k.key));
  if (lat && lon && lat.in === lon.in) {
    const alt = usable.find((k) => /^(alt|altitude|zoom)$/i.test(k.key) && k.in === lat.in && (k.current ?? k.fallback));
    out.push({ name: "Go to a place", params: [param(lat, nearby(lat, 35, 89)), param(lon, nearby(lon, 139, 179)), ...(alt ? [param(alt, (alt.current ?? alt.fallback)!)] : [])] });
  }
  for (const k of usable) {
    const value = k.values.find((v) => v !== (k.current ?? k.fallback));
    if (value === undefined) continue;
    const named = seedObjectiveName({ name: k.key, kind: "read", evidence: [{ source: "address", text: k.key }] });
    if ("name" in named) out.push({ name: named.name, params: [param(k, value)] });
  }
  return out;
}

async function addressRows(input: SourceMakeInput, deps: SourceMakeDeps, at: string, draft: SourceDraft, keys: AddressKey[]): Promise<void> {
  const now = deps.now ?? Date.now;
  for (const c of addressCandidates(keys)) {
    if (deps.signal?.aborted) return;
    const direct = packDirectWay(c.params);
    if (!direct) continue;
    const name = cleanName(c.name.slice(0, 80));
    const check: DoneCheck = { kind: "address", key: direct.key, value: decodeURIComponent(direct.value!) };
    const data: LearnedSkillData = applySkillBlanks({ v: 1, app: input.app, name, start_url: input.startUrl, steps: [], goal: { text: name, objective: name, check }, direct, made_on: input.machine, made_by: "source" });
    let test: SkillTest = { status: "untested", reason: "there was no app page to try it on", at };
    const from = now();
    if (deps.panes) {
      try {
        const res = await replaySkill(deps.panes, deps.paneId, { id: skillId(input.app, name), title: titleOf(input.app, name), data }, {
          as: "agent",
          ...(deps.sleep ? { sleep: deps.sleep } : {}),
          ...(deps.settleMs !== undefined ? { settleMs: deps.settleMs } : {}),
          ...(deps.checkWaitMs !== undefined ? { checkWaitMs: deps.checkWaitMs } : {}),
          ...(deps.directWaitMs !== undefined ? { directWaitMs: deps.directWaitMs } : {}),
          ...(deps.signal ? { signal: deps.signal } : {}),
        });
        // working only when the address change itself was seen to take
        test = res.status === "done" && res.steps.some((s) => s.via === "address" && s.ok) ? { status: "working", at } : { status: "not_working", reason: "the page did not keep the new address", at };
        await deps.panes.exec(deps.paneId, { kind: "navigate", url: input.startUrl }, "agent");
      } catch {
        test = { status: "not_working", reason: "the app page could not be driven", at };
      }
    }
    data.test = test;
    data.uid = skillUid(appKey(input.app.name, input.app.mcp_server), data);
    const outcome: SourceOutcome = test.status === "working" ? "works" : test.status === "not_working" ? "failed" : "unchecked";
    draft.rows.push({
      id: `address:${c.params.map((p) => p.key).join(",")}`,
      kind: "address",
      title: name,
      outcome,
      words: outcome === "works" ? "works" : outcome === "failed" ? `failed: ${test.reason}` : `not tried: ${test.reason}`,
      keep: outcome === "works",
      change: "new",
      data,
      evidence: { at, machine: input.machine, way: "address", args: c.params.map((p) => p.key), fields: [], ms: now() - from, status: test.status, ...(test.reason ? { reason: test.reason } : {}) },
    });
  }
}

// ---- GET routes -------------------------------------------------------------------------------------------------------

const PRIVATE_ROUTE = /(pass(word|wd)|secret|token|api[_-]?key|apikey|auth|session|cookie|csrf|credential|oauth|login|logout|admin)/i;
const CHANGING = new Set("add approve buy cancel clear close create delete deploy disable drop enable exec import install kill publish purge refresh reject remove reset restart run save send set shutdown start stop sync toggle trigger uninstall update upload write".split(" "));

function readRoutes(facts: SourceFacts): string[] {
  const words = (p: string): string[] => p.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/);
  const paths = [...facts.routes, ...facts.fetches].map((r) => r.path);
  return [...new Set(paths)].filter((p) => p.startsWith("/") && !p.startsWith("//") && !/[:{}*$]/.test(p) && !/\/mcp(\/|$|\?)/i.test(p) && !PRIVATE_ROUTE.test(p) && !words(p).some((w) => CHANGING.has(w)));
}

async function routeOps(input: SourceMakeInput, deps: SourceMakeDeps, draft: SourceDraft, routes: string[]): Promise<void> {
  const { client, ops } = deps;
  if (!client || !ops) return;
  const known = new Set((await deps.knownRoutes?.().catch(() => [])) ?? []);
  const now = deps.now ?? Date.now;
  const calls: SynthCall[] = [];
  for (const p of routes.filter((r) => !known.has(r)).slice(0, MAX_ROUTES)) {
    if (deps.signal?.aborted) return;
    const r = await client.call({ via: "api", endpoint: p }, { tool: p, args: {}, kind: "read" });
    if (!r.ok || r.data === undefined) {
      draft.skipped.push({ name: `GET ${p}`, why: plainWhy(r.error ?? "it answered with nothing") });
      continue;
    }
    const u = new URL(p, input.app.origin);
    calls.push({ n: calls.length + 1, t: now(), method: "GET", url: u.href, host: u.host, path: u.pathname, write: false, status: 200, request: {}, response: { body: JSON.stringify(r.data) } });
  }
  if (calls.length === 0) return;
  draft.review = await ops.begin({ session_id: deps.sessionId, pane_id: deps.paneId, app: input.app, reason: "source", calls, steps: [] });
}

// ---- the two steps ----------------------------------------------------------------------------------------------------

/** SRC-5: what was left out and why, in one line for the chat (the review card shows the first few). Names only, never a value. */
export function leftOutLine(skipped: ReadonlyArray<{ name: string; why: string }>): string {
  if (skipped.length === 0) return "";
  const shown = skipped.slice(0, 12).map((x) => `${x.name} (${x.why})`);
  const more = skipped.length > shown.length ? `, and ${skipped.length - shown.length} more` : "";
  return `Left out ${plural(skipped.length, "command")}, not saved: ${shown.join("; ")}${more}.`;
}

/** Maps the facts to skills and tests each once on the running app. Writes nothing. */
export async function draftSourceSkills(input: SourceMakeInput, deps: SourceMakeDeps): Promise<SourceDraft> {
  const at = new Date((deps.now ?? Date.now)()).toISOString();
  const keys = addressKeys(input.facts, input.startUrl);
  const routes = readRoutes(input.facts);
  const draft: SourceDraft = { app: input.app, machine: input.machine, rows: [], skipped: [], vocab: vocabOf(keys) };
  deps.progress?.(`Found ${plural(input.facts.tools.length, "app command")}, ${plural(keys.length, "address setting")}, ${plural(routes.length, "read route")}`);
  await commandRows(input, deps, at, draft);
  await addressRows(input, deps, at, draft, keys);
  await routeOps(input, deps, draft, routes);
  mergeRows(draft.rows, (await appSkills(deps.store, input.app)).mine);
  const left = leftOutLine(draft.skipped);
  if (left) deps.progress?.(left);
  return draft;
}

function withAbout(text: string, about: string | undefined): string {
  const bare = text.replace(/^From the code: .*\n\n/m, "");
  return about ? bare.replace("## Steps\n", () => `${aboutLine(about)}\n\n## Steps\n`) : bare;
}

const evidencePath = (machine: string): string => `references/test-${slug(machine).slice(0, 60) || "machine"}.json`;

/** A new version of a saved skill: its name, clicks and inputs stay; the source's way is added; the old one is kept first. */
async function updateSkill(row: SourceRow, deps: SourceMakeDeps): Promise<boolean> {
  const write = deps.store.writeFile;
  if (!write) return false;
  const read = async (): Promise<{ text: string; was: LearnedSkillData } | undefined> => {
    const s = (await deps.store.list()).find((x) => x.id === row.skill);
    const json = s ? skillJson(s.text) : null;
    return s && json !== null ? { text: s.text, was: JSON.parse(json) as LearnedSkillData } : undefined;
  };
  const before = await read();
  if (!before) return false;
  const { was } = before;
  const version = was.steps_version ?? 1;
  const fresh = row.data;
  const goal = was.goal ?? fresh.goal!;
  // a tool read is confirmed by its data; an end state the page shows stays the check
  const check = row.kind === "command" ? (!goal.end ? fresh.goal?.check : undefined) : !goal.end && !goal.check ? fresh.goal?.check : undefined;
  const next: LearnedSkillData = {
    ...was,
    ...(row.kind === "command" ? { tool: fresh.tool! } : { direct: fresh.direct! }),
    ...(row.kind === "command" && fresh.inputs?.length && !was.inputs?.length ? { inputs: fresh.inputs } : {}),
    goal: { ...goal, ...(check ? { check } : {}) },
    ...(fresh.test && (fresh.test.status !== "untested" || !was.test) ? { test: fresh.test } : {}),
    steps_version: version + 1,
    repaired: { at: row.evidence.at, why: WHY_UPDATED },
    uid: was.uid ?? fresh.uid!,
    made_on: fresh.made_on!,
    made_by: "source",
  };
  await write.call(deps.store, row.skill!, keptStepsPath(version), keptStepsText(was));
  // the store may touch SKILL.md when it writes a file, so the text is read again
  const after = await read();
  if (!after) return false;
  await deps.store.patch(row.skill!, after.text, withAbout(repairedText(after.text, after.was, next), row.about));
  return true;
}

/** Saves the kept rows (default: every command and the address skills that work) and the working read ops. */
export async function saveSourceSkills(draft: SourceDraft, deps: SourceMakeDeps, choice: { keep?: string[]; names?: Record<string, string>; keepOps?: string[] } = {}): Promise<SourceSaved> {
  const keep = new Set(choice.keep ?? draft.rows.filter((r) => r.keep).map((r) => r.id));
  const out: SourceSaved = { saved: [], updated: [], unchanged: [], ops: 0, message: "" };
  const { all, mine } = await appSkills(deps.store, draft.app);
  const names = new Set(mine.map((s) => s.data.name.toLowerCase()));
  for (const row of draft.rows) {
    if (!keep.has(row.id)) continue;
    if (row.skill) {
      if (row.change === "update" && (await updateSkill(row, deps))) {
        out.updated.push(row.skill);
        await deps.store.writeFile?.(row.skill, evidencePath(draft.machine), JSON.stringify(row.evidence, null, 1));
      } else out.unchanged.push(row.skill);
      continue;
    }
    const asked = choice.names?.[row.id];
    const wanted = asked ? cleanName(asked) : row.data.name;
    let name = wanted;
    for (let n = 2; (all.has(skillId(draft.app, name)) || names.has(name.toLowerCase())) && n < 50; n++) name = `${wanted} ${n}`;
    const data: LearnedSkillData = { ...row.data, name, goal: { ...row.data.goal!, text: name } };
    const id = skillId(draft.app, name);
    await deps.store.create(id, withAbout(buildSkillText(data, { id }), row.about));
    await deps.store.writeFile?.(id, evidencePath(draft.machine), JSON.stringify(row.evidence, null, 1));
    all.add(id);
    names.add(name.toLowerCase());
    out.saved.push(id);
  }
  if (draft.vocab.length > 0) deps.vocab?.merge(draft.app.origin, draft.app.name, draft.vocab);
  let opsNote = "";
  const review = draft.review;
  if (review && deps.ops) {
    const ids = choice.keepOps ?? review.ops.filter((o) => o.verify.state === "works").map((o) => o.id);
    if (ids.length > 0) {
      try {
        for (const id of ids) deps.ops.decide(review.id, id, { action: "keep" });
        const done = await deps.ops.save(review.id);
        out.ops = done.saved?.kept ?? 0;
        opsNote = ` ${done.saved?.message ?? ""}`;
      } catch (e) {
        opsNote = ` The data reads were not saved: ${(e as Error).message}`;
      }
    }
  }
  out.message = `Saved ${plural(out.saved.length, "new skill")}, updated ${out.updated.length}, left ${out.unchanged.length} as ${out.unchanged.length === 1 ? "it was" : "they were"}${out.ops > 0 ? `, and kept ${plural(out.ops, "data read")}` : ""}.${opsNote}`.trim();
  return out;
}
