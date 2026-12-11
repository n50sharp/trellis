// v1.1.0 C9 (docs/78-v110-design.md 1 M1, 6.5, 6.9 'C9'): the Memory page's read API, on the overlord (aux-node missions.ts
// http() chain, next to handlePlannerHttp) and on every minion (aux-node minion_pages.ts, next to nodeLearnHttp):
//   GET /mission/api/memory/items?agent=&query=&include_closed=1&limit=   {items:   [{ref, text, source, ...}]}
//     (v1.1.1 D2: an item in an open conflict also carries conflict_with: [item refs]; read-only, the owner settles it in chat)
//   GET /mission/api/memory/notes?agent=                                  {notes:   [{ref, text, source, ...}]}
//   GET /mission/api/memory/skills?agent=                                 {skills:  [{ref, text, source, ...}]}
//   GET /mission/api/memory/changes?limit=                                {changes: [{ref, text, source, ...}]}
//   GET /mission/api/memory/lessons?agent=&query=&limit=                  {lessons: [{ref, text, source, ...}]}
//   GET /mission/api/memory/workflows?agent=&query=&limit=                {workflows: [{ref, text, source, ...}]}
// The page is read-only (6.5): there is no POST route. Every other method on these paths answers 405 with the words to say in
// chat instead. Every row carries its stable ref (refs.ts) and a source line; text and source are masked with the K2 module
// (aux-sdk/src/redact.ts redactSensitiveText) here, in one place, before anything leaves the machine.
// Route shape: Kheira mission/src/learn/plan_journal_http.ts handlePlannerHttp (send / fail, one regex, false for other paths).
// The rows come from the node's memory service (aux-node memory.ts MemoryService.readView), registered with
// setNodeMemoryView when it opens; nodeMemoryHttp() is what both mounts call (the nodeLearnHttp pattern of wire_learn.ts).

import type http from "node:http";

import { redactSensitiveText } from "../../../aux-sdk/src/redact.ts";

export const MEMORY_API = "/mission/api/memory";
const ROUTE = /^\/mission\/api\/memory(?:\/([a-z]+))?\/?$/;
export const MEMORY_LISTS = ["items", "notes", "skills", "changes", "lessons", "workflows"] as const;
export type MemoryList = (typeof MEMORY_LISTS)[number];

/** The words on the page above the lists (design 1 M1 "What the owner sees", 6.5). */
export const MEMORY_PAGE_LINE = "Deleted memories stop being used. The record of the chat they came from is kept.";
export const MEMORY_CHAT_HINT = "To change it, tell Kheira: forget item 3f2a / change item 3f2a to ... / restore skill x";
export const READ_ONLY_WORDS = "This page only shows what Kheira remembers. To change something, tell Kheira in the chat, for example: forget item 3f2a.";

/** One row of any list: the ref to say in chat, the text, and where it came from. */
export interface MemoryRow {
  ref: string;
  text: string;
  /** One plain line: where it came from (the head of the source message, the first notes write, who made the skill). */
  source: string;
  agent?: string;
  /** item: open | closed; skill: active | stale | archived; change: done | failed | waiting ... */
  state?: string;
  since?: string;
  /** v1.1.1 D2: item only: the items it is in an open conflict with (refs). Settled in chat ("keep item:..."), never here. */
  conflict_with?: string[];
  [k: string]: unknown;
}

export interface MemoryListQuery {
  agent?: string;
  query?: string;
  include_closed?: boolean;
  limit?: number;
}

/** What the node's memory service answers for the page (aux-node memory.ts MemoryService.readView). */
export interface MemoryReadView {
  items(q: MemoryListQuery): Promise<MemoryRow[]>;
  notes(q: MemoryListQuery): Promise<MemoryRow[]>;
  skills(q: MemoryListQuery): Promise<MemoryRow[]>;
  changes(q: MemoryListQuery): Promise<MemoryRow[]>;
  lessons(q: MemoryListQuery): Promise<MemoryRow[]>;
  workflows(q: MemoryListQuery): Promise<MemoryRow[]>;
}

/** K2: masks text and source of one row (and every other string field). */
export function maskRow(row: MemoryRow): MemoryRow {
  const out: MemoryRow = { ...row };
  for (const [k, v] of Object.entries(out)) if (typeof v === "string" && k !== "ref") out[k] = redactSensitiveText(v);
  return out;
}

function send(res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra });
  res.end(JSON.stringify(body));
}

const fail = (res: http.ServerResponse, status: number, code: string, message: string, extra: Record<string, string> = {}): true => {
  send(res, status, { error: { code, message, retryable: false } }, extra);
  return true;
};

function queryOf(url: URL): MemoryListQuery {
  const q: MemoryListQuery = {};
  const agent = url.searchParams.get("agent")?.trim();
  if (agent) q.agent = agent;
  const query = url.searchParams.get("query")?.trim();
  if (query) q.query = query.slice(0, 500);
  const ic = url.searchParams.get("include_closed");
  if (ic === "1" || ic === "true") q.include_closed = true;
  const limit = Number(url.searchParams.get("limit"));
  if (Number.isInteger(limit) && limit > 0) q.limit = Math.min(limit, 500);
  return q;
}

/** Answers the Memory page's GET routes; false for any other path. */
export async function handleMemoryHttp(view: MemoryReadView | null | undefined, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  const m = ROUTE.exec(url.pathname);
  if (!m) return false;
  const list = m[1] as MemoryList | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") return fail(res, 405, "E_BAD_REQUEST", READ_ONLY_WORDS, { Allow: "GET" });
  if (!list) {
    send(res, 200, { lists: MEMORY_LISTS, line: MEMORY_PAGE_LINE, hint: MEMORY_CHAT_HINT });
    return true;
  }
  if (!(MEMORY_LISTS as readonly string[]).includes(list)) return fail(res, 404, "E_NOT_FOUND", "There is no such memory list.");
  if (!view) return fail(res, 503, "E_UNAVAILABLE", "The memory service of this machine is not running.");
  try {
    const rows = (await view[list](queryOf(url))).map(maskRow);
    send(res, 200, { [list]: rows, line: MEMORY_PAGE_LINE, hint: MEMORY_CHAT_HINT });
  } catch (err) {
    const o = err as { code?: unknown; message?: unknown };
    const code = typeof o?.code === "string" && /^E_[A-Z_]+$/.test(o.code) ? o.code : "E_INTERNAL";
    return fail(res, code === "E_BAD_REQUEST" ? 400 : code === "E_NOT_FOUND" ? 404 : 500, code, redactSensitiveText(typeof o?.message === "string" ? o.message : String(err)));
  }
  return true;
}

// --- this node's view (set by aux-node's memory service when it opens; one per process) ---

let nodeView: MemoryReadView | null = null;

/** aux-node memory.ts calls this when the memory service opens (null when it closes). */
export function setNodeMemoryView(view: MemoryReadView | null): void {
  nodeView = view;
}

export function nodeMemoryView(): MemoryReadView | null {
  return nodeView;
}

/** The Memory routes of this node, for the overlord's missions http() chain and the minion page. */
export function nodeMemoryHttp(): { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> } {
  return { handle: (req, res) => handleMemoryHttp(nodeView, req, res) };
}
