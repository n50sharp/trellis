// A mission card on the working machine (docs/v1.3.0/mission-cards-design.md 2.4, 2.5 point 1, 2.6 and 8.3 "Results ride the review
// lane"; item MC2 slice S2). The card is ONE agent turn in the mission's session. At the agent's report the runner checks the gates
// itself (one page look for all of them; the agent's claim never decides a gate), gives ONE rework turn when a done claim is not shown or
// the report cannot be read, and ends the task: a result in review (done or failed), or blocked (gate_unmet, needs_info, today's reasons).
// run.ts calls cardFor / runCard / cardResultFields; the steps path (step_loop.ts) does not come through here.
import type { minion } from "@trellis/fleet";
import { renderCard, CARD_REPORT_FENCE } from "../card/render.ts";
import { parseCardReport } from "../card/report.ts";
import type { CardGate, CardReport, CardReportGate, GateMet, MissionCard } from "../card/types.ts";
import { validateCard } from "../card/validate.ts";
import { learnedShown } from "../learn/plan_journal_words.ts";
import { originOf, type AppRecord } from "../plan/parse.ts";
import { asRecord } from "../util/coerce.ts";
import { actionLine, clip, plainText } from "./progress.ts";
import { BLOCK_AGENT_CRASH, BLOCK_CAPABILITY_GAP, BLOCK_ORIGIN_NOT_ALLOWED, BLOCK_OWNER_STOPPED, nodeName, nowOf, reporterOf, turnOf, type RunnerState } from "./run_lifecycle.ts";
import { CHECK_CAP_MS, LATE, evidencePage, withinCap } from "./step_check.ts";
import { confirmDoneWhen, learnedShowsOf, type StepSpec } from "./steps.ts";
import { STEP_IDLE, watchedTurn } from "./step_loop.ts";
import { appRuleLines, paneLine, turnTextFor, type Body, type Run } from "./turn_text.ts";
import type { AgentStep, MissionTurnOutcome, Steer, TurnIO } from "./types.ts";

/** A required gate of a done card is still not met after the rework turn. */
export const BLOCK_GATE_UNMET = "gate_unmet";
/** The agent cannot go on without an answer (mc4 turns this into the owner's question). */
export const BLOCK_NEEDS_INFO = "needs_info";

/** The longest end line and blocked detail (the overlord keeps 500 characters of a detail, the minion page 600 of a line). */
const LINE_MAX = 500;

/** The report of a card that ended with a result, kept until its task.result goes out. */
const reports = new WeakMap<Run, CardReport>();

/** What a card's task.result carries on top of a mission result: it ends in review, with the report. Nothing for any other run. */
export function cardResultFields(run: Run): { outcome: "review"; report: CardReport } | undefined {
  const report = reports.get(run);
  return report ? { outcome: "review", report } : undefined;
}

/** The task's card when this run is a card run: body.card, accepted by validateCard for this task's apps and mission. */
export function cardFor(run: Run, body: Body): MissionCard | undefined {
  if (body["card"] === undefined || run.cleanup || run.watch) return undefined;
  const listed = Array.isArray(body["apps"]) ? body["apps"].filter((a): a is AppRecord => typeof asRecord(a)?.["app_id"] === "string") : [];
  const checked = validateCard(body["card"], { apps: [run.app, ...listed] });
  return checked.ok && checked.card.mission_id === run.mission_id ? checked.card : undefined;
}

/** The runner's fixed rules for a mission turn: what turnTextFor says after a task's empty instruction (ONE copy of them, in turn_text.ts). */
function fixedRules(run: Run): string {
  const bare = turnTextFor({ ...run, pane_id: "", task: { task_id: run.task.task_id } as Run["task"] }, {}, []);
  return bare.slice(bare.indexOf("Instruction: \n") + "Instruction: \n".length);
}

