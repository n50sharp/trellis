// R176 (Kheira v1.0.17; CHANGELOG R176): the app's learned commands for the AGENT (tool app_op, pane_act kind read), the same commands the
// runner runs (D109c command_step.ts). Before, the agent side answered only from the app-driver read_ops of the skills folder, so on Ryzen
// "God's Eye View" (14 commands made from its source code) the agent got "has no learned ops" while the runner ran "Aircraft in area".
//   - the app key is the runner's: the app's origin (a trailing slash, path or #view ignored) or the app's name (case and punctuation ignored)
//   - list: each single-step command with its inputs and whether it only reads (runs without asking) or changes something (the owner is asked)
//   - match: a plain-words read picks a READ command by its name's words (never one that changes something)
//   - call: the agent's args (nested or dotted) through commandArgs (an id is never taken from what exploring saw), runToolWay (a change asks
//     through `approve`; without it a change is never called), from the agent's pane on the app (`client`)
//   - the answer carries a note on how old its data is (R166 times): current, or NOT current with what to do; never a silent stale pick
//   - R178: a show command ("Show in gods eye view") opens the view its answer links to in the agent's pane (`show`), as the runner's R165
//     direct way does; the answer says so (Ryzen v1.0.17: it "only handed back a target address and didn't actually move the map")
// Nothing here names an app.

import type { AppOpCallView, AppOpHost, AppOpInfoView } from "../../../tools/src/app_op.ts";
import { runToolWay, type ToolApproval, type ToolClient, type ToolWay } from "../learn/tool_way.ts";
import { ageWords, DEFAULT_STALE_AFTER_S, isOld } from "../runner/fresh.ts";
import { answerAge, commandArgs, commandInputNames, isIdentityKey, showCommandName, viewAddress } from "./command_step.ts";

/** One learned command of an app (a skill whose way is the app's own tool). */
export interface CommandSkillView {
  name: string;
  title?: string;
  aliases?: string[];
  /** What it does, in plain words. */
  goal?: string;
  app: { name: string; origin: string };
  way: ToolWay;
}

