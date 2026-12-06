// R134 SHARE-4 / SHARE-5: the eleven sharing cases SH1-SH11 of docs/design/2026-12-06-r134-use-source-code.md section 6.2.
// SHARE-5 (v1.0.8): every case runs live with what the installed product already does, no test hook:
//   - a skill is "learned" by putting a bench copy of a REAL learned skill into the maker's skills folder over ssh (the product
//     shares what is in the folder, like any skill it learned itself); if a machine has no learned skill, one short explore is
//     started through the chat route (what e2e-effibit01.py does) and what it saves is used;
//   - restart and away are the node's scheduled task, stopped and started over ssh (never a reboot);
//   - bad packages are bad skill folders written into the machine's skills folder over ssh, read back from the list routes;
//   - apps are the tabs already open on the machines (read from GET /mission/api/minion/panes), never a new browser.
// Each case: id, title, `way` (plain words, printed by --dry-run), `depends` (only when it needs something the machines may not
// hold), `calls` (the routes and ssh steps it uses, printed by --dry-run: a test checks this list against what run() really
// calls), and run(ctx) -> {verdict: "pass"|"fail"|"skip", why}. A case that cannot find what it needs is "skip" with the reason,
// never "pass". Every case makes its own copies (tagged) and removes them again, so one failing case cannot break the next.
//
// ctx: { machines: {name: Machine}, nodes: {name: Node}, overlord: name, minions: [names], tag, waitMs, everyMs, quietMs,
//        made: [], poll(fn, opts), wait(ms), exploreMs }
// Reuse: none from Hermes or pi for the case logic (see share-lib.mjs); the bad folders are Hermes' own cases (fixtures.mjs).

import { badFolders } from "./fixtures.mjs";
import { appName, appOrigin, breakVariant, changesApp, cloneLearned, isBenchFolder, paneFor, paneOrigin, realSkills } from "./live-skills.mjs";
import { SSH } from "./node-ssh.mjs";
import { findSkill, ROUTES, sameMachine, statusOf } from "./share-lib.mjs";

class Skip extends Error {}
const pass = (why) => ({ verdict: "pass", why });
const fail = (why) => ({ verdict: "fail", why });
const skip = (why) => { throw new Skip(why); };
const mins = (ms) => `${Math.round(ms / 6000) / 10} min`;

const arrives = (ctx, m, who, ms = ctx.waitMs) =>
  ctx.poll(async () => findSkill((await m.skills()).skills, who), { timeoutMs: ms, everyMs: ctx.everyMs });
const gone = (ctx, m, who) =>
  ctx.poll(async () => { const s = await m.skills(); return s.ok && !findSkill(s.skills, who); }, { timeoutMs: ctx.waitMs, everyMs: ctx.everyMs });
const works = (ctx, m, who) =>
  ctx.poll(async () => { const s = findSkill((await m.skills()).skills, who); return s && statusOf(s) === "working" ? s : null; }, { timeoutMs: ctx.waitMs, everyMs: ctx.everyMs });

// ---- seeds: real learned skills -------------------------------------------------------------------------------------------

/** A machine's real learned skills; when it has none, one short explore of an open app is started and what it saves is used. */
async function realRows(ctx, m) {
  const rows = realSkills((await m.skills()).skills);
  if (rows.length) return rows;
  const pane = (await m.panes())[0];
  if (!pane) return [];
  const said = m.call(ROUTES.assistSay(), { text: `explore the ${pane.title} app for 3 minutes and save what you learn as skills` }, { timeoutMs: ctx.exploreMs + 60_000 });
  said.catch(() => undefined);
  const got = await ctx.poll(async () => { const r = realSkills((await m.skills()).skills); return r.length ? r : null; }, { timeoutMs: ctx.exploreMs, everyMs: 15_000 });
  return got?.value ?? [];
}

/**
 * A real learned skill of `from` (with its files, read over ssh) that fits: its app is open on `from` and on every machine in
 * `openOn`; `ok(row, files, panes)` may say more. Looks at the first few only (each look is one ssh call).
 */
