// Owner "Open app..." service on the overlord. POST /mission/api/missions/:id/open-app {node_id, url, allow?}
// validates the address, checks the machine is online and the host is allowed for this mission, asks the minion to open a
// browser pane (carrier: fleet kind terminal.run with an `open_app` object; the minion answers terminal.out with
// `open_app_result`), records the owner's allow as a mission+machine+host permit and writes one audit row (pane_opened).
// Failure bodies are {error:{code,message}}; an offline machine is 409.
import fs from "node:fs";
import { validateAppUrl, type AppUrl } from "./url.ts";
import { addOnPaired, browserAppLine, browserMode, tryRealTab, type OpenedIn } from "./auto.ts";
import { isDesktopPaneId } from "./minion.ts";
import { atomicWriteJsonSync } from "@trellis/aux-sdk";

/**
 * The mission id the Operate page uses with "No mission" picked (POST /mission/api/missions/_none/open-app). The pane opens on the
 * chosen machine's canvas tied to no mission: no mission apps (the owner's allow box decides, remembered under this id), and the
 * messages and the pane_opened row carry no mission_id. Real mission ids are m-<ULID>, so this one never clashes.
 */
export const NO_MISSION_ID = "_none";
/** The mission fields of a message or ledger row: none for NO_MISSION_ID. */
const missionField = (id: string): { mission_id?: string } => (id === NO_MISSION_ID ? {} : { mission_id: id });

export class OpenAppError extends Error {
  code: string;
  status: number;
  /** a pane the machine kept open although the open failed (unreachable address): the canvas shows it with the message */
  pane_id?: string;
  constructor(code: string, status: number, message: string, pane_id?: string) {
    super(message);
    if (pane_id) this.pane_id = pane_id;
    this.code = code;
    this.status = status;
  }
}

export interface Permit {
  mission_id: string;
  node_id: string;
  /** host:port the owner allowed */
  host: string;
  by: string;
  at: string;
}

/** Mission-scoped allows. Persisted to a JSON file when a path is given (stateDir/open-app-permits.json). */
export interface PermitStore {
  has(missionId: string, nodeId: string, hostKey: string): boolean;
  add(p: Permit): void;
  list(missionId: string, nodeId?: string): Permit[];
}

export function createPermitStore(file?: string): PermitStore {
  let rows: Permit[] = [];
  if (file) {
    try {
      const v = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      if (Array.isArray(v)) rows = v.filter((r): r is Permit => !!r && typeof r === "object" && typeof (r as Permit).host === "string");
    } catch { /* first run, or an unreadable file: start empty */ }
  }
  const same = (p: Permit, m: string, n: string, h: string): boolean => p.mission_id === m && p.node_id === n && p.host === h;
  return {
    has: (m, n, h) => rows.some((p) => same(p, m, n, h)),
    add(p) {
      if (rows.some((r) => same(r, p.mission_id, p.node_id, p.host))) return;
      rows.push(p);
      if (file) {
        atomicWriteJsonSync(file, rows, { space: 2 });
      }
    },
    list: (m, n) => rows.filter((p) => p.mission_id === m && (n === undefined || p.node_id === n)),
  };
}

export interface MachineInfo {
  node_id: string;
  name: string;
  online: boolean;
  /** the main machine (overlord): its pane opens locally (OpenAppDeps.askLocal), not over the fleet */
  overlord?: boolean;
}

export interface OpenAppDeps {
  /** null for a node the fleet does not know */
  machine: (nodeId: string) => Promise<MachineInfo | null>;
  /** Sends the request to the minion and resolves with its answer; rejects (or times out) when it does not answer. */
  ask: (nodeId: string, requestId: string, msg: { open_app?: unknown; close_app?: unknown }) => Promise<MinionAnswer>;
  /** Opens/closes the pane on this overlord's own controller; absent when it has no pane capability. */
  askLocal?: (requestId: string, msg: { open_app?: unknown; close_app?: unknown }) => Promise<MinionAnswer>;
  /** Starts (open_app) or closes (close_app, v1.4.0 cu25) a desktop app on this overlord's own Windows desktop, in-process; absent when the overlord has no desktop path. */
  askLocalDesktop?: (requestId: string, msg: { open_app?: unknown; close_app?: unknown }) => Promise<MinionAnswer>;
  /** Opens a web address in this overlord's own real browser via BrowserExtService.openTab. */
  openLocalTab?: (url: string, opts?: { waitMs?: number }) => Promise<MinionAnswer>;
  /** true when this overlord's own browser add-on was paired (default: the node's browser extension wiring). */
  browserPaired?: () => boolean | Promise<boolean>;
  append: (events: Array<{ kind: string; payload: Record<string, unknown>; sensitivity?: string }>) => Promise<unknown>;
  permits: PermitStore;
  /** The mission's own web apps (setup systems -> apps); null when the mission does not exist. */
  missionApps: (missionId: string) => Promise<string[] | null> | string[] | null;
  /** Prototype open mode (core.toml [prototype] open): any http(s) address opens, no allow step, no permit is added. Demos only. */
  prototypeOpen?: boolean;
  now?: () => Date;
  newId?: () => string;
}