export interface CommandOpsPorts {
  /** The node's command skills, every app. */
  commands(): Promise<CommandSkillView[]> | CommandSkillView[];
  /**
   * Where a call is sent from: the pane `paneId` names, else the agent's own pane on the app, else any pane of the app on this node. Undefined:
   * the app is not open here (the call is not made).
   */
  client(origin: string, agentId: string, paneId?: string): ToolClient | undefined | Promise<ToolClient | undefined>;
  /** Asks the owner before a command that changes something (the node's run approvals). Absent: such a command is never called. */
  approve?(ask: ToolApproval & { skill: CommandSkillView; agentId: string }): Promise<boolean>;
  now?(): number;
  /**
   * R178: opens `url` (the app's own view address a show command answered) in the pane the call ran from (`paneId`, else the agent's pane on
   * the app, as `client`); the pane used. Absent: a show command's answer is only handed back.
   */
  show?(p: { origin: string; agentId: string; paneId?: string; url: string }): Promise<string | undefined>;
  /** Data older than this many seconds is not current (default 300, as the runner). */
  staleAfterS?: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const squash = (s: string): string => s.toLowerCase().replace(/[\u2018\u2019']/g, "").replace(/[^a-z0-9]+/g, " ").trim();

function originOf(s: string): string | undefined {
  try {
    const u = new URL(s.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/** The runner's app key: the origin when `want` is an address, else the app's name. */
export function sameAppKey(want: string, app: { name: string; origin: string }): boolean {
  const o = originOf(want);
  if (o) return o === originOf(app.origin);
  const w = squash(want);
  return w !== "" && w === squash(app.name);
}

const STOP = new Set("the a an and or of to in on at is are it its this that with for from by as into onto via so then any all one some get show list find read me my".split(" "));
function words(t: string): Set<string> {
  return new Set(
    squash(t)
      .split(" ")
      .filter((w) => w.length >= 2 && !STOP.has(w))
      .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)),
  );
}

const oneStep = (s: CommandSkillView) => (s.way.steps.length === 1 ? s.way.steps[0]! : undefined);
const namesOf = (s: CommandSkillView): string[] => [s.name, s.title ?? "", ...(s.aliases ?? []), oneStep(s)?.tool ?? ""].filter(Boolean);

function paramsOf(args: Obj): AppOpInfoView["params"] {
  const out: AppOpInfoView["params"] = {};
  const one = (key: string, leaf: string, v: unknown): void => {
    const type = typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : "string";
    if (isIdentityKey(leaf)) out[key] = { type, required: true, description: "names the one thing; never from an example" };
    else out[key] = { type, ...(typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? { default: v } : {}) };
  };
  for (const [k, v] of Object.entries(args)) {
    if (isObj(v)) for (const [sk, sv] of Object.entries(v)) one(`${k}.${sk}`, sk, sv);
    else one(k, k, v);
  }
  return out;
}

/** The agent's args as the runner's step inputs ("area.lat": "1.36"): nested objects flattened, values as text (commandArgs reads them back). */
function inputsOf(args: Obj): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (k: string, v: unknown): void => {
    if (typeof v === "string") out[k] = v;
    else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
    else if (Array.isArray(v)) out[k] = v.map(String).join(",");
  };
  for (const [k, v] of Object.entries(args)) {
    if (!isObj(v)) {
      put(k, v);
      continue;
    }
    for (const [sk, sv] of Object.entries(v)) {
      if (isObj(sv)) out[`${k}.${sk}`] = JSON.stringify(sv);
      else put(`${k}.${sk}`, sv);
    }
  }
  return out;
}

/** R176: what the agent is told about the age of an answer (R166 times); "" when the answer says no time at all. */
export function ageNote(data: unknown, now: number, limitS: number): string {
  const a = answerAge(data);
  if (a.newest === undefined) return "the answer gives no time for its data: if you use it, say that its age is unknown.";
  if (isOld(a.newest, now, limitS)) {
    return `data NOT current: the newest record is from ${ageWords(a.newest, now)}. Run the command once more; if it is still old, use the freshest source you can reach and say plainly how old the data you give is. Never give a pick from it as current.`;
  }
  const older = a.oldest !== undefined && isOld(a.oldest, now, limitS) ? ` Some records are older than ${Math.round(limitS / 60)} minutes: pick a current one.` : "";
  return `data current: the newest record is from ${ageWords(a.newest, now)}.${older}`;
}

/** The app's learned commands as an app_op host for the agent. */
export function commandOps(ports: CommandOpsPorts): AppOpHost & { handles(app: string): boolean } {
  const limitS = ports.staleAfterS ?? DEFAULT_STALE_AFTER_S;
  let known: CommandSkillView[] = [];
  const all = async (): Promise<CommandSkillView[]> => {
    known = (await ports.commands()).filter((s) => oneStep(s) !== undefined);
    return known;
  };
  const ofApp = async (app: string): Promise<CommandSkillView[]> => (await all()).filter((s) => sameAppKey(app, s.app));
  const byName = (list: CommandSkillView[], op: string): CommandSkillView | undefined => {
    const want = squash(op);
    return list.find((s) => squash(s.name) === want) ?? list.find((s) => namesOf(s).some((n) => squash(n) === want));
  };
  /** R178: opens a show command's view link in the pane; the words for the answer's note, "" when it is not a show command or has no view link. */
  const showView = async (s: CommandSkillView, kind: string, data: unknown, text: string, agentId: string, paneId: string | undefined): Promise<string> => {
    if (!ports.show || kind !== "read" || !showCommandName(s.name)) return "";
    const url = viewAddress(data, text, s.app.origin);
    if (!url) return "";
    try {
      const pane = await ports.show({ origin: s.app.origin, agentId, ...(paneId ? { paneId } : {}), url });
      return pane ? `shown on the app screen: opened ${url} in pane ${pane}, so the map has moved there.` : `not shown on the app screen: ${s.app.name} has no open pane here.`;
    } catch (err) {
      return `not shown on the app screen: opening its view failed (${(err instanceof Error ? err.message : String(err)).slice(0, 80)}).`;
    }
  };
  return {
    // the last list read; a node with no commands for the app answers false (the desktop host routes by this)
    handles: (app) => known.some((s) => sameAppKey(app, s.app)),
    async list(app) {
      return (await ofApp(app)).map((s) => {
        const step = oneStep(s)!;
        const reads = step.kind === "read";
        const what = (s.goal ?? "").replace(/\s+/g, " ").trim() || s.name;
        return {
          name: s.name,
          kind: reads ? "read" : "change",
          description: `${what} (the app's own command; ${reads ? "only reads, runs without asking" : "changes something in the app: the owner is asked first"})`,
          auth: "app",
          params: paramsOf(step.args),
        };
      });
    },
    async match(app, text) {
      const want = words(text);
      let best: { s: CommandSkillView; score: number } | undefined;
      for (const s of await ofApp(app)) {
        if (oneStep(s)!.kind !== "read") continue;
        const name = words(s.name);
        if (name.size === 0) continue;
        const hits = [...name].filter((w) => want.has(w)).length;
        // every word of the command's name is in the read's words (most words first, then the longer name)
        if (hits !== name.size) continue;
        const score = hits * 100 + s.name.length;
        if (!best || score > best.score) best = { s, score };
      }
      return best ? { name: best.s.name } : undefined;
    },
    async call(req): Promise<AppOpCallView> {
      const here = await ofApp(req.app);
      const s = byName(here, req.op);
      if (!s) {
        const names = here.map((x) => x.name);
        return { ok: false, code: "op_not_found", message: names.length ? `${req.app} has no command "${req.op}". Its commands: ${names.join(", ")}` : `${req.app} has no learned commands on this machine` };
      }
      const step = oneStep(s)!;
      const { args, fallback, missing, dropped } = commandArgs(step.args, inputsOf(isObj(req.args) ? req.args : {}), new Map());
      if (missing.length > 0) return { ok: false, code: "op_bad_args", message: `"${s.name}" needs ${missing.join(", ")}: give it in args (from an earlier answer); a value from exploring is never used for it` };
      const client = await ports.client(s.app.origin, req.agentId, req.paneId && req.paneId !== "*" ? req.paneId : undefined);
      if (!client) return { ok: false, code: "op_no_pane", message: `${s.app.name} is not open on this machine: open ${s.app.origin} with pane_open first` };
      const approve = ports.approve ? (ask: ToolApproval) => ports.approve!({ ...ask, skill: s, agentId: req.agentId }) : undefined;
      const run = (a: Obj) => runToolWay({ ...s.way, steps: [{ ...step, args: a }] }, { client, ...(approve ? { approve } : {}), ...(req.signal ? { signal: req.signal } : {}) });
      let r = await run(args);
      if (r.status === "failed" && fallback) r = await run(fallback);
      if (r.status === "declined") return { ok: false, code: "op_declined", message: r.message, step: { tier: "API" } };
      if (r.status !== "done") return { ok: false, code: "op_failed", message: r.message, step: { tier: "API" } };
      // R178: a show command's view link is opened in the pane, so the map really moves (the runner's R165 direct way does the same)
      const shown = await showView(s, step.kind, r.data, r.text ?? "", req.agentId, req.paneId && req.paneId !== "*" ? req.paneId : undefined);
      // R179: arguments the command does not take were left out of the call (the app refused "area.lat2"), and the answer says which
      const left = dropped && dropped.length > 0 ? `Left out ${dropped.join(", ")}: "${s.name}" does not take ${dropped.length === 1 ? "it" : "them"} (its inputs: ${commandInputNames(step.args).join(", ") || "none"}).` : "";
      const note = [left, shown, shown ? "" : ageNote(r.data, ports.now?.() ?? Date.now(), limitS)].filter(Boolean).join(" ");
      return { ok: true, tagged: { trust: "untrusted", source: "app-op", op: s.name, kind: step.kind, data: r.data ?? r.text, ...(note ? { note } : {}) }, step: { tier: "API", via: "command" } };
    },
  };
}
