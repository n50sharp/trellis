// Minion wiring of the spec 015 UI flow (design decision 7): terminal.run reaches the T201 terminal handler, which
// calls the node's own core term.run and answers the overlord with terminal.out. Reached from fleet.ts startFleet
// (minion branch) next to wireTailMinion.
import { createTerminalHandler, type TerminalOutPayload } from "../../fleet/src/minion/terminal.ts";
import { CoreError } from "@trellis/aux-sdk";
import { createOpenAppMinion, type OpenAppMinion, type OpenAppPanes } from "../../mission/src/openapp/minion.ts";
import type { ChatMessage, JoinInfo, MinionChat, MinionTask } from "../../mission/src/minionui/index.ts";
import { loadFleetConfig, type FleetCorePort } from "./fleet.ts";
import type { ChatApprovals } from "../../mission/src/assist/index.ts";
import type { OwnerTurns } from "../../pane/src/index.ts";
import { reportLines } from "./agent_control.ts";
import { loadMinionPagesConfig, startMinionPages, type MinionPagesHandle } from "./minion_pages.ts";
import type { AuxTurns } from "./wire_turns.ts";
import type { Disposer } from "./wire_trust_minion.ts";
import { createPaneOpMinion, type PaneOpPanes } from "./pane_route.ts";

export interface UiMinionDeps {
  port: FleetCorePort;
  /** The node's default agent (fleet.ts defaultAgent: `[fleet] agent`, else the first local agent). */
  agent: () => Promise<string | undefined>;
  onError: (err: unknown) => void;
  /** The node's A10 pane controller (the one mission tasks open their app on). Owner "Open app..." needs it; without it
   * the minion answers "no browser pane controller" (card t_da4bf081). */
  panes?: (() => OpenAppPanes | null | undefined) | OpenAppPanes | null;
  /** This node's chat approvals: a pane action the overlord's Agent Chat asked for forwards its notices there. */
  approvals?: Pick<ChatApprovals, "subscribe">;
}

export function wireUiMinion(deps: UiMinionDeps): Disposer {
  const send = (kind: string, payload: TerminalOutPayload) => deps.port.call("fleet.send", { kind, payload });
  // One handler per agent name, kept for the registration: its seen-request_id set must survive between
  // deliveries (a command runs at most once), so a redelivered terminal.run does not run twice.
  const handlers = new Map<string, ReturnType<typeof createTerminalHandler>>();
  const handlerFor = (agentName: string) => {
    let h = handlers.get(agentName);
    if (!h) {
      h = createTerminalHandler({ core: (method, params) => deps.port.call(method, params), send, agentName, onError: deps.onError });
      handlers.set(agentName, h);
    }
    return h;
  };
  const openApp: OpenAppMinion = createOpenAppMinion({
    panes: () => (typeof deps.panes === "function" ? deps.panes() : deps.panes),
    agent: deps.agent,
    send: (kind, payload) => deps.port.call("fleet.send", { kind, payload }),
    onError: deps.onError,
  });
  // Agent Chat on the overlord acts on a pane shown in the canvas (card t_9ecd4077): same carrier, same pane controller
  const paneOp = createPaneOpMinion({
    panes: () => ((typeof deps.panes === "function" ? deps.panes() : deps.panes) as unknown as PaneOpPanes | null | undefined),
    agent: deps.agent,
    send: (kind, payload) => deps.port.call("fleet.send", { kind, payload }),
    onError: deps.onError,
    ...(deps.approvals ? { notices: (fn) => deps.approvals!.subscribe(fn) } : {}),
  });
  const unsub = deps.port.subscribe(["terminal.run"], (d) => {
    if (paneOp.handles(d.envelope.payload)) {
      paneOp.handle(d.envelope.payload).catch(deps.onError);
      return;
    }
    // the owner's "Open app..." rides terminal.run too (no new fleet kind): it is never a command
    if (openApp.handles(d.envelope.payload)) {
      openApp.handle(d.envelope.payload).catch(deps.onError);
      return;
    }
    const run = async (): Promise<void> => {
      const agentName = await deps.agent().catch((err) => (deps.onError(err), undefined));
      const payload = d.envelope.payload as { request_id?: unknown } | null;
      if (!agentName) {
        if (typeof payload?.request_id === "string" && payload.request_id) {
          await send("terminal.out", {
            request_id: payload.request_id,
            exit_code: -1,
            output: "",
            truncated: false,
            decision: "stopped",
            error: "no agent on this machine",
          });
        }
        return;
      }
      await handlerFor(agentName).handle({ kind: "terminal.run", payload: d.envelope.payload });
    };
    run().catch(deps.onError);
  });
  return async () => {
    unsub();
  };
}

// ---- minion pages (card T218): the loopback page server and its ports -------------------------------------------

/** fleet.status of the minion core -> the join state of the page (docs/spec/05-design.md fleet.status). */
export function joinFromFleetStatus(port: Pick<FleetCorePort, "call">): () => Promise<JoinInfo> {
  return async () => {
    const st = await port.call<{ state?: string; overlord?: string }>("fleet.status", {});
    const state: JoinInfo["state"] = st.state === "connected" || st.state === "read-only" ? "joined" : st.state === "connecting" ? "pending" : "none";
    return { state, ...(st.overlord ? { overlord: st.overlord } : {}) };
  };
}

function taskTitle(body: unknown): string {
  let text = "";
  if (typeof body === "string") text = body;
  else if (body && typeof body === "object") {
    const o = body as Record<string, unknown>;
    const pick = [o.title, o.instruction, o.goal, o.text, o.prompt].find((v) => typeof v === "string" && v.trim() !== "");
    text = typeof pick === "string" ? pick : JSON.stringify(body);
  }
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 140 ? `${line.slice(0, 137)}...` : line;
}