export type MinionAnswer = { pane_id?: string; url?: string; title?: string; source?: string; opened_by?: string; desktop_app?: string; app?: string; window?: { title: string; process: string; pid: number }; window_query?: { name: string; process?: string }; opened_in?: OpenedIn; note?: string; error?: { code?: string; message?: string; pane_id?: string } };

export interface OpenAppResult {
  pane_id: string;
  node_id: string;
  url: string;
  /** What the pane is labelled with (the minion's stamp title, else the address). */
  title: string;
  source: "owner_open_app" | "browser_ext";
  opened_by: string;
  /** Which browser the page opened in: the owner's real browser (through the add-on) or Trellis's own. Left out only when
   * this machine has no browser extension service at all (a node with no pane service, which cannot open a web page anyway)
   * and by an older minion that does not say. */
  opened_in?: OpenedIn;
  /** A plain sentence when Open app fell back to Trellis's own browser by itself (add-on not set up, or no answer) */
  note?: string;
}

/** What Open app answers for a desktop app: no address, the window and the query for desktop_snapshot / desktop_act. */
export interface OpenDesktopResult {
  pane_id: string;
  node_id: string;
  title: string;
  desktop_app: string;
  window: { title: string; process: string; pid: number };
  window_query: { name: string; process?: string };
  source: "owner_open_app";
  opened_by: string;
  /** A browser app that opened but Kheira cannot reach (the add-on is not set up or did not answer): what to tell the owner */
  note?: string;
}

export interface KnownApp {
  url: string;
  host: string;
  /** "mission" = named in the mission setup, "permit" = the owner allowed it earlier */
  source: "mission" | "permit";
}

export interface OpenAppService {
  open(i: { mission_id: string; node_id: string; url?: unknown; desktop_app?: unknown; allow?: unknown; canvas?: unknown; real_browser?: unknown; by: string }): Promise<OpenAppResult | OpenDesktopResult>;
  close(i: { mission_id: string; node_id: string; pane_id: unknown; by: string }): Promise<{ pane_id: string; node_id: string }>;
  /** Apps already allowed for this machine in this mission, for the form's picker. */
  known(i: { mission_id: string; node_id: string }): Promise<KnownApp[]>;
  /** True in prototype open mode: the form shows no allow box. */
  readonly prototypeOpen: boolean;
}

function hostsOf(apps: string[]): Map<string, AppUrl> {
  const out = new Map<string, AppUrl>();
  for (const a of apps) {
    const v = validateAppUrl(a);
    if (v.ok) out.set(v.value.key, v.value);
  }
  return out;
}

