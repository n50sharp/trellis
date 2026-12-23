// The planned steps of one mission task, in order (specs/009-missions decisions 3 and 10; R146 stop, R159 lenient check, R175 nothing
// chosen, R183 pause, R195 owner confirm, R197 modes; N22: ONE step-end path, ONE answer resolver; split out of run.ts).
// Each step is tried the best way, in this order: the way_hint skill with its inputs (replay with its own goal check), the app's direct way
// (hint "direct"), then the machine's agent on the page with the step's goal and done-when. After each try the done-when is checked from
// page structure. Confirmed: next step. Not confirmed after the agent's try and its ONE extra try: the task pauses and the owner gets ONE
// plain question (Retry / Skip / Stop / "step N worked" / "go to step N"); nothing else runs meanwhile. A watch step runs timed checks
// (watch_step.ts). Every way a step ends is a StepEnd, applied in one place (finishStep); the owner's answer to either question (an
// unconfirmed step, a watch with nothing chosen) is read by resolveAnswer.
// k62m (v1.3.5, card t_9db30eaf, Cheng 19 Dec): a step the page cannot show is no stop: when the agent says it is done, nothing proved
// it not done and its action record (actionRecordOf, filled by watchedTurn) backs every action its answer claims, it goes on marked
// "not fully checked" (notFullyChecked); a claimed action with no OK record is a fabrication and fails the try.
// v1.4.0 cu10 (docs/v1.4.0/cu0-computer-use-design.md section 7): a desktop step's desktop_act results are receipts in that record too
// (progress.ts desktopActWords); a desktop look's picture hash line never reaches the step check (splitPicture).
import type { minion } from "@trellis/fleet";
import { learnedShown, pageLinesFor, wayOfStep } from "../learn/plan_journal_words.ts";
import { ACTION_MAX, clip, inputsWords, plainText, RESULT_TEXT_MAX, resultText } from "./progress.ts";
import { CHECK_CAP_MS, LATE, evidencePage, followedPick, isPlaceStep, lenientVerdict, namedThings, notDoneWords, nothingChosen, pickWords, placeEvidence, placesOf, saidNotDone, withinCap } from "./step_check.ts";
import { appOpenStep, appShownOnPage, chatOnlyStep, confirmDoneWhen, missingReportData, clockText, nothingChosenQuestion, pausedQuestion, pictureOnlyStep, placeShown, saidDone, skillPromptLines, stuckLines, unbackedClaims, type ActionRecord, type OwnerReply, type StepPick, type StepPort, type StepResult, type StepSkillResult, type StepSpec, type StepWay } from "./steps.ts";
import { askBeforeEachStep, askWhenUnconfirmed, reportNoAnswer } from "../trust/policy.ts";
import { runApprovals, type RunDecision } from "../trust/run_approvals.ts";
import type { MissionAgentPort, MissionTurnOutcome, TurnIO } from "./types.ts";
import { askPaused, BLOCK_AGENT_CRASH, BLOCK_OWNER_STOPPED, BLOCK_STEP_UNCONFIRMED, CUT, modeOf, nodeName, nowOf, reporterOf, turnOf, untilStop, type RunnerState } from "./run_lifecycle.ts";
import { afterDrop, dropWords, editOf, missionBrief, missionResumeStep, missionWallSeconds, parseBody, planStatusLines, SENSITIVE_STEP_RE, stepTurnText, type EditedSpec, type Run } from "./turn_text.ts";
import { runWatch } from "./watch_step.ts";

/**
 * k62m: the record of what the agent did in a run (every tool step it reported, in order), the runner's own lines: what the agent's
 * words are held to (steps.ts unbackedClaims). One per run, for the whole task: an action of an earlier step or try still counts.
 */
const records = new WeakMap<object, ActionRecord[]>();
export function actionRecordOf(run: object): ActionRecord[] {
  let r = records.get(run);
  if (!r) records.set(run, (r = []));
  return r;
}

/**
 * v1.4.0 cu10 (design 7): a desktop window's look (aux-node wire_learn.ts desktopLook) ends with ONE line naming its picture's hash. The
 * picture is evidence for the owner only: splitPicture takes that line off, so no words check ever reads it as a line of the window.
 */
export const PICTURE_LINE_PREFIX = "picture sha256:";
export function splitPicture(lines: readonly string[]): { lines: string[]; picture?: string } {
  const picture = lines.find((l) => l.startsWith(PICTURE_LINE_PREFIX));
  const rest = lines.filter((l) => !l.startsWith(PICTURE_LINE_PREFIX));
  return picture ? { lines: rest, picture: picture.slice("picture ".length) } : { lines: rest };
}

/**
 * cu10: the words of a step answer its claims are read from: the answer without the runner's own "Step done: yes/no" line. steps.ts
 * CLAIM_RE runs a named target on across a line break, so "I clicked Format.\n\nStep done: yes" claimed "Format.\n\nStep" and an honest
 * click was called a fabrication (Ryzen run 3b68607605).
 */
const claimWords = (said: string | undefined): string => (said ?? "").split("\n").filter((l) => !/^\W*step done\s*:/i.test(l)).join("\n");

/** How long the runner waits after a plan step ends (confirmed, skipped or answered) before the next step starts (ms; default 3 s). */
export const DEFAULT_STEP_PAUSE_MS = 3000;
/** The stop reason of a step's agent turn the runner cut off for doing nothing (never sent: the step goes on unconfirmed). */
export const STEP_IDLE = "step_idle";
export const DEFAULT_STEP_IDLE_MS = 150_000;
export const DEFAULT_STEP_HEARTBEAT_MS = 60_000;
/** The newest advice lines given to a try, and the longest one of them. */
const ADVICE_MAX = 6;
const ADVICE_CHARS = 600;

/** What the last try at a stuck step ended with, told to the next one. */
interface LastTry {
  tried: StepWay[];
  evidence: string;
  said?: string;
}

/** One try at a step: its result, the agent's own last words and the page as checked. */
interface Tried {
  result: StepResult;
  said?: string;
  page: string[];
  /** k62m: the check proved the step NOT done (the page shows a failure: an explicit OFF, error text, another place; or the node's own check said no). */
  proven?: string;
  /** k62m: the agent's answer claims an action its record does not have (a fabrication). */
  lied?: true;
  /** The live recording of this try, held open for the owner's word (holdLearnForOwner); ended by endHeld. */
  held?: string;
  /** The app's current data holds nothing that fits the step (StepSkillResult.none): no other way is tried. */
  none?: true;
}

function lastTryOf(t: Tried): LastTry {
  return { tried: t.result.tried, evidence: t.result.evidence, ...(t.said ? { said: t.said } : {}) };
}

/**
 * What a try at a step picked: the app command's pick, unless the agent's answer names another one first (then that name, with no
 * ids: the command's row is not it). With no command pick, only a single name the agent gives.
 */
function pickOf(seen: StepPick | undefined, said: string | undefined): StepPick | undefined {
  const names = namedThings(said);
  const first = names[0];
  if (seen) return !first || [seen.name, ...Object.values(seen.ids)].some((v) => v.toLowerCase() === first.toLowerCase()) ? seen : { name: first, ids: {} };
  return names.length === 1 ? { name: first!, ids: {} } : undefined;
}

/** What came of a skill or app command, in plain words ("done: <what it saw or said>", "failed: <why>"). */
function skillOutcome(res: StepSkillResult): string {
  const said = plainText(res.status === "done" ? (res.confirmed ?? res.message) : res.message, 160);
  const word = res.status === "done" ? "done" : res.status === "failed" ? "failed" : res.status === "needs_input" ? "needs an input" : "left to the agent";
  return said ? `${word}: ${said}` : word;
}

