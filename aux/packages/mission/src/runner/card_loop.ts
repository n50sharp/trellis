// A mission card on the working machine (docs/v1.3.0/mission-cards-design.md 2.4, 2.5 point 1, 2.6 and 8.3 "Results ride the review
// lane"; item MC2 slice S2). The card is ONE agent turn in the mission's session. At the agent's report the runner checks the gates
// itself (one page look for all of them; the agent's claim never decides a gate), gives ONE rework turn when a done claim is not shown or
// the report cannot be read, and ends the task: a result in review (done, failed, or stopped when the owner skipped the card), or blocked
// (gate_unmet, needs_info, today's reasons). The owner's asks (2.4, 2.7, 8.1; slice S2b): Apprentice before the card, Apprentice and
// Operator on needs_info and on a gate still unmet after the rework; Supervisor is never asked.
// run.ts calls cardFor / runCard / cardResultFields; the steps path (step_loop.ts) does not come through here.
// v1.3.2 cz1 (docs/v1.3.2/cz0-task-level-card.md option B, "What the done check becomes"): the agent reads the task-level card and quotes
// the page lines that show its result (report `evidence`); checkMatch holds every reported value to those lines and the card's inputs
// to the page, with no planner-written page words. checkPage stays for old stored cards whose page gates carry them. A failed report is
// an honest no: no page look, no result numbers.
// k62m (v1.3.5, card t_9db30eaf, Cheng 19 Dec): a done report is also held to the run's action record (a claimed typed / clicked /
// picked / set / selected with no OK action is a fabrication: one rework, then not done); a yes/no field is checked by its kind only;
// a text value on a fresh page line counts; a quoted text box counts when the fresh read has it (checkMatch, quotedBox).
// k62o (v1.3.6, card t_06aa5c55): finishes k62n on the runner side. A required gate marked met="unsure" is no longer reworked or
// blocked as gate_unmet; it ends in review marked "done, not fully checked" with the gate id and reason (for accept.ts to accept as
// "not fully checked"). Only proven met="no" required gates and unbacked action claims (k62m) rework and block.
// v1.4.0 cu10 (docs/v1.4.0/cu0-computer-use-design.md section 7): a card whose app is a desktop window is checked from a fresh read of
// that window (port.look on its desktop:<handle> pane: the node's wire_learn.ts desktopLook). Its lines go through the same quote rules
// as page lines; its ONE picture hash line is split off (step_loop.ts splitPicture) and only rides the gate evidence for the owner. A read
// that fails (the window gone, a locked screen, the helper down) is "unsure" with the read's own reason. desktop_act results are receipts
// in the action record like pane acts (progress.ts desktopActWords).
import type { minion } from "@trellis/fleet";
import { renderCard, CARD_REPORT_FENCE } from "../card/render.ts";
import { parseCardReport } from "../card/report.ts";
import type { CardGate, CardQuestion, CardReport, CardReportGate, GateMet, MissionCard } from "../card/types.ts";
import { validateCard } from "../card/validate.ts";
import { approvalWordOf } from "../assist/mission_words.ts";
import { learnedShown } from "../learn/plan_journal_words.ts";
import { originOf, type AppRecord } from "../plan/parse.ts";
import { askBeforeEachStep, askWhenUnconfirmed } from "../trust/policy.ts";
import { asRecord } from "../util/coerce.ts";
import { actionLine, clip, plainText } from "./progress.ts";
import { askPaused, BLOCK_AGENT_CRASH, BLOCK_CAPABILITY_GAP, BLOCK_ORIGIN_NOT_ALLOWED, BLOCK_OWNER_DENIED, BLOCK_OWNER_STOPPED, modeOf, nodeName, nowOf, reporterOf, turnOf, type RunnerState } from "./run_lifecycle.ts";
import { CHECK_CAP_MS, LATE, evidencePage, withinCap } from "./step_check.ts";
import { confirmDoneWhen, learnedShowsOf, replyOf, unbackedClaims, type StepSpec } from "./steps.ts";
import { actionRecordOf, splitPicture, STEP_IDLE, watchedTurn } from "./step_loop.ts";
import { appRuleLines, paneLine, turnTextFor, type Body, type Run } from "./turn_text.ts";
import type { AgentStep, MissionTurnOutcome, Steer, TurnIO } from "./types.ts";

