// R134 SHARE-4 / SHARE-5: the driver of bench/share-test/run.sh. Runs SH1-SH11 (cases.mjs) against two Kheira pages, or with --dry-run
// only prints every route each case would call. The LAST line is always `SHARE_TEST pass=N/M ...`.
//
//   node run.mjs [--dry-run] [--only SH1,SH7] [--overlord ryzen|effibit01] [--save]
//                [--ryzen URL] [--effibit01 URL] [--wait-min N] [--every-s N] [--quiet-s N] [--explore-min N]
// Pages default to the ones the earlier effibit01 tests use (~/trellis-demo/e2e-effibit01.py); the owner header is sent on every call.
// Environment: SHARE_RYZEN_URL, SHARE_EFFIBIT01_URL; ssh names SHARE_SSH_RYZEN / SHARE_SSH_EFFIBIT01 (default: ryzen, effibit01);
// SHARE_STATE_DIR_<NAME>, SHARE_SKILLS_DIR_<NAME>, SHARE_TASK_<NAME> when a machine keeps its node elsewhere (node-ssh.mjs).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CASES, cleanup, resolveCalls, runCase } from "./cases.mjs";
import { Node, nodeConfig, sshDriver } from "./node-ssh.mjs";
import { Machine, pollUntil, releaseCheck, runTag, shape, sleep, summaryLine } from "./share-lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_URLS = { ryzen: "http://trellis-overlord-ryzen:4443", effibit01: "https://effibit01.tail0abc12.ts.net:4480" };

export function parseArgs(argv, env = process.env) {
  const o = {
    dry: false, only: null, overlord: "ryzen", save: false,
    urls: { ryzen: env.SHARE_RYZEN_URL || DEFAULT_URLS.ryzen, effibit01: env.SHARE_EFFIBIT01_URL || DEFAULT_URLS.effibit01 },
    waitMin: 3, everyS: 5, quietS: 75,
    exploreMin: 3,
  };
  const num = (v, what) => { const n = Number(v); if (!(n >= 0) || !Number.isFinite(n)) throw new Error(`${what} must be a number`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value`); return v; };
    if (a === "--dry-run") o.dry = true;
    else if (a === "--save") o.save = true;
    else if (a === "--only") o.only = val().split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    else if (a === "--overlord") { o.overlord = val(); if (!(o.overlord in o.urls)) throw new Error("--overlord is ryzen or effibit01"); }
    else if (a === "--ryzen") o.urls.ryzen = val();
    else if (a === "--effibit01") o.urls.effibit01 = val();
    else if (a === "--wait-min") o.waitMin = num(val(), "--wait-min");
    else if (a === "--every-s") o.everyS = num(val(), "--every-s");
    else if (a === "--quiet-s") o.quietS = num(val(), "--quiet-s");
    else if (a === "--explore-min") o.exploreMin = num(val(), "--explore-min");
    else throw new Error(`unknown argument ${a}`);
  }
  if (o.only) for (const id of o.only) if (!CASES.some((c) => c.id === id)) throw new Error(`no such case ${id} (SH1 to SH11)`);
  return o;
}

export function makeCtx(o, { fetchImpl, wait = sleep, now = Date.now, driver, env = process.env } = {}) {
  const log = [];
  const machines = {};
  const nodes = {};
  const sshDrive = driver ?? sshDriver();
  for (const n of Object.keys(o.urls)) {
    machines[n] = new Machine(n, o.urls[n], { fetch: fetchImpl, log });
    nodes[n] = new Node(nodeConfig(n, env), sshDrive, log);
  }
  return {
    log, machines, nodes, made: [], overlord: o.overlord, minions: Object.keys(machines).filter((n) => n !== o.overlord),
    tag: runTag(), waitMs: o.waitMin * 60_000, everyMs: o.everyS * 1000, quietMs: o.quietS * 1000, exploreMs: o.exploreMin * 60_000,
    wait, poll: (fn, opts) => pollUntil(fn, { now, wait, ...opts }),
  };
}

/** The lines --dry-run prints: each case, the way it is done live, each route or ssh step it would use and where it goes. */
export function planLines(ctx, cases = CASES) {
  const out = [];
  for (const c of cases) {
    out.push(`${c.id}  ${c.title}  (live way: ${c.way}${c.depends ? `; depends on ${c.depends}` : ""})`);
    for (const [m, route] of resolveCalls(c, ctx)) {
      const where = route[0] === "SSH" ? `ssh ${ctx.nodes[m].cfg.ssh}` : ctx.machines[m].base;
      out.push(`    ${m.padEnd(9)} ${shape(route[0], route[1])}   -> ${where}`);
    }
  }
  const dependent = cases.filter((c) => c.depends).map((c) => c.id);
  out.push(`live ways: ${cases.filter((c) => c.way).length} of ${cases.length} cases need no bench-only route in the product${dependent.length ? ` (${dependent.join(", ")} depend on what the machines hold; they are skipped with the reason when it is not there)` : ""}`);
  return out;
}

export async function main(argv, { out = (s) => console.log(s), fetchImpl, wait, now, driver } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { out(`SHARE_TEST pass=0/0 failed: ${e.message}`); return 2; }
  const ctx = makeCtx(o, { fetchImpl, wait, now, driver });
  const cases = CASES.filter((c) => !o.only || o.only.includes(c.id));
  if (o.dry) {
    out(`share test plan: overlord ${o.overlord}; minions ${ctx.minions.join(", ")}; wait up to ${o.waitMin} min per arrival, ask every ${o.everyS} s`);
    for (const l of planLines(ctx, cases)) out(l);
    out(summaryLine(cases.map((c) => ({ id: c.id, verdict: "plan" })), { dry: true }));
    return 0;
  }
  for (const m of Object.values(ctx.machines)) {
    const s = await m.skills();
    if (!s.ok) { out(`cannot reach ${m.name} at ${m.base} (${s.reply.status} ${s.reply.text.slice(0, 100)})`); out(`SHARE_TEST pass=0/${cases.length} failed: ${m.name} not reachable`); return 2; }
  }
  for (const n of Object.values(ctx.nodes)) {
    try { await n.listFolders(); } catch (e) { out(`cannot use ssh to ${n.name}: ${e.message}`); out(`SHARE_TEST pass=0/${cases.length} failed: ${n.name} skills folder not reachable over ssh`); return 2; }
  }
  const results = [];
  for (const c of cases) {
    out(`[${new Date().toTimeString().slice(0, 8)}] ${c.id} ${c.title} ...`);
    const r = await runCase(c, ctx);
    results.push(r);
    out(`${c.id} ${r.verdict.toUpperCase()}  ${r.why}  (${Math.round(r.ms / 1000)} s)`);
  }
  await cleanup(ctx).catch(() => undefined);
  const rel = releaseCheck(results);
  if (o.save) {
    const dir = path.join(HERE, "results"); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `${new Date().toISOString().slice(0, 10)}-${ctx.tag}.json`);
    fs.writeFileSync(f, JSON.stringify({ tag: ctx.tag, overlord: o.overlord, results, release: rel }, null, 2));
    out(`saved ${f}`);
  }
  out(rel.ok ? "release rule: met (SH1-SH3, SH6, SH7, SH9, SH11 pass)" : `release rule: NOT met, these must pass: ${rel.missing.join(", ")}`);
  out(summaryLine(results));
  return rel.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.log(`SHARE_TEST pass=0/0 failed: ${e?.message ?? e}`); process.exit(2); });
}
