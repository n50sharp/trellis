// Card t_9ecd4077: Agent Chat acts on a pane. The main machine's pane goes straight to the overlord's own A10 pane
// controller; a minion's pane rides the existing fleet path of the owner's Open app (terminal.run out, terminal.out
// back, no new fleet kind): {request_id, command:"pane_op", approved_by, pane_op:{pane_id, kind, ...}} answered with
// {request_id, pane_op_result:{text} | {error}}. Same pane rules apply on the minion (lease, approvals, no passwords).
import type { ApprovalNoticeIn, PaneOp } from "../../mission/src/assist/index.ts";
import { setMinionPaneSource } from "../../mission/src/canvasstate/minion_panes.ts";
import { capturePane, listPaneRows, type FleetPanes } from "./fleet_panes.ts";

/** The part of the A10 PaneController this uses (structural: PaneController satisfies it). */
export interface PaneOpPanes extends FleetPanes {
  snapshot(paneId: string, agentId: string, opts?: { full?: boolean }): Promise<{ text: string; url?: string; note?: string }>;
  act(paneId: string, agentId: string, request: Record<string, unknown>, opts?: { intent?: string }): Promise<{ ok: boolean; step: number; kind: string; summary: string; result?: string; error?: { code: string; message: string }; snapshot?: { text: string } }>;
}

export type PaneOpResult = { text: string } | { error: { code?: string; message?: string } };

const SNAP_MAX = 6000;

/** Runs one op on a pane controller; throws {code, message} errors as a result. */
export async function runPaneOp(panes: PaneOpPanes, agentId: string, op: Pick<PaneOp, "pane_id" | "kind"> & Record<string, unknown>): Promise<PaneOpResult> {
  try {
    // R51: read-only looks at any pane on this machine (the owner watches what a minion's agents see)
    if (op.kind === "list") return { text: listPaneRows(panes) };
    if (op.kind === "screenshot") return { text: await capturePane(panes, op.pane_id) };
    if (op.kind === "snapshot") {
      // a pane another agent on this machine opened is read with that agent's id (a read only; the lease rules still apply)
      const holder = panes.get?.(op.pane_id)?.agentId;
      const r = await panes.snapshot(op.pane_id, holder || agentId);
      return { text: r.text.slice(0, SNAP_MAX) };
    }
    const { pane_id, node: _node, intent, ...request } = op as Record<string, unknown> & { pane_id: string };
    const r = await panes.act(pane_id, agentId, request, typeof intent === "string" && intent ? { intent: intent.slice(0, 120) } : undefined);
    const head = `step ${r.step} ${r.kind}: ${r.summary}${r.result ? ` (${r.result})` : ""}`;
    if (!r.ok) return { error: { code: r.error?.code ?? "E_ACT", message: `${head}${r.error ? `: ${r.error.message}` : ""}` } };
    return { text: r.snapshot ? `${head}\n${r.snapshot.text.slice(0, SNAP_MAX)}` : head };
  } catch (e) {
    const o = e as { code?: unknown; message?: unknown };
    return { error: { code: typeof o?.code === "string" ? o.code : "E_INTERNAL", message: typeof o?.message === "string" ? o.message : String(e) } };
  }
}

const asText = (r: PaneOpResult): string => {
  if ("error" in r) throw Object.assign(new Error(`${r.error.code ?? "E_INTERNAL"}: ${r.error.message ?? "pane action failed"}`), { code: r.error.code });
  return r.text;
};

export interface PaneRouterDeps {
  /** The overlord's own pane controller (absent when [pane] is off). */
  local: () => PaneOpPanes | null | undefined;
  /** The overlord agent id the local panes belong to. */
  agent?: string;
  /** Every id the main machine answers to (the picker's "overlord", fleet.status node_id, core.hello node_id). */
  isSelf: (node: string) => boolean | Promise<boolean>;
  /** Sends the op to a minion over the fleet and resolves with its answer. Throws when the node does not answer. */
  remote: (node: string, op: PaneOp) => Promise<PaneOpResult>;
}

