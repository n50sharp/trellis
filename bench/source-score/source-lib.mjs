// R134 SRC-4 (docs/design/2026-12-06-r134-use-source-code.md section 6.1 and card 8 of section 7): helpers of the source bench SC1-SC13.
// A "Kheira" here is one page that answers the routes of Agent Chat and the skills list (a real node, or the bench host of host.mjs).
// Every route the bench can call is listed ONCE in ROUTES, so a live run that finds a route named differently has one place to fix.
//
// Reuse: bench/share-test/share-lib.mjs (the Machine class, pollUntil, route list, summary line: copied in shape, not imported, so the two
// benches stay separate folders) and bench/explore-score/score-lib.mjs (scoreSkills, imported by cases.mjs). Hermes and pi: nothing fits
// here (searched tools/ and agent/ for a bench or poll helper and pi's dist for "wait until": Hermes tests are single-process Python and
// pi has no scoring). Only fetch, no product import (see test/no-product-import.test.mjs); host.mjs is the one file that imports auxiliary/.

/** @typedef {{status:number, json:any, text:string, ms:number}} Reply */

/**
 * Real routes (read on main at ca970890): mission/src/minionui/ui.ts (assist), mission/src/assist/learn_review.ts (review card),
 * mission/src/learn/http.ts (skills, replay). The "hook" routes are only in the bench host (host.mjs): a real node has none, and a case that
 * needs one and gets 404 is reported SKIP, never pass.
 */
export const ROUTES = {
  assist: () => ["POST", "/mission/api/assist"],
  history: () => ["GET", "/mission/api/assist"],
  approval: () => ["POST", "/mission/api/assist/approval"],
  reviews: () => ["GET", "/mission/api/assist/learn-reviews"],
  review: () => ["POST", "/mission/api/assist/learn-review"],
  skills: () => ["GET", "/mission/api/learn/skills"],
  skill: (id) => ["GET", `/mission/api/learn/skills/${id}`],
  replay: (id) => ["POST", `/mission/api/learn/skills/${id}/replay`],
  // bench host only
  hookApp: () => ["POST", "/mission/api/learn/source-test/app"],
  hookSkills: () => ["GET", "/mission/api/learn/source-test/skills"],
  hookState: () => ["GET", "/mission/api/learn/source-test/state"],
  hookReset: () => ["POST", "/mission/api/learn/source-test/reset"],
};
export const HOOK_NAMES = Object.keys(ROUTES).filter((k) => k.startsWith("hook"));
export const OWNER_HEADER = { "trellis-login": "1" };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** "/mission/api/learn/skills/learned-x-y/replay" -> "/mission/api/learn/skills/<id>/replay": how a call is listed. */
export const shape = (method, path) => `${method} ${path.replace(/\/skills\/[^/?]+/, "/skills/<id>")}`;

export class Kheira {
  /** @param {string} base page address; @param {{fetch?: typeof fetch, timeoutMs?: number, log?: Array<{method:string,path:string}>}} [o] */
  constructor(base, o = {}) {
    this.base = base.replace(/\/+$/, "");
    this.fetch = o.fetch ?? globalThis.fetch;
    this.timeoutMs = o.timeoutMs ?? 120_000;
    this.log = o.log ?? [];
  }

