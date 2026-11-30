// T107 minion mission runner (E36-S03; specs/009-missions/spec.md design decisions 2, 3, 9 and 10, scenarios 3
// and 4; spec 008 design decisions 1 and 7: apps are driven only through the A10 controller and the pane tools).
// It plugs into the existing A8 TaskRunner (T100) without editing it:
//   - hook       (TaskRunner.onTask): a task with mission_id opens the app its record names — `web`: a pane on the
//                origin (refused before launch when the node policy does not allow it); `desktop`: the E16-S08
//                virtual desktop running the launch command (same viewer). The turn text carries the instruction,
//                the mission objective and interests, and any steer note kept while the task was not running.
//   - agents()   wraps the AgentsPort: a mission turn runs through MissionAgentPort with the pane_* and
//                mission_finding tools; each agent step becomes a task.progress line (<= 200 chars) and steers
//                land after the current tool batch as the E28 `steer` event.
//   - storeResult(): the end of a mission turn stores a summary JSON blob as result_ref.
//   - sender()   wraps the FleetSender: task.* events of mission tasks carry mission_id; task.blocked carries the
//                detail (capability_gap need in plain words).
//   - steer()    applies an O2M `task.steer` {task_id, text, by}.
//   - stampPaneAction(): pane_action payloads appended for a mission canvas carry mission_id and task_id.
//   - clean-up   (R68): a task whose body says cleanup (the owner wrote a clean-up step) opens no app and runs no agent turn:
//                it closes every app this mission opened on this machine (AppHost.closeMission) and ends done. Nothing else
//                closes a mission's apps (a task's end does not), so an owner-opened app or attached tab always stays.
// Failures (agent crash, app crash, an expired approval, a capability gap) end in task.blocked (the canvas stays open,
// R68); nothing is retried here (the T101 breaker decides).

import type { minion } from "@trellis/fleet";
import { CANVAS_APP_RULE } from "./canvas_rule.ts";
import { clip, progressLine, resultJson } from "./progress.ts";
import { PLAIN_REPLY } from "../chat/plain_reply.ts";
import { needsRunApproval } from "../trust/modes.ts";
import { runApprovals } from "../trust/run_approvals.ts";
import type { AgentStep, AppHost, MissionAgentPort, RunnerApp, Steer, TaskAssign, TaskSteer } from "./types.ts";

/** Tools a mission agent gets (registry names): the five pane tools plus mission_finding (T108). */
export const MISSION_TOOLS = ["pane_open", "pane_snapshot", "pane_act", "pane_lease", "pane_list", "mission_finding"] as const;

export const BLOCK_ORIGIN_NOT_ALLOWED = "origin_not_allowed";
export const BLOCK_APP_UNAVAILABLE = "app_unavailable";
export const BLOCK_APP_CRASH = "app_crash";
export const BLOCK_AGENT_CRASH = "agent_crash";
export const BLOCK_CAPABILITY_GAP = "capability_gap";
/** R73: the owner said no to a run in Apprentice mode (on this machine's page, or in Agent Chat on the overlord). */
export const BLOCK_OWNER_DENIED = "owner_denied";
export const NOT_RUNNING_NOTE = "not running, note kept";
/** D39: the longest answer text carried in task.result (generous: a full machine answer, not a clip). */
const ANSWER_CAP = 60_000;

/** The plain answer inside a stored result: a mission turn stores a summary JSON ({summary}), a plain task stores the text. */
function answerOf(stored: string): string {
  const t = stored.trim();
  try {
    const j = JSON.parse(t) as { summary?: unknown } | null;
    if (j && typeof j === "object" && typeof j.summary === "string") return j.summary.trim();
  } catch { /* plain text */ }
  return t;
}

