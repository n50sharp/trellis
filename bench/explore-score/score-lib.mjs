// D108b (Kheira v1.0.7): the scoring rules. Answer key = docs/66 (44 abilities); the first hand-made score is docs/67 (15 of 44).
// Pure functions, no files, no network: score.mjs reads the files and prints.
// D108k: a skill that carries an app command is filed by its whole text, and judged by one call of it (command-skill.mjs).
import { doneMet, judgedByCall, rankCommandSkill } from "./command-skill.mjs";

/** lower case words; a trailing "ies" becomes "y", a trailing single "s" is dropped (stories -> story, flights -> flight) */
export function tokens(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

/** the words of a phrase found in a token list, one after the other */
function hasPhrase(toks, phrase) {
  const p = tokens(phrase);
  if (p.length === 0) return false;
  for (let i = 0; i + p.length <= toks.length; i++) if (p.every((w, j) => toks[i + j] === w)) return true;
  return false;
}

/** how well a text names an ability: every matching phrase adds its number of words. Returns the score and the words that matched. */
export function matchAbility(text, ability) {
  const toks = tokens(text);
  let score = 0;
  const hit = new Set();
  for (const w of ability.words) {
    if (hasPhrase(toks, w)) {
      const p = tokens(w);
      score += p.length;
      for (const x of p) hit.add(x);
    }
  }
  return { score, hit };
}

/** an address (127.0.0.1:42003, localhost, https://...) is not an app's name */
export function looksLikeAddress(name) {
  const n = String(name ?? "").trim();
  return /^(https?:\/\/)?(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(n) || /^[\w.-]+:\d{2,5}$/.test(n);
}

/** the text a skill is judged on: its name, the objective it was saved for and the words of its done-check */
function skillText(s) {
  const goal = s.goal ?? s.objective_goal ?? {};
  const obj = typeof s.objective === "string" ? s.objective : typeof goal.objective === "string" ? goal.objective : "";
  const check = goal.check ? JSON.stringify(goal.check) : "";
  return `${s.name ?? s.title ?? ""} ${obj} ${check}`;
}

/**
 * Score a list of saved skills against the answer key.
 * Each skill is placed under at most one ability (its best match; the lower C number wins a tie). A skill with an app command (`command`)
 * is matched on its whole text and covers only that one; when its first way is the command or a kept read (`via`), it works only if its
 * call (`call`) gave data that meets the ability's done text. A click skill that also names a second,
 * different ability in other words (e.g. "visual presets and map source") is counted as covering that second ability too ("also"),
 * but it is a duplicate only under its first.
 */
export function scoreSkills(skills, key, opts = {}) {
  const abilities = key.abilities;
  const appName = opts.appName ?? key.app;
  const placed = [];
  for (const s of skills) {
    const text = skillText(s);
    const ranked = s.command
      ? rankCommandSkill(s, abilities)
      : abilities
          .map((a) => ({ a, ...matchAbility(text, a) }))
          .filter((r) => r.score > 0)
          .sort((x, y) => y.score - x.score || abilities.indexOf(x.a) - abilities.indexOf(y.a));
    const first = ranked[0];
    const also = first && !s.command ? ranked.find((r) => r !== first && r.score >= 2 && ![...r.hit].some((w) => first.hit.has(w))) : undefined;
    const filed = s.app?.name ?? s.app_name ?? "";
    const status = s.test?.status ?? s.test ?? "untested";
    // D108k: a command's own call is its test run
    const verdict = !judgedByCall(s) ? undefined : !s.call?.ok ? { ok: false, reason: s.call?.error ?? "its command was not called" } : first ? doneMet(s.call.data, first.a) : { ok: false, reason: "it matches no ability" };
    placed.push({
      skill: s.name ?? s.title ?? "",
      ability: first?.a.id ?? null,
      also: also?.a.id ?? null,
      score: first?.score ?? 0,
      working: verdict ? verdict.ok : status === "working",
      ...(verdict ? { why: verdict.reason } : {}),
      misfiled: looksLikeAddress(filed) || (opts.strictApp === true && filed !== appName),
      filedUnder: filed,
      steps: typeof s.steps === "number" ? s.steps : Array.isArray(s.steps) ? s.steps.length : undefined,
    });
  }
  const per = abilities.map((a) => {
    const own = placed.filter((p) => p.ability === a.id);
    const viaAlso = placed.filter((p) => p.also === a.id);
    return { id: a.id, name: a.name, covered: own.length + viaAlso.length > 0, working: [...own, ...viaAlso].some((p) => p.working), skills: own.map((p) => p.skill), alsoSkills: viaAlso.map((p) => p.skill) };
  });
  const dupGroups = per.filter((p) => p.skills.length > 1).map((p) => ({ ability: p.id, name: p.name, skills: p.skills }));
  const covers = per.filter((p) => p.covered).length;
  const working = per.filter((p) => p.working).length;
  const misfiled = placed.filter((p) => p.misfiled).map((p) => p.skill);
  const result = {
    covers,
    of: abilities.length,
    working,
    duplicates: dupGroups.length,
    duplicateExtras: dupGroups.reduce((n, g) => n + g.skills.length - 1, 0),
    misfiled: misfiled.length,
    skills: skills.length,
    duplicateGroups: dupGroups,
    misfiledSkills: misfiled,
    unmatched: placed.filter((p) => !p.ability).map((p) => p.skill),
    placements: placed,
    abilities: per,
    missed: per.filter((p) => !p.covered).map((p) => p.id),
  };
  result.line = scoreLine(result);
  return result;
}

export function scoreLine(r) {
  return `covers ${r.covers} of ${r.of}, ${r.working} working, ${r.duplicates} duplicates, ${r.misfiled} misfiled`;
}