/** Remembers the task.assign this minion received since it started; the state comes from the TaskRunner. */
export function createTaskTracker(deps: {
  port: Pick<FleetCorePort, "subscribe">;
  state: (taskId: string) => MinionTask["state"] | undefined;
  now?: () => Date;
  max?: number;
}): { tasks(): Promise<MinionTask[]>; close(): void } {
  const now = deps.now ?? (() => new Date());
  const max = deps.max ?? 200;
  const seen: MinionTask[] = [];
  const off = deps.port.subscribe(["task.assign"], (d) => {
    const p = d.envelope.payload as { task_id?: unknown; mission_id?: unknown; body?: unknown } | null;
    if (!p || typeof p.task_id !== "string" || seen.some((t) => t.task_id === p.task_id)) return;
    seen.unshift({
      task_id: p.task_id,
      title: taskTitle(p.body) || p.task_id,
      state: "queued",
      ...(typeof p.mission_id === "string" && p.mission_id ? { mission_id: p.mission_id } : {}),
      assigned_at: now().toISOString(),
    });
    seen.length = Math.min(seen.length, max);
  });
  return {
    tasks: async () => seen.map((t) => ({ ...t, state: deps.state(t.task_id) ?? t.state })),
    close: off,
  };
}

/** Agent Chat of the minion page: the owner's text goes to the node's default agent as one turn. */
export function createMinionChat(deps: {
  turns: () => Promise<Pick<AuxTurns, "turn">>;
  agent: () => Promise<string | undefined>;
  now?: () => Date;
  max?: number;
  /** Agent control (agent_control.ts): while the owner's message runs, the agent's pane actions count as the owner's. */
  ownerTurns?: Pick<OwnerTurns, "begin">;
  /** Approvals the agent waits on, shown in the chat with Approve / Deny. */
  approvals?: Pick<ChatApprovals, "messages">;
}): MinionChat {
  const now = deps.now ?? (() => new Date());
  const max = deps.max ?? 60;
  const log: ChatMessage[] = [];
  const push = (role: ChatMessage["role"], text: string): void => {
    log.push({ msg_id: `c${log.length}-${Date.now()}`, role, text, at: now().toISOString() });
    if (log.length > max) log.splice(0, log.length - max);
  };
  return {
    history: () => (deps.approvals ? [...log, ...deps.approvals.messages()].sort((a, b) => a.at.localeCompare(b.at)) : log.slice()),
    async ask(text) {
      const agent = await deps.agent();
      if (!agent) throw new CoreError({ code: "E_UNAVAILABLE", message: "No agent is running on this machine yet." });
      push("owner", text);
      // The owner asked for whatever the agent does in this turn: its pane actions pass the trust-mode gate
      // (owner_chat_request) and are reported back below.
      const turn = deps.ownerTurns?.begin(agent);
      let out: Awaited<ReturnType<Pick<AuxTurns, "turn">["turn"]>>;
      try {
        out = await (await deps.turns()).turn(agent, text, { session_id: "minion-page" });
      } finally {
        turn?.end();
      }
      let say = out.text?.trim() || (out.stop_reason === "end" ? "(no answer)" : `The agent stopped: ${out.stop_reason}.`);
      const did = turn ? reportLines(turn.reports) : [];
      if (did.length) say += `\n\nWhat I did:\n${did.join("\n")}`;
      push("agent", say);
      return say;
    },
  };
}

export interface MinionPagesWiring {
  port: Pick<FleetCorePort, "call" | "subscribe">;
  runner?: { state(taskId: string): MinionTask["state"] | undefined } | null;
  turns: () => Promise<Pick<AuxTurns, "turn" | "listAgents">>;
  stateDir?: string;
  configDir?: string;
  /** Agent control from Agent Chat (agent_control.ts); without it the chat is a plain turn. */
  control?: { ownerTurns: Pick<OwnerTurns, "begin">; approvals: ChatApprovals };
  /** The browser extension of this node: Connect my browser, pairing and the session on the loopback page server. */
  browserExt?: import("../../mission/src/browserext/index.ts").BrowserExtHttp;
  onError: (err: unknown) => void;
}

/** Starts the loopback page server on a minion (aux.toml [minion_pages] enabled/port). Null when off or not startable. */
export async function wireMinionPages(w: MinionPagesWiring): Promise<{ handle: MinionPagesHandle; close(): Promise<void> } | null> {
  const cfg = loadMinionPagesConfig(w.configDir);
  if (!cfg.enabled || !w.stateDir) return null;
  const fleetAgent = loadFleetConfig(w.configDir, "minion").agent;
  const agent = async (): Promise<string | undefined> => fleetAgent || (await (await w.turns()).listAgents().catch(() => []))[0];
  const tracker = createTaskTracker({ port: w.port, state: (id) => w.runner?.state(id) });
  try {
    const handle = await startMinionPages({
      port: cfg.port,
      stateDir: w.stateDir,
      configDir: w.configDir,
      join: joinFromFleetStatus(w.port),
      tasks: tracker.tasks,
      chat: createMinionChat({ turns: w.turns, agent, ...(w.control ? { ownerTurns: w.control.ownerTurns, approvals: w.control.approvals } : {}) }),
      ...(w.control ? { approvals: w.control.approvals } : {}),
      ...(w.browserExt ? { browserExt: w.browserExt } : {}),
      onError: w.onError,
    });
    return {
      handle,
      async close() {
        tracker.close();
        await handle.close();
      },
    };
  } catch (err) {
    tracker.close();
    w.onError(err); // a busy port must not stop the node
    return null;
  }
}
