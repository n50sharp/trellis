// Minion change-proposal wiring (spec 011 design decisions 3 and 6, T145; the skill adopter is T147).
// Builds the change_propose tool over the real ports (core gate.run / gate.report, fleet.send), registers it for mission
// and fleet task turns through deps.registerTool, registers the skill adopter on fleet memory, and pulls fleet memory
// every 5 minutes.
import { classifyChange } from "../../skills/src/risk.ts";
import { runT1Gate } from "../../skills/src/gate.ts";
import { createSkillAdopter } from "../../skills/src/adopt.ts";
import { changeToolSpec, proposeT1Change, type ChangeEvent, type ChangeFile } from "../../fleet/src/minion/change.ts";
import type { ChangesConfig } from "./config.ts";
import type { FleetMemoryHandle } from "./wire_fleetmem.ts";

export type Disposer = () => void | Promise<void>;

export const PULL_EVERY_MS = 5 * 60_000;

export interface ChangesMinionDeps {
  /** The FleetCorePort: call(method, params). */
  port: unknown;
  fleetmem: FleetMemoryHandle;
  config: ChangesConfig;
  onError?: (err: unknown) => void;
  /** Where the tool is offered (mission and fleet task turns). Absent: no turn runner here, nothing registered. */
  registerTool?(spec: unknown): void | (() => void);
  /** Reads the agent's own candidate files from its skills directory. */
  readCandidate?(kind: string, name: string): Promise<ChangeFile[]>;
  readEvents?(): Promise<ChangeEvent[]>;
  ids?(): { mission_id?: string; task_id?: string };
  /**
   * Serves change_propose for the node's agents as the bus method change.propose (agents.ts busExtensions): the
   * agent process reads its own candidate files and sends them; gate.run, gate.report and fleet.send are aux-only.
   */
  registerBus?(method: string, fn: (agent: string, params: unknown) => Promise<unknown>): void;
  /** The T147 adopter: skills store handle. Absent: no skill adopter. */
  skills?: unknown;
  /** Resolves the skills dir lazily (the agent home's skills dir, known only once the agent exists). Wins over `skills`. */
  skillsDir?: () => Promise<string | undefined>;
  pullEveryMs?: number;
  now?(): number;
}

interface CallPort {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
  ledgerAppend(events: { kind: string; payload: Record<string, unknown>; sensitivity?: string }[]): Promise<unknown>;
}

export function wireChangesMinion(deps: ChangesMinionDeps): Disposer {
  const port = deps.port as CallPort;
  const onError = deps.onError ?? (() => {});
  const disposers: Disposer[] = [];
  const append = (events: { kind: string; payload: Record<string, unknown>; sensitivity?: string }[]) =>
    port.ledgerAppend(events);
  const core = {
    gateRun: (kind: string, ref: string) => port.call<never>("gate.run", { kind, candidate_ref: ref }),
    gateReport: (r: unknown) => port.call("gate.report", r),
  };

  if (deps.registerTool && deps.readCandidate) {
    const spec = changeToolSpec({
      classify: classifyChange,
      runGate: (candidate) => runT1Gate({ core, candidate }),
      send: (m) => port.call("fleet.send", m),
      append,
      readEvents: deps.readEvents ?? (async () => []),
      now: deps.now ?? Date.now,
      readCandidate: deps.readCandidate,
      ...(deps.ids ? { ids: deps.ids } : {}),
    });
    const off = deps.registerTool(spec);
    if (typeof off === "function") disposers.push(off);
  }

  if (deps.registerBus) {
    const base = {
      classify: classifyChange,
      runGate: (candidate: Parameters<typeof runT1Gate>[0]["candidate"]) => runT1Gate({ core, candidate }),
      send: (m: { kind: string; payload: Record<string, unknown> }) => port.call("fleet.send", m),
      append,
      readEvents: deps.readEvents ?? (async () => []),
      now: deps.now ?? Date.now,
    };
    deps.registerBus("change.propose", async (_agent, params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      const kind = p.kind === "prompt" || p.kind === "config" ? p.kind : "skill";
      const name = typeof p.name === "string" ? p.name : "";
      const files = (Array.isArray(p.files) ? p.files : []).filter(
        (f): f is ChangeFile => !!f && typeof (f as ChangeFile).path === "string" && typeof (f as ChangeFile).content === "string",
      );
      if (!name || files.length === 0) throw Object.assign(new Error("change.propose needs name and files"), { code: "E_BAD_REQUEST" });
      return proposeT1Change(base as never, {
        kind,
        name,
        files,
        rationale: typeof p.rationale === "string" ? p.rationale : "",
        ...(typeof p.need === "string" ? { need: p.need } : {}),
        ...(deps.ids?.() ?? {}),
      });
    });
  }

  if (deps.skills || deps.skillsDir) {
    try {
      const make = (skills: unknown) =>
        createSkillAdopter({
          skills,
          runGate: (candidate: Parameters<typeof runT1Gate>[0]["candidate"]) => runT1Gate({ core, candidate }),
          optOut: deps.config.opt_out,
          append,
        }) as (item: unknown) => void | Promise<void>;
      if (deps.skillsDir) {
        const resolve = deps.skillsDir;
        let adopter: ((item: unknown) => void | Promise<void>) | undefined;
        deps.fleetmem.registerHandler("skill", async (item: unknown) => {
          if (!adopter) {
            const dir = await resolve();
            if (!dir) throw new Error("skill adopter: no agent home to install into yet");
            adopter = make(dir);
          }
          await adopter(item);
        });
      } else {
        deps.fleetmem.registerHandler("skill", make(deps.skills));
      }
    } catch (err) {
      onError(err); // T147 not merged yet: createSkillAdopter still throws E_UNAVAILABLE
    }
  }

  const timer = setInterval(() => void deps.fleetmem.pullNow().catch(onError), deps.pullEveryMs ?? PULL_EVERY_MS);
  timer.unref?.();
  disposers.push(() => clearInterval(timer));

  return async () => {
    for (const d of disposers) await d();
  };
}