/** What the owner's answer to a paused step does next. */
export type StepAction = { to: "confirm" } | { to: "skip" } | { to: "again" } | { to: "back"; index: number } | { to: "goto"; n: number } | { to: "stop" } | { to: "blocked" };

/**
 * Where the two questions read an answer differently (owner decision: the rule sets stay as they are). An unconfirmed step:
 * { worked: "confirm", retry: "again" }. A watch with nothing chosen: { worked: "skip" } (a watch that never started cannot be
 * confirmed) and Retry goes back to the step that was to choose ({ back: its index }).
 */
export interface AnswerCtx {
  worked: "confirm" | "skip";
  retry: "again" | { back: number };
}

/** The owner's answer (or the wait running out) as what the step loop does next. */
export function resolveAnswer(answer: OwnerReply | "timeout", named: number | undefined, ctx: AnswerCtx): StepAction {
  switch (answer) {
    case "worked": return { to: ctx.worked };
    case "retry": return ctx.retry === "again" ? { to: "again" } : { to: "back", index: ctx.retry.back };
    case "skip": return { to: "skip" };
    // steer answers "go to" only with a step of this run; one that names none asks again
    case "goto": return named === undefined ? { to: "again" } : { to: "goto", n: named };
    case "stop": return { to: "stop" };
    case "timeout": return { to: "blocked" };
  }
}

/** How a step ends; finishStep applies it (results, runner note, chat line with its journal entry, the next step). */
type StepEnd =
  /** The step is over: its results join the list and the next step starts (after the pause between steps, unless `pause` is false). */
  | { to: "next"; results: StepResult[]; note?: string; line?: string; journal?: Record<string, unknown>; pause?: false }
  /** This step once more (the owner's Retry); no pause. */
  | { to: "again"; note?: string }
  /** An earlier step again from its start (a watch's Retry of the step that chooses): its result and those after it leave the list. */
  | { to: "back"; index: number }
  /** "go to step N": forward leaves the steps between as skipped by the owner (the waiting one with its try); back runs N again. */
  | { to: "goto"; n: number; tried?: Tried; result?: StepResult }
  /** The owner's Stop: `line` is said first; `tried` is the try it ended (told as a stopped try; none: nothing to tell). */
  | { to: "stop"; line?: string; tried?: Tried | { out: MissionTurnOutcome } }
  /** The run ends with `out`; `line` (with its journal entry) is said first. */
  | { to: "end"; out: MissionTurnOutcome; line?: string; journal?: Record<string, unknown> };

/** The ends an answer leads to that need the path's own words and results (built only when chosen: a journal entry counts each end). */
interface PathEnds {
  skip: () => StepEnd;
  blocked: () => StepEnd;
  confirm?: () => Promise<StepEnd>;
  again?: () => StepEnd;
  tried?: Tried;
  result?: StepResult;
}

async function endOf(action: StepAction, p: PathEnds): Promise<StepEnd> {
  switch (action.to) {
    case "confirm": return p.confirm ? p.confirm() : p.skip();
    case "skip": return p.skip();
    case "again": return p.again ? p.again() : { to: "again" };
    case "back": return { to: "back", index: action.index };
    case "goto": return { to: "goto", n: action.n, ...(p.tried && p.result ? { tried: p.tried, result: p.result } : {}) };
    case "stop": return { to: "stop", ...(p.tried ? { tried: p.tried } : {}) };
    case "blocked": return p.blocked();
  }
}

