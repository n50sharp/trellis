#!/usr/bin/env node
// D108b (Kheira v1.0.7): run Kheira's own exploring pass against a running app, in Kheira's own headless browser, and score what it saved.
//   node run-explore.mjs --url http://127.0.0.1:4173/ --minutes 15 --out /tmp/run [--chrome PATH] [--connect http://HOST:PORT] [--commit SHA]
// D108c: --connect uses a browser that is already running (its remote-debugging address), e.g. a Chrome with real graphics on Ryzen's Windows
// side, instead of launching a headless one that draws the 3D globe in software and cannot answer. Our own tab is closed at the end.
// What runs is the product's own code, not a copy: the seed list read (collectSeed), then exploreObjectives (one objective per feature,
// the same pass the explore session runs after the agent's turn), saving through the real LearnService, then one test run per skill
// (LearnService.verify). No model, no tokens: the agent's free-roam turn is not part of this bench (it needs a model).
// D108f: --agent adds the agent's own exploring turn (a real model, tokens; the key comes from EXPLORE_AGENT_KEY or the demo key file, is used for
// the model calls only and never printed or saved; --token-cap N, default 400000, ends the agent's part plainly) and runs the whole session
// through the node's own parts (agent-run.mjs): the agent looks around, then Kheira's pass, then one test run per skill.
// This bench imports from auxiliary/; nothing in auxiliary/ imports or names this folder (test/no-product-import.test.mjs).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fileExplorePort, knownFromSkills, pressesOnCovered, clearSiteStorage, wireBenchTools, exploreScoreLine, viaCounts, keptReadProposer, withReads, fileSkillStore, findBrowser, parseArgs, readSiteStorage, resetSiteStorage, resolveBrowserWs, scorerSkill, storageChanges, untilAnswers, wsCdpStream } from "./explore-lib.mjs";
import { scoreSkills } from "./score-lib.mjs";
import { judgedByCall, commandOf, testCommands } from "./command-skill.mjs";
import { agentNeedsKeyMessage, resolveAgentKey, scrub } from "./agent-lib.mjs";
import { readFileSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
const opts = parseArgs(process.argv.slice(2));
const auxRoot = resolve(opts.aux ?? join(here, "../../auxiliary/packages"));
const imp = (rel) => import(pathToFileURL(join(auxRoot, rel)).href);
const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (opts.agent && opts.runs > 1) {
  console.log("EXPLORE_SCORE failed: --runs 2 is for the run without --agent (the node's own exploring chat keeps the explore skill itself)");
  process.exit(2);
}
// D108f: --agent needs a model key. Refuse first, before any browser or network, and keep the key out of every line printed from here on.
let agentKey = "";
if (opts.agent) {
  agentKey = resolveAgentKey({ keyFile: opts.agentKeyFile }).key;
  // nothing this process starts (the browser) gets the key
  delete process.env.EXPLORE_AGENT_KEY;
  delete process.env.NOUS_API_KEY;
  if (!agentKey) {
    console.log(`EXPLORE_SCORE failed: ${agentNeedsKeyMessage()}`);
    process.exit(2);
  }
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    stream.write = (chunk, ...rest) => write(typeof chunk === "string" ? scrub(chunk, agentKey) : chunk, ...rest);
  }
}

const chrome = opts.connect ? undefined : findBrowser(opts.chrome);
if (!opts.connect && !chrome) {
  console.log("EXPLORE_SCORE failed: no Chrome found (set CHROME=/path/to/chrome)");
  process.exit(3);
}

// with --connect, ask the running browser first: a wrong address is the first thing to tell the owner, before anything else loads
const browserWs = opts.connect
  ? await resolveBrowserWs(opts.connect).catch((e) => {
      console.log(`EXPLORE_SCORE failed: ${String(e?.message ?? e).split("\n")[0]}`);
      process.exit(1);
    })
  : undefined;

