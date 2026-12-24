// R134 SRC-4: the BENCH HOST. A small HTTP server that mounts Kheira's own "use source code" parts on the real route names, so the SC cases
// run on Ryzen without Kheira's install there (the card forbids that) and without a model:
//   product code used as it is: mission/src/assist/source_chat.ts (createSourceChat, createSourceReviews: matcher, ONE approval card, review
//   card, Save), assist/learn_review.ts (handleLearnReviewHttp: the card's two routes), learn/http.ts (handleLearnHttp: skills list, replay),
//   learn/service.ts (LearnService), learn/tool_way.ts (toolClient), learn/seed.ts (collectSeed), learn/source/** (reader and skill maker, via
//   source_chat.ts), pane/src/driver/* (PaneDriver, when a Chrome is connected).
//   bench stand-ins (NOT product): the assist routes (POST/GET /mission/api/assist, POST .../approval: the real ones live in minionui/ui.ts
//   and need a whole node), the approval list, and the hook routes /mission/api/learn/source-test/{app,state,reset}.
// The node's own wiring (aux-node/src/wire_source_chat.ts createNodeSourceChat) is NOT used: it passes no audit and no progress line to the
// chat, so no source_* ledger event would exist; this host passes both, so SC4 can read the ledger. (A finding: see README "Findings".)
// Reuse: bench/explore-score/run-explore.mjs (the pane controller and LearnService wiring, copied in shape: fileSkillStore, PaneDriver,
// cdpToolFetch, collectSeed) and explore-lib.mjs fileSkillStore (imported). Hermes/pi: nothing fits (no HTTP chat host there).
// Imports auxiliary/ on purpose; nothing in auxiliary/ names this folder (test/no-product-import.test.mjs).
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fileSkillStore, scorerSkill } from "../explore-score/explore-lib.mjs";