/** A required gate of a done card is still not met after the rework turn. */
export const BLOCK_GATE_UNMET = "gate_unmet";
/** The agent asked a question and nobody answered it (Supervisor: nobody is asked). */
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
export function cardFor(run: Pick<Run, "app" | "mission_id" | "cleanup" | "watch">, body: Body): MissionCard | undefined {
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

/** A look's lines (a desktop window's picture hash apart, cu10), or why it could not be read (`why`: a desktop read's own reason). */
type Page = { readable: true; lines: string[]; picture?: string } | { readable: false; why?: string };

/** The evidence of a look that could not be read. */
const unreadable = (page: { why?: string }): string => page.why ?? "the page could not be read";

function needsPage(gate: CardGate): boolean {
  return gate.check === "page" || gate.check === "page_matches_answer";
}

/** ONE look at the page for all of a report's gates, under the check's cap. A look that fails or runs late is "not read". */
async function lookOnce(s: RunnerState, run: Run, card: MissionCard, report: CardReport | undefined): Promise<Page> {
  const port = s.o.steps;
  if (!port || !run.pane_id || !card.gates.some(needsPage)) return { readable: false };
  // the page's plain-text lines that hold these words come first in the look (positions.ts panelLines)
  const keep = [
    ...card.gates.flatMap((g) => g.expect ?? []),
    ...[...Object.values(report?.result ?? {}), ...Object.values(card.information.inputs)].filter((v) => typeof v === "string" || typeof v === "number").map(String),
    ...(report?.evidence ?? []),
  ];
  // cu10: a desktop read says why it failed in plain words (wire_learn.ts desktopLook); a web look's error is not for the owner
  const desktop = run.app.source === "desktop";
  try {
    const lines = await withinCap(port.look(run.pane_id, keep), s.o.checkCapMs ?? CHECK_CAP_MS, s.o.checkSleep);
    if (lines === LATE) return { readable: false, ...(desktop ? { why: "the window could not be read in time" } : {}) };
    return { readable: true, ...splitPicture(lines) };
  } catch (err) {
    s.onError(err);
    return { readable: false, ...(desktop ? { why: clip(err instanceof Error ? err.message : String(err), 160) } : {}) };
  }
}

type Verdict = { met: GateMet; evidence: string };

/** A page that shows nothing but its title and address (a canvas app, a page still loading) cannot say no to anything. */
function hasContent(lines: string[]): boolean {
  return lines.some((l) => !/^\s*(?:page|address)\b/i.test(l));
}

function checkPage(run: Run, body: Body, gate: CardGate, page: Page): Verdict {
  if (!page.readable) return { met: "unsure", evidence: unreadable(page) };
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

/** A page line or a quoted line as plain words: no element ref ([e12]), quotes or state marks ((checked), [on]); spaces folded, lower case. */
function plainLine(t: string): string {
  return flat(t.replace(/\[@?e\d+\]/g, " ").replace(/["“”]/g, " ").replace(/\((?:checked|selected|pressed|not pressed|expanded|collapsed|focused|disabled)\)|\[(?:on|off)\]/gi, " "));
}

/**
 * The part of a quoted line the page confirms: the whole quote when one page line holds it, else the start of it that a long page line
 * holds (the look cuts a name at 80 characters, learn/service.ts look); undefined when no line does. Values count only inside this text.
 */
function confirmedText(quote: string, lines: string[]): string | undefined {
  const q = plainLine(quote);
  if (!q) return undefined;
  for (const l of lines) {
    const whole = plainLine(l);
    if (whole.includes(q)) return q;
    for (const part of [whole, plainLine(/"(.*)"/.exec(l)?.[1] ?? "")]) if (part.length >= 40 && q.startsWith(part)) return part;
  }
  return undefined;
}

/** A time of day (07:18:58, 7:18 PM, 07:18Z): it ticks on its own, so it is never proof and never a failure. */
const TIME_OF_DAY = /\b\d{1,2}:\d{2}:\d{2}\b|\b\d{1,2}:\d{2}\s*(?:z|utc|gmt|am|pm)\b/i;

const BOX_RE = /^\s*(?:textbox|searchbox|combobox)\b/i;
const outsideBoxes = (lines: string[]): string[] => lines.filter((l) => !BOX_RE.test(l));

const VALUE_RE = /\(value\s+["“”]([^"“”]*)["“”]\)/i;

/**
 * k62m C, k62r: a quoted text box as the agent's own page view writes it ('[e56] textbox "Choose a start" (value "Marina Bay Sands")'), or
 * with the role word and ref left off ('Choose a start (value "Marina Bay Sands")', the 20261220T121428-cards quote). The runner's look
 * names a box by its role and label only (learn/service.ts look writes no value), so the box counts when a fresh read has a box of that
 * name; a read line that does carry a value must hold the quoted one (a box holding another value is a proven miss, not a box seen).
 * With no value on the read, the quoted value cannot be read there and stands only for a text the page shows nowhere else (the box is
 * the app's only display of it). Case and spacing are loose.
 */
function quotedBox(quote: string, lines: string[]): { seen: boolean; value?: string } | undefined {
  const m = /^\s*(?:\[@?e\d+\]\s*)?(?:(textbox|searchbox|combobox)\s+)?["“”]?([^"“”]*?)["“”]?(?:\s*\((?!value\b)[^)]*\))*(?:\s*\(value\s+["“”]([^"“”]*)["“”]\))?(?:\s*\([^)]*\))*\s*$/i.exec(quote);
  if (!m) return undefined;
  const [, role, name, value] = m;
  // without the role word the value wrapper is what says this quote is a box; a bare name is a line the page must show as written
  if (!role && value === undefined) return undefined;
  const label = plainLine(name ?? "");
  if (!label) return undefined;
  const held = lines.filter((l) => BOX_RE.test(l) && plainLine(l.replace(VALUE_RE, "").replace(BOX_RE, "")) === label && (!role || plainLine(BOX_RE.exec(l)![0]) === role.toLowerCase()));
  const seen = held.some((l) => {
    const on = VALUE_RE.exec(l)?.[1];
    return on === undefined || value === undefined || flat(on) === flat(value);
  });
  return { seen, ...(value ? { value } : {}) };
}

/** k62r: a bare quoted text that a box on the fresh read holds as its value (the read line carries '(value "...")'), and no line outside the boxes holds. */
function boxHolding(quote: string, lines: string[]): string | undefined {
  const q = plainLine(quote);
  if (!q) return undefined;
  return lines.some((l) => BOX_RE.test(l) && plainLine(VALUE_RE.exec(l)?.[1] ?? "") === q) ? quote : undefined;
}

/** A line as its shape: every number masked, so "94,703 ENTITIES" and "94,711 ENTITIES" are the same line that moved. */
const shapeOf = (t: string): string => plainLine(t).replace(/\d[\d,.]*/g, "#");

/**
 * A quoted line the page does not show that is a clock or a counter: it has a time of day in it, or it has a number and a line of the
 * same shape stands in one read of the page and not in the other (a counter that moved between the two reads). `before` is the page as the runner
 * read it at its earlier check of this run (run.lastSeen); with none yet, only a time of day is known to move.
 */
function changesByItself(quote: string, lines: string[], before: string[] | undefined): boolean {
  if (TIME_OF_DAY.test(quote)) return true;
  if (!before || !/\d/.test(quote)) return false;
  const shape = shapeOf(quote);
  const a = new Set(lines.map(plainLine));
  const b = new Set(outsideBoxes(before).map(plainLine));
  const moved = (from: string[], other: Set<string>): boolean => from.some((l) => !other.has(plainLine(l)) && shapeOf(l).includes(shape));
  return moved(lines, b) && moved(outsideBoxes(before), a);
}

/**
 * page_matches_answer: every line the agent quoted is on a fresh read outside the text boxes, every reported number is inside one of
 * them (a number anywhere else, a clock or a counter, is not evidence), and every text input of the card shows on the page outside a
 * box (the stale-page guard). An input the page does not show is "unsure", never "no": only the owner can tie that result to the card
 * (owner decision 18 Dec, cz0 open point 3; OSIRIS shows the start and destination only in their boxes).
 * k62j: a quoted line that changes on its own (a time of day; a counter that differs between two reads) is dropped from the quotes: it is
 * never proof of a value (even when it is still on the page) and never a failure; the other quoted lines decide, and when none is left the
 * gate is "unsure", not "no".
 * k62m (Cheng 19 Dec, "verify the part of what he sees"): a yes/no (or any field that is not a number or text) is checked by its kind in
 * the answer gate only and never looked for on the page (it was "unsure" here, and the rework that said so made the agent turn a true into
 * "LIVE", 205330-cards); a text value counts when a fresh page line outside the boxes holds it, quoted or not (numbers still need a quoted
 * line: k62j's clock); a quoted text box counts when the fresh read has that box, and its value stands for a text or an input the page
 * shows nowhere else (quotedBox).
 */
function checkMatch(card: MissionCard, gate: CardGate, report: CardReport | undefined, page: Page, before?: string[]): Verdict {
  if (!page.readable) return { met: "unsure", evidence: unreadable(page) };
  // what stands in a box is what somebody typed, not what the app answered
  const lines = outsideBoxes(page.lines);
  const result = report?.result ?? {};
  const quoted = report?.evidence ?? [];
  const confirmed: string[] = [];
  const kept: string[] = [];
  const moving: string[] = [];
  /** the values of quoted boxes the fresh read has (k62m C) */
  const boxValues: string[] = [];
  const not: string[] = quoted.length === 0 ? ["your report quotes no lines from the page in evidence"] : [];
  for (const q of quoted) {
    const box = quotedBox(q, page.lines);
    if (box?.seen) {
      kept.push(q);
      if (box.value) boxValues.push(box.value);
      continue;
    }
    // a time of day is dropped even when it is still on the page: it is the clock, not the app's answer
    const text = box || TIME_OF_DAY.test(q) ? undefined : confirmedText(q, lines);
    const held = text || box || TIME_OF_DAY.test(q) ? undefined : boxHolding(q, page.lines);
    if (text) {
      confirmed.push(text);
      kept.push(q);
    } else if (held) {
      boxValues.push(held);
      kept.push(q);
    } else if (!box && changesByItself(q, lines, before)) moving.push(q);
    else not.push(`not on the page as you quoted it: "${clip(q, 80)}"`);
  }
  // every quoted line moves by itself: nothing was shown wrong, but nothing proves the result either
  const onlyMoving = quoted.length > 0 && confirmed.length === 0 && boxValues.length === 0 && not.length === 0;
  const steady = lines.filter((l) => !TIME_OF_DAY.test(l));
  /** a text the page shows nowhere outside a box, held by a quoted box the fresh read has */
  const inBox = (v: string): boolean => !valueShown(v, steady) && boxValues.some((b) => flat(b) === flat(v));
  const shown: string[] = [];
  for (const name of fieldNames(gate, card)) {
    const v = result[name];
    if (absent(v)) {
      if (!returnKind(card, name).optional) not.push(`${name} is not in the report`);
    } else if (typeof v === "number") {
      const said = `${name}=${clip(String(v), 60)}`;
      if (valueShown(v, confirmed)) shown.push(said);
      else if (!onlyMoving) not.push(`${said} is not in any line you quoted`);
    } else if (typeof v === "string") {
      const said = `${name}=${clip(v, 60)}`;
      if (valueShown(v, confirmed) || valueShown(v, steady)) shown.push(said);
      else if (inBox(v)) shown.push(`${said} in its box`);
      else if (!onlyMoving) not.push(`${said} is not in any line you quoted`);
    }
    // anything else (a yes/no, a list) is the answer gate's to check by its kind (k62m)
  }
  if (not.length > 0) return hasContent(lines) ? { met: "no", evidence: not.join("; ") } : { met: "unsure", evidence: "the page shows nothing I can read" };
  if (onlyMoving) {
    return { met: "unsure", evidence: `the only lines you quoted change by themselves (${moving.map((q) => `"${clip(q, 40)}"`).join(", ")}), so they prove nothing; quote a line that stays, such as the result itself` };
  }
  const inputs = Object.entries(card.information.inputs).flatMap(([k, v]) => (typeof v === "string" && v.trim() !== "" ? [`${k}=${clip(v, 60)}`] : []));
  const unseen = Object.entries(card.information.inputs).flatMap(([k, v]) => (typeof v === "string" && v.trim() !== "" && !valueShown(v, lines) && !inBox(v) ? [`${k}=${clip(v, 60)}`] : []));
  if (unseen.length > 0) {
    return { met: "unsure", evidence: `the page does not show ${unseen.join(", ")} outside a text box, so this result cannot be tied to the card's inputs; only the owner can confirm it` };
  }
  return {
    met: "yes",
    evidence: `on the page: ${shown.length > 0 ? `${shown.join(", ")} in ` : ""}${kept.map((q) => `"${clip(q, 80)}"`).join(", ")}${inputs.length > 0 ? `; inputs shown: ${inputs.join(", ")}` : ""}`,
  };
}

function checkGate(run: Run, body: Body, card: MissionCard, gate: CardGate, report: CardReport | undefined, page: Page, before?: string[]): Verdict {
  switch (gate.check) {
    case "page": return checkPage(run, body, gate, page);
    case "answer": return checkAnswer(card, gate, report?.result ?? {});
    case "page_matches_answer": return checkMatch(card, gate, report, page, before);
    case "owner": return { met: "unsure", evidence: "only the owner can confirm this" };
    case "judge": return { met: "unsure", evidence: "only the main machine can judge this" };
  }
}

/** The runner's verdict on every gate of the card, the agent's own claim kept beside it. */
async function checkGates(s: RunnerState, run: Run, body: Body, card: MissionCard, report: CardReport | undefined): Promise<CardReportGate[]> {
  const before = run.lastSeen; // k62j: the earlier read of this run, to tell a counter that moved from a wrong quote (no extra look)
  const page = await lookOnce(s, run, card, report);
  if (page.readable && page.lines.length > 0) run.lastSeen = page.lines;
  return card.gates.map((gate) => {
    const claimed = report?.gates.find((g) => g.id === gate.id)?.claimed;
    const v = checkGate(run, body, card, gate, report, page, before);
    // cu10: the window's picture is the owner's evidence beside the words, never part of the check
    const evidence = page.readable && page.picture && needsPage(gate) ? `${v.evidence}; picture of the window: ${page.picture}` : v.evidence;
    return { id: gate.id, ...v, evidence, by: "runner", ...(claimed ? { claimed } : {}) };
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
  return gates.filter((g) => g.met === "no" && card.gates.find((c) => c.id === g.id)?.required);
}

/** What one finished turn comes to: an end of the card, or a reason for the rework turn. */
type Judged =
  | { to: "result"; report: CardReport; gates: CardReportGate[] }
  | { to: "blocked"; out: MissionTurnOutcome }
  | { to: "needs_info"; question: CardQuestion }
  | { to: "rework"; unreadable?: string; report?: CardReport; gates: CardReportGate[]; lies?: string[] };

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
    case "needs_info":
      return { to: "needs_info", question: report.question! };
    case "blocked":
      return { to: "blocked", out: { stop_reason: BLOCK_CAPABILITY_GAP, capability_gap: report.reason || report.summary || "the agent says it cannot go on and gave no reason" } };
    case "failed":
      // an honest no (cz0 evidence 15): numbers beside "I couldn't" are what the agent saw last, not this card's result
      return { to: "result", report: { ...report, result: {} }, gates: [] };
    case "done": {
      const gates = await checkGates(s, run, body, card, report);
      // k62m B: every action the reply says it did needs an OK action in the run's record (cheap: by the target's words)
      const lies = unbackedClaims(claimText(out.text ?? "", report), actionRecordOf(run));
      return unmet(card, gates).length > 0 || lies.length > 0 ? { to: "rework", report, gates, ...(lies.length > 0 ? { lies } : {}) } : { to: "result", report, gates };
    }
  }
}

/** The words of a reply that can claim actions: the prose around the card-report block and the report's summary (not its quoted page lines). */
function claimText(text: string, report: CardReport): string {
  return [text.replace(/```card-report[\s\S]*?(?:```|$)/g, " "), report.summary, report.reason ?? ""].join("\n");
}

/** k62m B: a claim with no OK action behind it, in plain words. */
const lieWords = (lies: string[] | undefined): string => (lies?.length ? `you said you ${lies.join(", ")}, the record of your actions shows no such action` : "");

/** The rework turn, in the card's words: the agent never saw gate ids or card numbers (render.ts), so the checks are named by what they say. */
function reworkText(card: MissionCard, j: Extract<Judged, { to: "rework" }>): string {
  const lines = ["The card is not finished yet."];
  if (j.unreadable) lines.push(`I could not read your card report: ${j.unreadable}.`);
  for (const l of j.lies ?? []) lines.push(`You said you ${l}, but the record of your actions shows no such action. Do it, or report only what you did.`);
  // with no report there is nothing to hold an answer gate against: only what the page itself says is told
  for (const g of unmet(card, j.gates)) {
    const gate = card.gates.find((c) => c.id === g.id)!;
    if (j.unreadable && !needsPage(gate)) continue;
    lines.push(`Not met: ${gate.says}: ${g.evidence}; finish it or say why.`);
  }
  lines.push("Do not repeat anything you already did that saves, sends, deletes, buys or uploads.");
  lines.push(`End your reply with the ${CARD_REPORT_FENCE} block again. If it cannot be done, say so there with status "failed" or "blocked" and the reason.`);
  return lines.join("\n");
}

const questionWords = (q: CardQuestion): string => `${q.ask}${q.choices?.length ? ` (${q.choices.join(" / ")})` : ""}`;

/** What the agent is told once the owner answered its question (no words: the owner said Retry). */
function answerText(card: MissionCard, q: CardQuestion, words: string | undefined): string {
  return [
    `Card ${card.card_no} of ${card.cards} (${card.card_id}). You asked the owner: ${questionWords(q)}`,
    words ? `The owner answered: ${words}` : "The owner gave no answer and says go on: take the most likely reading and say which one in your report.",
    "Carry on with the card from where you are. Do not repeat anything you already did that saves, sends, deletes, buys or uploads.",
    `End your reply with the ${CARD_REPORT_FENCE} block again.`,
  ].join("\n");
}

/** What the owner's answer to a card's question comes to: run or carry on, their words, take it as it is, leave the card out, end, or nobody answered. */
type Answer = { to: "go" } | { to: "words"; text: string } | { to: "accept" } | { to: "skip" } | { to: "stop" } | { to: "none" };

/** One question of a card: the chat line, what rides on its payload as `ask`, and which free words answer it (none: they are talk). */
interface Question {
  text: string;
  ask: { kind: "card" | "needs_info" | "gate"; choices: string[]; question?: string };
  read(words: string): Answer | undefined;
}

// The closing sentence keeps the shape of a paused step's answers (steps.ts OWNER_ANSWERS): findings/consume.ts isOwnerQuestion shows the mission blocked from it.
const answersLine = (retry: string, skip: string): string => `Reply Retry (${retry}), Skip (${skip}) or Stop (end the mission).`;
const stoppedAt = (card: MissionCard): string => `I stopped at card ${card.card_no} of ${card.cards}: "${clip(card.title, 100)}".`;

const CHANGE_RE = /^\s*(?:please\s+)?change(?:\s+(?:it|this card|this|the card))?(?:\s+to\b|\s*:)\s*(\S[\s\S]*)$/i;
const ACCEPT_RE = /^\W*(?:please\s+)?accept(?:\s+(?:it|this|the card))?(?:\s+as\s+it\s+is)?\W*$/i;
/** A message that IS Retry, Skip or Stop. replyOf hears those words anywhere in a sentence ("the one next to the bus stop"). */
const COMMAND_RE = /^\W*(?:please\s+)?(?:retry|try(?:\s+(?:it|this))?\s+again|skip(?:\s+(?:it|this|this card|the card))?|(?:stop|cancel|abort|end)(?:\s+(?:it|this|the mission|this card|the card))?)(?:\s+(?:please|now))*\W*$/i;

function cardQuestion(s: RunnerState, run: Run, card: MissionCard): Question {
  return {
    text: `Waiting for the owner's approval on ${nodeName(s, run.task)} (Apprentice mode) before card ${card.card_no} of ${card.cards}: ${clip(card.title, 120)}. ${clip(card.objective, 160)} Say Approve to run it, or "change to <your words>" to change it. ${answersLine("run this card", "leave this card out")}`,
    ask: { kind: "card", choices: ["Approve", "Change", "Skip", "Stop"] },
    read: (words) => {
      const said = approvalWordOf(words);
      if (said) return { to: said === "approve" ? "go" : "stop" };
      const change = CHANGE_RE.exec(words);
      return change ? { to: "words", text: change[1]!.trim() } : undefined;
    },
  };
}

function infoQuestion(card: MissionCard, q: CardQuestion): Question {
  return {
    text: `${stoppedAt(card)} ${clip(questionWords(q), 220)} Nothing else is running. Answer in your own words. ${answersLine("go on without an answer", "leave this card out")}`,
    ask: { kind: "needs_info", question: q.ask, choices: q.choices ?? [] },
    read: (words) => (words.trim() ? { to: "words", text: words.trim() } : undefined),
  };
}

function gateQuestion(card: MissionCard, gates: CardReportGate[], lies?: string[]): Question {
  return {
    text: `${stoppedAt(card)} I tried twice but cannot confirm that it is done: ${clip([gateWords(card, gates, true), lieWords(lies)].filter(Boolean).join("; "), 260)}. Nothing else is running. Say Accept to take it as it is. ${answersLine("try this card once more", "take it as it is")}`,
    ask: { kind: "gate", choices: ["Retry", "Accept", "Stop"] },
    read: (words) => (ACCEPT_RE.test(words) || approvalWordOf(words) === "approve" ? { to: "accept" } : undefined),
  };
}

/**
 * Asks the owner and waits (run_lifecycle.ts askPaused). askPaused is answered only by the step words (Retry / Skip / Stop); every other
 * message goes to the mission session as a talk turn, so while the question waits this takes the words that answer it from there.
 */
async function askCard(s: RunnerState, run: Run, card: MissionCard, q: Question): Promise<Answer> {
  const session = s.missions.of(run.mission_id);
  for (;;) {
    if (run.stopAsked) return { to: "stop" };
    const before = run.heard?.length ?? 0;
    const talk = session.talk;
    let taken: Answer | undefined;
    session.talk = (words, by) => {
      const got = taken || !run.asking ? undefined : q.read(words);
      if (!got) return talk(words, by);
      taken = got;
      run.asking?.answer("retry"); // ends the wait; `taken` is the answer
      return Promise.resolve("");
    };
    let reply;
    try {
      reply = await askPaused(s, run, card.card_no, q.text, { ask: { ...q.ask, card_id: card.card_id } });
    } finally {
      session.talk = talk;
    }
    if (run.stopAsked) return { to: "stop" };
    if (taken) return taken;
    if (reply === "timeout") return { to: "none" };
    // a sentence that only contains Stop, Skip or Retry is not that answer: it is read as words, or the question is asked again
    const sentence = run.heard?.slice(before).findLast((h) => replyOf(h.text) === reply)?.text;
    if (sentence !== undefined && !COMMAND_RE.test(sentence)) {
      const got = q.read(sentence);
      if (got) return got;
      continue;
    }
    switch (reply) {
      case "stop": return { to: "stop" };
      case "retry": return { to: "go" };
      case "skip": return { to: q.ask.kind === "gate" ? "accept" : "skip" };
      case "worked": if (q.ask.kind === "gate") return { to: "accept" };
    }
  }
}

/** The learning's view of the card: one job, named by the card's title; done when the objective is met and its result fields reported (cz0 B, no gate texts). */
function learnSpec(card: MissionCard): StepSpec {
  const fields = Object.keys(card.returns);
  return { n: card.card_no, instruction: card.title, goal: card.objective, done_when: fields.length > 0 ? `${card.objective} Reported: ${fields.join(", ")}.` : card.objective, kind: "once" };
}

/** Runs the card: the owner's ask where the mode has one, its turn, the check, one rework turn, and a turn per answer of the owner. The outcome is what run.ts ends the task with. */
export async function runCard(s: RunnerState, run: Run, req: minion.TurnRequest, body: Body, planned: MissionCard): Promise<MissionTurnOutcome> {
  let card = planned; // the owner's Change before the card starts adds to it
  // the pane origin policy: the task's own app was checked when its pane opened; a card may list more
  for (const app of card.apps) {
    const origin = app.source === "web" && app.origin ? originOf(app.origin) : null;
    if (origin && !s.o.allowOrigin(origin)) return { stop_reason: BLOCK_ORIGIN_NOT_ALLOWED, detail: `This machine may not open ${origin}.` };
  }
  const mode = () => modeOf(run.mission_id, body) ?? card.mode; // read at each ask: a mode change applies from the next one
  const report = reporterOf(s, run);
  const session = s.missions.of(run.mission_id);
  const head = `Card ${card.card_no}`;
  // t0: since when the card's time limit counts (the owner's answer starts it again); `before`: the work done up to the last question
  let t0 = nowOf(s);
  let before = 0;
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
  const used = (): number => Math.max(0, (nowOf(s) - t0) / 1000);
  const secs = (): number => Math.round(before + used());
  const ask = async (q: Question): Promise<Answer> => {
    before += used();
    const answer = await askCard(s, run, card, q);
    t0 = nowOf(s); // waiting for the owner is not the card's work
    return answer;
  };
  const turn = async (text: (preface: string[]) => string): Promise<MissionTurnOutcome> => {
    const wall_s = Math.max(1, Math.ceil(card.limits.wall_s - used()));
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
  const stopped = (): MissionTurnOutcome => ({ stop_reason: BLOCK_OWNER_STOPPED, detail: clip(`Stopped by the owner at card ${card.card_no} of ${card.cards}: ${card.title}`, LINE_MAX) });
  /** A result for review: the report is kept for task.result, `text` is the card's one end line. */
  const finish = async (result: Omit<CardReport, "card_id" | "stats">, text: string): Promise<MissionTurnOutcome> => {
    const line = clip(text, LINE_MAX);
    reports.set(run, { ...result, card_id: card.card_id, stats: { ...stats, secs: secs() } });
    await report(line);
    session.recordResult(line);
    return { stop_reason: "end", text: line };
  };
  const skipped = (): Promise<MissionTurnOutcome> => finish({ status: "stopped", summary: "skipped by the owner", result: {}, gates: [] }, `${head} skipped by the owner.`);
  /** The end a turn brings by itself, before any report is read: the owner's Stop, a gap, a cap, a crash. */
  const cutShort = (out: MissionTurnOutcome): MissionTurnOutcome | undefined => {
    if (run.stopAsked) return stopped();
    return out.capability_gap || (out.stop_reason !== "end" && out.stop_reason !== STEP_IDLE) ? out : undefined;
  };

  run.typedNow = [];
  await report(clip(`Card ${card.card_no} of ${card.cards} on ${nodeName(s, run.task)}: ${card.title}`));
  if (askBeforeEachStep(mode())) {
    const answer = await ask(cardQuestion(s, run, card));
    if (answer.to === "stop") return stopped();
    if (answer.to === "skip") return skipped();
    if (answer.to === "none") return { stop_reason: BLOCK_OWNER_DENIED, detail: clip(`Nobody approved card ${card.card_no} of ${card.cards}, so it did not start: ${card.title}`, LINE_MAX) };
    if (answer.to === "words") card = { ...card, information: { ...card.information, owner_notes: [...card.information.owner_notes, answer.text] } };
  }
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
  let reworked = false;
  while (!end && judged) {
    let told: string;
    if (judged.to === "needs_info") {
      if (!askWhenUnconfirmed(mode())) break;
      const answer = await ask(infoQuestion(card, judged.question));
      if (answer.to === "stop") return stopped();
      if (answer.to === "skip") return skipped();
      if (answer.to === "none") break;
      told = answerText(card, judged.question, answer.to === "words" ? answer.text : undefined);
    } else if (judged.to === "rework") {
      if (!reworked) {
        if (used() >= card.limits.wall_s) break;
        reworked = true;
      } else {
        if (!askWhenUnconfirmed(mode())) break;
        const answer = await ask(gateQuestion(card, judged.gates, judged.lies));
        if (answer.to === "stop") return stopped();
        if (answer.to === "accept") {
          return finish({ result: {}, summary: "", ...judged.report, status: "done", reason: "accepted by the owner", gates: judged.gates }, `${head} done, accepted by you as it is. ${gateWords(card, judged.gates)}`);
        }
        if (answer.to === "none") break;
      }
      told = reworkText(card, judged);
    } else break;
    out = await turn((preface) => [...preface, told].join("\n"));
    end = cutShort(out);
    if (!end) judged = await judge(s, run, body, card, out);
  }
  if (end || !judged) return end ?? out;
  if (judged.to === "blocked") return judged.out;
  if (judged.to === "needs_info") return { stop_reason: BLOCK_NEEDS_INFO, detail: clip(questionWords(judged.question), LINE_MAX) };
  if (judged.to === "rework") {
    const why = [judged.unreadable ? `no report I could read (${judged.unreadable})` : "", gateWords(card, judged.gates, true), lieWords(judged.lies)].filter(Boolean).join(". ");
    const line = clip(`${head} not done: ${why}`, LINE_MAX);
    await report(line);
    session.recordResult(line);
    return { stop_reason: BLOCK_GATE_UNMET, detail: line };
  }
  const said = plainText(judged.report.summary || judged.report.reason, 240);
  const unchecked = judged.report.status === "done" && judged.gates.some((g) => g.met === "unsure" && card.gates.find((c) => c.id === g.id)?.required);
  const gates = gateWords(card, judged.gates, unchecked);
  const state = judged.report.status === "failed" ? "ended without the result" : unchecked ? "done, not fully checked" : "done";
  return finish({ ...judged.report, gates: judged.gates }, `${head} ${state}${said ? `: ${said}` : ""}${/[.!?]$/.test(said) ? "" : "."}${gates ? ` ${gates}` : ""}`);
}
