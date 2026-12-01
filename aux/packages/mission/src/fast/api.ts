// R76 (v0.11.2) fast path settings routes (card jevact; docs/fast-decisions.md). Owner's words (CHANGELOG R76): JEV "can help to select
// and execute it without much delay". These routes are how the owner turns the fast path off, to watch-only (shadow) or on.
//
//   GET  /mission/api/fast/settings -> {mode, readings, daily_cap_usd, agreement:{cases, agrees, model}, today:{decisions, avg_ms, cost_usd, fell_back}}
//   POST /mission/api/fast/settings {mode?, readings?, daily_cap_usd?} (owner login, trellis-login header) -> the same view
//
// These are THIS machine's settings: a minion keeps its own fast.json (set by the orchestrator). Mode "on" is refused until the
// watch-only numbers (fast-shadow.json) show at least 95% agreement over at least 50 cases for the jev model version in use now;
// the refusal is not an error: the mode becomes "shadow" and the answer says why in plain words (`refused`).
// Every change writes one `config_change` audit row (file, key, hashes, who); the values themselves are never put in the row.
import { createHash } from "node:crypto";
import type http from "node:http";

export const FAST_SETTINGS_PATH = "/mission/api/fast/settings";
/** Mode "on" needs at least this many watched cases for the jev model version in use ... */
export const FAST_ON_MIN_CASES = 50;
/** ... and at least this share of them where the fast pick matched what the big model did. */
export const FAST_ON_MIN_AGREEMENT = 0.95;
export const FAST_CAP_MAX_USD = 100;

export type FastModeName = "off" | "shadow" | "on";
export interface FastSettingsView {
  mode: FastModeName;
  readings: "off" | "reduced";
  daily_cap_usd: number;
}
export interface FastAgreement {
  cases: number;
  agrees: number;
  /** The jev model version these numbers belong to. */
  version: string;
}

/** Whether the numbers allow mode "on", and if not why, in plain words for the owner. */
export function agreementGate(a: FastAgreement | null | undefined, model?: string): { ok: boolean; why: string } {
  if (!a || a.cases <= 0) return { ok: false, why: `The fast path has not been watched yet. It needs at least ${FAST_ON_MIN_CASES} watched cases with ${Math.round(FAST_ON_MIN_AGREEMENT * 100)}% agreement before it may act, so it stays on watch-only.` };
  if (model && a.version && model !== a.version) return { ok: false, why: `The watched numbers are for ${a.version}, but ${model} is answering now. It has to be watched again before it may act, so it stays on watch-only.` };
  if (a.cases < FAST_ON_MIN_CASES) return { ok: false, why: `Only ${a.cases} of the ${FAST_ON_MIN_CASES} watched cases needed so far. It stays on watch-only until there are enough.` };
  const pct = Math.floor((a.agrees / a.cases) * 100);
  if (a.agrees / a.cases < FAST_ON_MIN_AGREEMENT) return { ok: false, why: `The fast path agreed with the full agent in ${pct}% of ${a.cases} cases; it needs ${Math.round(FAST_ON_MIN_AGREEMENT * 100)}%. It stays on watch-only.` };
  return { ok: true, why: "" };
}

export interface FastApiDeps {
  /** The owner's login from the front door's trellis-login header; null = nobody signed in. */
  owner: (req: http.IncomingMessage) => string | null;
  /** fast.json as it is now (never cached longer than a moment). */
  read: () => FastSettingsView;
  /** Writes the three settings to fast.json (other keys of the file are kept). */
  write: (next: FastSettingsView) => void | Promise<void>;
  /** The watch-only numbers (fast-shadow.json) or null. */
  agreement: () => FastAgreement | null;
  /** The jev model version that answered last (undefined before the first answer). */
  model?: () => string | undefined;
  /** Today's counters (fast_today.json). */
  today: () => { decisions: number; avgMs: number; costUsd: number; fellBack: number };
  /** The audit row. */
  audit: (kind: string, payload: Record<string, unknown>) => unknown | Promise<unknown>;
}

function json(res: http.ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
  return true;
}

const bad = (message: string) => ({ error: { code: "E_BAD_REQUEST", message } });
const hash = (s: FastSettingsView): string => createHash("sha256").update(JSON.stringify([s.mode, s.readings, s.daily_cap_usd])).digest("hex");

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    n += b.length;
    if (n > 16_000) return null;
    chunks.push(b);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function fastView(deps: FastApiDeps): Record<string, unknown> {
  const s = deps.read();
  const a = deps.agreement();
  const t = deps.today();
  return {
    mode: s.mode,
    readings: s.readings,
    daily_cap_usd: s.daily_cap_usd,
    agreement: { cases: a?.cases ?? 0, agrees: a?.agrees ?? 0, model: a?.version ?? deps.model?.() ?? "" },
    today: { decisions: t.decisions, avg_ms: t.avgMs, cost_usd: t.costUsd, fell_back: t.fellBack },
  };
}

export async function handleFast(deps: FastApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  if (url.pathname !== FAST_SETTINGS_PATH) return false;
  try {
    if (req.method === "GET") return json(res, 200, fastView(deps));
    if (req.method !== "POST") return json(res, 405, bad("method not allowed"));
    const login = deps.owner(req);
    if (!login) return json(res, 401, { error: { code: "E_UNAUTHENTICATED", message: "no owner login" } });
    const b = await readBody(req);
    if (!b) return json(res, 400, bad("send a small JSON object"));
    const old = deps.read();
    const next: FastSettingsView = { ...old };
    if (b["mode"] !== undefined) {
      if (b["mode"] !== "off" && b["mode"] !== "shadow" && b["mode"] !== "on") return json(res, 400, bad("mode must be off, shadow or on"));
      next.mode = b["mode"];
    }
    if (b["readings"] !== undefined) {
      if (b["readings"] !== "off" && b["readings"] !== "reduced") return json(res, 400, bad("readings must be off or reduced"));
      next.readings = b["readings"];
    }
    if (b["daily_cap_usd"] !== undefined) {
      const c = b["daily_cap_usd"];
      if (typeof c !== "number" || !Number.isFinite(c) || c <= 0 || c > FAST_CAP_MAX_USD) return json(res, 400, bad(`daily_cap_usd must be a number above 0 and at most ${FAST_CAP_MAX_USD}`));
      next.daily_cap_usd = c;
    }
    let refused: { mode: "on"; why: string } | undefined;
    if (next.mode === "on" && old.mode !== "on") {
      const g = agreementGate(deps.agreement(), deps.model?.());
      if (!g.ok) {
        next.mode = "shadow"; // it stays watch-only
        refused = { mode: "on", why: g.why };
      }
    }
    const keys = (["mode", "readings", "daily_cap_usd"] as const).filter((k) => next[k] !== old[k]);
    if (keys.length > 0) {
      await deps.write(next);
      await Promise.resolve(deps.audit("config_change", { file: "fast.json", key: keys.join(","), old_hash: hash(old), new_hash: hash(next), by: `human:${login}` })).catch(() => undefined);
    }
    return json(res, 200, { ...fastView(deps), ...(refused ? { refused } : {}) });
  } catch (err) {
    return json(res, 500, { error: { code: "E_INTERNAL", message: String((err as Error)?.message ?? err).slice(0, 200) } });
  }
}