const { CdpClient } = await imp("pane/src/driver/cdp.ts");
const { PaneDriver } = await imp("pane/src/driver/actions.ts");
const { cdpSeedProbe, cdpToolFetch } = await imp("pane/src/driver/seed_probe.ts");
const { NetCapture } = await imp("pane/src/driver/netcapture.ts");
const { toolClient, runToolWay } = await imp("mission/src/learn/tool_way.ts");
const { collectSeed } = await imp("mission/src/learn/seed.ts");
const { exploreObjectives } = await imp("mission/src/learn/objective.ts");
const { FeatureList, agentEvents, exploreCheck } = await imp("mission/src/learn/explore.ts");
const { ExplorePlan, loadExplore, saveRun, appBuild, continuedFrom, continuedLine, itemKey } = await imp("mission/src/learn/explore_skill.ts");
const { LearnService } = await imp("mission/src/learn/service.ts");
const { learnPanePort, wireExploreReach, keepExploredReads } = await imp("aux-node/src/wire_learn.ts");

mkdirSync(opts.out, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "explore-score-"));
const child = opts.connect ? undefined : spawn(
  chrome,
  ["--headless", "--no-sandbox", "--disable-gpu", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--no-first-run", `--user-data-dir=${profile}`, "--window-size=1440,900", "--remote-debugging-pipe", "about:blank"],
  { stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"] },
);
let client;
let startCopy; // D108e: the app's saved settings as they were before exploring (restored before every test run, and at the end)
let siteCdp;
let ownTarget; // with --connect: the one tab we opened in someone else's browser (we close only that, never the browser)
const finish = async (code) => {
  // D108e: a browser that is someone else's gets the app's saved settings back as they were
  if (opts.connect && startCopy && siteCdp) await resetSiteStorage(siteCdp, new URL(opts.url).origin, startCopy).catch(() => undefined);
  if (opts.connect && client && ownTarget) await client.send("Target.closeTarget", { targetId: ownTarget }, { timeoutMs: 3000 }).catch(() => undefined);
  try {
    client?.close();
  } catch {
    // closing
  }
  child?.kill("SIGKILL");
  rmSync(profile, { recursive: true, force: true });
  process.exit(code);
};
process.on("SIGTERM", () => void finish(143));

try {
  if (opts.connect) {
    const stream = await wsCdpStream(browserWs);
    client = new CdpClient({ readable: stream, writable: stream }, { defaultTimeoutMs: 20_000 });
    log(`connected to the browser at ${opts.connect}`);
  } else {
    client = new CdpClient({ readable: child.stdio[4], writable: child.stdio[3] }, { defaultTimeoutMs: 20_000 });
  }
  const created = await client.send("Target.createTarget", { url: "about:blank" });
  ownTarget = created.targetId;
  const attached = await client.send("Target.attachToTarget", { targetId: created.targetId, flatten: true });
  const page = client.session(attached.sessionId);
  for (const m of ["Page.enable", "DOM.enable", "Accessibility.enable", "Runtime.enable"]) await page.send(m);
  await client.send("Browser.setDownloadBehavior", { behavior: "deny" }).catch(() => undefined);
  const paneId = "p-bench";
  siteCdp = { send: (m, p) => page.send(m, p) };
  const driver = new PaneDriver({ cdp: page, paneId, leaseId: "lease-bench", currentUrl: "about:blank" });
  const origin = new URL(opts.url).origin;

  // the page's own look at itself; each look feeds the feature list, as the explore session's hook does
  const features = new FeatureList(origin);
  const snap = async () => driver.snapshot();
  const look = async () => {
    const v = await snap();
    features.add(v);
    return v;
  };
  let refused = 0;
  // like the explore session's hook on the pane's act: look first, refuse unsafe acts, stay on the app's site, record what ran as steps
  let service;
  let sessionId = "";
  const rawAct = async (request) => {
    const r = await driver.act(request, { intent: "explore every feature" });
    return { ok: r?.ok === true, summary: r?.ok === true ? "done" : (r?.error?.message ?? "did not work"), ...(r?.error ? { error: r.error } : {}) };
  };
  const act = async (request) => {
    let view;
    try {
      view = await snap();
    } catch {
      view = undefined;
    }
    if (view) features.add(view);
    const verdict = view ? exploreCheck(request, { view, appOrigin: origin }) : { ok: false, reason: "I cannot look at the page right now, so I do not act" };
    if (!verdict.ok) {
      refused++;
      return { ok: false, summary: verdict.reason };
    }
    const actAt = Date.now();
    const out = await rawAct(request);
    if (!out.ok || !view) return out;
    const after = await snap().catch(() => undefined);
    if (after && new URL(after.url, origin).origin !== origin) {
      refused++;
      await rawAct({ kind: "navigate", url: view.url.startsWith(origin) ? view.url : opts.url }).catch(() => undefined);
      return { ok: false, summary: "that led off the app's site, so I went back" };
    }
    const events = agentEvents(request, view);
    if (events.length > 0 && sessionId) await service.events(sessionId, events, actAt).catch(() => undefined);
    return out;
  };

  // the controller the learn wiring talks to: one pane
  let lastTitle = "";
  const ctl = {
    list: () => [{ pane_id: paneId, title: lastTitle, app: origin, url: opts.url }],
    get: (id) => (id === paneId ? { app: origin, actor: { driver: { snapshot: async () => { const v = await snap(); lastTitle = v.title ?? lastTitle; return v; } }, act: async (req) => { const r = await act(req); return { ok: r.ok, summary: r.summary, ...(r.ok ? {} : { error: { code: "E_ACT", message: r.summary } }) }; } }, page } : undefined),
  };
  const store = fileSkillStore(join(opts.out, "skills"));
  service = new LearnService({ panes: learnPanePort(ctl), store, settleMs: 400 });

  log(`opening ${opts.url}`);
  // a fresh Chrome profile on a 3D app can take longer than the 15 s page-load wait on the first open (5 Dec 22:09): try 3 times
  const openApp = async () => {
    let n;
    for (let i = 1; i <= 3; i++) {
      n = await driver.act({ kind: "navigate", url: opts.url });
      if (n.ok) return;
      log(`opening the app took too long (${String(n.error?.message ?? "navigate failed").split("\n")[0]}); try ${i} of 3`);
      await sleep(5000);
    }
    throw new Error(`could not open ${opts.url}: ${n.error?.message ?? "navigate failed"}`);
  };
  await openApp();
  await sleep(8000); // a WebGL app needs a moment to draw its first screen
  // wait until the page answers before the first read: a busy 3D page can miss the first call
  await untilAnswers(look, { tries: 6, waitMs: 5000, onRetry: (i, e) => log(`the page is not answering yet (${String(e?.message ?? e).split("\n")[0]}); trying again`) });
  log(`page title: ${lastTitle || "(none)"}`);

  // D108e: keep a copy of the app's saved settings, clear them, and start the explore pass from the app's own defaults; every test run
  // starts from the copy again, so a setting that exploring changes shows as a finding below, not as 24 failed tests
  startCopy = await readSiteStorage(siteCdp, origin).catch(() => ({ local: {}, session: {}, cookies: [] }));
  await clearSiteStorage(siteCdp, origin);
  const startOver = async () => {
    await openApp();
  };
  await startOver();
  await sleep(8000);
  await untilAnswers(look, { tries: 6, waitMs: 5000, onRetry: (i, e) => log(`the page is not answering yet (${String(e?.message ?? e).split("\n")[0]}); trying again`) });
  const baseline = await readSiteStorage(siteCdp, origin).catch(() => undefined);
  log(`saved settings copied (${Object.keys(startCopy.local).length} in local storage, ${Object.keys(startCopy.session).length} in session storage, ${startCopy.cookies.length} cookies) and cleared`);

  if (opts.agent) {
    // D108f: the real session with the agent's own turn, through the node's own parts (agent-runtime tools and host, aux-node learn wiring,
    // explore_chat): the agent looks around, then Kheira's pass, then one test run per skill. See agent-run.mjs.
    const { runAgentExplore } = await import("./agent-run.mjs");
    const t0 = Date.now();
    const ar = await runAgentExplore({ imp, auxRoot, pane: { page, driver }, paneId, origin, url: opts.url, minutes: opts.minutes, outDir: opts.out, key: agentKey, tokenCap: opts.tokenCap, provider: opts.agentProvider, model: opts.agentModel, baseUrl: opts.agentBaseUrl, log, title: () => lastTitle });
    const tok = ar.agent.tokens;
    log(`the session ended after ${Math.round((Date.now() - t0) / 1000)} s: ${ar.skills.length} skills; the agent used ${tok.total} of ${tok.cap} tokens in ${ar.agent.modelCalls} model calls and ${ar.agent.toolCalls} tool calls`);
    const afterStore = await readSiteStorage(siteCdp, origin).catch(() => undefined);
    const changed = baseline && afterStore ? storageChanges(baseline, afterStore) : [];
    log(changed.length > 0 ? `FINDING: exploring changed the app's saved settings: ${changed.join(", ")}` : "exploring left the app's saved settings as they were");
    writeFileSync(join(opts.out, "skills.json"), `${JSON.stringify({ skills: ar.skills }, null, 1)}\n`);
    const answerKey = JSON.parse(readFileSync(join(here, "answer-key.json"), "utf8"));
    const agentScore = scoreSkills(ar.skills, answerKey);
    const agentResult = {
      ...agentScore,
      run: { url: opts.url, minutes: opts.minutes, commit: opts.commit ?? "", label: opts.label ?? "", mode: "agent", tried: ar.tried, untried: ar.untried, settingsChanged: changed, agent: ar.agent, closing: ar.closing, notWired: ["the owner's own typed words (the bench asks the plain \"explore the app for N minutes\")"] },
    };
    writeFileSync(join(opts.out, "result.json"), `${JSON.stringify(agentResult, null, 1)}\n`);
    log(agentScore.line);
    console.log(exploreScoreLine({ ...agentScore, tried: ar.tried }));
    console.log(`EXPLORE_TOKENS used=${tok.total} cap=${tok.cap} capHit=${tok.capHit}`);
    await finish(0);
  }

  // D110a: --runs N runs the exploring pass N times on this copy, keeping the explore skill between the runs (a file-backed port in --out)
  const multi = opts.runs > 1;
  const xport = fileExplorePort(join(opts.out, "explore"));
  const known = new Map();
  const appId = { name: lastTitle || "app", origin };
  const runOnce = async (run) => {
    const loaded = multi ? await loadExplore(xport, appId, new Date().toISOString()) : undefined;
    const seed = await collectSeed(cdpSeedProbe(page, origin), { now: Date.now });
    log(`seed list: ${seed.items.length} items`);
    sessionId = (await service.start({ name: "Explore the app", pane_id: paneId })).id; // a session needs a name (cleanName refuses "")

    // the objective pass: the same save path as the explore session (an objective found again updates its skill)
    // where the time goes (measure only): how often and how long each kind of call to the page took, so the rest is waiting inside Kheira's pass
    const prof = {};
    const timed = (key, fn) => async (...a) => {
      const t = Date.now();
      try {
        return await fn(...a);
      } finally {
        const p = (prof[key] ??= { n: 0, ms: 0 });
        p.n++;
        p.ms += Date.now() - t;
      }
    };
    const objectives = {
      look: timed("look", look),
      act: async (a) => timed(`act:${a.kind}`, act)(a),
      save: timed("save", async (name, goal) => {
        const r = await service.cut(sessionId, name, goal);
        return { name: r.skill.name, updated: r.updated === true };
      }),
      drop: timed("drop", () => service.drop(sessionId)),
    };
    // D108h: the same tool client and read capture the live explore session uses (wireExploreReach in wire_learn.ts): the app's own tools
    // through the page with no sign-in, and the data calls seen while exploring as read operations
    const liveCalls = [];
    const capture = new NetCapture(page, { origin, now: Date.now, onCall: (c) => liveCalls.push(c) });
    await capture.start().catch((e) => log(`could not listen to the app's data calls (${String(e?.message ?? e).split("\n")[0]})`));
    // the live node's tool client for a pane (the page's own fetch, no sign-in), for exploring and, through setTools, for the test runs
    // D108k: the one call that tests a command skill gets the test run's time, not the 6 s of a look-up while exploring
    let callTimeout;
    const tools = wireBenchTools(service, () => toolClient(origin, cdpToolFetch(page, origin), callTimeout ? { timeoutMs: callTimeout } : {}));
    wireExploreReach(objectives, {
      app: { name: lastTitle || "app", origin },
      sessionId,
      toolClient: tools.client,
      seed: () => seed,
      page,
      live: () => ({ calls: liveCalls, steps: [] }),
    });
    const limitMs = Math.round(opts.minutes * 60_000);
    log(`exploring for ${opts.minutes} min`);
    const t0 = Date.now();
    const plan = multi ? new ExplorePlan(loaded.journal, loaded.method, { build: appBuild(seed), now: Date.now(), known: new Map(known) }) : undefined;
    const res = await exploreObjectives({ seed, features, surface: objectives, limitMs, now: Date.now, ...(plan ? { plan } : {}) });
    log(`explore pass ended after ${Math.round((Date.now() - t0) / 1000)} s: saved ${res.saved.length}, skipped ${res.skipped.length}, features tried ${res.tried}, still waiting ${res.untried}, time up ${res.timeUp}`);
    log(`time in the page, by call: ${Object.entries(prof).map(([k, v]) => `${k} ${v.n}x ${Math.round(v.ms / 1000)}s`).join("; ")} (of ${Math.round((Date.now() - t0) / 1000)} s; the rest is Kheira waiting for the page to settle)`);
    await service.stop(sessionId, false).catch(() => undefined);
    await capture.stop().catch(() => undefined);
    // a browser that went away mid-run would give a score that looks real and is not: fail plainly instead
    await page.send("Runtime.evaluate", { expression: "1" }).catch((e) => {
      throw new Error(`the browser stopped answering while exploring, so there is no score (${String(e?.message ?? e).split("\n")[0]})`);
    });
    const toolLog = tools.log.explore;
    log(`app tool calls: ${toolLog.length}${toolLog.length ? ` (${[...new Set(toolLog.map((x) => x.split(": ")[1]))].slice(0, 6).join("; ")})` : ""}; data calls seen: ${liveCalls.length}`);
    // D108h: the reads seen while exploring are KEPT, by the same step the live session runs at its end (keepExploredReads): each is checked
    // once in the page and the working ones are saved as the app's driver skill. The bench has no change check, so it adopts them into --out.
    const opsDir = join(opts.out, "ops-skills");
    let keptReads = { kept: [], total: 0 };
    if (liveCalls.length > 0) {
      try {
        keptReads = await keepExploredReads({ sessionId, paneId, app: { name: lastTitle || "app", origin }, calls: liveCalls, steps: [], page: () => page, skillsDir: opsDir, propose: keptReadProposer(opsDir), paceMs: 200 });
      } catch (e) {
        log(`could not keep the data calls as read operations (${String(e?.message ?? e).split("\n")[0]})`);
      }
    }
    log(`read operations kept: ${keptReads.kept.length} of ${keptReads.total}${keptReads.kept.length ? ` (${keptReads.kept.slice(0, 8).map((k) => k.title).join("; ")})` : ""}${keptReads.saveFailed ? "; saving them did not work" : ""}`);
    // D108e: what exploring changed in the app's saved settings is a finding (names only)
    const afterStore = await readSiteStorage(siteCdp, origin).catch(() => undefined);
    const settingsChanged = baseline && afterStore ? storageChanges(baseline, afterStore) : [];
    log(settingsChanged.length > 0 ? `FINDING: exploring changed the app's saved settings: ${settingsChanged.join(", ")}` : "exploring left the app's saved settings as they were");

    // one test run per saved skill
    const all = await service.listWithData();
    log(`saved skills: ${all.length}; one test run each`);
    tools.testing();
    let n = 0;
    const testNotes = [];
    // a skill exploring saved through a read (not a tool, not the screen) counts as one
    const rows = all.map((s) => ({ id: s.info.id, data: s.data, skill: withReads([scorerSkill(s)], res.coverage ?? [])[0] }));
    // D108k: a skill whose first way is an app command or a kept read is not click-tested: it is called once, below
    const byCall = new Set(rows.filter((r) => judgedByCall({ ...r.skill, command: commandOf(r.data, seed, { skillName: r.skill.name, coverage: res.coverage ?? [] }) })).map((r) => r.id));
    for (const s of all) {
      n++;
      if (byCall.has(s.info.id)) continue;
      try {
        // D108e: the app's saved settings as they were before exploring, and the app's start address
        await startOver().catch(() => undefined);
        await resetSiteStorage(siteCdp, origin, startCopy);
        await startOver();
        await sleep(3000);
        const t = await service.verify(s.info.id, paneId, { limitMs: opts.testMs });
        log(`test ${n}/${all.length} ${t.status}: ${s.info.name}${t.status === "working" ? "" : ` (${String(t.reason ?? "").slice(0, 200)})`}`);
        testNotes.push({ skill: s.info.name, status: t.status, ...(t.status === "working" ? {} : { reason: String(t.reason ?? "").slice(0, 300), start: s.data?.start_url, steps: (s.data?.steps ?? []).map((x) => `${x.kind}:${x.target?.name ?? x.url ?? x.key ?? ""}`) }) });
      } catch (e) {
        log(`test ${n}/${all.length} not run: ${s.info.name} (${e?.message ?? e})`);
      }
    }
    const tested = new Map((await service.listWithData()).map((s) => [s.info.id, withReads([scorerSkill(s)], res.coverage ?? [])[0]]));
    callTimeout = opts.testMs;
    const final = await testCommands(rows.map((r) => ({ skill: tested.get(r.id) ?? r.skill, data: r.data })), {
      seed,
      coverage: res.coverage ?? [],
      client: tools.client(),
      runTool: runToolWay,
      read: objectives.read,
      // each call from the app's start page (a click test may have left it elsewhere)
      before: () => startOver().then(() => sleep(3000)).catch(() => undefined),
      log,
    });
    writeFileSync(join(opts.out, "skills.json"), `${JSON.stringify({ skills: final }, null, 1)}\n`);
    const key = JSON.parse(readFileSync(join(here, "answer-key.json"), "utf8"));
    const score = scoreSkills(final, key);
    const via = viaCounts(final, keptReads.kept);
    score.via = via;
    // D110a: the explore skill keeps this run (journal, method review), and the next run reads it back
    let continued;
    if (multi) {
      const tests = final.map((x) => ({ title: x.name, status: x.test?.status ?? "untested", words: String(x.test?.reason ?? "") }));
      const saved = await saveRun(xport, appId, loaded, { trail: res.trail ?? [], tests, build: appBuild(seed), nowIso: new Date().toISOString() });
      continued = continuedLine(continuedFrom(plan, res.trail ?? [], saved), appId.name);
      for (const [k, v] of knownFromSkills(final, itemKey)) known.set(k, v);
      log(continued);
    }
    const result = {
      ...score,
      run: { url: opts.url, minutes: opts.minutes, commit: opts.commit ?? "", label: opts.label ?? "", ...(multi ? { runNumber: run, continued, pressesOnCovered: pressesOnCovered(res.trail) } : {}), seedItems: seed.items.length, tried: res.tried, untried: res.untried, testNotes, timeInPage: prof, savedSteps: all.map((s) => ({ skill: s.info.name, start: s.data?.start_url, steps: (s.data?.steps ?? []).map((x) => `${x.kind}:${x.target?.name ?? x.url ?? x.key ?? ""}`) })), saved: res.saved.length, updatedSkills: res.updated.length, skipped: res.skipped.length, settingsChanged, refusedActs: refused, timeUp: res.timeUp, message: res.message ?? "", coverage: res.coverage ?? [], toolCalls: toolLog, testToolCalls: tools.log.test, dataCallsSeen: liveCalls.length, keptReads: { kept: keptReads.kept.map((k) => k.name), total: keptReads.total, saveFailed: keptReads.saveFailed === true }, coverageVia: (res.coverage ?? []).reduce((m, c) => ((m[c.via ?? c.status] = (m[c.via ?? c.status] ?? 0) + 1), m), {}), notWired: ["the agent's free-roam turn"] },
    };
    log(score.line);
    const printed = exploreScoreLine({ ...score, tried: res.tried, ...(multi ? { run, pressesOnCovered: pressesOnCovered(res.trail), continued } : {}) });
    console.log(printed);
    return result;
  };
  let last;
  const allRuns = [];
  for (let run = 1; run <= opts.runs; run++) {
    if (run > 1) {
      // the same copy of the app again: its saved settings cleared (as for run 1), the app opened afresh; the explore skill and the saved skills stay
      log(`run ${run} of ${opts.runs}: the app's saved settings cleared again; the explore skill and the saved skills are kept`);
      await clearSiteStorage(siteCdp, origin);
      await startOver();
      await sleep(8000);
      await untilAnswers(look, { tries: 6, waitMs: 5000, onRetry: (i, e) => log(`the page is not answering yet (${String(e?.message ?? e).split("\n")[0]}); trying again`) });
    }
    last = await runOnce(run);
    allRuns.push(last);
  }
  if (multi) last = { ...last, runs: allRuns.map((r, i) => ({ run: i + 1, covers: r.covers, working: r.working, tried: r.run.tried, untried: r.run.untried, pressesOnCovered: r.run.pressesOnCovered, continued: r.run.continued, via: r.via, line: r.line })) };
  writeFileSync(join(opts.out, "result.json"), `${JSON.stringify(last, null, 1)}\n`);
  await finish(0);
} catch (e) {
  console.log(`EXPLORE_SCORE failed: ${String(e?.message ?? e).split("\n")[0]}`);
  await finish(1);
}