const sha = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 12);
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}...` : s);

/** A plain fetch with no sign-in, shaped like the product's ToolFetch; every call is kept in `egress` (url, method, a cut of the body). */
export function nodeToolFetch(egress) {
  return async (url, init = {}) => {
    egress.push({ url, method: init.method ?? "GET", body: cut(String(init.body ?? ""), 2000) });
    try {
      const res = await fetch(url, { method: init.method ?? "GET", headers: init.headers, body: init.body, credentials: "omit", redirect: "manual", signal: AbortSignal.timeout(20_000) });
      const text = await res.text();
      return { status: res.status, text: text.slice(0, 2_000_000), headers: Object.fromEntries(res.headers.entries()) };
    } catch {
      return undefined;
    }
  };
}

/**
 * @param {{auxRoot:string, stateDir:string, port?:number, host?:string, machine?:string, apps:Record<string,{url:string,title:string}>,
 *          page?:any, log?:(m:string)=>void}} o
 */
export async function startHost(o) {
  const imp = (rel) => import(pathToFileURL(path.join(o.auxRoot, rel)).href);
  const log = o.log ?? (() => {});
  const machine = o.machine ?? "bench-host";
  const [{ LearnService }, { handleLearnHttp }, { toolClient }, { collectSeed }, { createSourceChat, createSourceReviews }, { handleLearnReviewHttp }, { learnPanePort }, { vocabFileStore }] = await Promise.all([
    imp("mission/src/learn/service.ts"), imp("mission/src/learn/http.ts"), imp("mission/src/learn/tool_way.ts"), imp("mission/src/learn/seed.ts"),
    imp("mission/src/assist/source_chat.ts"), imp("mission/src/assist/learn_review.ts"), imp("aux-node/src/wire_learn.ts"), imp("mission/src/learn/vocab.ts"),
  ]);
  const page = o.page ?? null;
  const cdp = page ? await imp("pane/src/driver/seed_probe.ts") : null;
  const driverMod = page ? await imp("pane/src/driver/actions.ts") : null;

  const skillsDir = path.join(o.stateDir, "skills");
  fs.mkdirSync(skillsDir, { recursive: true });
  // the skills store: files in skillsDir (SKILL.md per skill, references/ beside it); reset() empties it between cases
  let inner = fileSkillStore(skillsDir);
  const store = {
    create: (...a) => inner.create(...a),
    list: () => inner.list(),
    patch: (...a) => inner.patch(...a),
    async archive(id) { await inner.archive(id); fs.rmSync(path.join(skillsDir, id), { recursive: true, force: true }); },
    writeFile: (...a) => inner.writeFile(...a),
  };
  const ledger = [];
  const egress = [];
  const note = (kind, payload) => ledger.push({ at: new Date().toISOString(), kind, ...payload });
  const vocabDir = path.join(o.stateDir, "vocab");
  fs.mkdirSync(vocabDir, { recursive: true });
  const vocab = vocabFileStore(vocabDir);
  let svc;
  const mkService = () => {
    svc = new LearnService({ panes: learnPanePort(ctl), store, settleMs: 300, audit: (what, d) => note(`learn_${what}`, { names: Object.keys(d ?? {}) }), vocab });
    svc.setTools({
      client: (origin) => toolClient(origin, page ? withEgress(cdp.cdpToolFetch(page, origin), egress) : nodeToolFetch(egress)),
      approve: (ask) => askOwner(`Run "${ask.title}": ${ask.words}?`),
    });
  };

  // ---- the open app (one pane) ----
  let current = null; // { key, pane_id, url, title, origin }
  let peakRss = 0;
  const rssTimer = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 500);
  rssTimer.unref();
  let driver = null;
  const view = async () => {
    if (driver) return driver.snapshot();
    return { url: current?.url ?? "about:blank", title: current?.title ?? "", viewport: { w: 1440, h: 900 }, refs: [] };
  };
  const ctl = {
    list: () => (current ? [{ pane_id: current.pane_id, title: current.title, app: current.origin, url: current.url, owner_opened: true }] : []),
    get: (id) => (current && id === current.pane_id ? { app: current.origin, actor: { driver: { snapshot: view }, act: async (req) => (driver ? ((r) => ({ ok: r?.ok === true, summary: r?.ok ? "done" : (r?.error?.message ?? "did not work"), ...(r?.error ? { error: r.error } : {}) }))(await driver.act(req, { intent: "run learned skill" })) : { ok: false, summary: "this bench host has no browser, so a click or an address cannot be tried", error: { code: "E_ACT", message: "no browser on the bench host" } }) }, page: page ?? { send: async () => ({}) } } : undefined),
  };
  mkService();
  async function openApp(key) {
    if (key === "none") { current = null; driver = null; return true; }
    const a = o.apps[key];
    if (!a) return false;
    const u = new URL(a.url);
    current = { key, pane_id: `p-${key}`, url: a.url, title: a.title, origin: u.origin };
    driver = null;
    if (page) {
      driver = new driverMod.PaneDriver({ cdp: page, paneId: current.pane_id, leaseId: "lease-bench", currentUrl: "about:blank" });
      const n = await driver.act({ kind: "navigate", url: a.url });
      if (!n.ok) log(`could not open ${a.url} in the browser: ${n.error?.message ?? "navigate failed"}`);
    }
    return true;
  }

  // ---- approvals (bench stand-in for the node's approval card list) ----
  const approvals = new Map();
  const messages = [];
  let seq = 0;
  function askOwner(what) {
    const id = `bench-approval-${++seq}`;
    return new Promise((resolve) => {
      approvals.set(id, { resolve });
      messages.push({ msg_id: id, role: "agent", at: new Date().toISOString(), text: what, approval: { request_id: id, state: "pending", what } });
    });
  }
  const decide = (id, decision) => {
    const a = approvals.get(id);
    const m = messages.find((x) => x.approval?.request_id === id);
    if (!a || !m || m.approval.state !== "pending") return false;
    m.approval.state = decision === "approve" ? "approved" : "denied";
    approvals.delete(id);
    a.resolve(decision === "approve");
    return true;
  };

  // ---- the source chat: the product's own, with this host's live-app side ----
  const reviews = createSourceReviews({ audit: (kind, payload) => note(kind, payload) });
  const sourceHost = {
    panes: () => ctl.list(),
    async target(pane) {
      const origin = current.origin;
      const fetcher = page ? withEgress(cdp.cdpToolFetch(page, origin), egress) : nodeToolFetch(egress);
      const probe = page ? cdp.cdpSeedProbe(page, origin) : { origin, facts: async () => ({ url: current.url, scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] }), fetch: fetcher };
      const seed = await collectSeed(probe, { now: Date.now });
      const liveTools = seed.items.flatMap((i) => (i.tool?.via === "mcp" ? [i.tool.name] : []));
      return { app: { name: current.title, origin }, startUrl: current.url, seed, liveTools, make: { store, paneId: pane.pane_id, sessionId: `source-${Date.now().toString(36)}`, client: toolClient(origin, fetcher), panes: learnPanePort(ctl), vocab, now: () => Date.now(), settleMs: 300 } };
    },
  };
  const chat = createSourceChat({
    panes: () => sourceHost.panes(),
    machine,
    target: (pane, x) => sourceHost.target(pane, x),
    approve: (card) => askOwner(card.text),
    reviews,
    say: (session, line) => note("progress", { session, line: cut(line, 160) }),
    audit: (kind, payload) => note(kind, payload),
    intake: async (root) => {
      const { intakeRepo } = await imp("mission/src/learn/source/intake.ts");
      const r = await intakeRepo(root);
      // counts only: how many files were skipped by the deny list (the secret files), how big, how long
      note("source_intake", { ok: r.ok, files: r.stats?.totalFiles ?? 0, bytes: r.stats?.totalBytes ?? 0, skippedDeny: r.stats?.skippedDeny ?? 0, stopped: r.stoppedReason?.message ? true : false });
      return r;
    },
  });

  // ---- state for the hook ----
  const walk = (dir, rel = "") => {
    const out = [];
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) out.push(...walk(dir, r)); else out.push(r);
    }
    return out;
  };
  const state = () => {
    const files = fs.existsSync(skillsDir) ? walk(skillsDir) : [];
    const hashes = {};
    const half = [];
    for (const d of fs.existsSync(skillsDir) ? fs.readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : []) {
      const f = path.join(skillsDir, d, "SKILL.md");
      if (fs.existsSync(f)) hashes[d] = sha(fs.readFileSync(f, "utf8")); else half.push(d);
    }
    let text = "";
    for (const f of files) { try { const s = fs.statSync(path.join(skillsDir, f)); if (s.size < 1_000_000) text += `\n--- ${f}\n${fs.readFileSync(path.join(skillsDir, f), "utf8")}`; } catch { /* unreadable */ } }
    return { pid: process.pid, rss_mb: Math.round(Math.max(peakRss, process.memoryUsage().rss) / 1048576), machine, browser: page !== null, pane_id: current?.pane_id ?? null, app: current?.key ?? null,
      skill_files: files, skills_text: text, skill_hashes: hashes, half_folders: half, ledger, egress, model_tokens: null };
  };

  const send = (res, status, body) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  const readBody = async (req) => { const c = []; for await (const x of req) c.push(x); try { return JSON.parse(Buffer.concat(c).toString("utf8") || "{}"); } catch { return {}; } };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://bench.local");
    const p = url.pathname;
    try {
      if (p === "/mission/api/assist" && req.method === "GET") return send(res, 200, { messages });
      if (p === "/mission/api/assist" && req.method === "POST") {
        const b = await readBody(req);
        messages.push({ msg_id: `u-${++seq}`, role: "user", at: new Date().toISOString(), text: String(b.text ?? "") });
        const say = (await chat({ text: String(b.text ?? ""), session_id: String(b.session_id ?? "bench") })) ?? "This bench host only answers \"use source code <folder>\".";
        messages.push({ msg_id: `a-${++seq}`, role: "agent", at: new Date().toISOString(), text: say });
        return send(res, 200, { say, ok: true });
      }
      if (p === "/mission/api/assist/approval" && req.method === "POST") {
        const b = await readBody(req);
        return send(res, decide(String(b.request_id), b.decision === "approve" ? "approve" : "deny") ? 200 : 404, { ok: true });
      }
      if (p === "/mission/api/learn/source-test/app" && req.method === "POST") { const b = await readBody(req); return send(res, (await openApp(String(b.app))) ? 200 : 400, { ok: true, app: current?.key ?? null }); }
      if (p === "/mission/api/learn/source-test/skills" && req.method === "GET") {
        // the same row the explore bench scores (explore-lib scorerSkill: name, goal and done-check, test status), plus where the skill came from
        const all = await svc.listWithData();
        return send(res, 200, { skills: all.map((x) => ({ ...scorerSkill(x), made_by: x.info.made_by ?? null, uid: x.info.uid ?? null })) });
      }
      if (p === "/mission/api/learn/source-test/state" && req.method === "GET") return send(res, 200, state());
      if (p === "/mission/api/learn/source-test/reset" && req.method === "POST") {
        for (const [id] of approvals) decide(id, "deny");
        fs.rmSync(skillsDir, { recursive: true, force: true });
        fs.mkdirSync(skillsDir, { recursive: true });
        inner = fileSkillStore(skillsDir);
        ledger.length = 0; egress.length = 0; messages.length = 0; peakRss = process.memoryUsage().rss;
        mkService();
        return send(res, 200, { ok: true });
      }
      if (await handleLearnReviewHttp(reviews, req, res)) return;
      if (await handleLearnHttp(svc, req, res)) return;
      send(res, 404, { error: { code: "E_NOT_FOUND", message: "not found" } });
    } catch (e) {
      send(res, 500, { error: { code: "E_INTERNAL", message: String(e?.message ?? e).slice(0, 200) } });
    }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(o.port ?? 0, o.host ?? "127.0.0.1", resolve); });
  const port = server.address().port;
  return { url: `http://${o.host ?? "127.0.0.1"}:${port}`, port, close: () => { clearInterval(rssTimer); return new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }); } };
}

function withEgress(f, egress) {
  return async (url, init = {}) => { egress.push({ url, method: init.method ?? "GET", body: cut(String(init.body ?? ""), 2000) }); return f(url, init); };
}