function firstText(run: Run, req: minion.TurnRequest, card: MissionCard, preface: string[]): string {
  return [
    ...preface,
    renderCard(card),
    ...(run.pane_id ? [paneLine(run), ...appRuleLines(run)] : []),
    // words that came before the task are in the hook's text only (run_lifecycle.ts openRun)
    ...req.text.split("\n").filter((l) => l.startsWith("Owner note: ")),
    fixedRules(run),
  ].join("\n");
}

type Page = { readable: true; lines: string[] } | { readable: false };

function needsPage(gate: CardGate): boolean {
  return gate.check === "page" || gate.check === "page_matches_answer";
}

/** ONE look at the page for all of a report's gates, under the check's cap. A look that fails or runs late is "not read". */
async function lookOnce(s: RunnerState, run: Run, card: MissionCard, result: Record<string, unknown>): Promise<Page> {
  const port = s.o.steps;
  if (!port || !run.pane_id || !card.gates.some(needsPage)) return { readable: false };
  const keep = [...card.gates.flatMap((g) => g.expect ?? []), ...Object.values(result).filter((v) => typeof v === "string" || typeof v === "number").map(String)];
  try {
    const lines = await withinCap(port.look(run.pane_id, keep), s.o.checkCapMs ?? CHECK_CAP_MS, s.o.checkSleep);
    return lines === LATE ? { readable: false } : { readable: true, lines };
  } catch (err) {
    s.onError(err);
    return { readable: false };
  }
}

type Verdict = { met: GateMet; evidence: string };

/** A page that shows nothing but its title and address (a canvas app, a page still loading) cannot say no to anything. */
function hasContent(lines: string[]): boolean {
  return lines.some((l) => !/^\s*(?:page|address)\b/i.test(l));
}

function checkPage(run: Run, body: Body, gate: CardGate, page: Page): Verdict {
  if (!page.readable) return { met: "unsure", evidence: "the page could not be read" };
  // each expected item as a quoted phrase: confirmDoneWhen then wants it on the page as written
  const want = (gate.expect ?? []).map((e) => `"${clip(e.replace(/["“”]/g, ""), 60)}"`).join(" ");
  const seen = confirmDoneWhen(want, evidencePage(want, page.lines, run.typedNow ?? []));
  if (seen.confirmed) return { met: "yes", evidence: `page: ${seen.evidence}` };
  const learned = learnedShown(learnedShowsOf(body["done_shows"]).filter((l) => l.want === gate.says), page.lines);
  if (learned) return { met: "yes", evidence: `the app shows it done the way it did before: ${learned}` };
  if (!hasContent(page.lines)) return { met: "unsure", evidence: "the page shows nothing I can read" };
  return { met: "no", evidence: `the page shows: ${confirmDoneWhen(want, page.lines).evidence}` };
}

const KIND_OK: Record<string, (v: unknown) => boolean> = {
  number: (v) => typeof v === "number" && Number.isFinite(v),
  string: (v) => typeof v === "string",
  boolean: (v) => typeof v === "boolean",
  array: Array.isArray,
  object: (v) => asRecord(v) !== undefined && !Array.isArray(v),
};

function fieldNames(gate: CardGate, card: MissionCard): string[] {
  if (!gate.fields) return Object.keys(card.returns);
  return Array.isArray(gate.fields) ? gate.fields : Object.keys(gate.fields);
}

/** `returns` says a field's kind, with a trailing "?" when it may be left out. */
function returnKind(card: MissionCard, name: string): { kind: string; optional: boolean } {
  const said = (card.returns[name] ?? "").trim().toLowerCase();
  return { kind: said.replace(/\?$/, ""), optional: said.endsWith("?") };
}

function absent(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === "string" && v.trim() === "");
}

function checkAnswer(card: MissionCard, gate: CardGate, result: Record<string, unknown>): Verdict {
  const wrong: string[] = [];
  const given: string[] = [];
  for (const name of fieldNames(gate, card)) {
    const v = result[name];
    const { kind, optional } = returnKind(card, name);
    if (absent(v)) {
      if (!optional) wrong.push(`${name} is missing from your report`);
    } else if (KIND_OK[kind] && !KIND_OK[kind](v)) wrong.push(`${name} should be a ${kind}, the report says ${clip(JSON.stringify(v), 60)}`);
    else given.push(`${name}=${clip(typeof v === "string" ? v : JSON.stringify(v), 60)}`);
  }
  return wrong.length > 0 ? { met: "no", evidence: wrong.join("; ") } : { met: "yes", evidence: given.join(", ") || "every field asked for may be left out" };
}