/** Runs the task's planned steps in order; the end of the run (all steps done, or the end that stopped it). */
export async function runSteps(s: RunnerState, run: Run, req: minion.TurnRequest, io: TurnIO, specs: StepSpec[]): Promise<MissionTurnOutcome> {
  const port = s.o.steps!;
  const body = parseBody(run.task.body);
  const say = reporterOf(s, run);
  const total = specs.length;
  const results: StepResult[] = (run.stepResults = []);
  // nc3: each ended step's result goes out with the next line, so the main machine still has it when this machine drops out before the end
  const told = new Set<StepResult>();
  const report = async (text: string, extra?: Record<string, unknown>): Promise<void> => {
    const fresh = results.filter((r) => !told.has(r));
    for (const r of fresh) told.add(r);
    await say(text, fresh.length > 0 ? { ...(extra ?? {}), step_results: fresh } : extra);
  };
  run.stepTotal = total;
  run.places = placesOf(specs);
  const wall_s = missionWallSeconds(1, s.o.agentWallS);
  // nc3: the machine dropped out during this step, so the agent looks at the app before anything is done again (once: the step's first try)
  let dropped = afterDrop(body);
  // nc3: it dropped out after the last step had ended: nothing is left to run
  const allDone = dropped && Number(body["resume_from_step"]) > total;
  let i = allDone ? total : missionResumeStep(body) - 1;
  // nc3: only the link was gone, so this machine still has the results of the steps before (run.ts fromOwnStep)
  if (dropped && Array.isArray(body["step_results"])) results.push(...(body["step_results"] as StepResult[]).filter((r) => r.step <= i));
  // The brief (the WHOLE step list) once per run in the mission's session: it rides the run's first agent step turn
  run.specs = specs;
  run.resumeFrom = i + 1;
  const session = s.missions.of(run.mission_id);
  // built when it is sent, so it lists the plan as it is then (a step the owner changed before it ran shows the owner's text only)
  await session.brief(() => missionBrief(run, body, specs, modeOf(run.mission_id, body), run.resumeFrom ?? 1));
  run.session_id = session.id;
  s.sessions.get(run.mission_id)?.set(`${req.agent}\0${session.id}`, { agent: req.agent, session_id: session.id });
  const mode = () => modeOf(run.mission_id, body);
  /** A runner note (a step's check, the owner's decision) for the session's next turn and rollover digest. */
  const note = (text: string): void => {
    const clipped = clip(text, 240);
    session.note(clipped);
    session.recordResult(clipped);
  };
  // The stuck state of the step being worked: when it began, whether its one extra try is spent, what the last try ended with
  let stuck: { step: number; since: number; extraUsed: boolean; last?: LastTry; from: number } | undefined;
  // Each end of a once step (confirmed, with doubt, refused and paused, skipped, stopped, blocked) goes to the overlord's planner journal on its chat line
  const ends = new Map<number, number>();
  const stepTry = (spec: StepSpec, t: Tried, r: StepResult, outcome: "confirmed" | "doubt" | "refused" | "skipped" | "stopped" | "blocked"): Record<string, unknown> => {
    const seq = (ends.get(spec.n) ?? 0) + 1;
    ends.set(spec.n, seq);
    const app = run.app.source === "web" ? run.app.origin : run.app.app_id;
    return {
      step_try: {
        step: spec.n,
        seq,
        app,
        ...(run.app.name ? { app_name: run.app.name } : {}),
        instruction: spec.instruction,
        ...editOf(spec),
        goal: spec.goal,
        done_when: spec.done_when,
        way: wayOfStep(spec),
        used: r.way,
        tried: r.tried,
        outcome,
        evidence: r.evidence,
        page: pageLinesFor(spec, t.page),
        ...(t.said ? { said: clip(t.said, 400) } : {}),
      },
    };
  };
  // Set where a step ends and the loop moves on to the next one: the next step starts after the pause
  let pauseNext = false;
  // The steps the owner already answered in this run (a Retry of the same step, or a watch sent back to it, asks no second time)
  const answered = new Set<number>();
  /** The results of step n and those after it leave the list (that step runs again from its start). */
  const cutFrom = (n: number): void => {
    const from = results.findIndex((x) => x.step >= n);
    if (from >= 0) results.splice(from);
  };
  /** Nobody answered the question: the task ends blocked on this step. */
  const noAnswer = (spec: StepSpec, question: string, say: boolean, journal?: Record<string, unknown>): StepEnd => ({
    to: "end",
    out: { stop_reason: BLOCK_STEP_UNCONFIRMED, detail: clip(question, 500) },
    ...(say ? { line: clip(`Step ${spec.n} of ${total}: no answer, so this task ends here, blocked on this step.`), journal } : {}),
  });

  /** Applies a step end. Returns the run's outcome when the run ends here. */
  const finishStep = async (end: StepEnd): Promise<MissionTurnOutcome | undefined> => {
    const spec = specs[i]!;
    switch (end.to) {
      case "next":
        results.push(...end.results);
        if (end.note) note(end.note);
        if (end.line) await report(end.line, end.journal);
        delete run.capStep;
        i++;
        pauseNext = end.pause !== false;
        return undefined;
      case "again":
        if (end.note) note(end.note);
        return undefined;
      case "back":
        cutFrom(specs[end.index]!.n);
        delete run.capStep;
        i = end.index;
        return undefined;
      case "goto": {
        const k = specs.findIndex((x) => x.n === end.n);
        if (k < 0) return undefined; // steer answers only with a step of this run: the step asks again
        if (k > i) {
          for (let j = i; j < k; j++) {
            const sp = specs[j]!;
            if (results.some((x) => x.step === sp.n)) continue;
            results.push(j === i && end.result ? { ...end.result, skipped: true } : { step: sp.n, instruction: sp.instruction, way: "none", tried: [], confirmed: false, skipped: true, evidence: `skipped by the owner: they went to step ${end.n}` });
          }
        } else cutFrom(specs[k]!.n);
        note(`The owner moved the run to step ${specs[k]!.n}.`);
        await report(clip(`Going to step ${specs[k]!.n} of ${total} as you said.`), k > i && end.tried && end.result ? stepTry(spec, end.tried, end.result, "skipped") : undefined);
        delete run.capStep;
        i = k;
        pauseNext = true;
        return undefined;
      }
      case "stop": {
        if (end.line) await report(end.line);
        // A step the owner stops ends with a stopped try (neither worked nor failed: what the page showed, for the journal's entry); a step
        // that was not tried yet in this pass (the Stop came before it began) has nothing to tell. A try the Stop cut short has no page of its own.
        await endHeld(s, run, port, spec, end.tried, false);
        if (end.tried) {
          const t: Tried = "result" in end.tried ? end.tried : { page: [], result: { step: spec.n, instruction: spec.instruction, ...editOf(spec), way: "none", tried: [], confirmed: false, evidence: "stopped by the owner" } };
          await report(clip(`Step ${spec.n} of ${total} stopped by you.`), stepTry(spec, t, t.result, "stopped"));
        }
        return { stop_reason: BLOCK_OWNER_STOPPED, detail: clip(`Stopped by the owner at step ${spec.n} of ${total}: ${spec.instruction}`, 500) };
      }
      case "end":
        if (end.line) await report(end.line, end.journal);
        return end.out;
    }
  };

  /** A watch step: it does not start when nothing was chosen to follow (the owner is asked), else its timed checks run. */
  const watchStep = async (spec: StepSpec): Promise<StepEnd> => {
    // A watch of "that same X" when nothing was chosen (the step that was to choose it was skipped or not done) does not start:
    // it says so plainly and asks the owner (Retry that earlier step / Skip the watch / Stop)
    const none = nothingChosen(spec, specs.slice(0, i), results);
    if (none) {
      const back = specs.findIndex((x) => x.n === none.chooser); // always found: the chooser is one of the steps before this one
      const question = nothingChosenQuestion({ step: spec.n, steps: total, instruction: spec.instruction, why: none.why, chooser: none.chooser });
      run.capStep = { step: spec.n, steps: total };
      const answer = await askPaused(s, run, spec.n, question);
      return endOf(resolveAnswer(answer, run.named, { worked: "skip", retry: { back } }), {
        skip: () => ({ to: "next", results: [{ step: spec.n, instruction: spec.instruction, way: "none", tried: [], confirmed: false, skipped: true, evidence: clip(`not started: ${none.why}`, 160) }], line: clip(`Skipping step ${spec.n} of ${total}: nothing was chosen to follow.`) }),
        // Supervisor said why it stopped when it did not ask; a question that waited and ran out says so
        blocked: () => noAnswer(spec, question, reportNoAnswer(mode())),
      });
    }
    // A timed watch: the runner checks the page every every_s seconds for for_min minutes, one chat line per check
    const w = await runWatch(s, run, req, port, spec, total, followedPick(spec, specs, results));
    if ("out" in w) return { to: "end", out: w.out };
    return { to: "next", results: [w.result], note: `Step ${spec.n} (a watch) ended: ${w.result.evidence}` };
  };

  /**
   * k62m (Cheng 19 Dec: verify the outcome, not each step; stop the agent claiming what it did not do). A try the page could not
   * confirm goes on marked "not fully checked" (no extra try, no stop, no question) when the agent says it is done ("Step done: yes"),
   * nothing proved it NOT done (Tried.proven: a failure on the page, the node's own no, a report without its data), it is no step that
   * saves, sends, deletes, buys or uploads, it acted on the page in this step, and every action its answer claims has an OK action in the
   * run's record. A claim with none is a fabrication: the try stays not confirmed and says why (then the extra try, then the stop or
   * question as before). Undefined: the step goes the old way.
   */
  const notFullyChecked = async (spec: StepSpec, t: Tried, careful: boolean, from: number): Promise<StepEnd | undefined> => {
    const r = t.result;
    if (r.confirmed || t.none || careful || t.proven || !r.tried.includes("agent") || !saidDone(t.said) || saidNotDone(t.said)) return undefined;
    const record = actionRecordOf(run);
    const lies = unbackedClaims(claimWords(t.said), record);
    if (lies.length > 0) {
      t.proven = clip(`you said you ${lies.join(", ")}, the record of your actions shows no such action`, 160);
      t.lied = true;
      t.result = { ...r, evidence: t.proven };
      return undefined;
    }
    if (!record.slice(from).some((a) => a.ok)) return undefined;
    run.doubted = true;
    await endHeld(s, run, port, spec, t, false);
    const why = `the page does not show it (${clip(r.evidence, 80)}); the agent says it is done and its action record backs what it says`;
    const ok: StepResult = { ...r, confirmed: true, doubt: true, evidence: clip(`not fully checked: ${why}`, 160) };
    return { to: "next", results: [ok], note: `Step ${spec.n} was not fully checked: ${why}. Going on.`, line: clip(`Step ${spec.n} of ${total} not fully checked: ${why}. I am going on; say Stop to end the mission.`), journal: stepTry(spec, t, ok, "doubt") };
  };

  /** A once step: its try, ONE extra try when it is not confirmed, then (not confirmed still) the owner's question. */
  const onceStep = async (spec: StepSpec): Promise<StepEnd> => {
    if (stuck?.step !== spec.n) {
      stuck = { step: spec.n, since: Date.now(), extraUsed: false, from: actionRecordOf(run).length };
      // the page this step starts from; not reset on the owner's Retry of the same step (the refused tries may have moved the page)
      run.stepStartPage = run.lastSeen;
    }
    const st = stuck;
    const again = async (last: LastTry): Promise<{ last: LastTry; advice: string[] }> => ({ last, advice: await adviceFor(s, run, st.since) });
    const look = dropped;
    dropped = false;
    let tried = await tryStep(s, run, req, io, port, spec, wall_s, st.last ? await again(st.last) : undefined, false, look);
    if (run.stopAsked) return { to: "stop", tried };
    if ("out" in tried) return { to: "end", out: tried.out };
    // a step that saves, sends, deletes, buys or uploads is never repeated or passed without the owner: it may already have happened
    const careful = SENSITIVE_STEP_RE.test(`${spec.instruction} ${spec.goal}`);
    const unsure = await notFullyChecked(spec, tried, careful, st.from);
    if (unsure) return unsure;
    if (!tried.result.confirmed && !tried.none && !careful && !st.extraUsed) {
      st.extraUsed = true;
      st.last = lastTryOf(tried);
      await report(clip(`Step ${spec.n} of ${total} is not confirmed yet: trying a different way once.`));
      // The extra try records nothing of its own (agentOnly): the first try's held recording goes on through it and waits for the
      // owner's word with the question (it then holds what both tries did on the page)
      const extra = await tryStep(s, run, req, io, port, spec, wall_s, await again(st.last), true);
      if (run.stopAsked) {
        await endHeld(s, run, port, spec, tried, false);
        return { to: "stop", tried: "result" in extra ? extra : tried };
      }
      if (!("out" in extra)) {
        const first: StepResult = tried.result;
        const held = tried.held;
        tried = { ...extra, result: { ...extra.result, tried: [...new Set([...first.tried, ...extra.result.tried])], secs: (first.secs ?? 0) + (extra.result.secs ?? 0) }, ...(held !== undefined ? { held } : {}) };
      } else if (extra.out.capability_gap || extra.out.stop_reason === "cancelled") {
        await endHeld(s, run, port, spec, tried, false);
        return { to: "end", out: extra.out };
      }
      // an extra try that ran out of time or broke must not make things worse: the owner is asked, as before
    }
    const t = tried;
    const unsureAfter = await notFullyChecked(spec, t, careful, st.from);
    if (unsureAfter) return unsureAfter;
    const r = t.result;
    // Never "with doubt" when the agent's own answer says it could not do it, or claims an action its record does not have; unrelated buttons are no evidence for it either
    if (!r.confirmed && !careful && st.last && !t.lied && saidDone(t.said) && !saidNotDone(t.said) && placeShown(spec.done_when, evidencePage(spec.done_when, t.page, run.typedNow ?? []))) {
      run.doubted = true;
      await endHeld(s, run, port, spec, t, false);
      return { to: "next", results: [{ ...r, confirmed: true, doubt: true, evidence: clip(`with doubt: ${r.evidence}`, 160) }], note: `Step ${spec.n} was checked: not shown on the page, going on with doubt: ${r.evidence}`, line: clip(`Step ${spec.n} of ${total} confirmed with doubt: ${clip(r.evidence, 90)}. I am going on; say Stop to end the mission.`), journal: stepTry(spec, t, r, "doubt") };
    }
    if (r.confirmed) {
      // Confirmed by the extra try: the first try's held recording is not kept (as before: only a try confirmed on its own is learned)
      await endHeld(s, run, port, spec, t, false);
      // Accepted on the agent's word (the page did not show it failed): said so in the line, and a bare Stop then ends the task (as after a doubt)
      if (r.lenient) run.doubted = true;
      return { to: "next", results: [r], note: `Step ${spec.n} was checked: confirmed${r.lenient ? " on your word" : ""}: ${r.evidence}`, line: clip(`Step ${spec.n} of ${total} confirmed (${r.way === "none" ? "already so" : r.way}${r.lenient ? ", lenient" : ""}): ${r.evidence}`), journal: stepTry(spec, t, r, r.lenient ? "doubt" : "confirmed") };
    }
    st.last = lastTryOf(t);
    run.capStep = { step: spec.n, steps: total };
    if (!askWhenUnconfirmed(mode())) {
      // Supervisor: no waiting question on this machine: the step had its one extra try (a step that saves, sends, deletes, buys
      // or uploads gets none: it may already have happened), so the run stops here and says why in the mission's chat
      const line = clip(t.none ? `Step ${spec.n} of ${total}: ${r.evidence}, so the run stops here (Supervisor mode: no question is asked).` : `Step ${spec.n} of ${total} could not be confirmed after ${careful ? "one try (it changes something, so it is never repeated)" : "one retry"}, so the run stops here (Supervisor mode: no question is asked). Tried: ${r.tried.join(", ") || "nothing"}. The page shows: ${r.evidence}`, 500);
      await endHeld(s, run, port, spec, t, false);
      return { to: "end", out: { stop_reason: BLOCK_STEP_UNCONFIRMED, detail: line }, line, journal: stepTry(spec, t, r, "blocked") };
    }
    const question = pausedQuestion({ step: spec.n, steps: total, instruction: spec.instruction, done_when: spec.done_when, tried: r.tried, evidence: r.evidence });
    const action = resolveAnswer(await askPaused(s, run, spec.n, question, stepTry(spec, t, r, "refused")), run.named, { worked: "confirm", retry: "again" });
    if (action.to !== "confirm") await endHeld(s, run, port, spec, t, false);
    return endOf(action, {
      tried: t,
      result: r,
      // The owner says the step worked: confirmed by the owner, learned from like a confirmed step (the held recording
      // becomes a skill and is marked working; a saved skill that did the step is told it worked) and the journal hears a confirmed try
      confirm: async () => {
        const learned = await endHeld(s, run, port, spec, t, true);
        const skill = r.way === "skill" && spec.way_hint && typeof spec.way_hint === "object" ? spec.way_hint.skill : undefined;
        if (skill && port.skillResult) await port.skillResult({ pane_id: run.pane_id, name: skill, confirmed: true, message: "the owner said it worked" }).catch((err) => s.onError(err));
        const ok: StepResult = { ...r, confirmed: true, by_owner: true, evidence: clip(`confirmed by the owner; the page showed: ${r.evidence}`, 160), ...(learned ? { learned } : {}), ...(skill ? { skill } : {}) };
        return { to: "next", results: [ok], note: `The owner said step ${spec.n} worked.`, line: clip(`Step ${spec.n} of ${total} confirmed by you: you said it worked.`), journal: stepTry(spec, t, ok, "confirmed") };
      },
      again: () => ({ to: "again", note: `Step ${spec.n} was not confirmed (${r.evidence}); the owner asked to try it again.` }),
      skip: () => ({ to: "next", results: [{ ...r, skipped: true }], note: `Step ${spec.n} was not confirmed; the owner skipped it.`, line: clip(`Skipping step ${spec.n} of ${total} as you said.`), journal: stepTry(spec, t, r, "skipped") }),
      // the journal hears it as blocked (the refusal, counted once); this question is never asked in Supervisor
      blocked: () => noAnswer(spec, question, true, stepTry(spec, t, r, "blocked")),
    });
  };

  /** One pass at the step at i: the pause, the Apprentice ask, then the step itself. */
  const step = async (): Promise<StepEnd> => {
    let spec = specs[i]!;
    if (run.stopAsked) return { to: "stop" };
    if (pauseNext) {
      pauseNext = false;
      if (!(await beforeStep(s, run, true))) return { to: "stop" };
    }
    // Apprentice: the owner approves EVERY step on this machine before it runs (the mode read now: a change applies from here)
    if (!answered.has(spec.n) && askBeforeEachStep(mode())) {
      run.stepNow = spec.n;
      const a = await askStep(s, run, spec, total);
      answered.add(spec.n);
      if (run.stopAsked) return { to: "stop" };
      if (a.decision === "deny") return { to: "stop", line: clip(`Stopped before step ${spec.n} of ${total} as you said.`) };
      if (a.decision === "skip") {
        return { to: "next", results: [{ step: spec.n, instruction: spec.instruction, way: "none", tried: [], confirmed: false, skipped: true, evidence: "skipped by the owner before it ran" }], note: `The owner skipped step ${spec.n} before it ran.`, line: clip(`Skipping step ${spec.n} of ${total} as you said.`), pause: false };
      }
      if (a.decision === "edit" && a.text) {
        // the owner's text runs instead, by the agent (the old step's skill or command would do the old step); recorded edited_by owner
        const edited: EditedSpec = {
          n: spec.n,
          instruction: a.text,
          goal: spec.goal === spec.instruction ? a.text : spec.goal,
          done_when: spec.done_when,
          kind: spec.kind,
          ...(spec.every_s !== undefined ? { every_s: spec.every_s } : {}),
          ...(spec.for_min !== undefined ? { for_min: spec.for_min } : {}),
          way_hint: "agent",
          edited_from: spec.instruction,
        };
        specs[i] = spec = edited;
        note(`The owner changed step ${spec.n} before it ran; its new text is in the plan.`);
        await report(clip(`Step ${spec.n} of ${total} changed by you: ${a.text}`));
      }
    }
    if (!(await beforeStep(s, run, false))) return { to: "stop" }; // R205-B: never while the owner's talk turn runs
    run.stepNow = spec.n;
    run.stepSince = nowOf(s);
    await report(clip(`Step ${spec.n} of ${total}: ${spec.instruction}`));
    return spec.kind === "watch" ? watchStep(spec) : onceStep(spec);
  };

  while (i < total) {
    const out = await finishStep(await step());
    if (out) return out;
  }
  delete run.capStep;
  const lines = results.map((r) => `Step ${r.step}: ${r.instruction}: ${r.skipped ? "skipped by the owner" : r.by_owner ? "done (confirmed by the owner)" : r.doubt ? `done with doubt (${r.way})` : r.confirmed ? `done (${r.way === "none" ? "already so" : r.way}${r.lenient ? ", lenient" : ""})` : "not confirmed"}. ${r.evidence}`);
  return { stop_reason: "end", text: allDone ? "Every step was already done when the machine dropped out." : lines.join("\n") };
}

