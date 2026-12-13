
import path from "node:path";
import { LearnError, CANNOT_START_HINT, appDisplayName, looksLikeAddress, type ApiLearnApproval, type ApiLearnPorts, type ExecAction, type ExecNote, type ExecResult, type LearnPanePort, type PaneRef, type PaneView, type ReplayAs } from "../../mission/src/learn/index.ts";
import { cdpToolFetch, type SeedSession } from "../../pane/src/driver/seed_probe.ts";
import { toolClient, type ToolClient, type ToolApproval, type ToolClientOptions, type ToolFetch } from "../../mission/src/learn/tool_way.ts";
import { mcpServerVersion } from "../../mission/src/learn/skill_run.ts";
import { coverProbe, pageCover } from "./cover_probe.ts";
import type { BrowserExtService } from "../../mission/src/browserext/service.ts";
import { type RunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { limitRunApprovals, runApprovalRanOut } from "../../mission/src/assist/approvals.ts";
import { toCdp } from "../../pane/src/live/input.ts";
import { type SkillRunIO } from "../../pane/src/controller/act.ts";
import type { InputEvent } from "../../pane/src/index.ts";
import { edgeNotRunningText } from "./browser_ext.ts";
import { addHostMemory, createHostApprover, lookupAddresses, readHostMemory } from "./explore_hosts.ts";
import { TIMEOUT_MAX_MS } from "../../mission/src/learn/explore_skill.ts";
import type { LearnWiringOptions } from "./wire_learn.ts";


/** The slice of PaneController the learn wiring uses (structural, so tests pass a small fake). */
export interface LearnPaneController {
  /** All open panes, or (with an agent id) the panes that agent owns. */
  list(agentId?: string): Array<{ pane_id: string; title?: string; /** the app's own site */ app?: string; url?: string; /** the agent that holds the pane */ agent_id?: string; /** D73: owner_open_app = the owner's Open app */ source?: string; in_canvas?: string }>;
  /** The agent's pane_open; an exploring session refuses it for the agent it guards (the learn wiring puts a check in front). */
  open?(params: Record<string, unknown>): Promise<unknown>;
  /** Closes a pane (the hidden pane a shared skill's test run opened). */
  close?(paneId: string, reason: string): Promise<void>;
  get(paneId: string):
    | {
        app: string;
        actor: {
          driver: { /** R154: the page node a ref is bound to */ backendNodeOf?(ref: string): number | undefined; snapshot(): Promise<{ url: string; title: string; viewport: { w: number; h: number }; /** R177: the page text (a map's position readout) */ text?: string; refs: Array<{ ref: string; role: string; name: string; sensitive?: boolean; /** a link's address (the pane driver's snapshot gives it for links) */ href?: string; box?: { x: number; y: number; w: number; h: number }; point?: { x: number; y: number } }> }> };
          act(request: unknown, opts?: { intent?: string }): Promise<{ ok: boolean; result?: string; summary: string; error?: { code: string; message: string } }>;
          /** Ledgers one step of the owner's replay as pane_action (PaneActor.recordOwnerStep). */
          recordOwnerStep?(rec: { actor: string; kind: string; summary: string; ok: boolean; label?: string; point?: { x: number; y: number }; chars?: number; extra?: Record<string, unknown> }): Promise<unknown>;
        };
        page: { send(method: string, params?: Record<string, unknown>): Promise<unknown>; on?(method: string, handler: (params: Record<string, unknown>) => void): () => void };
      }
    | undefined;
}

export const keyCode = (key: string): string => (key === " " ? "Space" : key);

export function modMask(mods: string[] | undefined): number {
  let m = 0;
  for (const n of mods ?? []) m |= n === "Alt" ? 1 : n === "Control" ? 2 : n === "Meta" ? 4 : n === "Shift" ? 8 : 0;
  return m;
}

/** The owner's own hand: CDP input, the same calls a take-over click and key press make (pane/live/input.ts toCdp). */
export async function execAsOwner(page: { send(m: string, p?: Record<string, unknown>): Promise<unknown> }, a: ExecAction): Promise<ExecResult> {
  const send = async (events: InputEvent[]): Promise<void> => {
    for (const ev of events) for (const c of toCdp(ev)) await page.send(c.method, c.params);
  };
  const clickAt = async (x: number, y: number, clicks = 1, button: "left" | "middle" | "right" = "left"): Promise<void> => {
    await send([{ type: "move", x, y }, { type: "down", x, y, button, clicks }, { type: "up", x, y, button, clicks }]);
  };
  try {
    switch (a.kind) {
      case "click":
        if (a.x === undefined || a.y === undefined) return { ok: false, error: "no place to click" };
        await clickAt(a.x, a.y, a.clickCount ?? 1, a.button ?? "left");
        return { ok: true };
      case "type":
        if (a.x !== undefined && a.y !== undefined) await clickAt(a.x, a.y);
        await send([{ type: "text", text: a.text }]);
        return { ok: true };
      case "key":
        await send([
          { type: "key_down", key: a.key, code: keyCode(a.key), mods: modMask(a.modifiers) },
          { type: "key_up", key: a.key, code: keyCode(a.key), mods: modMask(a.modifiers) },
        ]);
        return { ok: true };
      case "scroll":
        await send([{ type: "wheel", x: a.x ?? 10, y: a.y ?? 10, dx: a.dx, dy: a.dy }]);
        return { ok: true };
      case "navigate":
        await page.send("Page.navigate", { url: a.url });
        return { ok: true };
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export type RawSnapshot = { url: string; title: string; viewport: { w: number; h: number }; /** R177: the page text, readouts included */ text?: string; refs: Array<{ ref: string; role: string; name: string; sensitive?: boolean; /** D94: aria-checked / aria-pressed, when the page shows one */ checked?: boolean | "mixed"; pressed?: boolean; box?: { x: number; y: number; w: number; h: number }; point?: { x: number; y: number } }> };

export function toView(s: RawSnapshot): PaneView {
  return { url: s.url, title: s.title, viewport: s.viewport, refs: s.refs.map((r) => ({ ref: r.ref, role: r.role, name: r.name, ...(r.sensitive ? { sensitive: true } : {}), ...(r.box ? { box: r.box } : {}), ...(r.point ? { point: r.point } : {}), ...(r.checked === true || r.checked === false ? { checked: r.checked } : {}), ...(typeof r.pressed === "boolean" ? { pressed: r.pressed } : {}) })), ...(typeof s.text === "string" && s.text ? { text: s.text } : {}) };
}

/** A tool fetch that keeps what an app's MCP server says its version is (serverInfo.version of the initialize answer). */
export function versionSniffer(f: ToolFetch, keep: (version: string) => void): ToolFetch {
  return async (url, init) => {
    const r = await f(url, init);
    try {
      if (r && r.status >= 200 && r.status < 300 && typeof init?.body === "string" && init.body.includes('"initialize"')) {
        const v = mcpServerVersion(r.text);
        if (v) keep(v);
      }
    } catch {
      // the version is only a note for the run record
    }
    return r;
  };
}

/** What one agent step answered, as the learn service reads it. */
export function agentResult(out: { ok: boolean; result?: string; summary: string; error?: { code: string; message: string } }): ExecResult {
  if (out.ok) return { ok: true };
  const drafted = out.result === "drafted" || out.result === "waiting";
  return { ok: false, error: out.error?.message || out.summary || `step ${out.result ?? "failed"}`, ...(drafted ? { drafted: true } : {}) };
}

export function ownerWords(a: ExecAction): { kind: string; what: string; label?: string; chars?: number } {
  switch (a.kind) {
    case "click":
      return { kind: "click", what: `click${a.text ? ` ${a.text}` : ""}`, ...(a.text ? { label: a.text } : {}) };
    case "type":
      return { kind: "type", what: `type ${a.text.length} character${a.text.length === 1 ? "" : "s"}`, chars: a.text.length };
    case "key":
      return { kind: "key", what: `press ${a.key}` };
    case "scroll":
      return { kind: "scroll", what: "scroll" };
    case "navigate": {
      let where = a.url;
      try {
        const u = new URL(a.url);
        where = u.origin + u.pathname; // never a query string: it may carry a token
      } catch {
        // keep as given
      }
      return { kind: "navigate", what: `open ${where}` };
    }
  }
}

/**
 * The named elements of an add-on tab, read from its snapshot text: each line under "Interactive elements:" is
 * `[e12] role "name" (flag, flag)`. Only that block is read (the later "Text:" part is page text, never elements).
 */
export function extPaneRefs(text: string): PaneRef[] {
  const out: PaneRef[] = [];
  let inList = false;
  for (const line of text.split("\n")) {
    if (!inList) {
      inList = /^Interactive elements:/.test(line);
      continue;
    }
    if (/^Text:/.test(line)) break;
    const m = /^\[@?(e\d+)\]\s+(\S+)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+\(([^)]*)\))?\s*$/.exec(line);
    if (!m) continue;
    const flags = (m[4] ?? "").split(",").map((f) => f.trim());
    const name = (m[3] ?? "").replace(/\\(.)/g, "$1");
    out.push({
      ref: m[1]!,
      role: m[2]!,
      name,
      ...(name === "Sensitive field" ? { sensitive: true } : {}),
      ...(flags.includes("checked") ? { checked: true as const } : flags.includes("mixed") ? { checked: "mixed" as const } : {}),
    });
  }
  return out;
}

/** The pane controller as the learn service sees a pane. `login` names the owner in the ledger (human:<login>). */
export function learnPanePort(ctl: LearnPaneController, o: { login?: () => string } = {}): LearnPanePort {
  // The page's own title, kept from the last look at each pane, for an app whose pane title is only its address
  const pageTitles = new Map<string, string>();
  return {
    async view(paneId): Promise<PaneView> {
      const p = ctl.get(paneId);
      if (!p) throw new Error("pane is closed");
      const v = toView(await p.actor.driver.snapshot());
      if (v.title) pageTitles.set(paneId, v.title);
      return v;
    },
    app(paneId) {
      const p = ctl.get(paneId);
      if (!p) return null;
      const title = ctl.list().find((i) => i.pane_id === paneId)?.title ?? "";
      return { name: appDisplayName({ title, pageTitle: pageTitles.get(paneId), url: p.app }), origin: p.app };
    },
    // What covers a click target (the page's hit test), so a replay closes a dialog or first-run screen instead of clicking under it
    async covering(paneId, at) {
      const p = ctl.get(paneId);
      // the target is found by its node (the ref's), never by its text; a ref that cannot be resolved means "no cover" (the safe direction)
      return p && at.ref ? coverProbe(p.page, at, p.actor.driver.backendNodeOf?.(at.ref)) : null;
    },
    async pageCover(paneId) {
      const p = ctl.get(paneId);
      return p ? pageCover(p.page) : null;
    },
    async exec(paneId, action, as: ReplayAs, note?: ExecNote): Promise<ExecResult> {
      const p = ctl.get(paneId);
      if (!p) return { ok: false, error: "pane is closed" };
      if (as === "owner") {
        const res = await execAsOwner(p.page, action);
        // The owner's replay is audited like the owner's other actions (one pane_action per step; never the typed text)
        if (note && p.actor.recordOwnerStep) {
          const w = ownerWords(action);
          const point = "x" in action && action.x !== undefined && "y" in action && action.y !== undefined ? { x: action.x, y: action.y } : undefined;
          await p.actor
            .recordOwnerStep({
              actor: `human:${(o.login?.() || "owner").replace(/\s+/g, "_")}`,
              kind: w.kind,
              summary: `Replayed ${note.title}${note.step >= 0 ? ` (step ${note.step + 1} of ${note.steps})` : " (start page)"}: ${w.what}${res.ok ? "" : ` did not run (${res.error})`}`,
              ok: res.ok,
              ...(w.label ? { label: w.label } : {}),
              ...(point ? { point } : {}),
              ...(w.chars !== undefined ? { chars: w.chars } : {}),
              extra: { via: "learned_skill", skill: note.skill, skill_step: note.step + 1, skill_steps: note.steps },
            })
            .catch(() => undefined);
        }
        return res;
      }
      // an agent runs it through the pane_act path: refs and text name the target, x/y only when nothing else does
      const req = action.kind === "click" || action.kind === "type" ? agentRequest(action) : action;
      return agentResult(await p.actor.act(req, { intent: "run learned skill" }));
    },
  };
}

/** The pane actor's own steps as a pane port, for run_skill (the actor is busy with the run_skill act itself, so it cannot be re-entered). */
export function actorPanePort(base: LearnPanePort, io: SkillRunIO): LearnPanePort {
  return {
    view: async (): Promise<PaneView> => toView((await io.view()) as unknown as RawSnapshot),
    app: (paneId) => base.app(paneId),
    ...(base.covering ? { covering: (paneId: string, at: { x: number; y: number; name: string; ref?: string }) => base.covering!(paneId, at) } : {}),
    exec: async (_paneId, action): Promise<ExecResult> => {
      const req = action.kind === "click" || action.kind === "type" ? agentRequest(action) : action;
      return agentResult(await io.step(req as Record<string, unknown>));
    },
  };
}

export function agentRequest(a: Extract<ExecAction, { kind: "click" | "type" }>): unknown {
  const { x, y, text, ...rest } = a as typeof a & { text?: string };
  if (a.kind === "click") return a.ref ? { ...rest, ref: a.ref } : text ? { ...rest, text } : { ...rest, x, y };
  return a.ref ? { ...rest, text: a.text, ref: a.ref } : { ...rest, text: a.text, ...(x !== undefined ? { x, y } : {}) };
}

/** What the agent is told when nobody answered an approval in 15 minutes (plain words; it is not a "no" from the owner). */
export const RAN_OUT_MESSAGE = "the approval ran out of time (the owner did not answer within 15 minutes), so nothing was recorded. This is not a no: ask the owner again when they are at the screen.";

export interface AskOwnerOptions {
  tag: string;
  what: string;
  mission?: string;
  minion?: string;
  waitMs?: number;
  signal?: AbortSignal;
  onTimeout?: () => void;
}

/** Ask the owner via run approvals with optional timeout and abort signal, cancelling the card if unanswered. */
export async function askOwner(approvals: RunApprovals, o: AskOwnerOptions): Promise<boolean> {
  const { decision } = approvals.request({ mission_id: o.mission ?? approvals.currentMode()?.mission_id ?? (o.tag.split(":")[0] || "learn"), task_id: o.tag, minion: o.minion ?? "this machine", what: o.what });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let settled = false;
  try {
    const racers: Array<Promise<string>> = [decision.then((d) => ((settled = true), d))];
    if (o.waitMs !== undefined) racers.push(new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), o.waitMs); timer.unref?.(); }));
    if (o.signal) racers.push(new Promise<"abort">((r) => { onAbort = () => r("abort"); if (o.signal!.aborted) r("abort"); else o.signal!.addEventListener("abort", onAbort, { once: true }); }));
    const outcome = await Promise.race(racers);
    if (outcome === "timeout") o.onTimeout?.();
    return outcome === "approve";
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) o.signal?.removeEventListener("abort", onAbort);
    if (!settled) approvals.cancelTask(o.tag);
  }
}

