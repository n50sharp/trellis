// /mission/api/rules routes (specs/013-fleet-safety-tail/tasks.md 'HTTP shapes', 'Contracts').
// Owner login comes from Trellis-Login as human:<login>, matching chat/api.ts and trust/api.ts.
import type http from "node:http";
import { compile as defaultCompile, type CompileResult } from "./compile.ts";
import { diffFiles, type BundleFiles } from "./diff.ts";
import type { Drafts } from "./drafts.ts";
import type { RuleRow } from "./model.ts";

export interface RulesDeps {
  /** core call port (fleet-wide, injected by the wire file) */
  call?: (method: string, params?: unknown) => Promise<unknown>;
  drafts?: Drafts;
  compile?: (input: { rows: RuleRow[]; raw: string }) => CompileResult;
  parse?: (cedar: string) => { rows: RuleRow[]; raw: string };
  queryLedger?: (params: Record<string, unknown>) => Promise<unknown>;
  readLedger?: (params: Record<string, unknown>) => Promise<unknown>;
  fleetStatus?: () => Promise<unknown>;
  now?: () => Date;
  [port: string]: unknown;
}

interface VersionMeta {
  version: string;
  hash: string;
  by?: string;
  at?: string;
  parent?: string;
  note?: string;
  rollback_of?: string;
}

interface VersionsResponse {
  current?: { version?: string; hash?: string };
  versions?: VersionMeta[];
  files?: BundleFiles;
}

interface LedgerEvent {
  seq?: number;
  import_seq?: number;
  imported?: number;
  node_id?: string;
  ts?: string;
  kind?: string;
  payload?: unknown;
}

interface AppliedEntry {
  version: string;
  hash: string;
  result: string;
  at: string;
  tsMs: number;
  seq: number;
}

const STATUS: Record<string, number> = {
  E_BAD_REQUEST: 400,
  E_UNAUTHENTICATED: 401,
  E_NOT_FOUND: 404,
  E_CONFLICT: 409,
  E_UNAVAILABLE: 503,
};

const RULES_PATH = "/mission/api/rules";
const DRAFT_PATH = "/mission/api/rules/draft";
const CHECK_PATH = "/mission/api/rules/check";
const DIFF_PATH = "/mission/api/rules/diff";
const VERSION_RE = /^\/mission\/api\/rules\/versions\/([^/]+)$/;

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function sendJSON(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function str(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw fail("E_BAD_REQUEST", "invalid JSON body");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw fail("E_BAD_REQUEST", "JSON body must be an object");
  }
  return parsed as Record<string, unknown>;
}

function requireCall(deps: RulesDeps): (method: string, params?: unknown) => Promise<unknown> {
  if (!deps.call) throw fail("E_UNAVAILABLE", "core call port unavailable");
  return deps.call;
}

