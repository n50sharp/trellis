// R134 SHARE-5 (Kheira v1.0.8): real learned skills as the bench's seed. A "bench copy" is a real skill's own folder with a new
// name and goal (so a new shared identity), put into one machine's skills folder over ssh: the product then shares it exactly
// like a skill it learned itself, and no test hook is needed. Pure functions only (no network, no product import).
//
// The file layout is the product's: SKILL.md holds the machine steps as one JSON block after the fence "```json trellis-learned"
// (auxiliary/packages/mission/src/learn/skillfile.ts JSON_FENCE, skillJson), the folder id is the `name:` of the front matter, and the
// shared identity (uid) comes from the goal's objective, or the name when there is none (share_pack.ts skillUid).
// Fields that belong to one share (uid, content_sha, made_on, made_by) are dropped so the copy is a new skill made on the machine
// it is written to (madeFields in share_pack.ts). Its `test` stays: it is the real skill's own result on this machine, and a
// package never carries it to another machine (packSkill), which tests the copy itself.
// Reuse: none from Hermes or pi (searched tools/skills_*.py and pi dist for a skill folder copy; Hermes' skill_manager_tool.py
// writes one skill by name and has no "copy under a new identity").

export const JSON_FENCE = "```json trellis-learned";
/** Bench copies carry this in the folder name, so a rerun never takes one for a real skill and cleanup finds only its own. */
export const BENCH_MARK = "sh";

export const slug = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** The JSON block of a learned SKILL.md: where it is and what it says; null when the text has none. */
export function learnedBlock(md) {
  const f = md.indexOf(JSON_FENCE);
  if (f < 0) return null;
  const start = md.indexOf("\n", f) + 1;
  const end = md.indexOf("\n```", start);
  if (end < 0) return null;
  try { return { start, end, data: JSON.parse(md.slice(start, end)) }; } catch { return null; }
}

/** The files with the skill's JSON changed by `fn(data) -> data`. Throws a plain sentence when the folder is not a learned skill. */
export function editLearned(files, fn, folder) {
  const md = files.find((x) => x.path === "SKILL.md")?.content;
  const b = md && learnedBlock(md);
  if (!b) throw new Error("that folder is not a learned skill (no SKILL.md steps block)");
  let text = md.slice(0, b.start) + JSON.stringify(fn(structuredClone(b.data))) + md.slice(b.end);
  if (folder) text = text.replace(/^name: .*$/m, () => `name: ${folder}`);
  return files.map((x) => (x.path === "SKILL.md" ? { path: x.path, content: text } : x));
}

/**
 * A real skill's folder as a new skill: new name and objective (new uid), no old share fields, no old kept test files.
 * @returns {{folder:string, name:string, files:Array<{path:string, content:string}>}}
 */
export function cloneLearned(files, { tag, label = "" }) {
  const md = files.find((x) => x.path === "SKILL.md")?.content ?? "";
  const b = learnedBlock(md);
  if (!b) throw new Error("that folder is not a learned skill (no SKILL.md steps block)");
  const name = `${b.data.name} ${tag}${label ? ` ${label}` : ""}`.slice(0, 120);
  const folder = `learned-${BENCH_MARK}-${tag}${label ? `-${slug(label)}` : ""}-${slug(b.data.name)}`.slice(0, 90).replace(/-+$/, "");
  const out = editLearned(files, (d) => {
    for (const k of ["uid", "content_sha", "made_on", "made_by", "repaired"]) delete d[k];
    d.name = name;
    if (d.goal && typeof d.goal.objective === "string") d.goal = { ...d.goal, objective: `${d.goal.objective} (${tag}${label ? ` ${label}` : ""})` };
    return d;
  }, folder);
  return { folder, name, files: out.filter((x) => !x.path.startsWith("references/")) };
}

/** True when a folder name is one this bench made. */
export const isBenchFolder = (name) => new RegExp(`^learned-${BENCH_MARK}-[a-z0-9]{5}`).test(name);

const STEP_WORDS = ["path", "url", "name", "text", "selector", "endpoint", "label", "tool"];
/**
 * A version of the same skill that cannot work: the first step asks for something that is not there. Same name and objective, so
 * it keeps the same shared identity. Null when no word of the first step can be spoiled.
 */
export function breakVariant(files) {
  let changed = false;
  const spoil = (o, depth = 0) => {
    if (!o || typeof o !== "object" || depth > 2) return;
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "string" && STEP_WORDS.includes(k) && v.length > 0) { o[k] = `${v}-missing`; changed = true; }
      else if (v && typeof v === "object") spoil(v, depth + 1);
    }
  };
  const out = editLearned(files, (d) => {
    const first = d.tool?.steps?.[0] ?? d.steps?.[0];
    if (d.tool?.steps?.[0]) { if (typeof d.tool.endpoint === "string") { d.tool.endpoint += "-missing"; changed = true; } }
    spoil(first);
    delete d.uid; delete d.content_sha; delete d.test;
    return d;
  });
  return changed ? out : null;
}

/** Does the skill do something that changes the app (a tool step of kind "change")? Those must ask the owner. */
export function changesApp(files) {
  const md = files.find((x) => x.path === "SKILL.md")?.content;
  const b = md && learnedBlock(md);
  return !!b && Array.isArray(b.data.tool?.steps) && b.data.tool.steps.some((s) => s?.kind === "change");
}

export const appName = (row) => String(row?.app?.name ?? row?.title?.split(":")[0] ?? "");
export const appOrigin = (row) => String(row?.app?.origin ?? "");

/**
 * The real learned skills of a machine's list, best first: working ones, then the shortest (a short skill is a short test run).
 * Bench copies and skills with no address are left out.
 */
export function realSkills(rows) {
  return rows
    .filter((s) => typeof s.id === "string" && s.id.startsWith("learned-") && !isBenchFolder(s.id) && appOrigin(s))
    .sort((a, b) => Number(b.test?.status === "working") - Number(a.test?.status === "working") || (a.steps ?? 0) - (b.steps ?? 0));
}

/** The open page of an app on a machine: a pane whose title names the app. @returns the pane or null */
export function paneFor(panes, app) {
  const want = String(app).toLowerCase();
  if (!want) return null;
  return panes.find((p) => { const t = String(p.title ?? "").toLowerCase().trim(); return t !== "" && (t.includes(want) || want.includes(t)); }) ?? null;
}

/** The address a pane shows, as the machine's page names it. */
export const paneOrigin = (p) => {
  const raw = String(p?.app ?? p?.origin ?? p?.url ?? "");
  try { return new URL(raw).origin; } catch { return raw; }
};
