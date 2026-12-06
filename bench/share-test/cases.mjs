// R134 SHARE-4: the eleven sharing cases SH1-SH11 of docs/design/2026-12-06-r134-use-source-code.md section 6.2.
// Each case: id, title, `calls` (the routes it uses, printed by --dry-run: the test checks this list against what run() really calls),
// and run(ctx) -> {verdict: "pass"|"fail"|"skip", why}. Every case makes its own skills (tagged), so one failing case cannot
// break the next. A case that needs a bench-build hook route which is not there is "skip", never "pass".
//
// ctx: { machines: {name: Machine}, overlord: name, minions: [names], a: Machine (effibit01), b: Machine (ryzen), tag, waitMs, everyMs,
//        quietMs, poll(fn, opts), wait(ms) }

import { badPackages, fixtureSave, goodPackage, FIXTURE_APP_NAME } from "./fixtures.mjs";
import { findSkill, isMissingRoute, ROUTES, sameMachine, statusOf } from "./share-lib.mjs";

class Skip extends Error {}
const pass = (why) => ({ verdict: "pass", why });
const fail = (why) => ({ verdict: "fail", why });

/** Calls a hook route; a hook the build does not have ends the case as "skip". */
async function hook(m, route, body) {
  const r = await m.call(route, body);
  if (isMissingRoute(r)) throw new Skip(`${m.name} has no test hook route ${route[1]} (needs the bench build)`);
  return r;
}
const ok2 = (r) => r.status >= 200 && r.status < 300 && r.json?.ok !== false;

async function save(m, body) {
  const r = await hook(m, ROUTES.hookSave(), body);
  if (!ok2(r)) throw new Error(`${m.name} could not save the fixture skill: ${r.status} ${r.text.slice(0, 160)}`);
  return r.json?.skill ?? r.json?.id ?? body.name;
}

/** Waits until `m` lists the skill (by uid or name). */
const arrives = (ctx, m, who, opts = ctx.waitMs) =>
  ctx.poll(async () => findSkill((await m.skills()).skills, who), { timeoutMs: opts, everyMs: ctx.everyMs });
const gone = (ctx, m, who, opts = ctx.waitMs) =>
  ctx.poll(async () => { const s = await m.skills(); return s.ok && !findSkill(s.skills, who); }, { timeoutMs: opts, everyMs: ctx.everyMs });
const works = (ctx, m, who) =>
  ctx.poll(async () => { const s = findSkill((await m.skills()).skills, who); return s && statusOf(s) === "working" ? s : null; }, { timeoutMs: ctx.waitMs, everyMs: ctx.everyMs });

const mins = (ms) => `${Math.round(ms / 6000) / 10} min`;

/** SH1 / SH2 / SH10: learned on `from`, shows up on `to` <= 3 min, with made_on = from, then "working" after its test run there. */
async function travel(ctx, from, to, tag, made_by = "source") {
  const body = fixtureSave(tag, { made_by });
  await save(from, body);
  const who = { name: body.name };
  const got = await arrives(ctx, to, who);
  if (!got) return fail(`"${body.name}" did not reach ${to.name} within ${mins(ctx.waitMs)}`);
  const row = got.value;
  if (!sameMachine(row.made_on, from.name)) return fail(`it reached ${to.name} but says it was made on "${row.made_on ?? "nobody"}", not ${from.name}`);
  const w = await works(ctx, to, { uid: row.uid, name: body.name });
  if (!w) return fail(`it reached ${to.name} after ${mins(got.waitedMs)} but never became "working" there (status ${statusOf(findSkill((await to.skills()).skills, who))})`);
  return pass(`reached ${to.name} in ${mins(got.waitedMs)}, made_on ${row.made_on}, working there`);
}