function parsePayload(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string" && raw.trim() !== "") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

async function collectPolicyApplied(deps: RulesDeps): Promise<LedgerEvent[]> {
  const out: LedgerEvent[] = [];
  const query = deps.queryLedger ?? (deps.call ? (p: Record<string, unknown>) => deps.call!("ledger.query", p) : undefined);
  if (query) {
    let afterSeq = 0;
    for (;;) {
      const page = ((await query({ types: ["policy_applied"], after_seq: afterSeq, limit: 1000 })) ?? {}) as {
        events?: LedgerEvent[];
        has_more?: boolean;
        next_after_seq?: number;
      };
      const evs = page.events ?? [];
      out.push(...evs);
      if (!page.has_more || !page.next_after_seq) break;
      afterSeq = page.next_after_seq;
    }
  }

  const read =
    deps.readLedger ??
    (deps.call
      ? async (p: Record<string, unknown>) => {
          try {
            return await deps.call!("ledger.read", p);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (/unknown|not implemented/i.test(msg)) return { events: [] };
            throw err;
          }
        }
      : undefined);

  if (read) {
    let from = 1;
    for (;;) {
      const page = ((await read({
        from_seq: from,
        limit: 500,
        filter: { imported: true, kinds: ["policy_applied"] },
      })) ?? {}) as { events?: LedgerEvent[] };
      const evs = page.events ?? [];
      for (const ev of evs) out.push({ ...ev, imported: ev.imported || 1 });
      if (evs.length < 500) break;
      const lastSeq = evs[evs.length - 1]?.import_seq;
      if (typeof lastSeq !== "number" || lastSeq < from) break;
      from = lastSeq + 1;
    }
  }
  return out;
}

function buildNodeStatuses(
  statusRaw: unknown,
  events: LedgerEvent[],
  currentHash: string,
): Array<{
  node: string;
  version: string | null;
  hash: string | null;
  result: string | null;
  at: string | null;
  on_latest: boolean;
}> {
  const status = (statusRaw && typeof statusRaw === "object" ? statusRaw : {}) as Record<string, unknown>;
  const overlordId = str(status.node_id) || "overlord";

  const latest = new Map<string, AppliedEntry>();
  for (const ev of events) {
    if (ev.kind && ev.kind !== "policy_applied") continue;
    const p = parsePayload(ev.payload);
    // The overlord's own events carry the core's local placeholder id (n-local), not the id the fleet roster
    // names it by, so a local event always belongs to the overlord row; only imported events name another node.
    const nodeId = !ev.imported ? overlordId : str(ev.node_id);
    if (!nodeId) continue;
    const at = str(ev.ts) || str(p.at);
    const tsMs = Date.parse(at) || 0;
    const seq = typeof ev.seq === "number" ? ev.seq : 0;
    const prev = latest.get(nodeId);
    if (!prev || tsMs > prev.tsMs || (tsMs === prev.tsMs && seq > prev.seq)) {
      latest.set(nodeId, {
        version: str(p.version),
        hash: str(p.hash),
        result: str(p.result) || "applied",
        at,
        tsMs,
        seq,
      });
    }
  }

  const nodeIds: string[] = [];
  const seen = new Set<string>();
  const addNode = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    nodeIds.push(id);
  };

  if (statusRaw && typeof statusRaw === "object") addNode(overlordId);
  if (Array.isArray(status.nodes)) {
    for (const n of status.nodes) {
      if (n && typeof n === "object") addNode(str((n as Record<string, unknown>).node_id));
    }
  }

  return nodeIds.map((node) => {
    const applied = latest.get(node);
    if (!applied) {
      return { node, version: null, hash: null, result: null, at: null, on_latest: false };
    }
    const onLatest = Boolean(currentHash && applied.hash === currentHash && applied.result !== "refused");
    return {
      node,
      version: applied.version,
      hash: applied.hash,
      result: applied.result,
      at: applied.at,
      on_latest: onLatest,
    };
  });
}