/**
 * Apprentice: the ask before ONE planned step, on this machine: Approve / Change / Skip / Stop. The line in the mission's chat
 * starts "Waiting for the owner's approval" (aux-node missions.ts approvalOf reads it). Answers the decision and, for Change, the text.
 */
async function askStep(s: RunnerState, run: Run, spec: StepSpec, total: number): Promise<{ decision: RunDecision; text?: string }> {
  const node = nodeName(s, run.task);
  const what = clip(`Step ${spec.n} of ${total}: ${spec.instruction}`, 200);
  const { approval, decision } = runApprovals.request({ mission_id: run.mission_id, task_id: run.task.task_id, minion: node, what, kind: "step", mode: "advisor", step: spec.n, steps: total, step_text: spec.instruction });
  await reporterOf(s, run)(clip(`Waiting for the owner's approval on ${node} (Apprentice mode) before step ${spec.n} of ${total}: ${spec.instruction}. Approve, Change, Skip or Stop.`));
  const d = await decision;
  return d === "edit" && approval.edited_text ? { decision: d, text: approval.edited_text } : { decision: d === "edit" ? "approve" : d };
}

/**
 * Before a step starts: the owner's talk turns end first; after one (or when `pause`, between two steps) the pause between steps
 * (stepPauseMs, default 3 s: the app settles and the agent sees the finished page; the owner's Stop ends it at once).
 * False when the owner stopped the run meanwhile.
 */
