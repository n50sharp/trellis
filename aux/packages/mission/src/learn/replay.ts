// Replays a learned skill (R72): every target is found again by role and name first, then by name alone, then by its
// text. D86: a target that had a name and is gone from the page stops the replay with "Step N: <label> not found" and
// clicks nothing; where it was (scaled to the viewport) is used only for a target that never had a name. Typed secrets are not in the skill, so a replay that
// reaches one stops and says so (needs_input) instead of guessing.

import type { ExecAction, LearnPanePort, LearnStep, LearnTarget, LearnedSkillData, PaneRef, PaneView, ReplayAs, ReplayResult, ReplayStepResult } from "./types.ts";

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

function dist(r: PaneRef, p: { x: number; y: number }): number {
  const c = r.point ?? (r.box ? { x: r.box.x + r.box.w / 2, y: r.box.y + r.box.h / 2 } : undefined);
  if (!c) return Number.MAX_SAFE_INTEGER;
  return Math.hypot(c.x - p.x, c.y - p.y);
}

export type Via = "role+name" | "name" | "text" | "coords" | "none";

export interface Found {
  via: Via;
  ref?: PaneRef;
  x?: number;
  y?: number;
}

function scaled(t: LearnTarget, view: PaneView): { x: number; y: number } {
  const sx = t.vw > 0 && view.viewport.w > 0 ? view.viewport.w / t.vw : 1;
  const sy = t.vh > 0 && view.viewport.h > 0 ? view.viewport.h / t.vh : 1;
  return { x: Math.round(t.point.x * sx), y: Math.round(t.point.y * sy) };
}

/** Finds the element a recorded target means in the page as it is now. */
export function findTarget(t: LearnTarget, view: PaneView): Found {
  const want = norm(t.name);
  if (want !== "") {
    const pick = (list: PaneRef[]): PaneRef | undefined => [...list].sort((a, b) => dist(a, t.point) - dist(b, t.point))[0];
    const exact = view.refs.filter((r) => norm(r.name) === want);
    const byRole = pick(exact.filter((r) => r.role === t.role));
    if (byRole) return { via: "role+name", ref: byRole };
    const byName = pick(exact);
    if (byName) return { via: "name", ref: byName };
    const part = pick(view.refs.filter((r) => norm(r.name).includes(want) || (norm(r.name) !== "" && want.includes(norm(r.name)))));
    if (part) return { via: "text", ref: part };
  }
  // D86: a named button that is gone is NOT clicked at its old spot (that clicked something else and reported done)
  if (want !== "") return { via: "none" };
  const p = scaled(t, view);
  return { via: "coords", x: p.x, y: p.y };
}

function actionFor(step: LearnStep, found: Found | undefined): ExecAction | null {
  const where = (): { ref?: string; x?: number; y?: number; text?: string } => {
    if (!found) return {};
    if (found.ref) {
      const c = found.ref.point ?? (found.ref.box ? { x: found.ref.box.x + found.ref.box.w / 2, y: found.ref.box.y + found.ref.box.h / 2 } : undefined);
      return { ref: found.ref.ref, ...(c ? { x: Math.round(c.x), y: Math.round(c.y) } : {}), ...(found.ref.name ? { text: found.ref.name } : {}) };
    }
    return { x: found.x, y: found.y };
  };
  switch (step.kind) {
    case "click":
      return { kind: "click", ...where(), ...(step.button ? { button: step.button } : {}), ...(step.clicks && step.clicks > 1 ? { clickCount: step.clicks } : {}) };
    case "select":
      return { kind: "click", ...where() };
    case "type": {
      const w = where();
      return { kind: "type", ...(w.ref ? { ref: w.ref } : {}), ...(w.x !== undefined ? { x: w.x, y: w.y } : {}), text: step.text ?? "" };
    }
    case "key":
      return { kind: "key", key: step.key, ...(step.modifiers?.length ? { modifiers: step.modifiers } : {}) };
    case "scroll":
      return { kind: "scroll", x: step.point.x, y: step.point.y, dx: step.dx, dy: step.dy };
    case "navigate":
      return { kind: "navigate", url: step.url };
  }
}

