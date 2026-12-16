// take_work, the Overlord chat agent's way to hand work to a machine's agent: a real tool of a native turn, next to the
// JSON `take_work` field assist.ts still reads. Design: docs/v1.3.0/k62-overlord-vs-minion.md 5.2 and 5.3 (card cc4);
// ToolSpec: docs/spec/05-design.md section 6.1. Toolset `fleet` (only overlord-assist has it, aux-node agent_profiles.ts).
// The hand-off itself runs on the node (aux-node wire_ui_overlord.ts fleetWorkBusHandlers). A machine may take ten minutes
// and one bus request from a tool may not, so the node answers {done:false, job} until the answer is there and the tool asks again.

import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import { busError, busOf } from "./memory_manage.ts";
import { ToolError, type ToolSpec } from "./registry.ts";

export const FLEET_TOOLSET = "fleet";
const METHOD = "fleet.take_work";

interface TakeWorkArgs {
  machine: string;
  instruction: string;
  steps?: string[];
}

type TakeWorkReply = { done: true; ok: boolean; text: string } | { done: false; job: string };

export const takeWork: ToolSpec<TakeWorkArgs> = {
  name: "take_work",
  description:
    "Hand work to the agent on another machine of this fleet, under the mission of this chat, and wait for its answer. " +
    "Make ONE call per machine: put all of that machine's steps in steps, in the owner's order, with a clean-up step last. " +
    "Returns the machine agent's full answer (the owner also sees it in the chat), or in plain words why nothing was handed over. " +
    "Never do such a step yourself on this machine.",
  schema: obj({
    machine: str({ description: "The machine's name as the owner or the machine list writes it" }),
    instruction: str({ description: "One plain line: what the work is for" }),
    steps: opt(arr(str(), { description: "Every step for that machine, in order" })),
  }),
  toolset: FLEET_TOOLSET,
  untrusted: true, // the answer is another agent's words
  // offered like memory_manage: without the node's bus a call answers E_UNAVAILABLE in plain words
  available: () => true,
  timeoutMs: 660_000, // the node gives up on a silent machine after 10 minutes and says so
  maxResultBytes: 48_000,
  parallelSafe: false,
  replay: "unsafe",
  async run(a, ctx, signal) {
    const machine = a.machine.trim();
    const instruction = a.instruction.trim();
    if (!machine || !instruction) throw new ToolError("E_BAD_REQUEST", "take_work needs the machine's name and what it should do");
    const steps = (a.steps ?? []).map((s) => s.trim()).filter(Boolean);
    if (!ctx.core?.busRequest) throw new ToolError("E_UNAVAILABLE", "take_work cannot reach this machine's hand-off service from this agent"); // busOf's own words name the memory service
    const bus = busOf(ctx, "take_work");
    let params: Record<string, unknown> = { session_id: ctx.sessionId, machine, instruction, ...(steps.length ? { steps } : {}) };
    for (;;) {
      signal.throwIfAborted();
      let r: TakeWorkReply;
      try {
        r = (await bus(METHOD, params)) as TakeWorkReply;
      } catch (e) {
        throw busError(e, METHOD);
      }
      if (r.done) return { text: r.text, details: { ok: r.ok } };
      params = { session_id: ctx.sessionId, job: r.job };
    }
  },
};

export const fleetWorkTools: ToolSpec[] = [takeWork];