async function beforeStep(s: RunnerState, run: Run, pause: boolean): Promise<boolean> {
  let due = pause;
  for (;;) {
    for (let talk = s.missions.of(run.mission_id).talks(); talk; talk = s.missions.of(run.mission_id).talks()) {
      if ((await untilStop(s, run, talk)) === CUT) return false;
      due = true;
    }
    if (!due) return !run.stopAsked;
    due = false;
    const ms = s.o.stepPauseMs ?? DEFAULT_STEP_PAUSE_MS;
    if (ms <= 0) {
      if (run.stopAsked) return false;
      continue;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((res) => (timer = setTimeout(res, ms)));
    const got = await untilStop(s, run, waited);
    if (timer) clearTimeout(timer);
    if (got === CUT || run.stopAsked) return false;
  }
}

/**
 * k62g: where the step check's one log line goes (the daemon's stderr). Tests swap `write`. One line per check: the step's done-when, the
 * page lines read, the words check's answer, the port's confirm (the daemon wires none: "confirm: none"), and the verdict.
 */
export const stepCheckLog = { write: (line: string): void => void process.stderr.write(`${line}\n`) };

/** The one line of a step check (no line break, no page line over 160 chars). */
function stepCheckLine(spec: StepSpec, page: string[], probe: { words: string; confirm: string }, got: { confirmed: boolean; evidence: string; lenient?: boolean }, said: string | undefined): string {
  const one = (t: string): string => clip(t.replace(/\s+/g, " ").trim(), 160);
  return `step check: step ${spec.n} done_when="${one(spec.done_when)}" page=[${page.map((l) => `"${one(l)}"`).join("; ")}] words: ${one(probe.words)} confirm: ${probe.confirm} said_done=${said ? (saidNotDone(said) ? "no" : /step done\s*:[\s*_]*yes\b/i.test(said) ? "yes" : "unclear") : "n/a"} -> ${got.confirmed ? "confirmed" : "not confirmed"}${got.lenient ? " (lenient)" : ""}: ${one(got.evidence)}`;
}

/** The advice for a stuck step: the port's recommendation lines and what was steered to the task, since the step began; newest last. */
async function adviceFor(s: RunnerState, run: Run, since_ms: number): Promise<string[]> {
  let posted: string[] = [];
  try {
    posted = (await s.o.steps?.advice?.({ mission_id: run.mission_id, task_id: run.task.task_id, since_ms })) ?? [];
  } catch (err) {
    s.onError(err);
  }
  const said = (run.heard ?? []).filter((h) => h.at >= since_ms).map((h) => h.text);
  return [...new Set([...posted, ...said].map((t) => clip(t.trim(), ADVICE_CHARS)).filter(Boolean))].slice(-ADVICE_MAX);
}

/** Ends a try's held live recording (holdLearnForOwner): confirmed keeps it as a skill. The saved skill's name, if any. */
async function endHeld(s: RunnerState, run: Run, port: StepPort, spec: StepSpec, t: Tried | { out: MissionTurnOutcome } | undefined, confirmed: boolean): Promise<string | undefined> {
  if (!t || !("result" in t) || t.held === undefined || !port.learnEnd) return undefined;
  const token = t.held;
  delete t.held;
  try {
    return (await port.learnEnd({ pane_id: run.pane_id, token, step: spec, confirmed }))?.skill;
  } catch (err) {
    s.onError(err);
    return undefined;
  }
}

/**
 * One once step: the ways in order, each followed by the done-when check. Returns the step's result, or the agent's own stop
 * (a crash or a gap). `again` tells the agent how the last try went; `agentOnly` is the one extra try (no skill, no direct
 * way, and not followed for learning: it starts from a half-done page, so a skill saved from it would miss the first actions).
 * `dropped` (nc3): the step was running when the machine dropped out: the agent only, told to look first. A skill, the app's direct way or
 * the closing of a dialog would repeat blind what may already be done.
 */
async function tryStep(s: RunnerState, run: Run, req: minion.TurnRequest, io: TurnIO, port: StepPort, spec: StepSpec, wall_s: number | undefined, again?: { last: LastTry; advice: string[] }, extraTry = false, dropped = false): Promise<Tried | { out: MissionTurnOutcome }> {
  const agentOnly = extraTry || dropped;
  const tried: StepWay[] = [];
  const hint = spec.way_hint;
  const clock = s.o.watchClock?.now ?? (() => Date.now());
  run.typedNow = [];
  // One readable chat line of this step (an action and its outcome, or what the step got)
  const say = (text: string, max = ACTION_MAX): Promise<void> => reporterOf(s, run)(clip(`Step ${spec.n} of ${run.stepTotal ?? spec.n} · ${text}`, max));
  const t0 = clock();
  let seen: string[] = [];
  let said: string | undefined;
  if (run.pickSeen?.step !== spec.n) delete run.pickSeen;
  const result = (way: StepWay | "none", confirmed: boolean, evidence: string, extra: Partial<StepResult> = {}): Tried => {
    const pick = pickOf(run.pickSeen?.pick, said);
    return {
      page: seen,
      ...(said ? { said } : {}),
      result: { step: spec.n, instruction: spec.instruction, ...editOf(spec), way, tried: [...tried], confirmed, evidence: clip(evidence, 160), secs: Math.max(0, Math.round((clock() - t0) / 1000)), ...(pick ? { pick } : {}), ...extra },
    };
  };
  // ONE page read (look and the smarter check together) under a hard cap; a read that fails or runs out of time is "not read", never a refusal.
  // `lenient`: the agent's own "Step done: yes" counts when the page does not show the step failed (lenientVerdict).
  // k62g: what one check read and answered, for its one log line (stepCheckLine)
  const probe: { words: string; confirm: string } = { words: "not read", confirm: "none" };
  const check = async (res?: StepSkillResult, lenient = false): Promise<{ confirmed: boolean; evidence: string; lenient?: boolean; failure?: string }> => {
    probe.words = "not read";
    probe.confirm = "none";
    const got = await checkRaw(res, lenient);
    stepCheckLog.write(stepCheckLine(spec, seen, probe, got, said));
    return got;
  };
  const checkRaw = async (res?: StepSkillResult, lenient = false): Promise<{ confirmed: boolean; evidence: string; lenient?: boolean; failure?: string }> => {
    let page: string[] = [];
    let readable = true as boolean;
    let vetoed = false as boolean;
    let base = confirmDoneWhen(spec.done_when, page);
    let confirmed = false as boolean;
    const read = async (): Promise<void> => {
      // The lines that carry the names the agent's answer gives (its pick's callsign, airline) are always read
      const looked = splitPicture(await port.look(run.pane_id, pickWords(said))).lines;
      // A button or box that does not name the step's subject, or that repeats what the agent typed, is never evidence; a check that
      // is not confirmed still says what the whole page shows
      const ev = confirmDoneWhen(spec.done_when, evidencePage(spec.done_when, looked, run.typedNow ?? []));
      const b = ev.confirmed ? ev : { confirmed: false, evidence: confirmDoneWhen(spec.done_when, looked).evidence };
      let c = b.confirmed;
      let v = false;
      probe.words = `${b.confirmed ? "confirmed" : "no"} (${b.evidence})`;
      if (port.confirm) {
        try {
          c = await port.confirm(spec, looked);
          probe.confirm = c ? "asked, yes" : "asked, no";
          v = !c;
        } catch (err) {
          s.onError(err);
        }
      }
      // set together, only when the whole read finished in time
      page = looked;
      base = b;
      confirmed = c;
      vetoed = v;
    };
    try {
      const got = await withinCap(read(), s.o.checkCapMs ?? CHECK_CAP_MS, s.o.checkSleep);
      if (got === LATE) readable = false;
    } catch (err) {
      s.onError(err);
      readable = false;
    }
    seen = page;
    if (readable && page.length > 0) run.lastSeen = page;
    // The agent's own answer says it could not do the step: not confirmed, whatever the page
    // shows; the normal not-done path follows (one more way, then the owner's question)
    if (said && saidNotDone(said)) {
      const shows = confirmDoneWhen(spec.done_when, page).evidence;
      const no = /step done\s*:[\s*_]*no\b/i.test([...said.matchAll(/step done\s*:[\s*_]*\w+/gi)].at(-1)?.[0] ?? "");
      return { confirmed: false, evidence: no ? shows : clip(`"${notDoneWords(said)}", the agent said; ${shows}`, 160) };
    }
    // A skill that was to put a place in view is confirmed by the MAP (near the place, or moved since before the step), never by an open
    // dropdown or the skill's own words; not confirmed: the normal extra try / owner question applies
    // not for an app command's pick out of current data (the map may draw it only on its canvas; the pick is the evidence)
    if (res && !res.picked && isPlaceStep(spec, run.places ?? [])) {
      const ev = readable ? placeEvidence(spec, page, run.places ?? [], run.stepStartPage) : "";
      return ev ? { confirmed: true, evidence: ev } : { confirmed: false, evidence: readable ? "the map did not move to the place" : "the map could not be read in time" };
    }
    // The app showed a step like this done this way before (the planner journal's learned state, sent with the plan)
    if (!confirmed) {
      const learned = learnedShown(spec.done_shows, page);
      if (learned) return { confirmed: true, evidence: `the app shows it done the way it did before: ${learned}` };
    }
    // a skill whose own end state the replay SAW is confirmed by that, even when the step's words name it differently
    if (!confirmed && res?.status === "done" && res.confirmed) return { confirmed: true, evidence: `the skill saw: ${res.confirmed}` };
    // A step that opens the app is done when the pane shows the app (its title or address), not only when every panel shows
    const stepWords = `${spec.instruction} ${spec.done_when}`;
    const app = !confirmed && appOpen ? appShownOnPage(page, run.app, stepWords) : undefined;
    if (app) return { confirmed: true, evidence: `the app is open: ${app}` };
    // The agent said it did the step and the page does not show it failed (an explicit OFF, error text, another place): accepted, marked lenient.
    // Never for a report-only step (its chat answer must carry the data), a step that saves/sends/deletes/buys/uploads, or when the node's own check said no.
    if (!confirmed && lenient && !vetoed && !chatOnlyStep(spec) && !SENSITIVE_STEP_RE.test(`${spec.instruction} ${spec.goal}`)) {
      const v = lenientVerdict({ step: spec, page, ...(said ? { said } : {}), readable, ...(run.places ? { places: run.places } : {}), ...(run.stepStartPage ? { before: run.stepStartPage } : {}), typed: run.typedNow ?? [] });
      if (v.accept) return { confirmed: true, evidence: v.evidence, lenient: true };
      // k62g (owner default, Cheng 18 Dec): a done-when only the map can show (no page line says it): "Step done: yes" counts when the page shows the app open and no failure
      const open = !v.failure && readable && page.length > 0 && saidDone(said) && !saidNotDone(said) && pictureOnlyStep(spec) ? appShownOnPage(page, run.app, stepWords) : undefined;
      if (open) return { confirmed: true, evidence: clip(`the agent saw it on the map, and the app is open with no failure: ${open}`, 160), lenient: true };
      if (v.failure) return { confirmed, evidence: base.evidence, failure: v.failure };
    }
    // k62m: the node's own check said no: proven not done, not merely unconfirmed
    return { confirmed, evidence: base.evidence, ...(vetoed && !confirmed ? { failure: "the node's own check says it is not done" } : {}) };
  };
  // A step that posts in the chat AND names the app's command or skill ("run Aircraft in area ... and post the result in chat") runs
  // that way first: the runner posts its answer in the chat itself. Only a step with no app way is left to the agent's reply (95cffa25).
  const chatOnly = chatOnlyStep(spec) && !spec.command && !(hint && typeof hint === "object");
  const appOpen = appOpenStep(spec, run.app.name);
  // The app is already open in the step's pane (the owner's attached tab): nothing to do, and no agent turn that could wander off
  if (!extraTry && appOpen) {
    const c = await check();
    if (c.confirmed) return result("none", true, c.evidence);
  }
  if (!agentOnly && !chatOnly && hint && typeof hint === "object" && port.runSkill) {
    tried.push("skill");
    let res: StepSkillResult;
    const inputs = inputsWords(hint.inputs);
    try {
      const got = await untilStop(s, run, port.runSkill({ pane_id: run.pane_id, name: hint.skill, inputs: hint.inputs, ...(isPlaceStep(spec, run.places ?? []) ? { search: true } : {}) }));
      if (got === CUT) return result("skill", false, "stopped by the owner during the skill replay", { skill: hint.skill });
      res = got;
    } catch (err) {
      s.onError(err);
      res = { status: "failed", message: err instanceof Error ? err.message : String(err) };
    }
    // The skill, its inputs and what came of it, in the chat
    await say(`ran the skill "${hint.skill}"${inputs ? ` with ${inputs}` : ""} -> ${skillOutcome(res)}`);
    let ok = false;
    let evidence = "";
    if (res.status === "done") {
      const c = await check(res);
      ok = c.confirmed;
      evidence = c.evidence;
    }
    // The skill's test result is kept when it worked here, and it goes to the skill repair when it did not
    if (port.skillResult) {
      try {
        await port.skillResult({ pane_id: run.pane_id, name: hint.skill, confirmed: ok, message: res.message });
      } catch (err) {
        s.onError(err);
      }
    }
    if (ok) return result("skill", true, evidence, { skill: hint.skill });
  }
  // What the agent is told when the step's command answered with data that is not current
  const staleTold: string[] = [];
  if (!agentOnly && !chatOnly && hint === "direct" && port.direct) {
    tried.push("direct");
    let res: StepSkillResult;
    try {
      // The answer is also SHOWN (a command that answers the app's own view address opens it in the pane).
      // in every pane, not only the owner's attached tab: a data command that ran in the background changed nothing on the app screen
      const followed = followedPick(spec, run.specs ?? [], run.stepResults ?? []);
      const got = await untilStop(s, run, port.direct({ pane_id: run.pane_id, step: spec, show: true, ...(followed ? { pick: followed } : {}) }));
      if (got === CUT) return result("direct", false, "stopped by the owner during the app's direct way");
      res = got;
    } catch (err) {
      s.onError(err);
      res = { status: "failed", message: err instanceof Error ? err.message : String(err) };
    }
    // The app's command (or its direct way), its inputs and what came of it, in the chat
    if (res.picked) run.pickSeen = { step: spec.n, pick: { name: res.picked, ids: res.pickIds ?? {} } };
    const cmdInputs = inputsWords(spec.command?.inputs);
    await say(`${spec.command ? `ran the app command "${spec.command.name}"${cmdInputs ? ` with ${cmdInputs}` : ""}` : "used the app's direct way"} -> ${skillOutcome(res)}`);
    if (res.none) return { ...result("direct", false, res.none), none: true };
    if (res.status === "done") {
      const c = await check(res);
      if (c.confirmed) return result("direct", true, c.evidence);
    }
    // Old data never finishes the step; the agent does it, told why (and never given the old pick).
    // on an app that draws its things only on a map or canvas the screen has nothing to read or click: the agent looks again with the app's
    // commands, else uses the freshest source it can reach, and always says how old the data it gives is (never a silent stale pick)
    if (res.stale)
      staleTold.push(
        `The app command's data was ${res.stale}; it is not current and its pick is not used; pick from the live map on screen when the page shows the things as text: look at what the app shows now, click one that fits the step, and read its name from the app's own panel. When the app draws them only on a map or canvas (no text for them on the page), run the app's read command once more with app_op; if its data is still old, use the freshest source you can reach and say plainly how old the data you give is. Never post a pick from old data as if it were current.`,
      );
  }
  tried.push("agent");
  // A dialog or first-run screen over the page is closed before the agent starts (close-only controls), so its first clicks do not land on it;
  // done before learnBegin, so the closing is not kept as a step of the skill. A dialog that stays is told to the agent with the reason.
  const coverTold: string[] = [];
  // Only before the task's FIRST page action: not after this step's skill or direct way worked the pane (it may have opened the dialog the agent now
  // works in), not when an earlier step ran, not in a Continue/resume task (the page is where the earlier work left it), not on a retry or the
  // extra try. Once per mission and pane, so a later task never closes what an earlier one opened.
  const firstAction = !tried.some((w) => w === "skill" || w === "direct") && !agentOnly && !again && (run.stepResults?.length ?? 0) === 0 && missionResumeStep(parseBody(run.task.body)) === 1;
  const uncoverKey = `${run.mission_id}:${run.pane_id}`;
  if (port.uncover && firstAction && !chatOnly && !run.window_query && !s.uncovered.has(uncoverKey)) {
    s.uncovered.add(uncoverKey);
    try {
      const u = await port.uncover({ pane_id: run.pane_id, step: spec });
      if (u.cleared.length > 0) {
        const pressed = u.cleared.map((c) => `"${c}"`).join(", then ");
        await say(`closed a screen over the page first: pressed ${pressed}`);
        // the agent is told what was closed, so it can open it again if the step needed it
        coverTold.push(`Before you started I closed a screen over the page (pressed ${pressed}). If the step needed it, open it again.`);
      }
      if (u.note) {
        coverTold.push(u.note);
        await say(`a dialog is still over the page: ${u.note}`);
      }
    } catch (err) {
      s.onError(err);
    }
  }
  // What the agent does on the page is followed, so a step it worked out live can become a skill (only when it is confirmed below)
  let token: string | undefined;
  if (!agentOnly && port.learnBegin) {
    try {
      token = await port.learnBegin({ pane_id: run.pane_id, step: spec });
    } catch (err) {
      s.onError(err);
    }
  }
  const endLearn = async (confirmed: boolean): Promise<string | undefined> => {
    if (token === undefined || !port.learnEnd) return undefined;
    const t = token;
    token = undefined;
    try {
      return (await port.learnEnd({ pane_id: run.pane_id, token: t, step: spec, confirmed }))?.skill;
    } catch (err) {
      s.onError(err);
      return undefined;
    }
  };
  let out: MissionTurnOutcome;
  try {
    const told = [...(dropped ? [dropWords("this step")] : []), ...staleTold, ...coverTold, ...(again ? stuckLines({ ...again.last, advice: again.advice }) : [])];
    const skills = await skillLines(s, run, port);
    // The plan status block, and what rides this turn (the run's brief on its first agent step turn, the runner notes); taken
    // inside the session's turn so a turn that waits for another one of this mission carries what was noted meanwhile
    const status = planStatusLines(run.specs ?? [spec], run.stepResults ?? [], spec.n, run.resumeFrom ?? 1);
    out = await stepTurn(s, run, (preface) => turnOf(s, run, req, stepTurnText(run, parseBody(run.task.body), spec, told, skills, { preface, status }), wall_s), io, spec);
  } catch (err) {
    s.onError(err);
    out = { stop_reason: BLOCK_AGENT_CRASH, detail: err instanceof Error ? err.message : String(err) };
  }
  if (out.stop_reason === STEP_IDLE && !out.capability_gap) {
    // The turn did nothing and was stopped: a try that is not confirmed (unless the page already shows the step done)
    const c = await check();
    await endLearn(false);
    return result("agent", c.confirmed, c.confirmed ? c.evidence : `${out.detail ?? "the agent did nothing"}; the page shows: ${c.evidence}`);
  }
  if (out.capability_gap || out.stop_reason !== "end") {
    await endLearn(false);
    return { out };
  }
  said = out.text?.trim();
  // What the step got (the agent's own answer: counts, flight numbers, positions), in the agent's own Markdown (k62b: the same
  // reply style as the Overlord chat); the one-line action and status lines stay as they are
  const got = resultText(said, RESULT_TEXT_MAX);
  if (got) await say(`result: ${got}`, RESULT_TEXT_MAX + 60);
  // a step that only posts in the chat is done when the agent posted it: the app's page can never show the chat
  // only a step whose whole job is the chat post (chatOnlyStep never takes a page-state step), and not when the agent itself says it did not do it
  // and only when the answer carries the data the step asks for (a callsign, a count), not "I posted the list"
  const postedOnly = chatOnlyStep(spec) && !/step done\s*:[\s*_]*no\b/i.test(said ?? "") && !saidNotDone(said) && (said ?? "").replace(/step done\s*:\s*\w+/gi, "").trim().length >= 20;
  const lacking = postedOnly ? missingReportData(spec, said ?? "") : "";
  if (postedOnly && !lacking) {
    await endLearn(false);
    return result("agent", true, "the agent posted it in the chat");
  }
  const c = await check(undefined, !lacking);
  const evidence = lacking && !c.confirmed ? `the agent's answer in the chat names no ${lacking}; ${c.evidence}` : c.evidence;
  // k62m: what proved the step not done (a report step whose answer lacks its data counts too)
  const proven = c.confirmed ? undefined : lacking ? `the agent's answer in the chat names no ${lacking}` : c.failure;
  if (!c.confirmed && s.o.holdLearnForOwner && token !== undefined && port.learnEnd) {
    // Not confirmed by the check, but the owner may still say it worked: the recording stays open until their answer (endHeld)
    const held = token;
    token = undefined;
    return { ...result("agent", false, evidence), held, ...(proven ? { proven } : {}) };
  }
  const learned = await endLearn(c.confirmed);
  return { ...result("agent", c.confirmed, evidence, { ...(learned ? { learned } : {}), ...(c.lenient ? { lenient: true } : {}) }), ...(proven ? { proven } : {}) };
}

/** The step prompt's lines about the app's working skills (StepPort.appSkills); none when the port cannot say or it fails. */
async function skillLines(s: RunnerState, run: Run, port: StepPort): Promise<string[]> {
  if (!port.appSkills) return [];
  try {
    return skillPromptLines(await port.appSkills({ app: run.app.source === "web" ? run.app.origin : run.app.app_id }));
  } catch (err) {
    s.onError(err);
    return [];
  }
}

/**
 * One planned step's agent turn, watched (watchedTurn), one turn at a time in the mission's session; the lock is held until this step's
 * wait ends (also when the idle cut-off or the owner's Stop ends it before the cancelled turn comes back).
 */
async function stepTurn(s: RunnerState, run: Run, turnOf: (preface: string[]) => Parameters<MissionAgentPort["runTurn"]>[0], io: TurnIO, spec: StepSpec): Promise<MissionTurnOutcome> {
  const session = s.missions.of(run.mission_id);
  return session.step(async () => {
    if (run.stopAsked) return { stop_reason: "cancelled", detail: "stopped by the owner" };
    return watchedTurn(s, run, turnOf(session.preface()), io, `Step ${spec.n}${run.stepTotal ? ` of ${run.stepTotal}` : ""}`);
  });
}

/**
 * An agent turn, watched. While it works, a chat line every stepHeartbeatMs says how long and what it did last (its own "step N:" notes
 * are traces the chat hides). A turn with no tool step for stepIdleMs is cancelled, said in the chat, and ends as STEP_IDLE: the step goes
 * on as a try that was not confirmed (the extra try, then the owner's question), never a silent wait for the whole step limit. The
 * cut-off does not wait for the cancelled turn to come back.
 */
export async function watchedTurn(s: RunnerState, run: Run, turn: Parameters<MissionAgentPort["runTurn"]>[0], io: TurnIO, head: string): Promise<MissionTurnOutcome> {
  const report = reporterOf(s, run);
  const idleMs = Math.max(1, s.o.stepIdleMs ?? DEFAULT_STEP_IDLE_MS);
  const beatMs = Math.max(1, s.o.stepHeartbeatMs ?? DEFAULT_STEP_HEARTBEAT_MS);
  const t0 = Date.now();
  let lastAt = t0;
  let last: string | undefined;
  const watched: TurnIO = {
    step: async (st) => {
      lastAt = Date.now();
      last = st.summary;
      // What the agent typed (its action line: typed "..." into e69), so an echo of it on the page is not taken as evidence
      for (const m of (st.action ?? "").matchAll(/typed "([^"]{4,})"/g)) run.typedNow?.push(m[1]!);
      // k62m: the action record its words are held to (an action that failed is kept, never a receipt)
      const action = st.action ?? st.summary;
      actionRecordOf(run).push({ text: `${st.summary} ${st.action ?? ""}`.trim(), action, ok: st.ok !== false && !/^\s*failed\b/i.test(st.outcome ?? "") });
      return io.step(st);
    },
  };
  const timers: Array<ReturnType<typeof setInterval>> = [];
  let finished = false;
  let cut: (() => void) | undefined;
  const idle = new Promise<MissionTurnOutcome>((resolve) => {
    const beat = setInterval(() => {
      if (finished) return;
      const did = last ? `last: ${clip(last.replace(/^\s*step\s+\d+\s*[:.\-–]\s*/i, "").replace(/\s+/g, " ").trim(), 100)}` : "no action yet";
      void report(clip(`${head}: still working on it (${clockText((Date.now() - t0) / 1000)} so far; ${did}).`));
    }, beatMs);
    const check = setInterval(() => {
      if (finished || Date.now() - lastAt < idleMs) return;
      finished = true;
      const quiet = clockText((Date.now() - lastAt) / 1000);
      if (s.cancelTurn && run.agent && run.session_id) void s.cancelTurn(run.agent, run.session_id).catch(s.onError);
      void report(clip(`${head}: the agent did nothing for ${quiet}, so I stopped its turn.`));
      resolve({ stop_reason: STEP_IDLE, detail: `the agent did nothing for ${quiet} and was stopped` });
    }, Math.max(5, Math.min(1000, Math.floor(idleMs / 5))));
    beat.unref?.();
    check.unref?.();
    timers.push(beat, check);
    // The owner's Stop (halt) ends the step's turn at once; the cancel was sent there
    cut = () => {
      if (finished) return;
      finished = true;
      resolve({ stop_reason: "cancelled", detail: "stopped by the owner" });
    };
    run.cutTurn = cut;
  });
  const work = s.o.agent.runTurn(turn, watched);
  work.catch(() => undefined); // a turn left behind by the cut-off must not end as an unhandled rejection
  try {
    return await Promise.race([work, idle]);
  } finally {
    finished = true;
    for (const t of timers) clearInterval(t);
    if (run.cutTurn === cut) run.cutTurn = undefined;
  }
}