/** Answers /mission/api/rules routes and returns true, false for any other path. */
export async function handleRules(
  deps: RulesDeps,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://mission.local");
  const path = url.pathname;
  const verMatch = VERSION_RE.exec(path);
  const isKnown =
    path === RULES_PATH ||
    path === DRAFT_PATH ||
    path === CHECK_PATH ||
    path === DIFF_PATH ||
    verMatch !== null;
  if (!isKnown) return false;

  try {
    const compileFn = deps.compile ?? defaultCompile;

    if (path === RULES_PATH) {
      if (req.method !== "GET") throw fail("E_BAD_REQUEST", "method not allowed");
      const call = requireCall(deps);
      const [versionsRaw, fleetRaw, appliedEvents] = await Promise.all([
        call("policy.versions", {}),
        deps.fleetStatus ? deps.fleetStatus() : Promise.resolve({}),
        collectPolicyApplied(deps),
      ]);
      const vRes = (versionsRaw ?? {}) as VersionsResponse;
      const versions = Array.isArray(vRes.versions) ? vRes.versions : [];
      const curVer = str(vRes.current?.version);
      const curHash = str(vRes.current?.hash);
      const curMeta = versions.find((v) => v.version === curVer || (curHash && v.hash === curHash));
      const nodes = buildNodeStatuses(fleetRaw, appliedEvents, curHash);
      sendJSON(res, 200, {
        current: {
          version: curVer,
          hash: curHash,
          by: curMeta?.by ?? "",
          at: curMeta?.at ?? "",
        },
        draft: deps.drafts ? deps.drafts.get() : null,
        versions,
        nodes,
      });
      return true;
    }

    if (path === DRAFT_PATH) {
      if (req.method !== "PUT") throw fail("E_BAD_REQUEST", "method not allowed");
      const login = req.headers["trellis-login"];
      if (typeof login !== "string" || login.trim() === "") {
        throw fail("E_UNAUTHENTICATED", "no owner login");
      }
      if (!deps.drafts) throw fail("E_UNAVAILABLE", "drafts store unavailable");
      const b = await readBody(req);
      if (b.rows !== undefined && !Array.isArray(b.rows)) {
        throw fail("E_BAD_REQUEST", "rows must be an array");
      }
      if (b.raw !== undefined && typeof b.raw !== "string") {
        throw fail("E_BAD_REQUEST", "raw must be a string");
      }
      const rows = (b.rows as RuleRow[] | undefined) ?? [];
      const raw = (b.raw as string | undefined) ?? "";
      const note = typeof b.note === "string" ? b.note : undefined;
      deps.drafts.put({
        rows,
        raw,
        ...(note !== undefined ? { note } : {}),
        updated_by: `human:${login.trim()}`,
      });
      const compiled = compileFn({ rows, raw });
      sendJSON(res, 200, { ok: compiled.errors.length === 0, cedar: compiled.cedar, errors: compiled.errors });
      return true;
    }

    if (path === CHECK_PATH) {
      if (req.method !== "POST") throw fail("E_BAD_REQUEST", "method not allowed");
      if (!deps.drafts) throw fail("E_UNAVAILABLE", "drafts store unavailable");
      const b = await readBody(req);
      const draft = deps.drafts.get();
      if (!draft) throw fail("E_BAD_REQUEST", "no draft saved");
      const compiled = compileFn({ rows: draft.rows, raw: draft.raw });
      if (compiled.errors.length > 0) {
        sendJSON(res, 200, { ok: false, errors: compiled.errors });
        return true;
      }
      const call = requireCall(deps);
      const checkRes = await call("policy.check", {
        policies: compiled.cedar,
        ...(typeof b.schema === "string" ? { schema: b.schema } : {}),
        ...(b.golden !== undefined ? { golden: b.golden } : {}),
      });
      sendJSON(res, 200, checkRes);
      return true;
    }

    if (verMatch) {
      if (req.method !== "GET") throw fail("E_BAD_REQUEST", "method not allowed");
      const version = decodeURIComponent(verMatch[1]!);
      const call = requireCall(deps);
      const vRes = ((await call("policy.versions", { version })) ?? {}) as VersionsResponse;
      if (!vRes.files) throw fail("E_NOT_FOUND", `version ${version} not found`);
      sendJSON(res, 200, { version, files: vRes.files });
      return true;
    }

    // DIFF_PATH
    if (req.method !== "GET") throw fail("E_BAD_REQUEST", "method not allowed");
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    if (!from || !to) throw fail("E_BAD_REQUEST", "from and to are required");
    const call = requireCall(deps);
    const [fromRaw, toRaw] = await Promise.all([
      call("policy.versions", { version: from }),
      call("policy.versions", { version: to }),
    ]);
    const fromRes = (fromRaw ?? {}) as VersionsResponse;
    const toRes = (toRaw ?? {}) as VersionsResponse;
    if (!fromRes.files || !toRes.files) {
      throw fail("E_NOT_FOUND", "version not found");
    }
    sendJSON(res, 200, { from, to, lines: diffFiles(fromRes.files, toRes.files) });
    return true;
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err && typeof err.code === "string"
        ? err.code
        : "E_INTERNAL";
    sendJSON(res, STATUS[code] ?? 500, {
      error: { code, message: err instanceof Error ? err.message : code, retryable: false },
    });
    return true;
  }
}