export function createOpenApp(d: OpenAppDeps): OpenAppService {
  const now = d.now ?? (() => new Date());
  let n = 0;
  const newId = d.newId ?? (() => `openapp-${Date.now().toString(36)}-${(n++).toString(36)}`);

  async function mission(id: unknown): Promise<string[]> {
    if (typeof id !== "string" || id === "") throw new OpenAppError("E_BAD_REQUEST", 400, "mission id is required");
    if (id === NO_MISSION_ID) return []; // R138: no mission, no mission apps
    const apps = await d.missionApps(id);
    if (apps === null) throw new OpenAppError("E_NOT_FOUND", 404, `mission ${id} not found`);
    return apps;
  }
  async function online(nodeId: unknown, needLocalPanes = true): Promise<MachineInfo> {
    if (typeof nodeId !== "string" || nodeId.trim() === "") throw new OpenAppError("E_BAD_REQUEST", 400, "node_id is required");
    const m = await d.machine(nodeId);
    if (!m) throw new OpenAppError("E_NOT_FOUND", 404, `machine ${nodeId} is not in this fleet`);
    if (needLocalPanes && m.overlord && !d.askLocal) {
      throw new OpenAppError("E_PANE_UNAVAILABLE", 409, `${m.name} (the main machine) has no browser pane configured; enable [pane] in its core config (enabled = true, browser = <path>) and restart it`);
    }
    if (!m.online) throw new OpenAppError("E_CONFLICT", 409, `${m.name} is offline; try again when it is back`);
    return m;
  }
  function failure(m: MachineInfo, a: MinionAnswer): OpenAppError {
    const e = a.error ?? {};
    // the machine's own words, unchanged (a Windows pane defect must read plainly)
    // cu25: a desktop window Kheira did not open is a refusal (403); an app that asks to save is a conflict (409), its window stays open
    const status = e.code === "E_NOT_ALLOWED" ? 403 : e.code === "E_ASKS_TO_SAVE" ? 409 : 502;
    return new OpenAppError(typeof e.code === "string" && e.code ? e.code : "E_OPEN_FAILED", status, e.message || `${m.name} could not open the app`, typeof e.pane_id === "string" ? e.pane_id : undefined);
  }

  // the main machine opens on its own pane controller, every other machine over the fleet
  const send = (m: MachineInfo, msg: { open_app?: unknown; close_app?: unknown }): Promise<MinionAnswer> =>
    m.overlord ? d.askLocal!(newId(), msg) : d.ask(m.node_id, newId(), msg);

  const NOT_WINDOWS = (m: MachineInfo): string => `Desktop apps are Windows only; ${m.name} is not a Windows machine.`;
  // A desktop app has no address and no host to allow (the owner's click is the approval); the machine must be online.
  async function openDesktop(i: { mission_id: string; node_id: string; desktop_app?: unknown; canvas?: unknown; by: string }): Promise<OpenAppResult | OpenDesktopResult> {
    const name = typeof i.desktop_app === "string" ? i.desktop_app.trim() : "";
    if (!name) throw new OpenAppError("E_BAD_REQUEST", 400, "Say which app to start, for example notepad.");
    await mission(i.mission_id);
    if (typeof i.node_id !== "string" || i.node_id.trim() === "") throw new OpenAppError("E_BAD_REQUEST", 400, "node_id is required");
    const m = await d.machine(i.node_id);
    if (!m) throw new OpenAppError("E_NOT_FOUND", 404, `machine ${i.node_id} is not in this fleet`);
    if (!m.online) throw new OpenAppError("E_CONFLICT", 409, `${m.name} is offline; try again when it is back`);
    if (m.overlord && !d.askLocalDesktop) throw new OpenAppError("E_NOT_SUPPORTED", 501, NOT_WINDOWS(m));
    const msg = { open_app: { ...missionField(i.mission_id), desktop_app: name, by: i.by, ...(i.canvas === "main" || i.canvas === "second" ? { canvas: i.canvas } : {}) } };
    let answer: MinionAnswer;
    try {
      answer = await (m.overlord ? d.askLocalDesktop!(newId(), msg) : d.ask(m.node_id, newId(), msg));
    } catch (err) {
      throw new OpenAppError("E_UNAVAILABLE", 504, `${m.name} did not answer: ${(err as Error).message}`);
    }
    if (answer.error) {
      // the machine does not know its own name: the owner is told which machine is not Windows
      if (answer.error.code === "E_NOT_SUPPORTED" && /^Desktop apps are Windows only/.test(answer.error.message ?? "")) throw new OpenAppError("E_NOT_SUPPORTED", 501, NOT_WINDOWS(m));
      throw failure(m, answer);
    }
    // A browser app (--app-id) the minion attached to the add-on answers as a real-browser tab, not a desktop window
    if (answer.pane_id && answer.opened_in === "real_browser" && !answer.window) {
      const title = typeof answer.title === "string" && answer.title.trim() ? answer.title.trim() : name;
      const url = typeof answer.url === "string" ? answer.url : "";
      const by = typeof answer.opened_by === "string" && answer.opened_by ? answer.opened_by : i.by;
      await d.append([{
        kind: "pane_opened",
        sensitivity: "internal",
        payload: { ...missionField(i.mission_id), pane_id: answer.pane_id, title, node_id: m.node_id, machine: m.name, app: url || name, url, by: i.by, source: "browser_ext", opened_in: "real_browser", note: `${i.by} opened the app ${name} on ${m.name}; it opened in the real browser with the add-on` },
      }]);
      return { pane_id: answer.pane_id, node_id: m.node_id, url, title, source: "browser_ext", opened_by: by, opened_in: "real_browser" };
    }
    if (!answer.pane_id || !answer.window) throw failure(m, answer);
    const title = typeof answer.title === "string" && answer.title.trim() ? answer.title.trim() : answer.window.title;
    const app = typeof answer.app === "string" && answer.app ? answer.app : name;
    const by = typeof answer.opened_by === "string" && answer.opened_by ? answer.opened_by : i.by;
    await d.append([{
      kind: "pane_opened",
      sensitivity: "internal",
      payload: {
        ...missionField(i.mission_id), pane_id: answer.pane_id, agent_id: i.by, task_id: "", reason: "owner_open_app", title, node_id: m.node_id, machine: m.name,
        app: `desktop:${name.toLowerCase()}`, desktop: true, window_title: answer.window.title, window_process: answer.window.process, by: i.by, source: "owner_open_app",
        note: `${i.by} started ${app} on ${m.name}${typeof answer.note === "string" && answer.note.trim() ? `. ${answer.note.trim()}` : ""}`,
      },
    }]);
    return {
      pane_id: answer.pane_id, node_id: m.node_id, title, desktop_app: typeof answer.desktop_app === "string" && answer.desktop_app ? answer.desktop_app : name,
      window: answer.window, window_query: answer.window_query ?? { name: title }, source: "owner_open_app", opened_by: by,
      ...(typeof answer.note === "string" && answer.note.trim() ? { note: answer.note.trim() } : {}),
    };
  }

  const proto = d.prototypeOpen === true;
  return {
    prototypeOpen: proto,
    async open(i) {
      // A full program line that starts a known browser with one web address is that web address, not a program
      let rawUrl: unknown = i.url;
      let fromLine = false;
      if (i.desktop_app !== undefined && i.desktop_app !== null) {
        // A browser line with --app-id has no address: it goes to the machine as a program line and the minion attaches the add-on
        const u = browserAppLine(i.desktop_app)?.url ?? null;
        if (u === null) return openDesktop(i);
        rawUrl = u;
        fromLine = true;
      }
      const v = validateAppUrl(rawUrl);
      if (!v.ok) throw new OpenAppError("E_BAD_REQUEST", 400, v.message);
      const app = v.value;
      const apps = await mission(i.mission_id);
      const m = await online(i.node_id, false);
      // On a minion a browser app always opens in the real browser (else Kheira cannot reach it); a plain address follows the request
      const mode = fromLine && !m.overlord ? "real" : browserMode(i.real_browser);
      const allowedByMission = hostsOf(apps).has(app.key);
      const allowedByPermit = d.permits.has(i.mission_id, m.node_id, app.key);
      const ticked = i.allow === true;
      // the owner typing a whole browser line is the approval (as for any program Open app starts); a plain address needs the host allowed
      if (!proto && !fromLine && !allowedByMission && !allowedByPermit && !ticked) {
        throw new OpenAppError("E_APPROVAL_REQUIRED", 403, `${app.host} is not allowed on ${m.name} for this mission yet; tick the allow box to open it`);
      }
      const openReal = async (opts?: { waitMs: number }): Promise<MinionAnswer> => {
        try {
          if (d.openLocalTab) return await d.openLocalTab(app.url, opts);
          const mod = await import("../../../aux-node/src/browser_ext.ts");
          const ext = mod.nodeBrowserExt();
          if (!ext) throw new OpenAppError("E_UNAVAILABLE", 503, "this machine has no browser extension service");
          const p = await ext.openTab(app.url, opts);
          return { pane_id: p.pane_id, url: p.url, title: p.title, source: p.source, opened_by: p.opened_by };
        } catch (err) {
          if (err instanceof OpenAppError) throw err;
          const code = err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : "E_OPEN_FAILED";
          throw new OpenAppError(code, code === "E_BAD_REQUEST" ? 400 : 502, err instanceof Error ? err.message : String(err));
        }
      };
      let answer: MinionAnswer;
      let openedIn: OpenedIn | undefined = "trellis_browser";
      let note: string | undefined;
      if (m.overlord) {
        let real: MinionAnswer | undefined;
        if (mode === "real") real = await openReal();
        else if (mode === "auto") ({ opened: real, note } = await tryRealTab({ paired: await addOnPaired(d.browserPaired), machine: m.name, open: openReal }));
        if (real) {
          answer = real;
          openedIn = "real_browser";
        } else {
          if ((await addOnPaired(d.browserPaired)) === null) openedIn = undefined; // no extension service here: nothing to say
          answer = await sendTrellis(m);
        }
      } else {
        try {
          answer = await send(m, { open_app: { ...missionField(i.mission_id), url: app.url, by: i.by, ...(i.canvas === "main" || i.canvas === "second" ? { canvas: i.canvas } : {}), ...(mode === "auto" ? {} : { real_browser: mode === "real" }) } }); // auto: the minion decides
        } catch (err) {
          throw new OpenAppError("E_UNAVAILABLE", 504, `${m.name} did not answer: ${(err as Error).message}`);
        }
        if (!answer.error) {
          // the minion says where it opened; an older one does not, and its source tells
          openedIn = answer.opened_in === "real_browser" || answer.opened_in === "trellis_browser" ? answer.opened_in : answer.source === "browser_ext" ? "real_browser" : undefined;
          if (typeof answer.note === "string" && answer.note.trim()) note = answer.note.trim();
        }
      }
      if (answer.error || !answer.pane_id) throw failure(m, answer);
      const at = now().toISOString();
      const grant = !proto && ticked && !allowedByMission && !allowedByPermit;
      if (grant) d.permits.add({ mission_id: i.mission_id, node_id: m.node_id, host: app.key, by: i.by, at });
      const source = answer.source === "browser_ext" ? "browser_ext" : "owner_open_app";
      await d.append([{
        kind: "pane_opened",
        sensitivity: "internal",
        payload: {
          ...missionField(i.mission_id), pane_id: answer.pane_id, title: typeof answer.title === "string" && answer.title ? answer.title : app.url, node_id: m.node_id, machine: m.name, app: app.url, url: app.url, by: i.by, source, ...(openedIn ? { opened_in: openedIn } : {}),
          ...(grant ? { allowed_host: app.key } : {}),
          note: `${i.by} opened ${app.url} on ${m.name}${grant ? `; allowed ${app.key} for this mission` : ""}${note ? `. ${note}` : ""}`,
        },
      }]);
      const title = typeof answer.title === "string" && answer.title.trim() ? answer.title.trim() : app.url;
      return { pane_id: answer.pane_id, node_id: m.node_id, url: app.url, title, source, opened_by: typeof answer.opened_by === "string" && answer.opened_by ? answer.opened_by : i.by, ...(openedIn ? { opened_in: openedIn } : {}), ...(note ? { note } : {}) };

      // Trellis's own browser on the main machine (its pane controller) or, over the fleet, on a minion
      async function sendTrellis(machine: MachineInfo): Promise<MinionAnswer> {
        if (machine.overlord && !d.askLocal) {
          throw new OpenAppError("E_PANE_UNAVAILABLE", 409, `${machine.name} (the main machine) has no browser pane configured; enable [pane] in its core config (enabled = true, browser = <path>) and restart it`);
        }
        try {
          // real_browser false is explicit: the handler reads a missing field as auto and would try the add-on again
          return await send(machine, { open_app: { ...missionField(i.mission_id), url: app.url, by: i.by, ...(i.canvas === "main" || i.canvas === "second" ? { canvas: i.canvas } : {}), real_browser: false } });
        } catch (err) {
          throw new OpenAppError("E_UNAVAILABLE", 504, `${machine.name} did not answer: ${(err as Error).message}`);
        }
      }
    },

    async close(i) {
      await mission(i.mission_id);
      // cu25: a desktop window is closed by the machine that opened it (the desktop path), never by a browser pane controller
      const desktop = isDesktopPaneId(i.pane_id);
      const m = await online(i.node_id, !desktop);
      if (typeof i.pane_id !== "string" || i.pane_id === "") throw new OpenAppError("E_BAD_REQUEST", 400, "pane_id is required");
      if (desktop && m.overlord && !d.askLocalDesktop) throw new OpenAppError("E_NOT_SUPPORTED", 501, NOT_WINDOWS(m));
      const msg = { close_app: { ...missionField(i.mission_id), pane_id: i.pane_id, by: i.by } };
      let answer: MinionAnswer;
      try {
        answer = await (desktop && m.overlord ? d.askLocalDesktop!(newId(), msg) : send(m, msg));
      } catch (err) {
        throw new OpenAppError("E_UNAVAILABLE", 504, `${m.name} did not answer: ${(err as Error).message}`);
      }
      if (answer.error?.code === "E_NOT_SUPPORTED" && /^Desktop apps are Windows only/.test(answer.error.message ?? "")) throw new OpenAppError("E_NOT_SUPPORTED", 501, NOT_WINDOWS(m));
      if (answer.error) throw failure(m, answer);
      return { pane_id: i.pane_id, node_id: m.node_id };
    },

    async known(i) {
      const apps = await mission(i.mission_id);
      const out: KnownApp[] = [];
      const seen = new Set<string>();
      for (const [key, a] of hostsOf(apps)) { seen.add(key); out.push({ url: a.url, host: key, source: "mission" }); }
      for (const p of d.permits.list(i.mission_id, i.node_id)) {
        if (seen.has(p.host)) continue;
        seen.add(p.host);
        out.push({ url: `http://${p.host}/`, host: p.host, source: "permit" });
      }
      return out;
    },
  };
}
