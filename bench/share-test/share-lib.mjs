// R134 SHARE-4 / SHARE-5 (docs/design/2026-12-06-r134-use-source-code.md section 6.2): helpers of the sharing bench.
// Machine = one Kheira page reached over the private network with the owner header (design A4). Every route the bench can
// call is listed ONCE in ROUTES, so a live run that finds a route named differently has one place to fix. Everything else
// the bench does to a machine goes over ssh (node-ssh.mjs); the product has no bench-only route (SHARE-5, v1.0.8).
//
// Reuse: none from Hermes or pi (searched tools/ and agent/ for skills_sync/skills_hub tests, and pi's dist, for a "wait until
// it shows up on the other machine" helper: Hermes tests are single-process Python and pi has no sharing). The poll loop is the
// same shape as bench/explore-score/connect.mjs waits. Only fetch, no product import (see test/scripts.test.mjs).

/** @typedef {{status:number, json:any, text:string, ms:number}} Reply */

export const SHARE_MAX_BYTES = 256 * 1024; // the same cap as mission/src/learn/share_pack.ts SHARE_MAX_BYTES (checked by a test)

/**
 * Real routes the product already has (read in auxiliary/packages/mission/src/learn/http.ts, assist/api.ts, assist/approvals.ts and
 * aux-node/src/minion_pages.ts; the explore message is the one /home/ngom/trellis-demo/e2e-effibit01.py sends).
 */
export const ROUTES = {
  skills: () => ["GET", "/mission/api/learn/skills"],
  skill: (id) => ["GET", `/mission/api/learn/skills/${id}`],
  replay: (id) => ["POST", `/mission/api/learn/skills/${id}/replay`],
  remove: (id, scope) => ["DELETE", `/mission/api/learn/skills/${id}?scope=${scope}`],
  panes: () => ["GET", "/mission/api/minion/panes"],
  assist: () => ["GET", "/mission/api/assist"],
  assistSay: () => ["POST", "/mission/api/assist"],
  assistApproval: () => ["POST", "/mission/api/assist/approval"],
};

export const OWNER_HEADER = { "trellis-login": "1" };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** "/mission/api/learn/skills/learned-x-y/replay" -> "/mission/api/learn/skills/<id>/replay": how a call is listed. */
export function shape(method, path) {
  const p = path.replace(/\/skills\/[^/?]+/, "/skills/<id>").replace(/\?scope=\w+/, "?scope=<scope>");
  return `${method} ${p}`;
}

export class Machine {
  /**
   * @param {string} name   plain name shown in results (ryzen, effibit01)
   * @param {string} base   page address without a trailing slash
   * @param {{fetch?: typeof fetch, timeoutMs?: number, log?: Array<{machine:string, method:string, path:string}>}} [o]
   */
  constructor(name, base, o = {}) {
    this.name = name;
    this.base = base.replace(/\/+$/, "");
    this.fetch = o.fetch ?? globalThis.fetch;
    this.timeoutMs = o.timeoutMs ?? 30_000;
    this.log = o.log ?? [];
  }

  /** @returns {Promise<Reply>} never throws: a network failure is status 0 with the reason in text */
  async call(route, body, { timeoutMs } = {}) {
    const [method, path] = route;
    this.log.push({ machine: this.name, method, path });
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

  /** The open pages (tabs) of this machine's own page. */
  async panes() {
    const r = await this.call(ROUTES.panes());
    return Array.isArray(r.json?.panes) ? r.json.panes : [];
  }

  async skills() {
    const r = await this.call(ROUTES.skills());
    return { ok: r.status === 200, skills: Array.isArray(r.json?.skills) ? r.json.skills : [], waiting: Array.isArray(r.json?.waiting) ? r.json.waiting : [], reply: r };
  }
}

/**
 * Asks `fn` again and again until it returns something truthy or the time is up.
 * @returns {Promise<{value:any, waitedMs:number}|null>} null = time ran out
 */
export async function pollUntil(fn, { timeoutMs, everyMs = 5_000, now = Date.now, wait = sleep }) {
  const t0 = now();
  for (;;) {
    const value = await fn();
    if (value) return { value, waitedMs: now() - t0 };
    if (now() - t0 + everyMs > timeoutMs) return null;
    await wait(everyMs);
  }
}

/** The row for a skill by its shared identity (uid) or, when the list has none yet, by its name. */
export function findSkill(list, { uid, name }) {
  return list.find((s) => (uid && s.uid === uid) || (name && (s.name === name || s.title?.endsWith(`: ${name}`)))) ?? null;
}

export const statusOf = (s) => s?.test?.status ?? "untested";

/** "ryzen" matches "ryzen", "RYZEN-PC", "trellis-overlord-ryzen": a machine name as the realm prints it. */
export const sameMachine = (madeOn, name) => typeof madeOn === "string" && madeOn.toLowerCase().includes(name.toLowerCase());

/** A short random tag so a rerun never meets the skills of an earlier run. */
export function runTag(rand = Math.random) {
  return Math.floor(rand() * 36 ** 5).toString(36).padStart(5, "0");
}

/** SHARE_TEST pass=N/M, the last line of every run. */
export function summaryLine(results, { dry = false } = {}) {
  const pass = results.filter((r) => r.verdict === "pass").length;
  return `SHARE_TEST pass=${pass}/${results.length}${dry ? " (dry run: nothing was called)" : ""}`;
}

/**
 * The release rule of design section 6.2: SH1-SH3, SH6, SH7, SH9 and SH11 must pass; the rest pass or carry a named follow-up.
 * @returns {{ok:boolean, missing:string[]}}
 */
export const MUST_PASS = ["SH1", "SH2", "SH3", "SH6", "SH7", "SH9", "SH11"];
export function releaseCheck(results) {
  const missing = MUST_PASS.filter((id) => results.find((r) => r.id === id)?.verdict !== "pass");
  return { ok: missing.length === 0, missing };
}