export interface MissionRunnerOptions {
  host: AppHost;
  agent: MissionAgentPort;
  /** The node's policy: may this agent open the origin? (any http(s) origin it allows). */
  allowOrigin: (origin: string) => boolean;
  /** Stores a blob, returns its `sha256:` ref. */
  storeBlob: (text: string) => Promise<string>;
  /** Raw fleet sender, used for steer answers on tasks this runner does not run. */
  sender: minion.FleetSender;
  onError?: (err: unknown) => void;
  /** T148: called once when a mission task ends blocked with capability_gap (the gap handler's onTaskBlocked). */
  onGap?: (ev: { task_id: string; mission_id: string; need: string; run_id?: string; minion?: string }) => unknown;
  /** This minion's node id (task.assign carries none); names the minion that hit a gap. */
  node?: string;
  /** R68: how long a clean-up step waits for the mission's other tasks on this machine to end (default 10 minutes). */
  cleanupWaitMs?: number;
}

interface Run {
  task: TaskAssign;
  mission_id: string;
  app: RunnerApp;
  pane_id: string;
  running: boolean;
  steps: number;
  steers: Steer[];
  detail?: string;
  /** R50: a watch job from Agent Chat: the first look is progress, not the end (the mission keeps running while the watch lives). */
  watch?: boolean;
  /** R68: the owner's clean-up step: closes the mission's apps on this machine, opens nothing, runs no agent turn. */
  cleanup?: boolean;
  /** The agent and session of the running turn (set by #runMission): owner steers go straight to it. */
  agent?: string;
  session_id?: string;
}

type Body = Record<string, unknown>;

function chatBodyOf(task: TaskAssign): Body {
  return parseBody(task.body);
}

function parseBody(body: TaskAssign["body"]): Body {
  if (typeof body !== "string") return body;
  try {
    const v: unknown = JSON.parse(body);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Body) : { instruction: body };
  } catch {
    return { instruction: body };
  }
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : [];
}

/** The task's app record: task.app, else body.app, else a web record on body.app_origin (fan-out default). */
export function appOf(task: TaskAssign, body: Body): RunnerApp | undefined {
  const raw = (task["app"] ?? body["app"]) as unknown;
  if (typeof raw === "object" && raw !== null) {
    const r = raw as Record<string, unknown>;
    const app_id = str(r["app_id"]) ?? str(task.app_id) ?? "";
    const name = str(r["name"]);
    if (r["source"] === "desktop") {
      const command = str(r["command"]);
      return command ? { app_id, source: "desktop", command, ...(name ? { name } : {}) } : undefined;
    }
    const origin = str(r["origin"]) ?? str(body["app_origin"]);
    return origin ? { app_id: app_id || origin, source: "web", origin, ...(name ? { name } : {}) } : undefined;
  }
  const origin = str(typeof raw === "string" ? raw : undefined) ?? str(body["app_origin"]);
  return origin ? { app_id: str(task.app_id) ?? origin, source: "web", origin } : undefined;
}

