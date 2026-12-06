// D108k (Kheira v1.0.7): app-command skills in the exploring score. Where such a skill is filed (by its whole text) and whether it works
// (its command or kept read is called once; read-only only).
// bm25Score and the word statistics are ported from Hermes Agent tools/tool_search_catalog.py (_bm25_score, _corpus_stats, and the idea of
// _gate_token: a match must carry the word that names the intent), MIT, (c) Nous Research. Here the abilities of the answer key are the
// documents and the skill is the query. The answer key is frozen: nothing here adds words to it.
// Pure except the calls handed in; no files, no network.
import { matchAbility, tokens } from "./score-lib.mjs";

const STOP = new Set("a an and the of or in on by to at for from with is are be this that its it s one get over only both also not all each as up if".split(" "));
/** verbs that start many command names: they do not say what the command is about */
const VERBS = new Set(["find", "show", "list", "use"]);
const words = (text) => tokens(text).filter((w) => !STOP.has(w));

function corpusStats(docs) {
  const df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  return { avg: docs.reduce((n, d) => n + d.length, 0) / Math.max(docs.length, 1), df, n: docs.length };
}

/** standard BM25 of one weighted query against one document */
function bm25Score(query, doc, { avg, df, n }, k1 = 1.5, b = 0.75) {
  let score = 0;
  for (const [q, weight] of query) {
    const f = df.get(q) ?? 0;
    const tf = doc.filter((x) => x === q).length;
    if (f && tf) score += weight * Math.log(1 + (n - f + 0.5) / (f + 0.5)) * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * doc.length) / Math.max(avg, 1))));
  }
  return score;
}

/**
 * The abilities a command skill may belong to, best first: its whole text (skill name and objective, the command's name, description and
 * inputs) against each ability's name and words. An ability must share a word with the skill's or the command's NAME to be considered.
 */
export function rankCommandSkill(skill, abilities) {
  const c = skill.command;
  const goal = skill.goal ?? {};
  const named = `${skill.name ?? skill.title ?? ""} ${goal.objective ?? ""} ${String(c.name ?? "").replace(/[_.:/-]+/g, " ")}`;
  const query = new Map();
  const put = (text, weight) => {
    for (const w of words(text)) query.set(w, Math.max(query.get(w) ?? 0, weight));
  };
  put(named, 2);
  put(c.description, 1);
  put((c.inputs ?? []).join(" ").replace(/_/g, " "), 0.5);
  const docs = abilities.map((a) => words(`${a.name} ${a.words.join(" ")}`));
  const stats = corpusStats(docs);
  const intent = words(named).filter((w) => !VERBS.has(w));
  return abilities
    .map((a, i) => {
      const phrase = matchAbility(`${named} ${c.description ?? ""}`, a);
      const admitted = intent.some((w) => docs[i].includes(w));
      return { a, score: admitted ? bm25Score(query, docs[i], stats) + 2 * phrase.score : 0, hit: phrase.hit };
    })
    .filter((r) => r.score > 0)
    .sort((x, y) => y.score - x.score || abilities.indexOf(x.a) - abilities.indexOf(y.a));
}

// ---- does the answer meet the ability's "done" text ---------------------------------------------------------------------------------

/** parts of an answer that are about the answer, not the answer: a camera suggestion, a sentence about it, a stale flag */
const ABOUT = new Set(["view", "summary", "note", "notes", "stale", "attribution", "source"]);
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** did anything come back: not nothing, not an empty list, not "0 found" */
function hasData(v) {
  if (v === undefined || v === null || v === false) return false;
  if (typeof v === "string") return v.trim() !== "";
  if (Array.isArray(v)) return v.some(hasData);
  if (!isRecord(v)) return true;
  if (v.total === 0 || v.count === 0) return false;
  const own = Object.entries(v).filter(([k]) => !ABOUT.has(k)).map(([, x]) => x);
  const lists = own.filter(Array.isArray);
  // an answer built around lists that are all empty only repeats the question
  if (lists.length > 0) return own.some((x) => (Array.isArray(x) || isRecord(x)) && hasData(x));
  return own.some(hasData);
}

/** is there, at any depth, a field with this kind of name whose value passes */
function hasField(v, name, ok = hasData, depth = 0) {
  if (depth > 6 || v === null || typeof v !== "object") return false;
  return Object.entries(v).some(([k, x]) => (name.test(k) && ok(x)) || hasField(x, name, ok, depth + 1));
}