const flat = (t: string): string => t.replace(/\s+/g, " ").trim().toLowerCase();

function valueShown(v: string | number, lines: string[]): boolean {
  if (typeof v === "number") return lines.some((l) => [...l.matchAll(/-?\d+(?:,\d{3})*(?:\.\d+)?/g)].some((m) => Number(m[0].replace(/,/g, "")) === v));
  return lines.some((l) => flat(l).includes(flat(v)));
}

function checkMatch(card: MissionCard, gate: CardGate, result: Record<string, unknown>, page: Page): Verdict {
  if (!page.readable) return { met: "unsure", evidence: "the page could not be read" };
  // what stands in a box is what somebody typed, not what the app answered
  const lines = page.lines.filter((l) => !/^\s*(?:textbox|searchbox|combobox)\b/i.test(l));
  const shown: string[] = [];
  const not: string[] = [];
  for (const name of fieldNames(gate, card)) {
    const v = result[name];
    if (absent(v)) {
      if (!returnKind(card, name).optional) not.push(`${name} is not in the report`);
    } else if (typeof v === "string" || typeof v === "number") (valueShown(v, lines) ? shown : not).push(`${name}=${clip(String(v), 60)}`);
    else return { met: "unsure", evidence: `${name} is not a number or text, so it cannot be looked for on the page` };
  }
  if (not.length === 0) return shown.length > 0 ? { met: "yes", evidence: `on the page: ${shown.join(", ")}` } : { met: "unsure", evidence: "the report gives no value to look for" };
  if (!hasContent(lines)) return { met: "unsure", evidence: "the page shows nothing I can read" };
  return { met: "no", evidence: `not on the page: ${not.join(", ")}` };
}

function checkGate(run: Run, body: Body, card: MissionCard, gate: CardGate, result: Record<string, unknown>, page: Page): Verdict {
  switch (gate.check) {
    case "page": return checkPage(run, body, gate, page);
    case "answer": return checkAnswer(card, gate, result);
    case "page_matches_answer": return checkMatch(card, gate, result, page);
    case "owner": return { met: "unsure", evidence: "only the owner can confirm this" };
    case "judge": return { met: "unsure", evidence: "only the main machine can judge this" };
  }
}

/** The runner's verdict on every gate of the card, the agent's own claim kept beside it. */
async function checkGates(s: RunnerState, run: Run, body: Body, card: MissionCard, report: CardReport | undefined): Promise<CardReportGate[]> {
  const result = report?.result ?? {};
  const page = await lookOnce(s, run, card, result);
  if (page.readable && page.lines.length > 0) run.lastSeen = page.lines;
  return card.gates.map((gate) => {
    const claimed = report?.gates.find((g) => g.id === gate.id)?.claimed;
    return { id: gate.id, ...checkGate(run, body, card, gate, result, page), by: "runner", ...(claimed ? { claimed } : {}) };
  });
}

const MARK: Record<GateMet, string> = { yes: "✓", no: "✗", unsure: "?" };

/** "G1 ✓ route on the page, G2 ✗ time given (distance_km is missing)": the gates in plain words; `why` adds the evidence of those not met. */
function gateWords(card: MissionCard, gates: CardReportGate[], why = false): string {
  return gates
    .map((g) => `${g.id} ${MARK[g.met]} ${card.gates.find((c) => c.id === g.id)?.says ?? ""}${why && g.met !== "yes" ? ` (${clip(g.evidence, 140)})` : ""}`)
    .join(", ");
}

function unmet(card: MissionCard, gates: CardReportGate[]): CardReportGate[] {
  return gates.filter((g) => g.met !== "yes" && card.gates.find((c) => c.id === g.id)?.required);
}

