// Minion change-proposal wiring (spec 011 design decisions 3 and 6, T145; the skill adopter is T147).
// Builds the change_propose tool over the real ports (core gate.run / gate.report, fleet.send), registers it for mission
// and fleet task turns through deps.registerTool, registers the skill adopter on fleet memory, and pulls fleet memory
// every 5 minutes.
//
// R134 SHARE-2 (docs/design/2026-12-06-r134-use-source-code.md 1.2, 1.7): both ends of skill sharing build this
// machine's side here, so a shared skill goes through the same adopter and the same core change check (gate.ts) as a
// rolled-out one. The switch is aux.toml `[skills] share = false` (default on).
//
// v1.1.2 M12 (research/v1.1-memory-skills/06-v1.1.2-design.md decision 5): this wire also (1) hands its fleet.send to the
// share job's fleet write (memory propose.ts setFleetProposer; aux-node background.ts uses it), and (2) registers the
// fleet memory handler for kind `lesson`: a curated lesson from the overlord is adopted once into this node's memory as a
// memory_write add with scope fleet, fleet_version, from_node and revision (propose.ts fleetLessonEvent), appended to the
// ledger so a node.db rebuild keeps it; the projection adopts one fleet version once (memory projection.ts).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { classifyChange } from "../../skills/src/risk.ts";
import { runT1Gate } from "../../skills/src/gate.ts";
import { createSkillAdopter } from "../../skills/src/adopt.ts";
import { SHARED_SKILLS_ENV } from "../../skills/src/skills.ts";
import { appDisplayName } from "../../mission/src/learn/app_name.ts";
import { createSkillShare, type ShareAudit, type SkillShare } from "../../mission/src/plan/skills_sync.ts";
import { loadChangesConfig, parseTomlSubset, resolveAuxConfigDir } from "./config.ts";
import { resolveAuxStateDir } from "./memory.ts";
import { sharedSkillsDir } from "./skills_home.ts";
import { changeToolSpec, proposeT1Change, type ChangeEvent, type ChangeFile } from "../../fleet/src/minion/change.ts";
import type { ChangesConfig } from "./config.ts";
import type { FleetMemoryHandle } from "./wire_fleetmem.ts";
import { fleetLessonEvent, fleetProposer, setFleetProposer, type FleetSend } from "../../memory/src/propose.ts";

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

/** The switch skills.share: only `share = false` under [skills] in aux.toml turns sharing off. */
export function skillShareEnabled(configDir: string | undefined): boolean {
  try {
    const table = parseTomlSubset(fs.readFileSync(path.join(resolveAuxConfigDir(configDir), "aux.toml"), "utf8"))["skills"];
    return (table as { share?: unknown } | undefined)?.share !== false;
  } catch {
    return true; // no aux.toml
  }
}

/** The open apps by name and address, from a pane controller's list(). */
export function sharePanes(panes: unknown): Array<{ name: string; origin: string }> {
  const list = (panes as { list?: () => Array<{ title?: string; app?: string; url?: string }> } | null | undefined)?.list?.() ?? [];
  return list.map((p) => {
    const url = p.app || p.url || "";
    return { name: appDisplayName({ title: p.title, url }), origin: url };
  });
}

export interface NodeSkillShareDeps {
  call: (method: string, params: unknown) => Promise<unknown>;
  /** Core ledger.append. */
  append: (events: never) => unknown;
  stateDir?: string;
  configDir?: string;
  /** This machine's name (default: the host name). */
  machine?: string;
  panes: () => unknown;
}

/** This node's skills folder and sharing record, behind the one install path (createSkillAdopter + runT1Gate). */
export function createNodeSkillShare(d: NodeSkillShareDeps): SkillShare {
  // looked up at each use: the node exports its skills folder after the wires are built
  const skillsDir = (): string => process.env[SHARED_SKILLS_ENV] || sharedSkillsDir(resolveAuxStateDir(d.stateDir));
  const append: ShareAudit = async (events) => d.append(events as never);
  const core = {
    gateRun: (kind: string, ref: string) => d.call("gate.run", { kind, candidate_ref: ref }) as Promise<never>,
    gateReport: (r: unknown) => d.call("gate.report", r),
  };
  return createSkillShare({
    skillsDir,
    // beside the skills folder (<state>/skills): right also on a node started with its own state dir that this wire was not told
    stateFile: () => path.join(path.dirname(skillsDir()), "skills-share.json"),
    machine: d.machine ?? os.hostname(),
    panes: () => sharePanes(d.panes()),
    install: (item) =>
      createSkillAdopter({
        skills: skillsDir(),
        // The change check judges what an agent uses (SKILL.md and ops); its size limit is 64 KB. The kept older
        // steps and test evidence under references/ are checked by share_pack.ts (allowed paths, scan, size).
        runGate: (c: { name: string; files: Array<{ path: string; content: string }> }) =>
          runT1Gate({ core, candidate: { kind: "skill", name: c.name, files: c.files.filter((f) => !f.path.startsWith("references/")) } }),
        optOut: loadChangesConfig(d.configDir ?? resolveAuxConfigDir()).opt_out,
        append,
        replace: true,
        mirror: ["ops"],
        actor: "fleet:share",
      })(item),
    append,
    enabled: () => skillShareEnabled(d.configDir),
  });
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

  // v1.1.2 M12: the share job's lessons go to the overlord through this machine's fleet.send
  const proposer: FleetSend = (m) => port.call("fleet.send", m);
  setFleetProposer(proposer);
  disposers.push(() => {
    if (fleetProposer() === proposer) setFleetProposer(null);
  });
  // v1.1.2 M12: a curated fleet lesson is adopted once (item_id + fleet version), through the ledger
  const adopted = new Set<string>();
  deps.fleetmem.registerHandler("lesson", async (item: unknown) => {
    const ev = fleetLessonEvent(item);
    if (!ev) return; // not a usable lesson (or it holds a key): nothing is written
    const p = ev.payload as { item_id: string; fleet_version: number };
    const key = `${p.item_id}@${p.fleet_version}`;
    if (adopted.has(key)) return;
    await append([ev as { kind: string; payload: Record<string, unknown>; sensitivity?: string }]);
    adopted.add(key);
  });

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
