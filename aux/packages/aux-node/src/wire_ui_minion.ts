// Minion wiring of the spec 015 UI flow (design decision 7): terminal.run reaches the T201 terminal handler, which
// calls the node's own core term.run and answers the overlord with terminal.out. Reached from fleet.ts startFleet
// (minion branch) next to wireTailMinion.
import { createTerminalHandler, type TerminalOutPayload } from "../../fleet/src/minion/terminal.ts";
import type { FleetCorePort } from "./fleet.ts";
import type { Disposer } from "./wire_trust_minion.ts";

export interface UiMinionDeps {
  port: FleetCorePort;
  /** The node's default agent (fleet.ts defaultAgent: `[fleet] agent`, else the first local agent). */
  agent: () => Promise<string | undefined>;
  onError: (err: unknown) => void;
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
  const unsub = deps.port.subscribe(["terminal.run"], (d) => {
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