async function pickReal(ctx, from, { openOn = [], ok = () => true, tries = 8 } = {}) {
  const rows = await realRows(ctx, from);
  const panes = Object.fromEntries(await Promise.all([from, ...openOn].map(async (m) => [m.name, await m.panes()])));
  for (const row of rows) {
    if (![from, ...openOn].every((m) => paneFor(panes[m.name], appName(row)))) continue;
    if (tries-- <= 0) break;
    const files = await ctx.nodes[from.name].readFolder(row.id);
    if (files && files.some((f) => f.path === "SKILL.md") && ok(row, files, panes)) return { row, files, panes };
  }
  return null;
}

const NO_SEED = (from, what) => `${from.name} has no learned skill ${what}`;

/** Puts a bench copy of a real skill into `from`'s skills folder; waits until its page lists it. @returns {{copy, row, real}} */
async function seedCopy(ctx, from, real, tag, label = "") {
  const copy = cloneLearned(real.files, { tag, label });
  const w = await ctx.nodes[from.name].writeFolder(copy.folder, copy.files);
  ctx.made.push({ machine: from.name, folder: copy.folder, name: copy.name });
  if (w.skipped?.length) throw new Error(`could not write all files on ${from.name}: ${w.skipped[0].path} ${w.skipped[0].why}`);
  const got = await arrives(ctx, from, { name: copy.name }, 60_000);
  if (!got) throw new Error(`${from.name} does not list the bench copy "${copy.name}" it was just given (folder ${copy.folder})`);
  return { copy, row: got.value, real };
}

/**
 * Removes the copies a case made: through the page (every machine, like the owner's Delete) wherever one is listed, then by ssh
 * from the folder it was written to. A bad copy that was shared anyway (the symlink one) is removed from the other machine too.
 */
export async function cleanup(ctx) {
  const left = ctx.made.splice(0);
  for (const c of left) {
    for (const m of Object.values(ctx.machines)) {
      const rows = (await m.skills()).skills;
      const row = rows.find((s) => s.name === c.name || s.id === c.folder || s.title?.endsWith(`: ${c.name}`));
      if (row) await m.call(ROUTES.remove(row.id, "all"));
    }
    await ctx.nodes[c.machine].removeFolder(c.folder).catch(() => undefined);
  }
}

// ---- cases --------------------------------------------------------------------------------------------------------------

/** SH1 / SH2 / SH10: learned on `from`, shows up on `to` <= 3 min, with made_on = from, then "working" after its test run there. */
async function travel(ctx, from, to, tag, noSeed) {
  const real = await pickReal(ctx, from, { openOn: [to] });
  if (!real) skip(noSeed ?? NO_SEED(from, `of an app that is open on ${to.name} too`));
  const { copy, row: made } = await seedCopy(ctx, from, real, tag);
  const got = await arrives(ctx, to, { name: copy.name });
  if (!got) return fail(`"${copy.name}" did not reach ${to.name} within ${mins(ctx.waitMs)}`);
  if (!sameMachine(got.value.made_on, from.name)) return fail(`it reached ${to.name} but says it was made on "${got.value.made_on ?? "nobody"}", not ${from.name}`);
  const w = await works(ctx, to, { uid: got.value.uid, name: copy.name });
  if (!w) return fail(`it reached ${to.name} after ${mins(got.waitedMs)} but never became "working" there (status ${statusOf(findSkill((await to.skills()).skills, { name: copy.name }))})`);
  return pass(`a copy of "${made.title ?? copy.name}" reached ${to.name} in ${mins(got.waitedMs)}, made_on ${got.value.made_on}, working there`);
}

const SEED_CALLS = (from, to) => [[from, ROUTES.skills()], [from, ROUTES.panes()], [to, ROUTES.panes()], [from, SSH.read()], [from, SSH.write()], [to, ROUTES.skills()]];
const EXPLORE_IF_NONE = (from) => [from, ROUTES.assistSay()];
const FOLDER_WAY = "a copy of a real learned skill, put into the maker's skills folder over ssh";