function hasRecordList(v, depth = 0) {
  if (depth > 6 || v === null || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some((x) => isRecord(x) && hasData(x));
  return Object.entries(v).some(([k, x]) => !ABOUT.has(k) && hasRecordList(x, depth + 1));
}

/** the done texts an answer can show. Every other done text is something on the app's screen, which a read does not change. */
const SHOWN_BY_DATA = [
  [/data returned|returns data/, (d) => hasData(d)],
  // whole field names only: an aircraft row's origin_country is not where a flight comes from
  [/from and to/, (d) => hasField(d, /^(origin|from|departure)(_?airport)?$/i) && hasField(d, /^(destination|to|arrival)(_?airport)?$/i)],
  [/list shows/, (d) => hasRecordList(d)],
  [/with a distance/, (d) => hasField(d, /distance/i, (x) => typeof x === "number" && x > 0)],
  // here the app's own sentence IS the answer asked for
  [/brief shows|answer about the view/, (d) => hasData(d) || hasField(d, /^summary$/i, (x) => typeof x === "string" && x.trim() !== "")],
];

export function doneMet(data, ability) {
  let readable = false;
  for (const done of ability.done) {
    const rule = SHOWN_BY_DATA.find(([re]) => re.test(done.toLowerCase()));
    if (!rule) continue;
    readable = true;
    if (rule[1](data)) return { ok: true, reason: `the answer meets "${done}"` };
  }
  return { ok: false, reason: readable ? `the answer does not meet "${ability.done.join('" or "')}"` : `"${ability.done.join('" or "')}" is on the app's screen, which a read does not change` };
}

// ---- the command behind a skill, and one call of it ----------------------------------------------------------------------------------

/** what the app said about it, from the seed list's own words: `name (description)` */
function toolDescription(item, name) {
  const text = item?.evidence?.find((e) => e.source === "tool")?.text ?? "";
  return text.startsWith(`${name} (`) ? text.slice(name.length + 2).replace(/\)$/, "") : "";
}

const fromTool = (item) => ({ name: item.tool.name, description: toolDescription(item, item.tool.name), inputs: (item.tool.params ?? []).map((p) => p.name) });

/** the seed item a skill was saved for (its tool way names it, else the coverage of the explore pass does) */
export function seedItemOf(skillData, seed, { skillName, coverage = [] } = {}) {
  const items = seed?.items ?? [];
  const step = skillData?.tool?.steps?.[0];
  if (step) return items.find((i) => i.tool?.name === step.tool && i.tool.endpoint === skillData.tool.endpoint);
  const c = coverage.find((x) => x.skillName === skillName);
  return c ? items.find((i) => i.name === c.name) : undefined;
}

/** the app command (or read) behind a skill, as the scorer files it by; undefined for a click skill */
export function commandOf(skillData, seed, opts = {}) {
  const step = skillData?.tool?.steps?.[0];
  const item = seedItemOf(skillData, seed, opts);
  if (item?.tool) return fromTool(item);
  if (step) return { name: step.tool, description: "", inputs: Object.keys(step.args ?? {}) };
  if (item && opts.coverage?.some((x) => x.skillName === opts.skillName && x.via === "read")) return { name: item.name, description: (item.evidence ?? []).map((e) => e.text).join(" "), inputs: [] };
  return undefined;
}

/** One call of a skill's command or kept read. Never a change: nothing at all is called when any step would change something. Never throws. */
export async function callCommandOnce({ skillData, via, item }, { client, runTool, read }) {
  const no = (error) => ({ ok: false, error });
  try {
    if (via === "tool") {
      const steps = skillData?.tool?.steps ?? [];
      if (steps.length === 0) return no("the skill has no command to call");
      if (item?.kind === "change" || steps.some((s) => s.kind !== "read")) return no("it changes something, so it was not called");
      const r = await runTool(skillData.tool, { client });
      return r.status === "done" ? { ok: true, data: r.data } : no(r.message ?? "the command did not work");
    }
    if (item?.kind !== "read" || !read) return no("there is no read-only way to call it");
    const r = await read(item);
    return r?.data !== undefined ? { ok: true, data: r.data } : no("the read gave nothing back");
  } catch (e) {
    return no(String(e?.message ?? e).split("\n")[0]);
  }
}

/**
 * Both bench runs use this on the saved skills: each gets the command behind it (`command`), and one whose first way is that command or a
 * kept read is called once (`call`). `rows` are the scorer's skills beside their saved data; `before` runs ahead of each call.
 */
export async function testCommands(rows, { seed, coverage = [], client, runTool, read, before, log = () => {} }) {
  const out = [];
  for (const { skill, data } of rows) {
    const opts = { skillName: skill.name, coverage };
    const command = commandOf(data, seed, opts);
    if (!command || (skill.via !== "tool" && skill.via !== "read")) {
      out.push(command ? { ...skill, command } : skill);
      continue;
    }
    await before?.();
    const call = await callCommandOnce({ skillData: data, via: skill.via, item: seedItemOf(data, seed, opts) }, { client, runTool, read });
    log(`called ${skill.name}: ${call.ok ? "answered" : call.error}`);
    out.push({ ...skill, command, call });
  }
  return out;
}

/** a skill that is judged by that one call, not by a click test run */
export const judgedByCall = (skill) => skill.command !== undefined && (skill.via === "tool" || skill.via === "read");
