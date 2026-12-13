// The repair hooks of the learn wiring (createLearnWiring in wire_learn.ts), split out by research/v1.2/03-thermo-nuclear.md item N16
// (card n16a). Specification: PRD E16-S20 (learned ops), D97 (a skill the agent finishes is repaired).
// After a run_skill that handed the goal over to the agent (needs_agent), the pane's own act is wrapped for as long as the service
// follows the hand-over: every act that worked goes to service.repairAct, and when the goal is confirmed the skill is repaired and the
// owner's one plain line is added to that act's summary. The pane's own act is put back when the hand-over is over.
import type { BrowserExtService } from "../../mission/src/browserext/service.ts";
import { normRef } from "../../mission/src/browserext/service.ts";
import { agentEvents, exploreViewFromText, type ExploreView, type LearnService } from "../../mission/src/learn/index.ts";
import { extActWrapFor, wrapExtAct } from "./browser_ext.ts";
import type { LearnPaneController } from "./wire_learn.ts";

/** The add-on's refs ("e5") in an act request (and in each of its actions) as the page snapshot names them. */
export function normRequestRefs(req: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...req };
  if (typeof out["ref"] === "string") out["ref"] = normRef(out["ref"]);
  if (Array.isArray(out["actions"])) out["actions"] = (out["actions"] as unknown[]).map((a) => (a && typeof a === "object" && !Array.isArray(a) ? normRequestRefs(a as Record<string, unknown>) : a));
  return out;
}

export interface RepairDeps {
  ctl: Pick<LearnPaneController, "get">;
  ext: BrowserExtService | null;
  service: Pick<LearnService, "repairing" | "stopRepair" | "repairAct">;
}

export interface RepairHooks {
  api: {
    /** Follows the hand-over on this pane (nothing when it is already followed or the pane is gone). */
    hook(paneId: string): void;
    /** Lets every followed pane go (the node's Stop: no skill is repaired after it). */
    releaseAll(): void;
  };
  dispose(): void;
}

export function createRepairHooks({ ctl, ext, service }: RepairDeps): RepairHooks {
  const repairHooks = new Map<string, () => void>();
  // A skill on an add-on tab (the owner's own browser, x-* panes) is followed the same way through the add-on act path
  // (wrapExtAct): the agent's acts on that tab are recorded and judged by service.repairAct under the same rules. A wrap that is already
  // on the tab (an exploring session) stays: it records and guards the tab itself.
  const hookExtRepair = (paneId: string): void => {
    if (!ext || extActWrapFor(paneId)) return;
    const tab = () => ext.list().find((t) => t.pane_id === paneId);
    let last: ExploreView | undefined; // the page as the agent last saw it (its refs belong to it)
    const remember = (text: string, url?: string): void => {
      last = exploreViewFromText(text, { url: url || tab()?.url || "", title: tab()?.title ?? "" });
    };
    let dispose: () => void = () => undefined;
    const release = (): void => {
      repairHooks.delete(paneId);
      service.stopRepair(paneId);
      dispose();
    };
    dispose = wrapExtAct(
      paneId,
      async ({ request: raw, run }) => {
        if (!service.repairing(paneId)) {
          release();
          return run();
        }
        const request = normRequestRefs(raw);
        let view = last;
        if (!view) {
          try {
            const snap = await ext.snapshot(paneId);
            remember(snap.text, snap.url);
            view = last;
          } catch {
            view = undefined;
          }
        }
        last = undefined; // the page changes with the act: look again before the next one unless the answer brings the new page
        const out = (await run(request)) as { ok?: boolean; summary?: string; snapshot?: { text?: string } };
        if (typeof out?.snapshot?.text === "string") remember(out.snapshot.text);
        if (!out?.ok || !view) return out;
        const events = agentEvents(request, view);
        if (events.length === 0) return out;
        const said = await service.repairAct(paneId, events);
        if (!said) return out;
        release();
        return { ...out, summary: `${out.summary ?? ""} ${said}`.trim() };
      },
      (text, url) => remember(text, url),
    );
    repairHooks.set(paneId, release);
  };
  const hook = (paneId: string): void => {
    if (repairHooks.has(paneId)) return;
    if (ext?.isExtId(paneId)) return hookExtRepair(paneId);
    const p = ctl.get(paneId);
    if (!p) return;
    const actor = p.actor;
    const had = Object.prototype.hasOwnProperty.call(actor, "act");
    const prev = actor.act;
    const orig = ((request, opts) => prev.call(actor, request, opts)) as typeof actor.act;
    let off = false;
    const release = (): void => {
      off = true;
      repairHooks.delete(paneId);
      service.stopRepair(paneId);
      if (actor.act !== wrapped) return; // another wrapper sits on top: this one only passes through now
      if (had) actor.act = prev;
      else delete (actor as { act?: unknown }).act;
    };
    const wrapped: typeof actor.act = async (request, opts) => {
      if (off || !service.repairing(paneId)) {
        release();
        return orig(request, opts);
      }
      let view: ExploreView | undefined;
      try {
        view = (await actor.driver.snapshot()) as ExploreView;
      } catch {
        view = undefined;
      }
      const out = await orig(request, opts);
      if (!out.ok || !view) return out;
      const events = agentEvents(request, view);
      if (events.length === 0) return out;
      const said = await service.repairAct(paneId, events);
      if (!said) return out;
      release();
      return { ...out, summary: `${out.summary} ${said}` };
    };
    actor.act = wrapped;
    repairHooks.set(paneId, release);
  };
  const releaseAll = (): void => {
    for (const release of [...repairHooks.values()]) release();
  };
  return { api: { hook, releaseAll }, dispose: releaseAll };
}