/** What one finished turn comes to: an end of the card, or a reason for the rework turn. */
type Judged =
  | { to: "result"; report: CardReport; gates: CardReportGate[] }
  | { to: "blocked"; out: MissionTurnOutcome }
  | { to: "rework"; unreadable?: string; gates: CardReportGate[] };

async function judge(s: RunnerState, run: Run, body: Body, card: MissionCard, out: MissionTurnOutcome): Promise<Judged> {
  const rework = async (unreadable: string): Promise<Judged> => ({ to: "rework", unreadable, gates: await checkGates(s, run, body, card, undefined) });
  if (out.stop_reason === STEP_IDLE) return rework(out.detail ?? "the agent did nothing");
  const parsed = parseCardReport(out.text ?? "");
  if (!parsed.ok) return rework(parsed.error);
  const report = parsed.report;
  if (report.card_id && report.card_id !== card.card_id) return rework(`it is for another card (${clip(report.card_id, 80)})`);
  switch (report.status) {
    case "stopped":
      return rework("it says the card was stopped, and nobody stopped it");
    case "needs_info": {
      const q = report.question!;
      return { to: "blocked", out: { stop_reason: BLOCK_NEEDS_INFO, detail: clip(`${q.ask}${q.choices?.length ? ` (${q.choices.join(" / ")})` : ""}`, LINE_MAX) } };
    }
    case "blocked":
      return { to: "blocked", out: { stop_reason: BLOCK_CAPABILITY_GAP, capability_gap: report.reason || report.summary || "the agent says it cannot go on and gave no reason" } };
    case "failed":
    case "done": {
      const gates = await checkGates(s, run, body, card, report);
      return report.status === "done" && unmet(card, gates).length > 0 ? { to: "rework", gates } : { to: "result", report, gates };
    }
  }
}

function reworkText(card: MissionCard, j: Extract<Judged, { to: "rework" }>): string {
  const lines = [`Card ${card.card_no} of ${card.cards} (${card.card_id}) is not finished yet.`];
  if (j.unreadable) lines.push(`I could not read your card report: ${j.unreadable}.`);
  // with no report there is nothing to hold an answer gate against: only what the page itself says is told
  for (const g of unmet(card, j.gates)) {
    if (j.unreadable && !needsPage(card.gates.find((c) => c.id === g.id)!)) continue;
    lines.push(`Gate ${g.id} ${g.met === "no" ? "is not met" : "could not be checked"}: ${g.evidence}; finish it or say why.`);
  }
  lines.push("Do not repeat anything you already did that saves, sends, deletes, buys or uploads.");
  lines.push(`End your reply with the ${CARD_REPORT_FENCE} block again. If it cannot be done, say so there with status "failed" or "blocked" and the reason.`);
  return lines.join("\n");
}

/** The learning's view of the card: one job, named by the card's title. */
function learnSpec(card: MissionCard): StepSpec {
  return { n: card.card_no, instruction: card.title, goal: card.objective, done_when: card.gates.map((g) => g.says).join("; "), kind: "once" };
}

