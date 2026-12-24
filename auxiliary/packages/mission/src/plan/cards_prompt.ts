// The overlord planner's card answer (v1.3.0 mission cards, item MC3 slice S3; docs/v1.3.0/mission-cards-design.md
// 2.1 cut rules, 2.2 field rules, 8.3 "Storage, no schema change", 8.5 "Who gets which card"; v1.3.2 cz1: the task-level card of
// docs/v1.3.2/cz0-task-level-card.md option B, "How cards_prompt.ts shrinks" and "How it is stored").
//
// A mission whose plan_style is "cards" is planned into 1-3 mission cards instead of a step script. cardsPromptLines() is the
// part of the planning prompt that says how to cut and fill a card; parseCardsReply() turns the planner's answer into ONE plan
// row per card (step_no = card_no, instruction = title, assignee, app_origin, criterion_refs) that carries the card and its
// `after` list. Each card goes through validateCard (card/validate.ts, mc1). The planner fills 9 fields (the task); the parser fills
// the bookkeeping (card_id, mission_id, card_no, cards, mode, plan_approved false, from_cards {}, skills_hint [] and learned [], which
// the agent no longer reads) and, when the planner wrote no gates, the done check: G1 answer + G2 page_matches_answer (codeGates).

import { validateCard } from "../card/validate.ts";
import type { CardGate, MissionCard } from "../card/types.ts";
import type { Mode } from "../trust/modes.ts";
import { asRecord } from "../util/coerce.ts";
import { appFor, originOf, type AppRecord, type PlanContext } from "./parse.ts";
import { desktopRefusal, planJson, type PlanStep } from "./turn.ts";

/** The planning context plus what a card carries about its mission (read from the mission record by planMission). */
export interface CardsContext extends PlanContext {
  /** The mission's trust mode (absent: operator, the design's example mode; fan-out sets the real one when it sends). */
  mode?: Mode;
  /** The mission's readable name (absent: ""). */
  mission_name?: string;
}

/** At most this many cards per mission (design 2.1: target 1-3). */
export const MAX_CARDS = 3;

/** The answer shape for a cards plan, said in the prompt and again in the repair turn. */
export const CARDS_SHAPE =
  '{"cards":[{"title":"<one plain line: what the card achieves>","objective":"<ONE sentence: the outcome, not the clicks>",' +
  '"assignee":"minion:<id>|capability:<c>","after":[<numbers of earlier cards it needs>],' +
  '"apps":[{"app_origin":"<allowed app>","where":"attached_tab|canvas|either"}],"criterion_refs":[1],' +
  '"constraints":["<the owner\'s own rule>"],' +
  '"information":{"inputs":{"<name>":"<value from the mission>"},"owner_notes":["<the owner\'s note>"]},' +
  '"returns":{"<result field>":"number|string"}}]}';