/** The one approval of a Learn API session: a run approval on THIS machine (Agent Chat on the overlord, the page on a minion). */
export function apiLearnApprove(approvals: RunApprovals, o: { minion: string; mission: () => string | undefined }): ApiLearnPorts["approve"] {
  let n = 0;
  limitRunApprovals(approvals); // R113k: this approval runs out after 15 minutes
  return async (req: ApiLearnApproval) => {
    const task = `learn-api:${req.pane_id}:${++n}`;
    const { decision, approval } = approvals.request({ mission_id: o.mission() ?? "learn-api", task_id: task, minion: o.minion, what: req.what });
    const aborted = new Promise<"abort">((resolve) => {
      if (req.signal?.aborted) resolve("abort");
      else req.signal?.addEventListener("abort", () => resolve("abort"), { once: true });
    });
    const d = await Promise.race([decision, aborted]);
    if (d === "abort") {
      approvals.cancelTask(task);
      return { approved: false, message: "stopped waiting for the owner's approval; nothing was recorded" };
    }
    if (d !== "approve" && runApprovalRanOut(approval)) return { approved: false, message: RAN_OUT_MESSAGE };
    return d === "approve" ? { approved: true } : { approved: false, message: "the owner did not approve learning this app's API; nothing was recorded. Do not ask again for the same thing." };
  };
}