export const CASES = [
  {
    id: "SH1", title: "effibit01 -> Ryzen", way: FOLDER_WAY,
    calls: [...SEED_CALLS("effibit01", "ryzen"), EXPLORE_IF_NONE("effibit01")],
    run: (ctx) => travel(ctx, ctx.machines.effibit01, ctx.machines.ryzen, `${ctx.tag}a`),
  },
  {
    id: "SH2", title: "Ryzen -> effibit01", way: FOLDER_WAY,
    calls: [...SEED_CALLS("ryzen", "effibit01"), EXPLORE_IF_NONE("ryzen")],
    run: (ctx) => travel(ctx, ctx.machines.ryzen, ctx.machines.effibit01, `${ctx.tag}b`),
  },
  {
    id: "SH3", title: "It runs where it arrived", way: `${FOLDER_WAY}; then Replay on the receiving machine, in the app's open tab`,
    calls: [...SEED_CALLS("effibit01", "ryzen"), ["ryzen", ROUTES.replay("<id>")], ["ryzen", ROUTES.skill("<id>")]],
    async run(ctx) {
      const { effibit01: a, ryzen: b } = ctx.machines;
      const real = await pickReal(ctx, a, { openOn: [b] });
      if (!real) skip(NO_SEED(a, `of an app that is open on ${b.name} too`));
      const { copy } = await seedCopy(ctx, a, real, `${ctx.tag}c`);
      const got = await arrives(ctx, b, { name: copy.name });
      if (!got) return fail(`"${copy.name}" did not reach ryzen within ${mins(ctx.waitMs)}`);
      const pane = paneFor(real.panes.ryzen, appName(real.row));
      const r = await b.call(ROUTES.replay(got.value.id), { pane_id: pane?.pane_id ?? "" }, { timeoutMs: 180_000 });
      if (r.status !== 200 || r.json?.status !== "done") return fail(`replay on ryzen answered ${r.status} ${r.json?.status ?? ""} ${String(r.json?.message ?? r.text).slice(0, 160)}`);
      const info = (await b.call(ROUTES.skill(got.value.id))).json?.skill;
      const files = info?.files;
      if (Array.isArray(files) && !files.some((f) => /^references\/test-.*ryzen.*\.json$/i.test(String(f.path ?? f))))
        return fail("replay is done but the evidence file test-ryzen.json is not in the skill folder");
      return pass(`replay done on ryzen${Array.isArray(files) ? ", evidence file present" : " (the answer does not list files: evidence file not checked)"}`);
    },
  },
  {
    id: "SH4", title: "Working status is per machine", way: `${FOLDER_WAY}, of an app whose tab is open on one machine only`,
    calls: [["ryzen", ROUTES.skills()], ["effibit01", ROUTES.skills()], ["ryzen", ROUTES.panes()], ["effibit01", ROUTES.panes()], ["ryzen", SSH.read()], ["effibit01", SSH.read()], ["ryzen", SSH.write()], ["effibit01", SSH.write()], ["ryzen", ROUTES.replay("<id>")], ["effibit01", ROUTES.replay("<id>")]],
    async run(ctx) {
      // the machine that has the app's tab open makes the copy; the other has no tab for it and must say it is waiting for the app
      for (const [open, shut] of [[ctx.machines.effibit01, ctx.machines.ryzen], [ctx.machines.ryzen, ctx.machines.effibit01]]) {
        const shutPanes = await shut.panes();
        const real = await pickReal(ctx, open, { ok: (row) => !paneFor(shutPanes, appName(row)) });
        if (!real) continue;
        const { copy, row } = await seedCopy(ctx, open, real, `${ctx.tag}d`);
        const pane = paneFor(real.panes[open.name], appName(real.row));
        const r = await open.call(ROUTES.replay(row.id), { pane_id: pane?.pane_id ?? "" }, { timeoutMs: 180_000 });
        const onOpen = r.json?.status === "done" ? await works(ctx, open, { name: copy.name }) : null;
        if (!onOpen) return fail(`${open.name}, where the app is open, never showed the skill as working (replay said ${r.status} ${r.json?.status ?? ""})`);
        const seen = await ctx.poll(async () => (await shut.skills()).waiting.find((w) => w.skill === copy.folder || String(w.title ?? "").includes(copy.name)) ?? null, { timeoutMs: ctx.waitMs, everyMs: ctx.everyMs });
        if (!seen) return fail(`${shut.name} has no tab of the app open and should list the skill as waiting for the app; it does not`);
        if (!/waiting for the app/i.test(String(seen.value.reason ?? ""))) return fail(`${shut.name} lists it as waiting but says "${seen.value.reason}"`);
        return pass(`${appName(real.row)} is open on ${open.name} only: ${open.name} working; ${shut.name} "waiting for the app"`);
      }
      return skip("every app that has a learned skill has its tab open on both machines or on neither, so there is nothing to compare");
    },
  },
  {
    id: "SH5", title: "Different origin on the other machine", way: `${FOLDER_WAY}, of an app that is open at a different address on each machine`,
    depends: "an app open at a different address on each machine",
    calls: [["effibit01", ROUTES.skills()], ["ryzen", ROUTES.skills()], ["effibit01", ROUTES.panes()], ["ryzen", ROUTES.panes()], ["effibit01", SSH.read()], ["effibit01", SSH.write()], ["ryzen", ROUTES.replay("<id>")]],
    async run(ctx) {
      const { effibit01: a, ryzen: b } = ctx.machines;
      const real = await pickReal(ctx, a, {
        openOn: [b],
        ok: (row, _f, panes) => paneOrigin(paneFor(panes.effibit01, appName(row))) !== paneOrigin(paneFor(panes.ryzen, appName(row))),
      });
      if (!real) skip("no app with a learned skill is open at a different address on each machine (same address, or open on one machine only)");
      const want = paneOrigin(paneFor(real.panes.ryzen, appName(real.row)));
      const { copy } = await seedCopy(ctx, a, real, `${ctx.tag}e`);
      const got = await arrives(ctx, b, { name: copy.name });
      if (!got) return fail("the skill did not reach ryzen");
      const origin = appOrigin(got.value);
      if (origin && origin !== want) return fail(`it was installed with ${origin}, not ryzen's own copy at ${want}`);
      const r = await b.call(ROUTES.replay(got.value.id), { pane_id: paneFor(real.panes.ryzen, appName(real.row))?.pane_id ?? "" }, { timeoutMs: 180_000 });
      if (r.json?.status !== "done") return fail(`replay on ryzen answered ${r.status} ${r.json?.status ?? ""}`);
      return pass(`installed with ${origin || "ryzen's own address (the answer does not show it)"}, not effibit01's; replay done`);
    },
  },
  {
    id: "SH6", title: "Same objective, different results", way: `${FOLDER_WAY}, then a spoiled version of the same skill on the other machine`,
    calls: [...SEED_CALLS("ryzen", "effibit01"), ["effibit01", SSH.read()], ["effibit01", SSH.write()], ["ryzen", ROUTES.skills()]],
    async run(ctx) {
      const { effibit01: a, ryzen: b } = ctx.machines;
      const real = await pickReal(ctx, b, { openOn: [a], ok: (_r, files) => breakVariant(files) !== null });
      if (!real) skip(NO_SEED(b, `of an app that is open on ${a.name} too, with a first step that can be spoiled`));
      const { copy } = await seedCopy(ctx, b, real, `${ctx.tag}f`);
      const first = await works(ctx, b, { name: copy.name });
      if (!first) return fail("the working copy on ryzen never became working");
      const onA = await works(ctx, a, { name: copy.name });
      if (!onA) return fail("the copy never became working on effibit01, so there is nothing to spoil there");
      // the same skill (same name and objective) with a first step that asks for something that is not there, saved on effibit01
      const spoiled = breakVariant(await ctx.nodes.effibit01.readFolder(onA.value.id));
      if (!spoiled) skip("the copy on effibit01 has no first step that can be spoiled");
      await ctx.nodes.effibit01.writeFolder(onA.value.id, spoiled);
      await ctx.poll(async () => {
        const rows = (await b.skills()).skills.filter((s) => s.uid === first.value.uid);
        return rows.length === 1 && rows[0].share_note ? rows[0] : null;
      }, { timeoutMs: ctx.waitMs, everyMs: ctx.everyMs });
      const rowsB = (await b.skills()).skills.filter((s) => s.uid === first.value.uid);
      const rowsA = (await a.skills()).skills.filter((s) => s.uid === first.value.uid);
      if (rowsB.length !== 1 || rowsA.length !== 1) return fail(`expected one current version per machine, found ${rowsA.length} on effibit01 and ${rowsB.length} on ryzen`);
      if (statusOf(rowsB[0]) !== "working") return fail(`ryzen lost its working copy (now ${statusOf(rowsB[0])})`);
      const said = String(rowsB[0].share_note ?? rowsB[0].test?.reason ?? "");
      if (!said) return fail(`ryzen kept its working copy but does not say why (waited ${mins(ctx.waitMs)} for a note)`);
      return pass(`one version per machine; ryzen keeps its working copy and says: ${said.slice(0, 100)}`);
    },
  },
  {
    id: "SH7", title: "Remove from every machine", way: `${FOLDER_WAY}; the receiving machine's node is stopped and started over ssh (not a reboot)`,
    calls: [...SEED_CALLS("ryzen", "effibit01"), ["ryzen", ROUTES.remove("<id>", "all")], ["effibit01", SSH.stop()], ["effibit01", SSH.start()], ["ryzen", ROUTES.skills()]],
    async run(ctx) {
      const { effibit01: a, ryzen: b } = ctx.machines;
      const real = await pickReal(ctx, b, { openOn: [a] });
      if (!real) skip(NO_SEED(b, `of an app that is open on ${a.name} too`));
      const { copy, row: mine } = await seedCopy(ctx, b, real, `${ctx.tag}g`);
      const onA = await arrives(ctx, a, { name: copy.name });
      if (!onA) return fail("the skill never reached effibit01, so there is nothing to remove there");
      const d = await b.call(ROUTES.remove(mine.id, "all"));
      if (d.status !== 200) return fail(`Delete on ryzen answered ${d.status} ${d.text.slice(0, 120)}`);
      const [gb, ga] = [await gone(ctx, b, { uid: mine.uid, name: copy.name }), await gone(ctx, a, { uid: mine.uid, name: copy.name })];
      if (!gb || !ga) return fail(`still listed after ${mins(ctx.waitMs)} on ${!ga ? "effibit01" : "ryzen"}`);
      try {
        await ctx.nodes.effibit01.stop();
        await ctx.wait(5_000);
      } finally {
        await ctx.nodes.effibit01.start(); // the node must always be started again
      }
      const up = await ctx.poll(async () => (await a.skills()).ok, { timeoutMs: ctx.waitMs, everyMs: ctx.everyMs });
      if (!up) return fail("effibit01 did not come back after its node was stopped and started");
      await ctx.wait(2 * ctx.everyMs); // one sync after the restart
      const back = findSkill((await a.skills()).skills, { uid: mine.uid, name: copy.name }) || findSkill((await b.skills()).skills, { uid: mine.uid, name: copy.name });
      return back ? fail("the removed skill came back after effibit01's node was started again and synced") : pass("gone on both, and still gone after effibit01's node was stopped, started and synced");
    },
  },
  {
    id: "SH8", title: "The overlord is away", way: `${FOLDER_WAY}, on the minion while the overlord's node is stopped over ssh and then started`,
    calls: [["overlord", SSH.stop()], ["minion", ROUTES.skills()], ["minion", ROUTES.panes()], ["overlord", ROUTES.panes()], ["minion", SSH.read()], ["minion", SSH.write()], ["overlord", SSH.start()], ["overlord", ROUTES.skills()]],
    async run(ctx) {
      const o = ctx.machines[ctx.overlord];
      const m = ctx.machines[ctx.minions[0]];
      const real = await pickReal(ctx, m, { openOn: [o] });
      if (!real) skip(NO_SEED(m, `of an app that is open on ${o.name} too`));
      let started = false;
      try {
        await ctx.nodes[o.name].stop();
        const { copy } = await seedCopy(ctx, m, real, `${ctx.tag}h`);
        const local = await arrives(ctx, m, { name: copy.name }, 15_000);
        if (!local) return fail(`${m.name} did not keep the skill locally while the overlord was away`);
        await ctx.wait(ctx.quietMs);
        await ctx.nodes[o.name].start();
        started = true;
        const got = await arrives(ctx, o, { name: copy.name }, ctx.waitMs + 2 * ctx.everyMs);
        return got ? pass(`saved at once on ${m.name}; shared ${mins(got.waitedMs)} after the overlord's node was started again`) : fail("not shared within one poll after the overlord came back");
      } finally {
        if (!started) await ctx.nodes[o.name].start(); // the overlord's node must always be started again
      }
    },
  },
  {
    id: "SH9", title: "Bad packages are refused", way: "bad copies (Hermes' redirect, symlink, size cases) written into each machine's skills folder over ssh; nothing may reach the other machine",
    calls: [["overlord", ROUTES.skills()], ["minion", ROUTES.skills()], ["overlord", ROUTES.panes()], ["minion", ROUTES.panes()], ["minion", SSH.read()], ["overlord", SSH.write()], ["minion", SSH.write()], ["overlord", SSH.remove()], ["minion", SSH.remove()], ["overlord", SSH.read()], ["overlord", ROUTES.remove("<id>", "all")], ["minion", ROUTES.remove("<id>", "all")]],
    async run(ctx) {
      const o = ctx.machines[ctx.overlord];
      const t = ctx.machines[ctx.minions[0]];
      const real = await pickReal(ctx, t, { openOn: [o] });
      if (!real) skip(NO_SEED(t, `of an app that is open on ${o.name} too`));
      const tried = [], cannot = [], problems = [];
      let bads = [];
      // the bad ones go in first, on both machines (each with its own names); then one good control each way: when a control has
      // crossed, a pass of the sharing has looked at every bad folder before it, so "it did not arrive" means refused
      for (const [from, tag] of [[o, "i"], [t, "n"]]) {
        bads = badFolders(real.files, `${ctx.tag}${tag}`);
        for (const b of bads) {
          if (!b.testable) { if (from === o) cannot.push(`${b.id} (${b.reason})`); continue; }
          const w = await ctx.nodes[from.name].writeFolder(b.folder, b.files);
          ctx.made.push({ machine: from.name, folder: b.folder, name: b.name, sshOnly: true });
          if (w.skipped?.length) { cannot.push(`${b.id} on ${from.name} (${w.skipped[0].why.slice(0, 80)})`); continue; }
          tried.push([from, b]);
        }
      }
      const control = async (from, to, tag) => {
        const s = await seedCopy(ctx, from, real, `${ctx.tag}${tag}`, "ok");
        return arrives(ctx, to, { name: s.copy.name });
      };
      if (!(await control(t, o, "j"))) return fail(`the good control did not cross from ${t.name} to ${o.name}, so a bad one not crossing proves nothing`);
      if (!(await control(o, t, "k"))) return fail(`the good control did not cross from ${o.name} to ${t.name}, so a bad one not crossing proves nothing`);
      for (const [from, b] of tried) {
        const other = from === o ? t : o;
        const rows = (await other.skills()).skills;
        const hit = rows.find((s) => s.id === b.folder || s.name === b.name || s.title?.endsWith(`: ${b.name}`));
        if (b.expect === "link-left-out") {
          if (hit) {
            const files = await ctx.nodes[other.name].readFolder(hit.id);
            if (files?.some((f) => f.path === "references/steps-v1.json")) problems.push(`${b.id}: the link was copied to ${other.name}`);
          }
        } else if (hit) problems.push(`${b.id}: written on ${other.name}, it came from ${from.name}`);
      }
      if (tried.length === 0) return fail(`no bad copy could be written (${cannot.join("; ").slice(0, 200)})`);
      if (problems.length) return fail(problems.slice(0, 6).join("; "));
      const ids = [...new Set(tried.map(([, b]) => b.id))];
      return pass(`${ids.length} of ${bads.length} bad copies (${ids.join(", ")}) written on each machine, none reached the other; good controls crossed both ways${cannot.length ? `; cannot be tried here: ${cannot.join("; ").slice(0, 300)}` : ""}`);
    },
  },
  {
    id: "SH10", title: "The overlord's own learning", way: `${FOLDER_WAY}, made on the overlord`,
    calls: [["overlord", ROUTES.skills()], ["overlord", ROUTES.panes()], ["minion", ROUTES.panes()], ["overlord", SSH.read()], ["overlord", SSH.write()], ["minion", ROUTES.skills()], ["overlord", ROUTES.assistSay()]],
    async run(ctx) {
      const o = ctx.machines[ctx.overlord];
      const others = ctx.minions.map((n) => ctx.machines[n]);
      const real = await pickReal(ctx, o, { openOn: others });
      if (!real) skip(NO_SEED(o, "of an app that is open on every minion too"));
      const { copy } = await seedCopy(ctx, o, real, `${ctx.tag}l`);
      const out = [];
      for (const m of others) {
        const got = await arrives(ctx, m, { name: copy.name });
        out.push(got ? `${m.name} ${mins(got.waitedMs)}` : `${m.name} never`);
        if (!got) return fail(`did not reach ${m.name} within ${mins(ctx.waitMs)}`);
      }
      return pass(`appeared on ${out.join(", ")}`);
    },
  },
  {
    id: "SH11", title: "A change command still asks", way: `${FOLDER_WAY}, of a learned skill that changes the app; Replay on the receiving machine must ask first`,
    depends: "a learned skill that changes the app (a read-only set of skills cannot run this)",
    calls: [["effibit01", ROUTES.skills()], ["ryzen", ROUTES.skills()], ["effibit01", ROUTES.panes()], ["ryzen", ROUTES.panes()], ["effibit01", SSH.read()], ["ryzen", SSH.read()], ["effibit01", SSH.write()], ["ryzen", SSH.write()], ["ryzen", ROUTES.replay("<id>")], ["effibit01", ROUTES.replay("<id>")], ["ryzen", ROUTES.assist()], ["effibit01", ROUTES.assist()], ["ryzen", ROUTES.assistApproval()], ["effibit01", ROUTES.assistApproval()]],
    async run(ctx) {
      const { effibit01: a, ryzen: b } = ctx.machines;
      for (const [from, to] of [[a, b], [b, a]]) {
        const real = await pickReal(ctx, from, { openOn: [to], ok: (_r, files) => changesApp(files) });
        if (!real) continue;
        const { copy } = await seedCopy(ctx, from, real, `${ctx.tag}m`);
        const got = await arrives(ctx, to, { name: copy.name });
        if (!got) return fail(`the change skill did not reach ${to.name}`);
        if (statusOf(got.value) === "working") return fail("a change skill shows as working on arrival: it must stay untested until the owner runs it");
        const pane = paneFor(real.panes[to.name], appName(real.row));
        const running = to.call(ROUTES.replay(got.value.id), { pane_id: pane?.pane_id ?? "" }, { timeoutMs: 300_000 });
        const ask = await ctx.poll(async () => {
          const r = await to.call(ROUTES.assist());
          const msgs = Array.isArray(r.json?.messages) ? r.json.messages : [];
          return msgs.map((x) => x.approval).find((x) => x && x.state === "pending") ?? null;
        }, { timeoutMs: 60_000, everyMs: 2_000 });
        if (!ask) return fail(`the replay of a change skill did not ask the owner on ${to.name}`);
        await to.call(ROUTES.assistApproval(), { request_id: ask.value.request_id, decision: "deny" });
        const r = await running;
        if (r.json?.status !== "needs_input") return fail(`after "no" the replay says ${r.json?.status ?? r.status}, not needs_input`);
        return pass(`approval asked on ${to.name}; "no" gave needs_input (the app's own data was not read)`);
      }
      return skip("no machine has a learned skill that changes the app (all of them only read), so there is no change command to ask about");
    },
  },
];

/** Runs one case; a thrown Skip is "skip", any other error is "fail" with the reason. Its copies are removed afterwards. */
export async function runCase(c, ctx) {
  const t0 = Date.now();
  const done = async (r) => { await cleanup(ctx).catch(() => undefined); return { id: c.id, title: c.title, ...r, ms: Date.now() - t0 }; };
  try {
    return await done(await c.run(ctx));
  } catch (e) {
    if (e instanceof Skip) return done({ verdict: "skip", why: e.message });
    return done({ verdict: "fail", why: `error: ${String(e?.message ?? e)}` });
  }
}

/** "overlord" and "minion" in a case's call list become the real machine names of this run. */
export function resolveCalls(c, ctx) {
  const name = (n) => (n === "overlord" ? ctx.overlord : n === "minion" ? ctx.minions[0] : n);
  return c.calls.map(([n, route]) => [name(n), route]);
}

export { isBenchFolder };