/** Runs the card: its one turn, the check, at most one rework turn. The outcome is what run.ts ends the task with. */
export async function runCard(s: RunnerState, run: Run, req: minion.TurnRequest, body: Body, card: MissionCard): Promise<MissionTurnOutcome> {
  // the pane origin policy: the task's own app was checked when its pane opened; a card may list more
  for (const app of card.apps) {
    const origin = app.source === "web" && app.origin ? originOf(app.origin) : null;
    if (origin && !s.o.allowOrigin(origin)) return { stop_reason: BLOCK_ORIGIN_NOT_ALLOWED, detail: `This machine may not open ${origin}.` };
  }
  const report = reporterOf(s, run);
  const session = s.missions.of(run.mission_id);
  const head = `Card ${card.card_no}`;
  const t0 = nowOf(s);
  const stats = { model_requests: 0, tool_calls: 0 };
  const io: TurnIO = {
    step: async (st: AgentStep): Promise<Steer[]> => {
      run.steps++;
      stats.model_requests++;
      stats.tool_calls += st.tools?.length ?? 1;
      await report(actionLine(head, st));
      return run.steers.splice(0);
    },
  };
  // watchedTurn takes its idle cut from the runner's options; a card brings its own
  const watched: RunnerState = { ...s, o: { ...s.o, stepIdleMs: card.limits.idle_s * 1000 } };
  const secs = (): number => Math.max(0, Math.round((nowOf(s) - t0) / 1000));
  const turn = async (text: (preface: string[]) => string): Promise<MissionTurnOutcome> => {
    const wall_s = Math.max(1, Math.ceil(card.limits.wall_s - secs()));
    stats.model_requests++; // the turn's answer; each tool call before it cost one more
    try {
      return await session.step(async () => {
        if (run.stopAsked) return { stop_reason: "cancelled" };
        return watchedTurn(watched, run, turnOf(s, run, req, text(session.preface()), wall_s), io, head);
      });
    } catch (err) {
      s.onError(err);
      return { stop_reason: BLOCK_AGENT_CRASH, detail: err instanceof Error ? err.message : String(err) };
    }
  };
  /** The end a turn brings by itself, before any report is read: the owner's Stop, a gap, a cap, a crash. */
  const cutShort = (out: MissionTurnOutcome): MissionTurnOutcome | undefined => {
    if (run.stopAsked) return { stop_reason: BLOCK_OWNER_STOPPED, detail: clip(`Stopped by the owner at card ${card.card_no} of ${card.cards}: ${card.title}`, LINE_MAX) };
    return out.capability_gap || (out.stop_reason !== "end" && out.stop_reason !== STEP_IDLE) ? out : undefined;
  };

  run.typedNow = [];
  await report(clip(`Card ${card.card_no} of ${card.cards} on ${nodeName(s, run.task)}: ${card.title}`));
  const port = s.o.steps;
  let token: string | undefined;
  try {
    token = run.pane_id ? await port?.learnBegin?.({ pane_id: run.pane_id, step: learnSpec(card) }) : undefined;
  } catch (err) {
    s.onError(err);
  }
  let judged: Judged | undefined;
  let out = await turn((preface) => firstText(run, req, card, preface));
  let end = cutShort(out);
  if (!end) judged = await judge(s, run, body, card, out);
  if (token !== undefined) {
    // only a card done on its own is learned: the rework starts from a half-done page
    const confirmed = judged?.to === "result" && judged.report.status === "done";
    try {
      await port?.learnEnd?.({ pane_id: run.pane_id, token, step: learnSpec(card), confirmed });
    } catch (err) {
      s.onError(err);
    }
  }
  if (judged?.to === "rework" && secs() < card.limits.wall_s) {
    const told = reworkText(card, judged);
    out = await turn((preface) => [...preface, told].join("\n"));
    end = cutShort(out);
    if (!end) judged = await judge(s, run, body, card, out);
  }
  if (end || !judged) return end ?? out;
  if (judged.to === "blocked") return judged.out;
  if (judged.to === "rework") {
    const why = [judged.unreadable ? `no report I could read (${judged.unreadable})` : "", gateWords(card, judged.gates, true)].filter(Boolean).join(". ");
    const line = clip(`${head} not done: ${why}`, LINE_MAX);
    await report(line);
    session.recordResult(line);
    return { stop_reason: BLOCK_GATE_UNMET, detail: line };
  }
  const said = plainText(judged.report.summary || judged.report.reason, 240);
  const gates = gateWords(card, judged.gates);
  const line = clip(`${head} ${judged.report.status === "failed" ? "ended without the result" : "done"}${said ? `: ${said}` : ""}${/[.!?]$/.test(said) ? "" : "."} ${gates}`, LINE_MAX);
  reports.set(run, { ...judged.report, card_id: card.card_id, gates: judged.gates, stats: { ...stats, secs: secs() } });
  await report(line);
  session.recordResult(line);
  return { stop_reason: "end", text: line };
}