/** AssistDeps.paneAct: the main machine's panes locally, everything else over the fleet. */
export function createPaneRouter(d: PaneRouterDeps): (op: PaneOp) => Promise<string> {
  const route = async (op: PaneOp): Promise<string> => {
    if (await d.isSelf(op.node)) {
      const panes = d.local();
      if (!panes) throw Object.assign(new Error("E_UNAVAILABLE: the main machine has no browser pane controller"), { code: "E_UNAVAILABLE" });
      return asText(await runPaneOp(panes, d.agent ?? "overlord", op));
    }
    return asText(await d.remote(op.node, op));
  };
  // R51: the Operation page's minion pane list and live view use this same route (list / screenshot ops)
  setMinionPaneSource((op) => route(op));
  return route;
}

/** The fleet carrier of a pane op; the core validates terminal.run payloads (request_id, command, approved_by). */
export function paneOpCarrier(requestId: string, op: PaneOp, by = "owner"): Record<string, unknown> {
  const { node: _node, ...pane_op } = op;
  return { request_id: requestId, command: "pane_op", approved_by: `human:${by}`, pane_op };
}

export interface PaneOpMinionDeps {
  panes: () => PaneOpPanes | null | undefined;
  agent: () => Promise<string | undefined>;
  send: (kind: string, payload: Record<string, unknown>) => Promise<unknown>;
  onError: (err: unknown) => void;
  /** Every approval notice of this node's chat (agent_control.ts ChatApprovals.subscribe); while a pane op runs, those of
   * its pane go to the overlord, so Agent Chat there lists the approval and decides it through the core canvas route. */
  notices?: (fn: (n: ApprovalNoticeIn) => void) => () => void;
}

/** Minion side: handles terminal.run payloads carrying pane_op, answers terminal.out with pane_op_result. */
export function createPaneOpMinion(d: PaneOpMinionDeps): { handles(payload: unknown): boolean; handle(payload: unknown): Promise<void> } {
  const seen = new Set<string>();
  const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  return {
    handles: (payload) => obj(obj(payload)?.pane_op) !== null,
    async handle(payload) {
      const p = obj(payload);
      const op = obj(p?.pane_op);
      if (!p || !op || typeof p.request_id !== "string" || !p.request_id || seen.has(p.request_id)) return; // a redelivered request acts once
      seen.add(p.request_id);
      const reply = (pane_op_result: PaneOpResult) => {
        const err = "error" in pane_op_result ? pane_op_result.error : undefined;
        // terminal.out's own schema (request_id, exit_code, output, truncated, decision) wraps the answer, as open_app_result does
        return d.send("terminal.out", { request_id: p.request_id, exit_code: err ? 1 : 0, output: "", truncated: false, decision: err ? "stopped" : "permit", ...(err?.message ? { error: err.message } : {}), pane_op_result }).catch(d.onError);
      };
      const panes = d.panes();
      if (!panes) return void (await reply({ error: { code: "E_UNAVAILABLE", message: "this machine has no browser pane controller" } }));
      if (typeof op.pane_id !== "string" || typeof op.kind !== "string") return void (await reply({ error: { code: "E_BAD_REQUEST", message: "pane_op needs pane_id and kind" } }));
      const lookOnly = op.kind === "list" || op.kind === "screenshot"; // read-only, needs no agent
      const agent = lookOnly ? "viewer" : (await d.agent().catch(() => undefined)) ?? "";
      if (!agent) return void (await reply({ error: { code: "E_UNAVAILABLE", message: "no agent on this machine" } }));
      // The overlord's chat shows what this action waits on (interim terminal.out with approval_notice, no result yet).
      const stop = d.notices?.((n) => {
        if (n.pane_id !== op.pane_id) return;
        void d.send("terminal.out", { request_id: p.request_id, exit_code: 0, output: "", truncated: false, decision: "permit", approval_notice: n }).catch(d.onError);
      });
      try {
        await reply(await runPaneOp(panes, agent, op as never));
      } finally {
        stop?.();
      }
    },
  };
}