/** The one approval card when Watch/Learn starts both steps recording and data-call capture. */
export function watchLearnApprovalText(app: string, machine: string, minutes: number): string {
  return `Watch your steps and record this app's data calls on ${app}, ${machine}, for up to ${minutes} minutes. Password fields are never recorded; data calls keep addresses, shape, and sample answers with secrets removed. Stop any time.`;
}

/** The one approval card when the agent explores an app on its own. */
export function exploreApprovalText(app: string, machine: string, minutes: number): string {
  return `Explore ${app} on ${machine} by itself for up to ${minutes} minutes. It only looks around (menus, links, search) and never saves, sends, buys or deletes anything. It reads the public data the app itself loads from other sites, without asking again for each site. It records its steps and this app's data calls, with secrets removed, into skills you can keep or delete. Password fields are never recorded or typed. Stop any time.`;
}

/** most add-on page titles / ended-session notes kept; older ones go first. A day of work never gets near them. */
export const EXT_TITLES_CAP = 200;

/** Sets `key` as the newest entry of `map` and drops the oldest entries past `cap`. */
export function setCapped<V>(map: Map<string, V>, key: string, value: V, cap: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > cap) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/** Forgets the page titles of add-on tabs that are no longer open (their ids change with every add-on session). */
export function forgetClosedTitles(titles: Map<string, string>, open: ReadonlyArray<{ pane_id: string }>): void {
  if (titles.size === 0) return;
  const live = new Set(open.map((t) => t.pane_id));
  for (const id of [...titles.keys()]) if (!live.has(id)) titles.delete(id);
}