/** The cut rules (2.1), the field rules (2.2), who gets which card (8.5) and the answer shape, as planning-prompt lines. */
export function cardsPromptLines(_ctx: PlanContext): string[] {
  return [
    "Plan style: cut this mission into mission cards, not steps. One card = one machine, the apps it needs there, and one result that can be checked. The machine's agent gets the whole card at once and works it out itself.",
    "Cut a new card only at:",
    "  1. a machine boundary: the work moves to another machine;",
    '  2. an owner boundary: an action that saves, sends, deletes, buys or uploads when the mode needs the owner\'s OK before it, or a point where the owner said "show me before going on";',
    "  3. a hand-off: the result is needed by a card on another machine, or by the owner before the next part makes sense;",
    "  4. size: more than about 10 minutes of expected work.",
    `Everything else stays inside one card. Write 1 to ${MAX_CARDS} cards, in the order they run.`,
    'No watches: never plan a timed watch ("follow it for 5 minutes") on a card; leave watch out.',
    "Field rules for each card:",
    "  - title: one plain line, what the card achieves.",
    "  - objective: ONE sentence, the outcome, not the clicks; no exact page words. A {name} in it must be a key of information.inputs.",
    "  - assignee: who does the card: minion:<id> of an online machine listed above that has the card's apps, or capability:<c> when no listed machine fits (the first online machine with it gets the card).",
    "  - after: the numbers of the earlier cards whose result this card needs before it can start ([] when none); only earlier cards.",
    "  - apps: only apps from Allowed apps, each {\"app_origin\":...,\"where\":...}: attached_tab is the owner's own browser tab (never close it, never leave the app), canvas is Kheira's own pane, either lets the machine choose.",
    "  - constraints: only the owner's own rules; never mode, tab, reload or time limits (the runner says those).",
    "  - information: what the agent needs and cannot read from the page: inputs (values from the mission text), owner_notes (the owner's notes).",
    "  - returns: the result fields the card reports, {name: kind}; a kind ending in ? may be left out. Only values shown word for word on the page (no prose, summary, or report fields). The machine checks them against the page itself.",
    "  - criterion_refs: the numbers of the success criteria this card serves.",
    "A card no machine can do yet is still planned, assigned by the capability it needs.",
    "If the objective or sub-objectives name an online machine (by name), give the cards for it to that machine (minion:<id>).",
    "",
    "Answer with JSON only, no prose:",
    CARDS_SHAPE,
  ];
}

/** The text a card app entry names its app by: a plain string, {app_origin}, or the full card form {app_id, origin}. */
function appKey(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  const r = asRecord(entry);
  if (!r) return undefined;
  for (const k of ["app_origin", "origin", "app_id"] as const) {
    if (typeof r[k] === "string" && (r[k] as string).trim() !== "") return r[k] as string;
  }
  return undefined;
}

/** The card's app entry built from the mission's own app record (the planner only says which app and where). */
function cardApp(rec: AppRecord, entry: unknown): Record<string, unknown> {
  const r = asRecord(entry) ?? {};
  const where = r.where === undefined ? "either" : r.where;
  const base: Record<string, unknown> =
    typeof rec === "string"
      ? { app_id: originOf(rec) ?? rec, source: "web", origin: originOf(rec) ?? rec }
      : {
          app_id: rec.app_id,
          source: rec.source,
          ...(rec.origin !== undefined ? { origin: rec.origin } : {}),
          ...(rec.command !== undefined ? { command: rec.command } : {}),
          ...(rec.name !== undefined ? { name: rec.name } : {}),
        };
  // the owner's tab rules hold for a web app that may run in the owner's own tab
  const owner_tab_rules = typeof r.owner_tab_rules === "boolean" ? r.owner_tab_rules : base.source === "web" && where !== "canvas";
  return { ...base, where, owner_tab_rules };
}

/** The app_origin a plan row names for an app record: the web origin, else the app id (as allowedApps lists them). */
function rowOrigin(rec: AppRecord): string {
  if (typeof rec === "string") return originOf(rec) ?? rec;
  const o = rec.origin ? originOf(rec.origin) : null;
  return o ?? rec.app_id;
}

/** Fields whose names ask for a prose summary or source note rather than a verbatim page value; checked by G1 only, not G2. */
const PROSE_RETURN_FIELD = /(?:^|_)(?:report|summary|source|notes?|explanation|message|prose|description)$/i;

/** The done check the code gives a card whose planner wrote no gates (cz0 B): the report gives every returns field (G1) and the page shows
 * them, inside the lines the agent quoted, with the card's inputs (G2). Prose summary fields stay in G1 only so G2 does not block on
 * paraphrased text. A card with no returns: G1 is that page check alone. Both required, so a stored card stays a valid v1 card (1-4 gates)
 * that an older build also checks with checkAnswer + checkMatch. */
function codeGates(returns: unknown): CardGate[] {
  const fields = Object.keys(asRecord(returns) ?? {});
  const pageFields = fields.filter((f) => !PROSE_RETURN_FIELD.test(f));
  const page = (id: string): CardGate => ({ id, says: "The page shows the reported result", check: "page_matches_answer", ...(pageFields.length > 0 ? { fields: pageFields } : {}), required: true });
  if (fields.length === 0) return [page("G1")];
  return [{ id: "G1", says: `The report gives ${fields.join(", ")}`, check: "answer", fields, required: true }, page("G2")];
}

