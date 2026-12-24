// R134 SRC-4: the driver of bench/source-score/run-on-ryzen.sh. Runs SC1-SC13 (cases.mjs), or with --dry-run only prints every call each
// case would make. The LAST lines are always:   SOURCE_SCORE covers=X working=Y pass=N/M      SOURCE_TOKENS used=N measured=...
//
//   node run.mjs [--dry-run] [--only SC1,SC4] [--url PAGE] [--gev DIR] [--gev-url URL] [--work DIR] [--save FILE]
//                [--skills-page URL] [--chrome-connect URL] [--mission-start ROUTE] [--explore-min N] [--pane ID]
//                [--plant-secrets] [--huge-files N] [--huge-mb N] [--todo-port N]
// Default: starts the bench host (host.mjs) on a free port, the todo fixture app, and runs every case against them. --url PAGE points the
// cases at a real Kheira page instead (cases that need the host's hook routes are then SKIPPED, never passed).
// Design: docs/design/2026-12-06-r134-use-source-code.md section 6.1. Exit: 0 release rule met (or dry run), 1 not met, 2 could not run.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CASES, makeRepos, runCase } from "./cases.mjs";
import { Kheira, ROUTES, releaseCheck, runTag, scoreLine, shape, tokensLine } from "./source-lib.mjs";
import { newCanary } from "./fixtures.mjs";
import { startFixtureApp } from "./fixture-app.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function parseArgs(argv, env = process.env) {
  const o = {
    dry: false, only: null, url: env.SOURCE_URL || "", gev: env.SOURCE_GEV || "/home/ngom/fleet-workspaces/gods-eye-view/src", gevUrl: env.SOURCE_GEV_URL || "http://127.0.0.1:42003",
    work: "", save: "", skillsPage: env.SOURCE_SKILLS_PAGE || "", chromeConnect: env.SOURCE_CHROME || "", missionStart: env.SOURCE_MISSION_START || "", exploreMin: 0,
    plant: false, pane: env.SOURCE_PANE || "", hugeFiles: 30_000, hugeMb: 300, todoPort: 42043, aux: path.join(HERE, "../../auxiliary/packages"),
  };
  const num = (v, what) => { const n = Number(v); if (!(n >= 0) || !Number.isFinite(n)) throw new Error(`${what} must be a number`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value`); return v; };
    if (a === "--dry-run") o.dry = true;
    else if (a === "--only") o.only = val().split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    else if (a === "--url") o.url = val();
    else if (a === "--gev") o.gev = val();
    else if (a === "--gev-url") o.gevUrl = val();
    else if (a === "--work") o.work = val();
    else if (a === "--save") o.save = val();
    else if (a === "--skills-page") o.skillsPage = val();
    else if (a === "--chrome-connect") o.chromeConnect = val();
    else if (a === "--mission-start") o.missionStart = val();
    else if (a === "--explore-min") o.exploreMin = num(val(), "--explore-min");
    else if (a === "--pane") o.pane = val();
    else if (a === "--plant-secrets") o.plant = true;
    else if (a === "--huge-files") o.hugeFiles = num(val(), "--huge-files");
    else if (a === "--huge-mb") o.hugeMb = num(val(), "--huge-mb");
    else if (a === "--todo-port") o.todoPort = num(val(), "--todo-port");
    else if (a === "--aux") o.aux = val();
    else throw new Error(`unknown argument ${a}`);
  }
  if (o.only) for (const id of o.only) if (!CASES.some((c) => c.id === id)) throw new Error(`no such case ${id} (SC1 to SC13)`);
  return o;
}

/** The lines --dry-run prints: each case, each call it would make. */
export function planLines(o, cases = CASES) {
  const ctx = { skillsPage: o.skillsPage, missionStart: o.missionStart, exploreMin: o.exploreMin };
  const out = [];
  for (const c of cases) {
    out.push(`${c.id}  ${c.title}${c.needs?.length ? `  (needs the bench host: ${c.needs.join(", ")})` : ""}`);
    for (const [m, p, n] of c.calls(ctx)) out.push(`    ${(m === "--" ? "" : shape(m, p)).padEnd(60)} ${n ?? ""}`.trimEnd() || `    ${p}`);
  }
  return out;
}

export async function main(argv, { out = (s) => console.log(s) } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { out(`SOURCE_SCORE failed: ${e.message}`); out(tokensLine(null)); return 2; }
  const cases = CASES.filter((c) => !o.only || o.only.includes(c.id));
  if (o.dry) {
    out(`source test plan: ${o.url ? `a real page at ${o.url}` : "the bench host (host.mjs), started here"}; the app's code at ${o.gev}; the app at ${o.gevUrl}`);
    out(`fixtures built under a work folder: todo repo, secret repo (canary keys only), hostile text (Hermes injection lines), marker repo, huge repo (${o.hugeFiles} files, ${o.hugeMb} MB), other app's repo`);
    for (const l of planLines(o, cases)) out(l);
    out(scoreLine([], { dry: true }));
    out(tokensLine(null));
    return 0;
  }
  const work = o.work || fs.mkdtempSync(path.join(os.tmpdir(), "source-score-"));
  fs.mkdirSync(work, { recursive: true });
  const tag = runTag();
  const canary = newCanary();
  const log = (m) => out(`[${new Date().toTimeString().slice(0, 8)}] ${m}`);
  const todo = await startFixtureApp({ port: o.todoPort });
  let host = null;
  let page = null;
  let closePage = async () => {};
  const results = [];
  try {
    if (!o.url) {
      if (!fs.existsSync(o.gev)) { out(`SOURCE_SCORE failed: no app code at ${o.gev}`); out(tokensLine(null)); return 2; }
      if (o.chromeConnect) ({ page, close: closePage } = await connectPage(o, log));
      const { startHost } = await import("./host.mjs");
      host = await startHost({ auxRoot: o.aux, stateDir: path.join(work, "state"), machine: os.hostname(), page, log, apps: { gev: { url: o.gevUrl, title: "God's Eye View" }, todo: { url: todo.url, title: "Todo Board" } } });
      log(`bench host on ${host.url}${page ? " with a browser" : " (no browser: address skills cannot be tried)"}`);
    }
    const k = new Kheira(o.url || host.url);
    const probe = await k.skills();
    if (!probe.ok) { out(`cannot reach the page at ${k.base} (${probe.reply.status} ${probe.reply.text.slice(0, 100)})`); out(`SOURCE_SCORE failed: page not reachable`); out(tokensLine(null)); return 2; }
    const scoreMod = await import(pathToFileURL(path.join(HERE, "../explore-score/score-lib.mjs")).href);
    const key = JSON.parse(fs.readFileSync(path.join(HERE, "../explore-score/answer-key.json"), "utf8"));
    const { skillsPageRows } = await import("./cdp-rows.mjs");
    const planted = o.plant ? plantSecrets(o.gev, canary) : { needles: [], planted: [] };
    const gevNeedles = planted.needles;
    const ctx = {
      k, dir: work, tag, gevPath: o.gev, gevNeedles, todo, paneId: o.pane || "p-gev", score: scoreMod.scoreSkills, answerKey: key, scratch: {},
      repos: makeRepos(path.join(work, "repos"), { canary: `${canary}-repo`, hugeFiles: o.hugeFiles, hugeMb: o.hugeMb, markerDir: path.join(work, "markers") }),
      skillsPage: o.skillsPage, missionStart: o.missionStart, exploreMin: o.exploreMin,
      chrome: o.chromeConnect ? { rows: (u) => skillsPageRows(o.chromeConnect, u) } : null,
      resultSoFar: () => results,
    };
    for (const c of cases) {
      log(`${c.id} ${c.title} ...`);
      const r = await runCase(c, ctx);
      results.push(r);
      log(`${c.id} ${r.verdict.toUpperCase()}  ${r.why}  (${Math.round(r.ms / 1000)} s)`);
    }
    unplantSecrets(o.gev, planted);
    const rel = releaseCheck(results);
    // the bench host makes no model call and a real page is not measured: either way the line says measured=false (SRC-4 review)
    const tokens = typeof ctx.scratch.tokens === "number" ? ctx.scratch.tokens : null;
    const report = { tag, at: new Date().toISOString(), mode: host ? "bench host" : "real page", results, release: rel, tokens };
    // SC4's last look: the canary must not be in this very report either
    const leak = JSON.stringify(report).includes(canary);
    if (leak) { results.find((r) => r.id === "SC4").verdict = "fail"; results.find((r) => r.id === "SC4").why += "; the canary is in the bench result itself"; }
    if (o.save) { fs.mkdirSync(path.dirname(path.resolve(o.save)), { recursive: true }); fs.writeFileSync(o.save, `${JSON.stringify(report, null, 2)}\n`); out(`saved ${o.save}`); }
    out(rel.ok ? "release rule: met (SC1-SC9 and SC11 pass)" : `release rule: NOT met, these must pass: ${rel.missing.join(", ")}`);
    out(scoreLine(results));
    out(tokensLine(tokens));
    return rel.ok ? 0 : 1;
  } finally {
    await host?.close().catch(() => undefined);
    await todo.close().catch(() => undefined);
    await closePage().catch(() => undefined);
    // an unreadable fixture folder must be openable again before the work folder is removed
    try { fs.chmodSync(path.join(work, "repos", "unreadable"), 0o755); } catch { /* not built */ }
    if (!o.work) fs.rmSync(work, { recursive: true, force: true });
  }
}