/** What the tool access needs from the learn wiring. */
export interface ToolAccessOptions extends Pick<LearnWiringOptions, "login" | "agentApprovalWaitMs" | "probeMs" | "probeGraceMs"> {
  ctl: LearnPaneController;
  ext: BrowserExtService | null;
  stateDir: string;
  approvals: RunApprovals;
  /** this machine's host name (the add-on's "not running" words) */
  hostMachine: string;
  /** the machine named on approval cards */
  cardMachine: string;
}

/** The pane port (Kheira pane or add-on tab), the app's tool client and approvals, and the add-on tab probe of one learn wiring. */
export function createToolAccess(o: ToolAccessOptions) {
  const { ctl, ext, stateDir, approvals, hostMachine, cardMachine } = o;
  const basePanes = learnPanePort(ctl, { ...(o.login ? { login: o.login } : {}) });
  /**
   * The address the pane's page is on NOW (the app moves its own hash as the map moves: \"&alt=54545&l=f&lo=..\"; the pane list keeps the
   * last address Kheira opened). A desktop pane is asked (location.href, at most 1.5 s), else the pane list's or the add-on tab's address.
   */
  const liveAddress = async (paneId: string): Promise<string | undefined> => {
    const p = ctl.get(paneId);
    if (p) {
      let timer: NodeJS.Timeout | undefined;
      try {
        const r = (await Promise.race([
          p.page.send("Runtime.evaluate", { expression: "location.href", returnByValue: true }),
          new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), 1500))),
        ])) as { result?: { value?: unknown } } | undefined;
        if (typeof r?.result?.value === "string" && r.result.value) return r.result.value;
      } catch {
        // the pane list's address below
      } finally {
        clearTimeout(timer);
      }
      return ctl.list().find((x) => x.pane_id === paneId)?.url;
    }
    return ext?.list().find((t) => t.pane_id === paneId)?.url;
  };
  // The page's real title of an add-on tab, kept from the last look (the tab list may still hold the address it had when attached)
  const extPageTitles = new Map<string, string>();
  const panes: LearnPanePort = ext
    ? {
        ...basePanes,
        async view(paneId, vo) {
          if (!ext.isExtId(paneId)) return basePanes.view(paneId, vo);
          const tab = ext.list().find((t) => t.pane_id === paneId);
          if (!tab) throw new Error("pane is closed");
          // The add-on's page text lists the named elements ("[e1] button "Compose""); a replay and the test run of a saved skill
          // find their targets in it (an empty list made every skill saved on a tab "not found")
          // Only a replay asks for them ({ refs: true }): recording does not wait on a page read it does not need.
          const wantRefs = vo?.refs === true;
          let title = tab.title;
          const needTitle = !title || looksLikeAddress(title);
          const snap = wantRefs || needTitle
            ? await Promise.resolve()
                .then(() => ext.snapshot(paneId))
                .catch(() => undefined)
            : undefined;
          const text = typeof snap?.text === "string" ? snap.text : "";
          // A tab titled by its address ("127.0.0.1:42003") has the app's real name in the page title of the add-on snapshot ("Page:" line)
          if (needTitle) {
            const m = /^Page:[ \t]*(.*)$/m.exec(text);
            const page = m?.[1]?.trim();
            if (page && page !== "(untitled)") {
              title = page;
              if (!looksLikeAddress(page)) {
                forgetClosedTitles(extPageTitles, ext.list());
                setCapped(extPageTitles, paneId, page, EXT_TITLES_CAP);
              }
            }
          }
          const vp = /Viewport: (\d+)x(\d+) CSS px/.exec(text);
          const url = typeof snap?.url === "string" && snap.url ? snap.url : tab.url;
          return { url, title, viewport: vp ? { w: Number(vp[1]), h: Number(vp[2]) } : { w: 1280, h: 800 }, refs: wantRefs ? extPaneRefs(text) : [], ...(wantRefs && text ? { text } : {}) };
        },
        app(paneId) {
          const local = basePanes.app(paneId);
          if (local) return local;
          const tab = ext.list().find((t) => t.pane_id === paneId);
          // The page's real title when it is known (it may arrive after the tab was attached), else the site's name in words, never an address
          return tab ? { name: appDisplayName({ title: tab.title, pageTitle: extPageTitles.get(paneId), url: tab.url, friendly: true }), origin: tab.url } : null;
        },
        async exec(paneId, action, as, note) {
          if (!ext.isExtId(paneId)) return basePanes.exec(paneId, action, as, note);
          const req = action.kind === "click" || action.kind === "type" ? agentRequest(action) : action;
          const out = await ext.act(paneId, as === "owner" ? "owner" : "agent", req as Record<string, unknown>, { intent: "run learned skill" });
          return agentResult(out);
        },
      }
    : basePanes;
  // What each app's MCP server said its version is (serverInfo.version), per origin: the run record's app_version
  const mcpVersions = new Map<string, string>();
  // The app's own tools. The fetcher sends NO sign-in: a node fetch has no cookies (and does not follow a redirect to another site), the
  // pane's own fetch is told credentials "omit". A change step asks the owner on this machine's run approvals, like the one learning approval.
  const nodeToolFetch = (): ToolFetch => async (url, init) => {
    const r = await fetch(url, { method: init?.method ?? "GET", ...(init?.body !== undefined ? { body: init.body } : {}), ...(init?.headers ? { headers: init.headers } : {}), credentials: "omit", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MAX_MS) });
    const text = (await r.text()).slice(0, 100_000);
    const sid = r.headers.get("mcp-session-id");
    return { status: r.status, text, ...(sid ? { headers: { "mcp-session-id": sid } } : {}) };
  };
  const toolClientFor = (origin: string, paneId: string, opts?: ToolClientOptions): ToolClient | undefined => {
    const keep = (v: string): void => void mcpVersions.set(origin, v);
    if (ext?.isExtId(paneId)) return toolClient(origin, versionSniffer(nodeToolFetch(), keep), opts);
    const pane = ctl.get(paneId);
    // The fetch itself may wait as long as the longest learned timeout; the client's own limit (6 s, or the command's learned one) decides
    return pane ? toolClient(origin, versionSniffer(cdpToolFetch(pane.page as SeedSession, origin, { timeoutMs: TIMEOUT_MAX_MS }), keep), opts) : undefined;
  };
  // How long each command may take (learned by the app's exploring skill: twice the time it took while exploring, 6..30 s), per app origin;
  // and the times seen while exploring now, which the run's review turns into the next ones
  const toolLimits = new Map<string, Record<string, number>>();
  const toolSeen = new Map<string, Record<string, number>>();
  const toolOpts = (origin: string, observe: boolean): ToolClientOptions => ({
    timeoutFor: (step) => toolLimits.get(origin)?.[step.tool],
    ...(observe
      ? {
          onTime: (step, ms, ok) => {
            if (!ok) return;
            const m = toolSeen.get(origin) ?? {};
            m[step.tool] = Math.max(m[step.tool] ?? 0, ms);
            toolSeen.set(origin, m);
          },
        }
      : {}),
  });
  let toolAsk = 0;
  const toolsPort = {
    client: (origin: string, paneId: string) => toolClientFor(origin, paneId, toolOpts(origin, false)),
    appVersion: (origin: string): string | undefined => mcpVersions.get(origin),
    approve: (ask: ToolApproval & { skill: string; title: string; app: string }) =>
      askOwner(approvals, { tag: `learn-tool:${ask.skill}:${++toolAsk}`, minion: cardMachine, what: `Run the skill "${ask.title}" in ${ask.app}: ${ask.words}. This changes something in the app, so it needs your approval every time.`, waitMs: o.agentApprovalWaitMs ?? 170_000 }),
  };
  const approvedOriginsByPane = new Map<string, Set<string>>();
  let hostAsk = 0;
  // The one explore card covers the public data the app itself loads (aux-node/src/explore_hosts.ts): a read of another site is allowed
  // without a card, its host is remembered for the app (<state>/learn-hosts) and its origin joins the run's allowed origins; a card is asked
  // only for a host that is not a public address, or for anything that would send or change data.
  const hostsDir = path.join(stateDir, "learn-hosts");
  const approveHostFor = (paneId: string, appOrigin: string, onApproved?: (origin: string) => void) => {
    let origins = approvedOriginsByPane.get(paneId);
    if (!origins) approvedOriginsByPane.set(paneId, (origins = new Set()));
    return createHostApprover({
      appName: panes.app(paneId)?.name ?? appOrigin,
      remembered: (host) => readHostMemory(hostsDir, appOrigin).has(host),
      remember: (host) => addHostMemory(hostsDir, appOrigin, host),
      resolve: lookupAddresses,
      onAllowed: (origin) => {
        origins!.add(origin);
        onApproved?.(origin);
      },
      ask: (what) => askOwner(approvals, { tag: `learn-host:${paneId}:${++hostAsk}`, mission: approvals.currentMode()?.mission_id ?? "learn-api", minion: cardMachine, what, waitMs: o.agentApprovalWaitMs ?? 170_000 }),
    });
  };
  const edgeGoneError = (app?: string): LearnError =>
    new LearnError("E_UNAVAILABLE", edgeNotRunningText(hostMachine, app));
  const addonDisconnected = (paneId?: string): boolean => {
    if (!ext || ext.status().connected) return false;
    if (paneId && ext.isExtId(paneId)) return true;
    return ext.isPaired();
  };

  /**
   * An attached browser tab that does not answer (Ryzen: "read EPIPE", "the browser did not answer in
   * 30 s") is found BEFORE any approval card, and said plainly. Before, the card came first, the start failed after the owner's yes with
   * nothing in Agent Chat, and every retry asked a new card. Only add-on tabs are asked here: Kheira's own pane is on this machine's pipe.
   * The add-on's own page read answers only when the tab's pipe is alive (panes.view keeps a dead tab's listed title). A read that fails
   * within the grace time (default 750 ms) throws: no card. One that has not answered by then lets the card go up; `late` resolves to its
   * error if it fails later (the card is then withdrawn), else to undefined. An add-on without a page read is not asked.
   */
  const askTab = async (paneId: string): Promise<{ title?: string; late?: Promise<Error | undefined> }> => {
    if (!ext || !ext.isExtId(paneId)) return {};
    const ms = o.probeMs ?? 10_000;
    const graceMs = Math.min(ms, o.probeGraceMs ?? 750);
    let limit: ReturnType<typeof setTimeout> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const outcome = new Promise<{ snap?: { title?: unknown }; err?: Error }>((resolve) => {
      limit = setTimeout(() => resolve({ err: new Error(`it did not answer in ${Math.max(1, Math.round(ms / 1000))} s`) }), ms);
      limit.unref?.();
      Promise.resolve()
        .then(() => ext.snapshot(paneId))
        .then(
          (snap) => resolve({ snap: snap ?? {} }),
          (e: unknown) => resolve({ err: e instanceof Error ? e : new Error(String(e)) }),
        );
    }).finally(() => clearTimeout(limit));
    const first = await Promise.race([
      outcome,
      new Promise<undefined>((resolve) => {
        grace = setTimeout(() => resolve(undefined), graceMs);
        grace.unref?.();
      }),
    ]).finally(() => clearTimeout(grace));
    if (!first) return { late: outcome.then((r) => r.err) };
    if (first.err) throw first.err;
    const t = first.snap?.title;
    const title = typeof t === "string" && t.trim() ? t.trim() : (await panes.view(paneId).catch(() => undefined))?.title;
    return title ? { title } : {};
  };
  const notAnswering = (label: string, e: unknown): LearnError => {
    if (ext && !ext.status().connected) return edgeGoneError(label);
    const why = ((e as Error)?.message ?? String(e)).replace(/[.\s]+$/, "");
    return new LearnError("E_UNAVAILABLE", `your browser tab with ${label} is not answering (${why}). ${CANNOT_START_HINT}`);
  };
  /** The tab's look for Watch/Learn and exploring: the plain refusal, or the page title and a racer that resolves only to a late failure. */
  const probeTab = async (paneId: string, label: string): Promise<{ title?: string; lateFail?: Promise<LearnError> }> => {
    let r: Awaited<ReturnType<typeof askTab>>;
    try {
      r = await askTab(paneId);
    } catch (e) {
      throw notAnswering(label, e);
    }
    if (!r.late) return r.title ? { title: r.title } : {};
    const lateFail = r.late.then((e) => (e ? notAnswering(label, e) : new Promise<never>(() => {})));
    return { lateFail };
  };

  return { panes, liveAddress, mcpVersions, toolClientFor, toolOpts, toolLimits, toolSeen, toolsPort, approvedOriginsByPane, approveHostFor, edgeGoneError, addonDisconnected, askTab, notAnswering, probeTab };
}
export type ToolAccess = ReturnType<typeof createToolAccess>;
