// HTTP routes of the learn service (R72), mounted next to the other /mission/api routes:
//   GET    /mission/api/learn/skills                    the learned skills
//   POST   /mission/api/learn/start    {name, pane_id}  starts "Watch me"
//   GET    /mission/api/learn/<id>                      recording status (steps so far)
//   POST   /mission/api/learn/<id>/events {events}      the canvas sends the owner's input before the pane gets it
//   POST   /mission/api/learn/<id>/stop {save}          stop; saves the skill
//   POST   /mission/api/learn/skills/<skill>/rename {name}
//   DELETE /mission/api/learn/skills/<skill>
//   POST   /mission/api/learn/run     {name, pane_id, as?}  run by name ("show cloud layer")
// Learn API (R75-2, Apprentice only; the three below need the ApiLearnService):
//   POST   /mission/api/learn/api/start  {pane_id, app_name?}  one approval card, then captures the app's data calls (10 min cap)
//   GET    /mission/api/learn/api/status                      what is being learned
//   POST   /mission/api/learn/api/stop   {pane_id?}           ends it
import type http from "node:http";
import { LearnError } from "./types.ts";
import type { LearnService } from "./service.ts";
import type { ApiLearnService } from "./apilearn.ts";

/** D96: the most a saved skill's test run may take before the owner's Stop answers (ms). */
const TEST_LIMIT_MS = 30_000;

const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_NOT_FOUND: 404, E_CONFLICT: 409, E_FORBIDDEN: 403, E_NEEDS_APPRENTICE: 403, E_DENIED: 403 };
const MAX_BODY = 256 * 1024;

async function body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    n += b.length;
    if (n > MAX_BODY) throw new LearnError("E_BAD_REQUEST", "request body is too large");
    chunks.push(b);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim() === "") return {};
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new LearnError("E_BAD_REQUEST", "JSON body must be an object");
}

function parseInputs(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new LearnError("E_BAD_REQUEST", "inputs must be an object of text values");
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string") throw new LearnError("E_BAD_REQUEST", `input "${k}" must be text`);
    out[k] = v;
  }
  return out;
}

/** Handles the learn routes; false when the request is not one of them. */
export async function handleLearnHttp(svc: LearnService, req: http.IncomingMessage, res: http.ServerResponse, api?: ApiLearnService): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  const prefix = "/mission/api/learn";
  if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return false;
  const send = (status: number, data: unknown): void => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
  };
  const parts = url.pathname.slice(prefix.length).split("/").filter(Boolean).map(decodeURIComponent);
  const m = req.method ?? "GET";
  try {
    if (parts[0] === "api") {
      if (!api) return send(404, { error: { code: "E_NOT_FOUND", message: "Learn API is not available on this node" } }), true;
      if (parts[1] === "start" && parts.length === 2 && m === "POST") {
        const b = await body(req);
        return send(200, { session: await api.start({ pane_id: b.pane_id, app_name: b.app_name }) }), true;
      }
      if (parts[1] === "status" && parts.length === 2 && m === "GET") return send(200, api.status(url.searchParams.get("pane_id") ?? undefined)), true;
      if (parts[1] === "stop" && parts.length === 2 && m === "POST") {
        const b = await body(req);
        return send(200, await api.stop(b.session_id ?? b.pane_id)), true;
      }
    } else if (parts[0] === "vocab" && parts.length === 1 && m === "GET") {
      return send(200, { vocab: svc.addressVocab(url.searchParams.get("app") ?? undefined) }), true;
    } else if (parts[0] === "skills") {
      if (parts.length === 1 && m === "GET") return send(200, { skills: await svc.list() }), true;
      const id = parts[1];
      if (id && parts.length === 2 && m === "DELETE") return await svc.remove(id), send(200, { ok: true }), true;
      if (id && parts[2] === "rename" && parts.length === 3 && m === "POST") return send(200, { skill: await svc.rename(id, (await body(req)).name) }), true;
      if (id && parts.length === 2 && m === "GET") return send(200, { skill: (await svc.get(id)).info }), true;
      if (id && parts[2] === "replay" && parts.length === 3 && m === "POST") {
        const b = await body(req);
        return send(200, await svc.replay(id, String(b.pane_id ?? ""), "owner", undefined, undefined, parseInputs(b.inputs))), true;
      }
    } else if (parts[0] === "start" && parts.length === 1 && m === "POST") {
      const b = await body(req);
      return send(200, { session: await svc.start({ name: b.name, pane_id: b.pane_id, app_name: b.app_name }) }), true;
    } else if (parts[0] === "run" && parts.length === 1 && m === "POST") {
      const b = await body(req);
      const as = b.as === "agent" ? "agent" : "owner";
      return send(200, await svc.replay(String(b.name ?? ""), String(b.pane_id ?? ""), as, undefined, undefined, parseInputs(b.inputs))), true;
    } else if (parts[0] && parts[0] !== "skills" && parts[0] !== "vocab" && parts[0] !== "start" && parts[0] !== "run" && parts[0] !== "api") {
      const id = parts[0];
      if (parts.length === 1 && m === "GET") return send(200, { session: svc.status(id) }), true;
      if (parts[1] === "events" && parts.length === 2 && m === "POST") return send(200, { session: await svc.events(id, (await body(req)).events) }), true;
      if (parts[1] === "stop" && parts.length === 2 && m === "POST") {
        const b = await body(req);
        const res = await svc.stop(id, b.save !== false);
        // D96: the saved skill gets its one test run in the same pane (answered with the result; "test": false skips it)
        if (res.skill && b.test !== false) {
          // D97 (D96 review): the data-call capture of this pane does not keep the test run's own calls
          const release = api?.hold(res.session.pane_id);
          const t = await svc.verify(res.skill.id, res.session.pane_id, { limitMs: TEST_LIMIT_MS }).catch(() => undefined).finally(() => release?.());
          if (t) return send(200, { ...res, skill: { ...res.skill, test: t, test_words: svc.testWords(t) } }), true;
        }
        return send(200, res), true;
      }
    }
    send(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  } catch (e) {
    const code = e instanceof LearnError ? e.code : "E_INTERNAL";
    send(STATUS[code] ?? 502, { error: { code, message: (e as Error).message } });
  }
  return true;
}