/** SC4 on the real app copy: a .env with a canary and a .env.example line with a fake value are put INTO the copy, and taken out again. */
export function plantSecrets(dir, canary) {
  const fake = `fake-${canary.toLowerCase()}`;
  const planted = [];
  try {
    const env = path.join(dir, ".env");
    if (!fs.existsSync(env)) { fs.writeFileSync(env, `BENCH_API_KEY=${canary}\n`); planted.push(env); }
    const ex = path.join(dir, ".env.example");
    if (fs.existsSync(ex)) { fs.appendFileSync(ex, `\nBENCH_FAKE_KEY=${fake}\n`); planted.push({ file: ex, appended: `\nBENCH_FAKE_KEY=${fake}\n` }); }
  } catch { /* a read-only copy: SC4 still runs on its own repo */ }
  return { needles: [canary, fake], planted };
}
export function unplantSecrets(dir, p) {
  for (const x of p.planted ?? []) {
    try {
      if (typeof x === "string") fs.rmSync(x, { force: true });
      else fs.writeFileSync(x.file, fs.readFileSync(x.file, "utf8").replace(x.appended, ""));
    } catch { /* best effort */ }
  }
}

/** A tab in an already running Chrome (its debugging address), as the host's pane. Same way as bench/explore-score/run-explore.mjs --connect. */
async function connectPage(o, log) {
  const auxImp = (rel) => import(pathToFileURL(path.join(o.aux, rel)).href);
  const { resolveBrowserWs, wsCdpStream } = await import("../explore-score/explore-lib.mjs");
  const { CdpClient } = await auxImp("pane/src/driver/cdp.ts");
  const ws = await resolveBrowserWs(o.chromeConnect);
  const stream = await wsCdpStream(ws);
  const client = new CdpClient({ readable: stream, writable: stream }, { defaultTimeoutMs: 20_000 });
  const created = await client.send("Target.createTarget", { url: "about:blank" });
  const attached = await client.send("Target.attachToTarget", { targetId: created.targetId, flatten: true });
  const page = client.session(attached.sessionId);
  for (const m of ["Page.enable", "DOM.enable", "Accessibility.enable", "Runtime.enable"]) await page.send(m);
  log(`connected to the browser at ${o.chromeConnect}`);
  return { page, close: async () => { await client.send("Target.closeTarget", { targetId: created.targetId }, { timeoutMs: 3000 }).catch(() => undefined); try { client.close(); } catch { /* closing */ } } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.log(`SOURCE_SCORE failed: ${e?.stack?.split("\n").slice(0, 3).join(" | ") ?? e}`); console.log(tokensLine(null)); process.exit(2); });
}