/** Validates the planner's cards answer: one plan row per card, numbered 1..n in order, each card through validateCard. */
export function parseCardsReply(text: string, ctx: CardsContext): { ok: true; steps: PlanStep[] } | { ok: false; error: string } {
  let v: unknown;
  try {
    v = planJson(text, "cards");
  } catch (e) {
    return { ok: false, error: `invalid JSON: ${(e as Error).message}` };
  }
  const raw = asRecord(v)?.cards;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_CARDS) {
    return { ok: false, error: `cards must be a list of 1 to ${MAX_CARDS} cards` };
  }
  const steps: PlanStep[] = [];
  for (const [i, c0] of raw.entries()) {
    const n = i + 1;
    const c = asRecord(c0);
    if (!c) return { ok: false, error: `card ${n}: must be an object` };
    const assignee = c.assignee;
    if (typeof assignee !== "string" || !/^(minion|capability):.+$/.test(assignee)) {
      return { ok: false, error: `card ${n}: assignee must be minion:<id> or capability:<c>` };
    }
    if (assignee.startsWith("minion:") && !ctx.minions.some((m) => `minion:${m.node_id}` === assignee)) {
      return { ok: false, error: `card ${n}: ${assignee} is not an online minion with the work scope: no minion with the work scope can do this card` };
    }
    const entries = Array.isArray(c.apps) ? c.apps : typeof c.app_origin === "string" ? [c.app_origin] : [];
    if (entries.length === 0) return { ok: false, error: `card ${n}: apps must name at least one of the mission's apps` };
    const recs: AppRecord[] = [];
    const apps: Record<string, unknown>[] = [];
    for (const entry of entries) {
      const key = appKey(entry);
      const rec = key === undefined ? undefined : appFor(ctx.mission.apps, key);
      if (!rec) return { ok: false, error: `card ${n}: app ${key ?? JSON.stringify(entry)} is not one of the mission's apps` };
      const noDesktop = desktopRefusal(rec, assignee, ctx);
      if (noDesktop) return { ok: false, error: `card ${n}: ${noDesktop}` };
      recs.push(rec);
      apps.push(cardApp(rec, entry));
    }
    const refs = Array.isArray(c.criterion_refs) ? c.criterion_refs : [];
    if (!refs.every((r) => Number.isInteger(r))) return { ok: false, error: `card ${n}: criterion_refs must be whole numbers` };
    // skills_hint and learned: the agent no longer reads them (render.ts), so none is kept from the planner
    const info = asRecord(c.information);
    const information: unknown = info ? { ...info, from_cards: {}, skills_hint: [], learned: [] } : c.information;
    const checked = validateCard(
      {
        ...c,
        card_version: 1,
        card_id: `${ctx.mission.mission_id}/c${n}`,
        mission_id: ctx.mission.mission_id,
        mission_name: ctx.mission_name ?? "",
        card_no: n,
        cards: raw.length,
        apps,
        information,
        // no gates from the planner: the code's (a reply in the old shape keeps its own, checked as today)
        gates: c.gates === undefined ? codeGates(c.returns) : c.gates,
        watch: c.watch ?? null,
        mode: ctx.mode ?? "operator",
        plan_approved: false,
      },
      { apps: ctx.mission.apps, cardNo: n },
    );
    if (!checked.ok) return { ok: false, error: `card ${n}: ${checked.error}` };
    const card: MissionCard = checked.card;
    const first = recs[0]!;
    steps.push({
      step_no: n,
      instruction: card.title,
      assignee,
      app_origin: rowOrigin(first),
      ...(typeof first === "object" ? { app_id: first.app_id } : {}),
      criterion_refs: refs as number[],
      card,
      after: [...card.after],
    });
  }
  return { ok: true, steps };
}