export const CASES = [
  {
    id: "SH1", title: "effibit01 -> Ryzen", needs: ["hookSave"],
    calls: [["effibit01", ROUTES.hookSave()], ["ryzen", ROUTES.skills()]],
    run: (ctx) => travel(ctx, ctx.machines.effibit01, ctx.machines.ryzen, `${ctx.tag}a`),
  },
  {
    id: "SH2", title: "Ryzen -> effibit01", needs: ["hookSave"],
    calls: [["ryzen", ROUTES.hookSave()], ["effibit01", ROUTES.skills()]],
    run: (ctx) => travel(ctx, ctx.machines.ryzen, ctx.machines.effibit01, `${ctx.tag}b`),
  },
  {
    id: "SH3", title: "It runs where it arrived", needs: ["hookSave"],
    calls: [["effibit01", ROUTES.hookSave()], ["ryzen", ROUTES.skills()], ["ryzen", ROUTES.replay("<id>")], ["ryzen", ROUTES.skill("<id>")]],
    async run(ctx) {
      const { effibit01: a, ryzen: b } = ctx.machines;
      const body = fixtureSave(`${ctx.tag}c`);
      await save(a, body);
      const got = await arrives(ctx, b, { name: body.name });
      if (!got) return fail(`"${body.name}" did not reach ryzen within ${mins(ctx.waitMs)}`);
      const r = await b.call(ROUTES.replay(got.value.id), { pane_id: ctx.panes?.ryzen ?? "" });
      if (r.status !== 200 || r.json?.status !== "done") return fail(`replay on ryzen answered ${r.status} ${r.json?.status ?? ""} ${String(r.json?.message ?? r.text).slice(0, 160)}`);
      const info = (await b.call(ROUTES.skill(got.value.id))).json?.skill;
      const files = info?.files;
      if (Array.isArray(files) && !files.some((f) => /^references\/test-.*ryzen.*\.json$/i.test(String(f.path ?? f))))
        return fail("replay is done but the evidence file test-ryzen.json is not in the skill folder");
      return pass(`replay done on ryzen${Array.isArray(files) ? ", evidence file present" : " (the answer does not list files: evidence file not checked)"}`);
    },
  },
  {
    id: "SH4", title: "Working status is per machine", needs: ["hookSave", "hookApp"],
    calls: [["ryzen", ROUTES.hookApp()], ["effibit01", ROUTES.hookApp()], ["ryzen", ROUTES.hookSave()], ["effibit01", ROUTES.skills()], ["ryzen", ROUTES.skills()]],
    async run(ctx) {
      const { effibit01: a, ryzen: b } = ctx.machines;
      await hook(b, ROUTES.hookApp(), { app: FIXTURE_APP_NAME, open: true });
      await hook(a, ROUTES.hookApp(), { app: FIXTURE_APP_NAME, open: false });
      try {
      const body = fixtureSave(`${ctx.tag}d`);
      await save(b, body);
      const onB = await works(ctx, b, { name: body.name });
      if (!onB) return fail("ryzen, where the app is open, never showed the skill as working");
      const seen = await ctx.poll(async () => {
        const s = await a.skills();
        return s.waiting.find((w) => String(w.title ?? w.name ?? "").includes(body.name) || String(w.name ?? "") === body.name) ?? null;
      }, { timeoutMs: ctx.waitMs, everyMs: ctx.everyMs });
      if (!seen) return fail("effibit01 has no app open and should list the skill as waiting for the app; it does not");
      if (!/waiting for the app/i.test(String(seen.value.reason ?? ""))) return fail(`effibit01 lists it as waiting but says "${seen.value.reason}"`);
      return pass('ryzen: working; effibit01: "waiting for the app" (the planner card of each machine is not read here)');
      } finally {
        await a.call(ROUTES.hookApp(), { app: FIXTURE_APP_NAME, open: true }); // the next case must find the app open again
      }
    },
  },
  {
    id: "SH5", title: "Different origin on the other machine", needs: ["hookSave", "hookApp"],
    calls: [["ryzen", ROUTES.hookApp()], ["effibit01", ROUTES.hookSave()], ["ryzen", ROUTES.skills()], ["ryzen", ROUTES.replay("<id>")]],
    async run(ctx) {
      const { effibit01: a, ryzen: b } = ctx.machines;
      await hook(b, ROUTES.hookApp(), { app: FIXTURE_APP_NAME, open: true, port: 42033 });
      try {
      const body = fixtureSave(`${ctx.tag}e`, { port: 42023 });
      await save(a, body);
      const got = await arrives(ctx, b, { name: body.name });
      if (!got) return fail("the skill did not reach ryzen");
      const origin = String(got.value.app?.origin ?? "");
      if (origin && !origin.includes(":42033")) return fail(`it was installed with ${origin}, not ryzen's own copy at :42033`);
      const r = await b.call(ROUTES.replay(got.value.id), { pane_id: ctx.panes?.ryzen ?? "" });
      if (r.json?.status !== "done") return fail(`replay on ryzen answered ${r.status} ${r.json?.status ?? ""}`);
      return pass(`installed with ${origin || "ryzen's origin (the answer does not show it)"}, replay done`);
      } finally {
        await b.call(ROUTES.hookApp(), { app: FIXTURE_APP_NAME, open: true, port: 42023 }); // back to the first copy
      }
    },
  },
  {
    id: "SH6", title: "Same objective, different results", needs: ["hookSave"],
    calls: [["ryzen", ROUTES.hookSave()], ["ryzen", ROUTES.skills()], ["effibit01", ROUTES.hookSave()], ["effibit01", ROUTES.skills()]],
    async run(ctx) {
      const { effibit01: a, ryzen: b } = ctx.machines;
      const good = fixtureSave(`${ctx.tag}f`);
      await save(b, good);
      const first = await works(ctx, b, { name: good.name });
      if (!first) return fail("the working copy on ryzen never became working");
      const badBody = fixtureSave(`${ctx.tag}f`); // same objective on effibit01, a path that does not exist there
      badBody.tool.steps[0].path = "/api/fixture/missing";
      badBody.tool.endpoint = "/api/fixture/missing";
      await save(a, badBody);
      await ctx.wait(Math.min(ctx.waitMs, 2 * ctx.everyMs));
      const rowsB = (await b.skills()).skills.filter((s) => s.uid === first.value.uid);
      const rowsA = (await a.skills()).skills.filter((s) => s.uid === first.value.uid);
      if (rowsB.length !== 1 || rowsA.length !== 1) return fail(`expected one current version per machine, found ${rowsA.length} on effibit01 and ${rowsB.length} on ryzen`);
      if (statusOf(rowsB[0]) !== "working") return fail(`ryzen lost its working copy (now ${statusOf(rowsB[0])})`);
      const said = String(rowsB[0].share_note ?? rowsB[0].test?.reason ?? "");
      if (!said) return fail("ryzen kept its working copy but does not say why");
      return pass(`one version per machine; ryzen keeps its working copy and says: ${said.slice(0, 100)}`);
    },
  },
  {
    id: "SH7", title: "Remove from every machine", needs: ["hookSave", "hookRestart"],
    calls: [["ryzen", ROUTES.hookSave()], ["effibit01", ROUTES.skills()], ["ryzen", ROUTES.skills()], ["ryzen", ROUTES.remove("<id>", "all")], ["effibit01", ROUTES.hookRestart()]],
    async run(ctx) {
      const { effibit01: a, ryzen: b } = ctx.machines;
      const body = fixtureSave(`${ctx.tag}g`);
      await save(b, body);
      const onA = await arrives(ctx, a, { name: body.name });
      if (!onA) return fail("the skill never reached effibit01, so there is nothing to remove there");
      const mine = findSkill((await b.skills()).skills, { name: body.name });
      if (!mine) return fail("ryzen does not list the skill it just saved");
      const d = await b.call(ROUTES.remove(mine.id, "all"));
      if (d.status !== 200) return fail(`Delete on ryzen answered ${d.status} ${d.text.slice(0, 120)}`);
      const gb = await gone(ctx, b, { uid: mine.uid, name: body.name });
      const ga = await gone(ctx, a, { uid: mine.uid, name: body.name });
      if (!gb || !ga) return fail(`still listed after ${mins(ctx.waitMs)} on ${!ga ? "effibit01" : "ryzen"}`);
      await hook(a, ROUTES.hookRestart(), { reason: "share-test SH7: a restart must not bring it back" });
      const up = await ctx.poll(async () => (await a.skills()).ok, { timeoutMs: ctx.waitMs, everyMs: ctx.everyMs });
      if (!up) return fail("effibit01 did not come back after the restart");
      await ctx.wait(2 * ctx.everyMs); // one sync after the restart
      const back = findSkill((await a.skills()).skills, { uid: mine.uid, name: body.name }) || findSkill((await b.skills()).skills, { uid: mine.uid, name: body.name });
      return back ? fail("the removed skill came back after effibit01 restarted and synced") : pass("gone on both, and still gone after a restart and sync");
    },
  },
  {
    id: "SH8", title: "The overlord is away", needs: ["hookSave", "hookPause"],
    calls: [["overlord", ROUTES.hookPause()], ["minion", ROUTES.hookSave()], ["minion", ROUTES.skills()], ["overlord", ROUTES.skills()]],
    async run(ctx) {
      const o = ctx.machines[ctx.overlord];
      const m = ctx.machines[ctx.minions[0]];
      await hook(o, ROUTES.hookPause(), { on: true });
      try {
        const body = fixtureSave(`${ctx.tag}h`);
        await save(m, body);
        const local = await arrives(ctx, m, { name: body.name }, 15_000);
        if (!local) return fail(`${m.name} did not keep the skill locally while the overlord was away`);
        await ctx.wait(ctx.quietMs);
        if (findSkill((await o.skills()).skills, { name: body.name })) return fail("the overlord got the skill although its polling was paused");
        await hook(o, ROUTES.hookPause(), { on: false });
        const got = await arrives(ctx, o, { name: body.name }, 2 * ctx.everyMs + 90_000);
        return got ? pass(`saved at once on ${m.name}; shared ${mins(got.waitedMs)} after the overlord came back`) : fail("not shared within one poll after the overlord came back");
      } finally {
        await o.call(ROUTES.hookPause(), { on: false });
      }
    },
  },
  {
    id: "SH9", title: "Bad packages are refused", needs: ["hookInject", "hookLedger"],
    calls: [["minion", ROUTES.hookInject()], ["overlord", ROUTES.hookInject()], ["minion", ROUTES.remove("<id>", "all")], ["overlord", ROUTES.skills()], ["minion", ROUTES.skills()], ["overlord", ROUTES.hookLedger()], ["minion", ROUTES.hookLedger()]],
    async run(ctx) {
      const o = ctx.machines[ctx.overlord];
      const t = ctx.machines[ctx.minions[0]];
      // control first: a good package must be accepted, or "everything is refused" would prove nothing
      const good = goodPackage(`${ctx.tag}i`);
      const c = await hook(t, ROUTES.hookInject(), { via: "target", package: good });
      if (!ok2(c)) return fail(`the hook refused even a good package (${c.status} ${c.text.slice(0, 120)}), so this case proves nothing`);
      await t.call(ROUTES.remove(good.skill, "all")); // clean up the control
      const bad = badPackages(`${ctx.tag}i`);
      const problems = [];
      for (const b of bad) {
        for (const [m, via] of [[o, "overlord"], [t, "target"]]) {
          const r = await hook(m, ROUTES.hookInject(), { via, package: b.package });
          if (ok2(r) && r.json?.refused !== true && r.json?.accepted !== false) problems.push(`${b.id}: accepted by the ${via}`);
        }
      }
      for (const m of [o, t]) {
        const rows = (await m.skills()).skills;
        for (const b of bad) if (rows.some((s) => s.uid === b.package.uid || s.id === b.package.skill)) problems.push(`${b.id}: written on ${m.name}`);
        const led = await hook(m, ROUTES.hookLedger());
        const lines = JSON.stringify(led.json ?? led.text);
        const refused = (lines.match(/skill_share_refused/g) ?? []).length;
        if (refused < bad.length) problems.push(`${m.name} ledger has ${refused} skill_share_refused rows, expected at least ${bad.length}`);
      }
      return problems.length ? fail(problems.slice(0, 6).join("; ")) : pass(`${bad.length} bad packages refused on overlord and target, ledger rows present, nothing written`);
    },
  },
  {
    id: "SH10", title: "The overlord's own learning", needs: ["hookSave"],
    calls: [["overlord", ROUTES.hookSave()], ["minion", ROUTES.skills()]],
    async run(ctx) {
      const o = ctx.machines[ctx.overlord];
      const out = [];
      const body = fixtureSave(`${ctx.tag}j`, { made_by: "explore" });
      await save(o, body);
      for (const n of ctx.minions) {
        const m = ctx.machines[n];
        const got = await arrives(ctx, m, { name: body.name });
        out.push(got ? `${n} ${mins(got.waitedMs)}` : `${n} never`);
        if (!got) return fail(`did not reach ${n} within ${mins(ctx.waitMs)}`);
      }
      return pass(`appeared on ${out.join(", ")}`);
    },
  },
  {
    id: "SH11", title: "A change command still asks", needs: ["hookSave", "hookApp"],
    calls: [["effibit01", ROUTES.hookSave()], ["ryzen", ROUTES.skills()], ["ryzen", ROUTES.replay("<id>")], ["ryzen", ROUTES.assist()], ["ryzen", ROUTES.assistApproval()], ["ryzen", ROUTES.hookApp()]],
    async run(ctx) {
      const { effibit01: a, ryzen: b } = ctx.machines;
      const body = fixtureSave(`${ctx.tag}k`, { kind: "change" });
      await save(a, body);
      const got = await arrives(ctx, b, { name: body.name });
      if (!got) return fail("the change skill did not reach ryzen");
      if (statusOf(got.value) === "working") return fail("a change skill shows as working on arrival: it must stay untested until the owner runs it");
      const before = (await hook(b, ROUTES.hookApp(), { op: "count" })).json?.count;
      const running = b.call(ROUTES.replay(got.value.id), { pane_id: ctx.panes?.ryzen ?? "" });
      const ask = await ctx.poll(async () => {
        const r = await b.call(ROUTES.assist());
        const msgs = Array.isArray(r.json?.messages) ? r.json.messages : [];
        return msgs.map((x) => x.approval).find((x) => x && x.state === "pending") ?? null;
      }, { timeoutMs: 60_000, everyMs: 2_000 });
      if (!ask) return fail("the replay of a change skill did not ask the owner on ryzen");
      await b.call(ROUTES.assistApproval(), { request_id: ask.value.request_id, decision: "deny" });
      const r = await running;
      const after = (await hook(b, ROUTES.hookApp(), { op: "count" })).json?.count;
      if (r.json?.status !== "needs_input") return fail(`after "no" the replay says ${r.json?.status ?? r.status}, not needs_input`);
      if (before !== undefined && after !== before) return fail(`the notes count moved from ${before} to ${after} although the owner said no`);
      return pass(`approval asked on ryzen; "no" gave needs_input; notes count stayed ${after ?? "(not read)"}`);
    },
  },
];

/** Runs one case; a thrown Skip is "skip", any other error is "fail" with the reason. */
export async function runCase(c, ctx) {
  const t0 = Date.now();
  try {
    const r = await c.run(ctx);
    return { id: c.id, title: c.title, ...r, ms: Date.now() - t0 };
  } catch (e) {
    if (e instanceof Skip) return { id: c.id, title: c.title, verdict: "skip", why: e.message, ms: Date.now() - t0 };
    return { id: c.id, title: c.title, verdict: "fail", why: `error: ${String(e?.message ?? e)}`, ms: Date.now() - t0 };
  }
}

/** "overlord" and "minion" in a case's call list become the real machine names of this run. */
export function resolveCalls(c, ctx) {
  const name = (n) => (n === "overlord" ? ctx.overlord : n === "minion" ? ctx.minions[0] : n);
  return c.calls.map(([n, route]) => [name(n), route]);
}