function webOrigin(origin: string): string | undefined {
  try {
    const u = new URL(origin);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

const NO_APP: RunnerApp = { app_id: "", source: "web", origin: "" };

export function turnTextFor(run: Run, body: Body, notes: string[]): string {
  const lines = [`Mission ${run.mission_id}, task ${run.task.task_id}.`];
  const objective = str(body["objective"]) ?? str(run.task["objective"]);
  if (objective) lines.push(`Mission objective: ${objective}`);
  const interests = strList(body["interests"] ?? run.task["interests"]);
  if (interests.length > 0) lines.push(`Report anything about: ${interests.join("; ")}`);
  if (run.pane_id) {
    const where =
      run.app.source === "web" ? `web app at ${run.app.origin}` : `desktop app (${run.app.command}) on the virtual desktop`;
    lines.push(`Your app${run.app.name ? ` ${run.app.name}` : ""} is open on your canvas: ${where}, pane ${run.pane_id}.`);
  }
  lines.push(`Instruction: ${str(body["instruction"]) ?? str(body["text"]) ?? ""}`);
  const steps = strList(body["steps"]);
  if (steps.length > 0) lines.push("Steps:", ...steps.map((s, i) => `${i + 1}. ${s}`));
  const watch = body["watch"] as { every_minutes?: unknown } | undefined;
  const report = str(body["report_when"]);
  if (watch) {
    const every = typeof watch.every_minutes === "number" && watch.every_minutes >= 1 ? watch.every_minutes : 5;
    lines.push(`This is a watch job: do the first look now. After you, the machine's agent re-checks every ${every} minutes and tells the owner in Agent Chat${report ? ` when ${report}` : ""}. Say in your result what you saw.`);
  } else if (report) lines.push(`Tell the owner when: ${report}`);
  for (const n of notes) lines.push(`Owner note: ${n}`);
  lines.push(CANVAS_APP_RULE); // D40
  lines.push(PLAIN_REPLY); // R69: the owner reads this answer in Agent Chat
  lines.push(
    `Use the tools ${MISSION_TOOLS.join(", ")}. Record anything you find with mission_finding. ` +
      `If a step needs a tool you do not have, stop and say what you need in plain words.`,
  );
  return lines.join("\n");
}

export class MissionRunner {
  readonly #o: MissionRunnerOptions;
  readonly #bySession = new Map<string, Run>();
  readonly #byTask = new Map<string, Run>();
  readonly #byPane = new Map<string, Run>();
  /** Steer text kept for a task that was not running; given to its next turn. */
  readonly #notes = new Map<string, string[]>();
  /** D39: the final answer text per task, kept from storeResult until task.result goes out (the blob stays on this machine). */
  readonly #answers = new Map<string, string>();
  /** R68: the agent turns (agent + session) each mission ran on this machine: the panes they opened are the mission's. */
  readonly #sessions = new Map<string, Map<string, { agent: string; session_id: string }>>();
  #onError: (err: unknown) => void;
  /** The inner agents port's turn.steer (agents()): a steer reaches the running turn at once, not after the batch. */
  #steerTurn?: (agent: string, session_id: string, text: string, by: string) => Promise<void>;

  constructor(opts: MissionRunnerOptions) {
    this.#o = opts;
    this.#onError = opts.onError ?? (() => {});
  }

  /** Registers the hook on a TaskRunner (or the process-wide onTask). Returns the unregister function. */
  install(target: { onTask(h: minion.TaskHook): () => void }): () => void {
    return target.onTask(this.hook);
  }

  /** TaskRunner hook: opens the task's app before the turn and rewrites the turn text. */
  readonly hook: minion.TaskHook = async (task, ctx) => {
    const mission_id = str(task.mission_id);
    if (!mission_id) return undefined;
    const body = parseBody(task.body);
    // R73 Apprentice: every run needs the owner's approval, given on THIS machine before the task is carried out.
    // Operator and Supervisor never ask here (their tasks just run).
    // The mode this node last LEARNT (a mission.mode push or an earlier task body) is the newest word; the task body's own
    // `mode` (stamped at fan-out) is the fallback, so a queued task still follows an owner who switched to Apprentice meanwhile.
    if (needsRunApproval(runApprovals.modeOf(mission_id) ?? str(body["mode"]))) {
      if ((await this.#askOwner(task, mission_id, body)) === "deny") return { block: BLOCK_OWNER_DENIED };
    }
    const chatWork = body["chat_work"] === true; // R50: work taken from Agent Chat has no planned app; the agent opens what it needs
    const cleanup = body["cleanup"] === true; // R68: a clean-up step opens no app
    const app = cleanup ? NO_APP : (appOf(task, body) ?? (chatWork ? NO_APP : undefined));
    if (!app) return { block: BLOCK_APP_UNAVAILABLE };
    let url: string | undefined;
    if (app === NO_APP) {
      // no pane to open: the agent has the pane tools and opens the apps the instruction names
    } else if (app.source === "web") {
      url = webOrigin(app.origin);
      if (!url || !this.#o.allowOrigin(url)) return { block: BLOCK_ORIGIN_NOT_ALLOWED };
    }
    let pane_id = "";
    try {
      if (app !== NO_APP) {
        const opened = await this.#o.host.open({
        agentId: ctx.agent,
        sessionId: ctx.session_id,
        source: app.source,
        ...(url !== undefined ? { url } : {}),
        ...(app.source === "desktop" ? { command: app.command } : {}),
        mission_id,
        task_id: task.task_id,
      });
        pane_id = opened.pane_id;
      }
    } catch (err) {
      this.#onError(err);
      return { block: BLOCK_APP_CRASH };
    }
    const prev = this.#byTask.get(task.task_id);
    if (prev) this.#forget(prev);
    const run: Run = { task, mission_id, app, pane_id, running: false, steps: 0, steers: [], ...(chatBodyOf(task).chat_work === true && chatBodyOf(task).watch ? { watch: true } : {}), ...(cleanup ? { cleanup: true } : {}) };
    const mine = this.#sessions.get(mission_id) ?? new Map();
    mine.set(`${ctx.agent}\0${ctx.session_id}`, { agent: ctx.agent, session_id: ctx.session_id });
    this.#sessions.set(mission_id, mine);
    this.#bySession.set(ctx.session_id, run);
    this.#byTask.set(task.task_id, run);
    if (pane_id) this.#byPane.set(pane_id, run);
    const notes = this.#notes.get(task.task_id) ?? [];
    this.#notes.delete(task.task_id);
    return { text: turnTextFor(run, body, notes) };
  };

  /** R73: the task waits here for the owner; the overlord's Agent Chat is told (task.progress) and says where to approve. */
  async #askOwner(task: TaskAssign, mission_id: string, body: Body): Promise<"approve" | "deny"> {
    const node = this.#o.node ?? str(task["minion"]) ?? "this machine";
    const what = clip(str(body["instruction"]) ?? str(body["text"]) ?? str(task["title"]) ?? task.task_id, 160);
    const { decision } = runApprovals.request({ mission_id, task_id: task.task_id, minion: node, what });
    const say = async (text: string): Promise<void> => {
      try {
        await this.#o.sender.send("task.progress", { task_id: task.task_id, run_id: task.run_id, mission_id, text: clip(text) });
      } catch (err) {
        this.#onError(err);
      }
    };
    await say(`Waiting for the owner's approval on ${node} (Apprentice mode) before starting: ${what}`);
    const d = await decision;
    await say(d === "approve" ? `Owner approved on ${node}; starting.` : `Owner did not approve on ${node}; not started.`);
    return d;
  }

  /** Wraps the agents port: mission turns go through the MissionAgentPort, others pass through. */
  agents(inner: minion.AgentsPort): minion.AgentsPort {
    if (inner.steerTurn) this.#steerTurn = (agent, session_id, text, by) => inner.steerTurn!(agent, session_id, text, by);
    return {
      listAgents: () => inner.listAgents(),
      cancelTurn: (agent, session_id) => inner.cancelTurn(agent, session_id),
      ...(inner.steerTurn ? { steerTurn: (agent: string, session_id: string, text: string, by: string) => inner.steerTurn!(agent, session_id, text, by) } : {}),
      runTurn: (req) => {
        const run = this.#bySession.get(req.session_id);
        return run ? this.#runMission(run, req) : inner.runTurn(req);
      },
    };
  }

  /** Wraps storeResult: a mission turn's final text (the summary JSON) is stored as a blob. */
  storeResult(inner?: (task: Readonly<TaskAssign>, text: string) => Promise<string>) {
    return async (task: Readonly<TaskAssign>, text: string): Promise<string> => {
      this.#answers.set(task.task_id, answerOf(text).slice(0, ANSWER_CAP));
      if (this.#byTask.has(task.task_id)) return this.#o.storeBlob(text);
      return inner ? inner(task, text) : this.#o.storeBlob(text);
    };
  }

  /** Wraps the fleet sender: mission_id on task.* of mission tasks, detail on task.blocked; ends the run. */
  sender(inner: minion.FleetSender): minion.FleetSender {
    return {
      send: async (kind, payload) => {
        const task_id = payload["task_id"];
        const run = typeof task_id === "string" ? this.#byTask.get(task_id) : undefined;
        // D39: the result blob lives only in THIS machine's core (the overlord's core cannot read it), so the full answer
        // text rides in the task.result payload itself; the overlord chat shows it from there.
        const answer = typeof task_id === "string" ? this.#answers.get(task_id) : undefined;
        if (typeof task_id === "string" && (kind === "task.result" || kind === "task.blocked")) this.#answers.delete(task_id);
        if (!run) return inner.send(kind, kind === "task.result" && answer && payload["text"] === undefined ? { ...payload, text: answer } : payload);
        const p: Record<string, unknown> = { ...payload, mission_id: run.mission_id };
        // A mission task's result is judged with the mission (goal judgement + owner confirm, scenario 7), not
        // reviewed one by one: it ends done (Done column) unless the turn named another outcome.
        // R50: a watch job's first look is only progress; the mission stays running until the watch ends (missions.ts endWatchTask).
        if (kind === "task.result" && run.watch) {
          const text = typeof p["text"] === "string" ? p["text"] : "First look done; watching.";
          this.#forget(run);
          return inner.send("task.progress", { task_id: p["task_id"], ...(p["run_id"] !== undefined ? { run_id: p["run_id"] } : {}), mission_id: run.mission_id, text: clip(`First look done; watching. ${text}`, 200) });
        }
        if (kind === "task.result" && p["outcome"] === undefined) p["outcome"] = "done";
        if (kind === "task.result" && answer && p["text"] === undefined) p["text"] = answer;
        if (kind === "task.blocked" && run.detail) p["detail"] = run.detail;
        // R68: a task's end closes nothing: the apps stay open until the owner's clean-up step (or the owner) closes them.
        if (kind === "task.blocked" || kind === "task.result") this.#forget(run);
        const sent = await inner.send(kind, p);
        // After the send: the needs_change block must land after the minion's own capability_gap block.
        if (kind === "task.blocked" && payload["block_reason"] === BLOCK_CAPABILITY_GAP && this.#o.onGap) {
          const minion = this.#o.node ?? str(run.task["minion"]);
          try {
            await this.#o.onGap({ task_id: run.task.task_id, mission_id: run.mission_id, need: run.detail ?? "", ...(str(run.task.run_id) ? { run_id: str(run.task.run_id)! } : {}), ...(minion ? { minion } : {}) });
          } catch (err) {
            this.#onError(err);
          }
        }
        return sent;
      },
    };
  }

  /** O2M task.steer: a running mission task gets it after the current tool batch; otherwise the note is kept. */
  async steer(payload: TaskSteer): Promise<"steered" | "kept"> {
    const run = this.#byTask.get(payload.task_id);
    if (run?.running) {
      // Straight to the running turn: the agent ledgers kind steer on receipt and adds it before its next model call
      // (a turn waiting on a long model call would otherwise not see it until the next tool batch).
      if (this.#steerTurn && run.agent && run.session_id) {
        try {
          await this.#steerTurn(run.agent, run.session_id, payload.text, payload.by || "owner");
          return "steered";
        } catch (err) {
          this.#onError(err);
        }
      }
      run.steers.push({ text: payload.text, by: payload.by });
      return "steered";
    }
    const kept = this.#notes.get(payload.task_id) ?? [];
    kept.push(payload.text);
    this.#notes.set(payload.task_id, kept);
    const p: Record<string, unknown> = { task_id: payload.task_id, text: NOT_RUNNING_NOTE };
    if (run) {
      p["run_id"] = run.task.run_id;
      p["mission_id"] = run.mission_id;
    }
    try {
      await this.#o.sender.send("task.progress", p);
    } catch (err) {
      this.#onError(err);
    }
    return "kept";
  }

  /** Adds mission_id/task_id to a pane_action payload of a mission canvas (decision 9). */
  stampPaneAction(payload: Record<string, unknown>): Record<string, unknown> {
    const pane_id = payload["pane_id"];
    const run = typeof pane_id === "string" ? this.#byPane.get(pane_id) : undefined;
    return run ? { ...payload, mission_id: run.mission_id, task_id: run.task.task_id } : payload;
  }

  /** The mission a running task of this agent belongs to (undefined when the agent runs for none): scopes attached browser tabs. */
  missionOfAgent(agent: string): string | undefined {
    for (const run of this.#byTask.values()) if (run.agent === agent) return run.mission_id;
    return undefined;
  }

  /** The mission this node's latest running task belongs to (a minion has no Operation page: it is the mission the overlord has running here). */
  currentMission(): { id: string; name: string } | undefined {
    let found: Run | undefined;
    for (const run of this.#byTask.values()) if (run.running) found = run;
    if (!found) return undefined;
    const n = parseBody(found.task.body)["mission_name"];
    return { id: found.mission_id, name: typeof n === "string" && n ? n : found.mission_id };
  }

  /** Wraps an event appender so pane_action events under a mission run carry its ids. */
  wrapAppend<R>(append: (kind: string, payload: Record<string, unknown>) => R) {
    return (kind: string, payload: Record<string, unknown>): R =>
      append(kind, kind === "pane_action" ? this.stampPaneAction(payload) : payload);
  }

  async #runMission(run: Run, req: minion.TurnRequest): Promise<minion.TurnOutcome> {
    run.running = true;
    run.agent = req.agent;
    run.session_id = req.session_id;
    if (run.cleanup) {
      try {
        return await this.#cleanup(run);
      } finally {
        run.running = false;
      }
    }
    const report = this.#reporter(run);
    const io = {
      step: async (s: AgentStep): Promise<Steer[]> => {
        run.steps++;
        await report(progressLine(s, run.steps));
        return run.steers.splice(0);
      },
    };
    let out;
    try {
      out = await this.#o.agent.runTurn(
        {
          ...req,
          tools: [...MISSION_TOOLS],
          pane_id: run.pane_id,
          mission_id: run.mission_id,
          task_id: run.task.task_id,
        },
        io,
      );
    } catch (err) {
      this.#onError(err);
      out = { stop_reason: BLOCK_AGENT_CRASH, detail: err instanceof Error ? err.message : String(err) };
    } finally {
      run.running = false;
    }
    if (out.capability_gap) {
      run.detail = clip(out.capability_gap, 500);
      return { stop_reason: BLOCK_CAPABILITY_GAP };
    }
    if (out.stop_reason === "end") {
      const summary = resultJson({
        mission_id: run.mission_id,
        task_id: run.task.task_id,
        app_id: run.app.app_id,
        pane_id: run.pane_id,
        steps: run.steps,
        summary: out.text ?? "",
      });
      return { stop_reason: "end", text: summary };
    }
    if (out.detail) run.detail = clip(out.detail, 500);
    return { stop_reason: out.stop_reason === "error" ? BLOCK_AGENT_CRASH : out.stop_reason };
  }

  #reporter(run: Run): (text: string) => Promise<void> {
    return async (text) => {
      try {
        await this.#o.sender.send("task.progress", {
          task_id: run.task.task_id,
          run_id: run.task.run_id,
          mission_id: run.mission_id,
          text,
        });
      } catch (err) {
        this.#onError(err);
      }
    };
  }

  /** R68: the clean-up step. Waits for the mission's other tasks here to end, then closes what this mission opened here. */
  async #cleanup(run: Run): Promise<minion.TurnOutcome> {
    const report = this.#reporter(run);
    const until = Date.now() + (this.#o.cleanupWaitMs ?? 600_000);
    const busy = (): boolean => [...this.#byTask.values()].some((r) => r !== run && r.mission_id === run.mission_id && !r.cleanup && r.running);
    while (busy() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    let closed: string[] = [];
    try {
      const sessions = [...(this.#sessions.get(run.mission_id)?.values() ?? [])];
      closed = (await this.#o.host.closeMission?.({ mission_id: run.mission_id, sessions })) ?? [];
    } catch (err) {
      this.#onError(err);
      run.detail = clip(err instanceof Error ? err.message : String(err), 500);
      return { stop_reason: BLOCK_APP_CRASH };
    }
    this.#sessions.delete(run.mission_id);
    const summary = closed.length === 0 ? "Nothing to close here: this mission opened no apps on this machine." : `Closed ${closed.length} app${closed.length === 1 ? "" : "s"} this mission opened.`;
    await report(summary);
    run.steps++;
    return { stop_reason: "end", text: resultJson({ mission_id: run.mission_id, task_id: run.task.task_id, app_id: "", pane_id: "", steps: run.steps, summary, closed }) };
  }

  #forget(run: Run): void {
    for (const [k, v] of this.#bySession) if (v === run) this.#bySession.delete(k);
    if (this.#byTask.get(run.task.task_id) === run) this.#byTask.delete(run.task.task_id);
    if (this.#byPane.get(run.pane_id) === run) this.#byPane.delete(run.pane_id);
  }
}

export function createMissionRunner(opts: MissionRunnerOptions): MissionRunner {
  return new MissionRunner(opts);
}