function sameLocation(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname;
  } catch {
    return a === b;
  }
}

export interface ReplayOptions {
  as: ReplayAs;
  /** Pause after a step so the page can react (ms); tests pass 0. */
  settleMs?: number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

/** Runs the steps of a learned skill in a pane. Stops at the first step that fails. */
export async function replaySkill(
  port: LearnPanePort,
  paneId: string,
  skill: { id: string; title: string; data: LearnedSkillData },
  o: ReplayOptions,
): Promise<ReplayResult> {
  const results: ReplayStepResult[] = [];
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const settle = o.settleMs ?? 250;
  const done = (status: ReplayResult["status"], message: string): ReplayResult => ({ skill: skill.id, title: skill.title, status, steps: results, message });
  const fail = (i: number, step: LearnStep, via: string, error: string, status: ReplayResult["status"] = "failed"): ReplayResult => {
    results.push({ index: i, kind: step.kind, ok: false, via, error });
    return done(status, `Step ${i + 1} (${step.kind}) did not run: ${error}`);
  };

  // start where the owner started, unless the pane is already on that page
  try {
    const v = await port.view(paneId);
    if (skill.data.start_url && !sameLocation(v.url, skill.data.start_url) && !skill.data.steps.some((s) => s.kind === "navigate")) {
      const r = await port.exec(paneId, { kind: "navigate", url: skill.data.start_url }, o.as, { skill: skill.id, title: skill.title, step: -1, steps: skill.data.steps.length });
      if (!r.ok) return done("failed", `Could not open the start page: ${r.error}`);
      await sleep(settle);
    }
  } catch (e) {
    return done("failed", `The app is not open in this pane: ${(e as Error).message}`);
  }

  for (let i = 0; i < skill.data.steps.length; i++) {
    if (o.signal?.aborted) return done("failed", "Stopped before step " + (i + 1));
    const step = skill.data.steps[i]!;
    if (step.kind === "type" && step.secret) {
      results.push({ index: i, kind: "type", ok: false, via: "", error: "needs a secret", note: "The recording did not keep what was typed here." });
      return done("needs_input", `Step ${i + 1} types a secret, which was never stored. Do that one by hand, then replay the rest.`);
    }
    let found: Found | undefined;
    const t = step.kind === "click" || step.kind === "select" ? step.target : step.kind === "type" ? step.target : undefined;
    if (t) {
      let view: PaneView;
      try {
        view = await port.view(paneId);
      } catch (e) {
        return fail(i, step, "", `The pane is gone: ${(e as Error).message}`);
      }
      found = findTarget(t, view);
      // the page may still be drawing: look twice more before saying the element is gone
      for (let tries = 0; found.via === "none" && tries < 2; tries++) {
        await sleep(Math.max(settle, 50));
        try {
          found = findTarget(t, await port.view(paneId));
        } catch (e) {
          return fail(i, step, "", `The pane is gone: ${(e as Error).message}`);
        }
      }
      if (found.via === "none") {
        const label = t.name.trim();
        results.push({ index: i, kind: step.kind, ok: false, via: "none", error: `${label} not found` });
        return done("failed", `Step ${i + 1}: ${label} not found on the page, so I stopped here and clicked nothing. The app may have changed; learn this skill again.`);
      }
    }
    const action = actionFor(step, found);
    if (!action) return fail(i, step, "", "step not understood");
    const r = await port.exec(paneId, action, o.as, { skill: skill.id, title: skill.title, step: i, steps: skill.data.steps.length });
    if (!r.ok) return fail(i, step, found?.via ?? "", r.error);
    results.push({ index: i, kind: step.kind, ok: true, via: found?.via ?? "", ...(found?.via === "coords" && t ? { note: "this step had no name, so it used where it was" } : {}) });
    if (i < skill.data.steps.length - 1) await sleep(settle);
  }
  return done("done", `Ran ${skill.data.steps.length} step${skill.data.steps.length === 1 ? "" : "s"} of ${skill.title}.`);
}