  /** @returns {Promise<Reply>} never throws: a network failure is status 0 with the reason in text */
  async call(route, body, { timeoutMs } = {}) {
    const [method, path] = route;
    this.log.push({ method, path });
    const t0 = Date.now();
    try {
      const res = await this.fetch(this.base + path, {
        method,
        headers: { ...OWNER_HEADER, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, json, text, ms: Date.now() - t0 };
    } catch (e) {
      return { status: 0, json: null, text: String(e?.message ?? e), ms: Date.now() - t0 };
    }
  }

  async skills() {
    const r = await this.call(ROUTES.skills());
    return { ok: r.status === 200, skills: Array.isArray(r.json?.skills) ? r.json.skills : [], reply: r };
  }

  /** Pending approval cards in the chat history: [{id, what}] (same reading as ~/trellis-demo/e2e-effibit01.py pending_approvals). */
  async approvals() {
    const r = await this.call(ROUTES.history());
    const msgs = Array.isArray(r.json?.messages) ? r.json.messages : [];
    return msgs.flatMap((m) => (m?.approval && m.approval.state === "pending" ? [{ id: m.approval.request_id ?? m.approval.id ?? m.msg_id, what: String(m.approval.what ?? m.text ?? "") }] : []));
  }

  async decide(requestId, decision) {
    return this.call(ROUTES.approval(), { request_id: requestId, decision });
  }

  /** Review cards (newest last) as the chat lists them. */
  async reviews() {
    const r = await this.call(ROUTES.reviews());
    return (Array.isArray(r.json?.messages) ? r.json.messages : []).map((m) => m.review).filter(Boolean);
  }

  async hook(route, body) {
    const r = await this.call(route, body);
    return { ...r, missing: isMissingRoute(r) };
  }
}

/** A hook route that is not in the build answers 404 (or 405): the case is skipped, not failed. */
export const isMissingRoute = (r) => r.status === 404 || r.status === 405;

/** Asks `fn` again and again until it returns something truthy or the time is up. @returns {Promise<{value:any, waitedMs:number}|null>} null = time ran out */
export async function pollUntil(fn, { timeoutMs, everyMs = 1_000, now = Date.now, wait = sleep }) {
  const t0 = now();
  for (;;) {
    const value = await fn();
    if (value) return { value, waitedMs: now() - t0 };
    if (now() - t0 + everyMs > timeoutMs) return null;
    await wait(everyMs);
  }
}

/** The words Kheira answers a "use source code" turn with (the field the page names `say`; `text` and `reply` are accepted too). */
export const sayOf = (r) => String(r?.json?.say ?? r?.json?.text ?? r?.json?.reply ?? r?.json?.message ?? (typeof r?.json === "string" ? r.json : r?.text ?? ""));

/**
 * The owner flow of design section 2 as one helper: say the words, approve the ONE card (or decline it), read the plain line, find the
 * review card, and (with save) press Save. Never throws.
 * @returns {Promise<{said:string, ms:number, approvalSeen:boolean, approvals:number, review:any, saved:any, error?:string}>}
 */
export async function useSource(k, folder, { approve = true, save = true, session = "bench", waitApprovalMs = 60_000, everyMs = 500, wait = sleep, now = Date.now, extra = "" } = {}) {
  const t0 = now();
  const said = k.call(ROUTES.assist(), { text: `use source code ${folder.includes(" ") ? `"${folder}"` : folder}${extra}`, session_id: session });
  let seen = 0;
  let decided = false;
  let done = false;
  said.then(() => { done = true; });
  while (!done && now() - t0 < waitApprovalMs + 600_000) {
    const pend = await k.approvals();
    const mine = pend.find((p) => /source|code/i.test(p.what));
    if (mine && !decided) {
      seen++;
      decided = true;
      await k.decide(mine.id, approve ? "approve" : "deny");
    }
    if (done) break;
    await Promise.race([said, wait(everyMs)]);
  }
  const reply = await said;
  const text = sayOf(reply);
  const out = { said: text, ms: now() - t0, approvalSeen: seen > 0, approvals: seen, review: null, saved: null, ...(reply.status === 200 ? {} : { error: `assist answered ${reply.status}: ${reply.text.slice(0, 120)}` }) };
  if (!approve || !/From the code|The list is on the card/i.test(text)) return out;
  const cards = await k.reviews();
  const open = [...cards].reverse().find((c) => c.state === "open");
  out.review = open ?? null;
  if (open && save) out.saved = (await k.call(ROUTES.review(), { review_id: open.id, action: "save" })).json?.review ?? null;
  return out;
}

/** Strings from `needles` found (as text) in any of the named haystacks: [{needle, where}]. A needle is reported by index, never as a value. */
export function findNeedles(needles, haystacks) {
  const hits = [];
  for (const [where, hay] of Object.entries(haystacks)) {
    const text = typeof hay === "string" ? hay : JSON.stringify(hay ?? "");
    needles.forEach((n, i) => { if (n && text.includes(n)) hits.push({ needle: `needle#${i + 1}`, where }); });
  }
  return hits;
}

/** A short random tag so a rerun never meets the folders of an earlier run. */
export const runTag = (rand = Math.random) => Math.floor(rand() * 36 ** 5).toString(36).padStart(5, "0");

/** SC1..SC13 in the order the release rule of design section 6.2 names. */
export const MUST_PASS = ["SC1", "SC2", "SC3", "SC4", "SC5", "SC6", "SC7", "SC8", "SC9", "SC11"];
export function releaseCheck(results) {
  const missing = MUST_PASS.filter((id) => results.find((r) => r.id === id)?.verdict !== "pass");
  return { ok: missing.length === 0, missing };
}

/** SOURCE_SCORE covers=X working=Y: from SC1 (source skills only). When SC1 did not run: "failed: ..." plainly. */
export function scoreLine(results, { dry = false } = {}) {
  if (dry) return "SOURCE_SCORE plan only (dry run)";
  const sc1 = results.find((r) => r.id === "SC1");
  const d = sc1?.data;
  if (!d || typeof d.covers !== "number") return `SOURCE_SCORE failed: ${sc1 ? sc1.why : "SC1 did not run"}`;
  return `SOURCE_SCORE covers=${d.covers} working=${d.working} pass=${results.filter((r) => r.verdict === "pass").length}/${results.length}`;
}

/** SOURCE_TOKENS used=N: the model tokens the run used (null = not measured: the bench host makes no model call, and a real page does not report it). */
export function tokensLine(tokens) {
  return tokens === null || tokens === undefined ? "SOURCE_TOKENS used=0 measured=false" : `SOURCE_TOKENS used=${tokens} measured=true`;
}

/** Process ids below `root` (children, grandchildren ...) from one `ps -e -o pid=,ppid=` text. */
export function descendantsOf(root, psText) {
  const kids = new Map();
  for (const line of psText.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s*(.*)$/);
    if (m) kids.set(Number(m[2]), [...(kids.get(Number(m[2])) ?? []), { pid: Number(m[1]), name: m[3] }]);
  }
  const out = [];
  const walk = (p) => { for (const c of kids.get(p) ?? []) { out.push(c); walk(c.pid); } };
  walk(root);
  return out;
}
