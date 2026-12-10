// R34 (v0.10.5): aux-node HTTP /ops/restart handler (for minion page) and agent tool restart bridge.
// D11 (v1.1.1): a restart of this machine waits until it is idle (no chat turn, no mission step, no background job: the
// background gate's view, read only), at most 30 minutes, then says plainly what still runs; "restart now" (now: true)
// skips the wait. Both the overlord and a minion mount this handler, each reading its own process's gate.
import type { IncomingMessage, ServerResponse } from "node:http";
import { IDLE_CAP_MS, notIdleLine, waitForIdle } from "../../fleet/src/minion/update.ts";
import { nodeBackground } from "./background.ts";
import type { BackgroundGate } from "./background_gate.ts";

export type CoreCaller = <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>;

/** How the idle wait reads busy and time; tests pass fakes, production reads this process's background gate. */
export interface IdleWaitDeps {
  /** what keeps this machine busy now, in plain words (empty = idle); default machineBusy(nodeBackground().gate) */
  busy?: () => string[];
  /** the most a restart waits (default 30 min) */
  idleCapMs?: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RestartHttpDeps extends IdleWaitDeps {
  coreCall: CoreCaller;
  role?: "overlord" | "minion";
}

const PLAIN_BUSY: Record<string, string> = { turn: "a chat turn", mission: "a mission step", learning: "learning" };

/**
 * What keeps this machine busy, from the background gate: open chat turns, named busy sources (a mission step, learning)
 * and a background job holding the slot. Not isOpen(): its settle window and CPU-load rule are for starting background
 * work, and would hold a restart for 60 s after any turn (or after a fresh start) for no reason.
 */
export function machineBusy(gate: Pick<BackgroundGate, "busyReasons" | "held">): string[] {
  const out = gate.busyReasons().map((r) => PLAIN_BUSY[r] ?? r);
  if (gate.held) out.push("a background job");
  return out;
}

function idleOpts(d: IdleWaitDeps) {
  return {
    busy: d.busy ?? (() => machineBusy(nodeBackground().gate)),
    wait: { capMs: d.idleCapMs ?? IDLE_CAP_MS, ...(d.pollMs ? { pollMs: d.pollMs } : {}), ...(d.now ? { now: d.now } : {}), ...(d.sleep ? { sleep: d.sleep } : {}) },
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(raw),
  });
  res.end(raw);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 4096) throw Object.assign(new Error("request body too large"), { code: "E_BAD_REQUEST" });
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Object.assign(new Error("request body must be a JSON object"), { code: "E_BAD_REQUEST" });
  }
  return parsed as Record<string, unknown>;
}

function errorStatus(err: unknown): { status: number; code: string; message: string } {
  const e = err as { code?: string; message?: string } | null | undefined;
  const code = typeof e?.code === "string" ? e.code : "E_INTERNAL";
  const message = typeof e?.message === "string" && e.message ? e.message : String(err);
  if (code === "E_BAD_REQUEST") return { status: 400, code, message };
  if (code === "E_FORBIDDEN") return { status: 403, code, message };
  if (code === "E_NOT_FOUND") return { status: 404, code, message };
  if (code === "E_CONFLICT") return { status: 409, code, message };
  if (code === "E_UNAVAILABLE") return { status: 503, code, message };
  return { status: 500, code, message };
}

/** HTTP handler for GET/POST /ops/restart on aux-node (used by the minion page). */
export function createRestartHttpHandler(deps: RestartHttpDeps) {
  const idle = idleOpts(deps);
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = (req.url || "").split("?")[0];
    if (url !== "/ops/restart") return false;

    if (req.method === "GET") {
      sendJson(res, 200, { ok: true, role: deps.role ?? "minion" });
      return true;
    }

    if (req.method !== "POST") {
      sendJson(res, 405, { error: "E_BAD_REQUEST", message: "method not allowed" });
      return true;
    }

    try {
      const body = await readJsonBody(req);
      const target = typeof body.target === "string" ? body.target.trim().toLowerCase() : "";
      if (target !== "aux" && target !== "all") {
        sendJson(res, 400, { error: "E_BAD_REQUEST", message: "restart target must be 'aux' or 'all'" });
        return true;
      }
      const node = typeof body.node === "string" ? body.node.trim() : "";
      const reason = typeof body.reason === "string" ? body.reason.trim() : "owner requested via UI";
      // D11: this machine's restart waits for idle (another node's work is not visible here: its own core decides).
      if (!node && body.now !== true) {
        const running = await waitForIdle(idle.busy, idle.wait);
        if (running.length > 0) {
          sendJson(res, 409, { error: "E_CONFLICT", message: notIdleLine("restarted", running), running });
          return true;
        }
      }
      const result = await deps.coreCall("node.restart", {
        target,
        ...(node ? { node } : {}),
        reason,
      });
      sendJson(res, 200, result);
      return true;
    } catch (err) {
      const { status, code, message } = errorStatus(err);
      sendJson(res, status, { error: code, message });
      return true;
    }
  };
}

/**
 * Bridge for @trellis/tools `trellis_restart` -> core `node.restart`. D11: the tool runs inside the asking agent's own
 * turn, so waiting in place would wait for itself; when this machine is busy it answers at once and restarts in the
 * background once idle (the turn has ended), or sends the plain line through notify when the 30 minutes run out.
 */
export function createToolRestartBridge(coreCall: CoreCaller, deps: IdleWaitDeps & { notify?: (line: string) => void } = {}) {
  const idle = idleOpts(deps);
  const notify = deps.notify ?? ((line: string) => process.stderr.write(JSON.stringify({ level: "warn", msg: line }) + "\n"));
  type Result = { ok: boolean; target: string; node?: string; message?: string };
  return async (req: { target: "aux" | "all"; node?: string; now?: boolean }): Promise<Result> => {
    const restart = () =>
      coreCall<Result>("node.restart", { target: req.target, ...(req.node ? { node: req.node } : {}), reason: "agent tool trellis_restart" });
    let running: string[] = [];
    if (!req.node && req.now !== true) {
      try {
        running = idle.busy();
      } catch {
        running = ["work this machine cannot name"];
      }
    }
    if (running.length === 0) return await restart();
    void (async () => {
      const left = await waitForIdle(idle.busy, idle.wait);
      if (left.length > 0) notify(notIdleLine("restarted", left));
      else await restart();
    })().catch((e) => notify(`not restarted: ${String((e as Error)?.message ?? e)}`));
    const what = running.length > 1 ? `${running.slice(0, -1).join(", ")} and ${running[running.length - 1]}` : running[0];
    return { ok: true, target: req.target, message: `Restarts when ${what} ends (at most ${Math.round(idle.wait.capMs / 60_000)} minutes). Say restart now to do it anyway.` };
  };
}
