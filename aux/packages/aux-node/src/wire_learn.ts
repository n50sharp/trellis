// Learn by watching (R72, Apprentice mode): wires the learn service (mission/src/learn) to this node.
//   - panes: the A10 pane controller. view() is the pane driver's snapshot (roles, names, boxes); exec() runs a step either as
//     the owner (the owner's own hand: the same CDP input a take-over click makes, never held back by Apprentice mode) or as an
//     agent (PaneActor.act, the pane_act path: trust mode, approvals, ledger and domain checks all apply).
//   - store: the existing skills store (@trellis/skills SkillStore over <state>/skills, the node's shared skills folder), so a
//     learned skill is an app driver skill (app_origins) any agent already lists and views.
// Routes: /mission/api/learn/* (mission/src/learn/http.ts), mounted next to the other mission routes by wire_services.ts.
// Design: docs/learn-mode.md. Specification: PRD E16-S07 (app drivers as skills), E16-S20 (learned ops).

import fs from "node:fs/promises";
import path from "node:path";
import type http from "node:http";
import { SkillStore, SKILL_FILE } from "@trellis/skills";
import {
  LearnService,
  handleLearnHttp,
  type ExecAction,
  type ExecResult,
  type LearnPanePort,
  type LearnStorePort,
  type PaneView,
  type ReplayAs,
  type StoredSkill,
} from "../../mission/src/learn/index.ts";
import { toCdp } from "../../pane/src/live/input.ts";
import type { InputEvent } from "../../pane/src/index.ts";

/** The slice of PaneController the learn wiring uses (structural, so tests pass a small fake). */
export interface LearnPaneController {
  list(): Array<{ pane_id: string; title?: string }>;
  get(paneId: string):
    | {
        app: string;
        actor: {
          driver: { snapshot(): Promise<{ url: string; title: string; viewport: { w: number; h: number }; refs: Array<{ ref: string; role: string; name: string; sensitive?: boolean; box?: { x: number; y: number; w: number; h: number }; point?: { x: number; y: number } }> }> };
          act(request: unknown, opts?: { intent?: string }): Promise<{ ok: boolean; result?: string; summary: string; error?: { code: string; message: string } }>;
        };
        page: { send(method: string, params?: Record<string, unknown>): Promise<unknown> };
      }
    | undefined;
}

const KEY_CODES: Record<string, string> = { Enter: "Enter", Tab: "Tab", Escape: "Escape", Backspace: "Backspace", Delete: "Delete", ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", " ": "Space" };

function modMask(mods: string[] | undefined): number {
  let m = 0;
  for (const n of mods ?? []) m |= n === "Alt" ? 1 : n === "Control" ? 2 : n === "Meta" ? 4 : n === "Shift" ? 8 : 0;
  return m;
}

/** The owner's own hand: CDP input, the same calls a take-over click and key press make (pane/live/input.ts toCdp). */
async function execAsOwner(page: { send(m: string, p?: Record<string, unknown>): Promise<unknown> }, a: ExecAction): Promise<ExecResult> {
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
          { type: "key_down", key: a.key, code: KEY_CODES[a.key] ?? a.key, mods: modMask(a.modifiers) },
          { type: "key_up", key: a.key, code: KEY_CODES[a.key] ?? a.key, mods: modMask(a.modifiers) },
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

/** The pane controller as the learn service sees a pane. */
export function learnPanePort(ctl: LearnPaneController): LearnPanePort {
  return {
    async view(paneId): Promise<PaneView> {
      const p = ctl.get(paneId);
      if (!p) throw new Error("pane is closed");
      const s = await p.actor.driver.snapshot();
      return { url: s.url, title: s.title, viewport: s.viewport, refs: s.refs.map((r) => ({ ref: r.ref, role: r.role, name: r.name, ...(r.sensitive ? { sensitive: true } : {}), ...(r.box ? { box: r.box } : {}), ...(r.point ? { point: r.point } : {}) })) };
    },
    app(paneId) {
      const p = ctl.get(paneId);
      if (!p) return null;
      const title = ctl.list().find((i) => i.pane_id === paneId)?.title ?? "";
      return { name: title, origin: p.app };
    },
    async exec(paneId, action, as: ReplayAs): Promise<ExecResult> {
      const p = ctl.get(paneId);
      if (!p) return { ok: false, error: "pane is closed" };
      if (as === "owner") return execAsOwner(p.page, action);
      // an agent runs it through the pane_act path: refs and text name the target, x/y only when nothing else does
      const req = action.kind === "click" || action.kind === "type" ? agentRequest(action) : action;
      const out = await p.actor.act(req, { intent: "run learned skill" });
      if (out.ok) return { ok: true };
      const drafted = out.result === "drafted" || out.result === "waiting";
      return { ok: false, error: out.error?.message || out.summary || `step ${out.result ?? "failed"}`, ...(drafted ? { drafted: true } : {}) };
    },
  };
}

function agentRequest(a: Extract<ExecAction, { kind: "click" | "type" }>): unknown {
  const { x, y, text, ...rest } = a as typeof a & { text?: string };
  if (a.kind === "click") return a.ref ? { ...rest, ref: a.ref } : text ? { ...rest, text } : { ...rest, x, y };
  return a.ref ? { ...rest, text: a.text, ref: a.ref } : { ...rest, text: a.text, ...(x !== undefined ? { x, y } : {}) };
}

export interface LearnStoreOptions {
  /** The node's state dir: skills live in <stateDir>/skills, the shared skills folder agents mirror. */
  stateDir: string;
  /** Core ledger.append for the store's skill_write events. */
  append: (events: Array<{ kind: "skill_write" | "memory_write"; payload: Record<string, unknown>; sensitivity: "public" | "internal" | "secret" }>) => Promise<unknown>;
}

/** The existing skills store as the learn service's store. */
export function learnStorePort(o: LearnStoreOptions): LearnStorePort {
  const store = new SkillStore({ home: o.stateDir, append: async (e) => void (await o.append(e as never)) });
  return {
    async create(id, text) {
      await store.manage({ action: "create", name: id, content: text });
    },
    async list(): Promise<StoredSkill[]> {
      const out: StoredSkill[] = [];
      for (const s of await store.list()) {
        if (s.frontmatter["learned"] !== true) continue;
        try {
          const file = path.join(s.path, SKILL_FILE);
          const [text, st] = await Promise.all([fs.readFile(file, "utf8"), fs.stat(file)]);
          out.push({ id: s.name, text, updated_at: st.mtime.toISOString() });
        } catch {
          // a skill that cannot be read is not listed
        }
      }
      return out;
    },
    async patch(id, oldText, newText) {
      await store.manage({ action: "patch", name: id, old_string: oldText, new_string: newText });
    },
    async archive(id) {
      await store.manage({ action: "archive", name: id });
    },
  };
}

export interface LearnWiring {
  service: LearnService;
  /** Mounted on the mission routes (mountMissionHttp ext handler). */
  http: { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> };
}

export interface LearnWiringOptions {
  controller: LearnPaneController | null | undefined;
  stateDir: string | undefined;
  append: LearnStoreOptions["append"];
  settleMs?: number;
}

/** Null when this node has no pane controller or no state dir (nothing to watch, nowhere to save). */
export function createLearnWiring(o: LearnWiringOptions): LearnWiring | null {
  if (!o.controller || !o.stateDir) return null;
  const service = new LearnService({
    panes: learnPanePort(o.controller),
    store: learnStorePort({ stateDir: o.stateDir, append: o.append }),
    ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}),
  });
  return { service, http: { handle: (req, res) => handleLearnHttp(service, req, res) } };
}
