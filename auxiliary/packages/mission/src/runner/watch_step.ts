// A timed watch step (R148, R166 stale data, R180; N22 split out of run.ts). Checks on a fixed grid (the start, then every every_s
// seconds) up to for_min minutes after the start: at each check the page is read for the target (StepPort.watchRead, else one short
// agent turn), the same target is kept while the page shows it, a new one that fits the goal is taken when it is lost, and ONE short
// line is posted in chat (time, target, what changed). A small picture is kept at the start, at each target change and at the end. No
// check starts after the end time and no wait goes past it; the owner's Stop ends it at once. Data that is not live at two checks in a
// row pauses and asks. A check that cannot be read asks nothing: an app command that gives no reading hands over to the app's page at
// once, and only WATCH_NO_READING_MS without any reading ends the watch, not confirmed, with a plain line (v1.3.1).
import type { minion } from "@trellis/fleet";
import { clip } from "./progress.ts";
import { ageWords, DEFAULT_STALE_AFTER_S, FROZEN_AFTER_CHECKS, isOld, stampInText } from "./fresh.ts";
import { checkLine, clockText, notLiveLine, readingOf, watchStaleQuestion, type NotLive, type StepPick, type StepPort, type StepResult, type StepSpec, type WatchReading, type WatchResult, type WatchTargetSpan } from "./steps.ts";
import type { MissionTurnOutcome, TurnIO } from "./types.ts";
import { askPaused, BLOCK_OWNER_STOPPED, BLOCK_STEP_UNCONFIRMED, reporterOf, turnOf, type RunnerState } from "./run_lifecycle.ts";
import { watchTurnText, type Run } from "./turn_text.ts";

/** A watch that got no reading at all for this long ends (not confirmed); fewer failed checks never end it. */
export const WATCH_NO_READING_MS = 5 * 60_000;
/** The longest one watch check's agent reading may take (seconds), so a check never runs long past its time. */
const WATCH_READ_WALL_S = 60;
/** The last check read by the agent gets this fixed reading time and ENDS at for_min: it starts this many seconds before it, and every earlier read ends before that. */
const WATCH_FINAL_READ_S = 45;
/** The command watch's reading says no earlier answer gave it the thing to follow (command_step.ts commandArgs). */
const NO_PICK_RE = /no earlier answer gave it/i;

export type WatchEnd = { result: StepResult } | { out: MissionTurnOutcome };

const nameKey = (v: string): string => v.toLowerCase().replace(/[^a-z0-9]/g, "");
/** A reading's target names the picked thing: its name or one of its ids, alone or with words around it ("SIA203 (Singapore Airlines)"). */
function isPick(target: string, pick: StepPick): boolean {
  const t = nameKey(target);
  return [pick.name, ...Object.values(pick.ids)].map(nameKey).some((v) => v !== "" && (t === v || (v.length >= 4 && t.includes(v))));
}

/** `pick`: what the step this watch follows chose. It is the target from the first check on, and no other thing is followed in its place (a fresh pick after stale data apart, which is said). */
export async function runWatch(s: RunnerState, run: Run, req: minion.TurnRequest, port: StepPort, spec: StepSpec, total: number, pick?: StepPick): Promise<WatchEnd> {
  const clock = s.o.watchClock ?? { now: () => Date.now(), sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };
  const report = reporterOf(s, run);
  const everyMs = Math.max(1, Math.floor(spec.every_s ?? 30)) * 1000;
  const forMs = Math.max(1, spec.for_min ?? 10) * 60_000;
  const t0 = clock.now();
  const deadline = t0 + forMs;
  const sec = (): number => Math.min(forMs, Math.max(0, clock.now() - t0)) / 1000;
  let stopped = false;
  let readingTurn = false;
  let wake: (() => void) | undefined;
  const stopP = new Promise<void>((res) => (wake = res));
  const stopWatch = (): void => {
    stopped = true;
    wake?.();
    if (readingTurn && s.cancelTurn && run.agent && run.session_id) {
      void s.cancelTurn(run.agent, run.session_id).catch(s.onError);
    }
  };
  run.watching = { stop: stopWatch };
  // A watch step with an app command is read by that command (watchCommand), not by looking at the page.
  const commandRead = spec.command && port.watchCommand ? port.watchCommand.bind(port) : undefined;
  const portRead = (commandRead ?? port.watchRead)?.bind(port);
  // Undefined: the agent reads the screen. A command watch gets there for good when the command gives no reading, or its data is old and the screen's is not
  let nodeRead = portRead;
  const lines: string[] = [];
  const pictures: WatchResult["pictures"] = [];
  const spans: Array<{ target: string; from_s: number; to_s: number; first_detail: string; last_detail: string }> = [];
  let n = 0;
  let target: string | undefined = pick?.name;
  /** The pick, while it is still what is watched (stale data may have moved the watch to a fresh one). */
  const held = (): StepPick | undefined => (pick && target === pick.name ? pick : undefined);
  /** A reading of the held pick under the pick's own name; a reading of anything else is no reading. */
  const ofPick = (r: WatchReading): WatchReading => {
    const p = held();
    if (!p || !r.readable) return r;
    if (r.target && !isPick(r.target, p)) return { readable: false, detail: `it shows ${r.target}, not ${p.name}, the one picked` };
    return { ...r, target: p.name };
  };
  let prev: { target?: string; detail: string } | undefined;
  let misses = 0; // checks whose data was not current
  let readAt = t0; // when a check last got a reading
  let lastDetail = "";
  let k = 0;
  let ended = "time" as WatchResult["ended"]; // set by askOwner too (a closure: no narrowing)
  // Data that is old (its own time past the limit) or frozen (identical over FROZEN_AFTER_CHECKS checks) is NOT live: it is told plainly,
  // never called "following", gets ONE other try per such stretch (a fresh pick, else the agent reads the live page), then asks the owner
  const limitS = s.o.staleAfterS ?? DEFAULT_STALE_AFTER_S;
  let lastSig: string | undefined;
  let sameRun = 0;
  let tried = false;
  let notLive: string | undefined; // why the last check's data was not live (plain words), while it is not
  const stampOf = (r: WatchReading): number | undefined => r.at_ms ?? stampInText(r.detail, clock.now());
  const movesLike = (r: WatchReading): boolean => !/\bon the ground\b|\bparked\b|\bstationary\b/i.test(r.detail) && (stampOf(r) !== undefined || /\bposition\s+-?\d/i.test(r.detail));
  const sigOf = (r: WatchReading): string => `${r.target ?? ""}|${r.detail}`;
  const judge = (r: WatchReading, same: number): NotLive | undefined => {
    if (!r.readable) return undefined;
    const at = stampOf(r);
    if (at !== undefined && isOld(at, clock.now(), limitS)) return { kind: "old", words: ageWords(at, clock.now()) };
    if (same >= FROZEN_AFTER_CHECKS && movesLike(r)) return { kind: "frozen", checks: same, ...(at !== undefined ? { words: ageWords(at, clock.now()) } : {}) };
    return undefined;
  };
  const targetsOf = (): WatchTargetSpan[] =>
    spans.map((sp) => ({
      target: sp.target,
      from_s: sp.from_s,
      to_s: sp.to_s,
      summary: clip(sp.first_detail !== sp.last_detail ? `${sp.first_detail} -> ${sp.last_detail}` : sp.last_detail, 120),
    }));
  const picture = async (why: "start" | "change" | "end"): Promise<void> => {
    if (!port.snap) return;
    const at_s = Math.round(sec());
    if (why === "end" && pictures.at(-1)?.at_s === at_s) return; // a change picture at this very second already shows the end
    try {
      const ref = await port.snap(run.pane_id);
      if (ref) pictures.push({ at_s, why, ref });
    } catch (err) {
      s.onError(err);
    }
  };
  /** The owner's Stop: what the watch saw so far is kept as a stopped step result, and the task ends owner_stopped. */
  const stoppedOut = async (): Promise<WatchEnd> => {
    if (n > 0 && pictures.at(-1)?.why !== "end") await picture("end");
    const targets = targetsOf();
    const evidence = notLive ? `not current: ${notLive}` : prev ? `${target ? `following ${target}: ` : ""}${prev.detail}` : lastDetail || `stopped at ${clockText(sec())}`;
    run.stepResults?.push({
      step: spec.n,
      instruction: spec.instruction,
      way: "agent",
      tried: ["agent"],
      confirmed: false,
      evidence: clip(evidence, 160),
      watch: { checks: n, lines, pictures, ended: "stopped", ...(target ? { target } : {}), ...(targets.length > 0 ? { targets } : {}) },
    });
    return { out: { stop_reason: BLOCK_OWNER_STOPPED, detail: clip(`Stopped by the owner while watching at step ${spec.n} of ${total}: ${spec.instruction}`, 500) } };
  };
  /** Two checks gave only data that is not current: the owner is asked. "skip" ends the watch early; undefined: watch on. */
  const askOwner = async (question: string): Promise<WatchEnd | "skip" | undefined> => {
    run.capStep = { step: spec.n, steps: total };
    run.watching = undefined; // the owner's reply is the answer now (steer's asking branch), not a watch Stop
    const answer = await askPaused(s, run, spec.n, question);
    run.watching = { stop: stopWatch };
    delete run.capStep;
    misses = 0;
    readAt = clock.now(); // the wait for the owner is not time without a reading
    if (answer === "stop") return stoppedOut();
    if (answer === "timeout") return { out: { stop_reason: BLOCK_STEP_UNCONFIRMED, detail: clip(question, 500) } };
    if (answer !== "skip") return undefined;
    ended = "skipped";
    await report(clip(`Skipping the rest of the watch in step ${spec.n} of ${total} as you said.`));
    return "skip";
  };
  const wait = async (ms: number): Promise<void> => {
    if (ms > 0 && !stopped) await Promise.race([clock.sleep(ms), stopP]);
  };
  /** One check read by the agent, as a reading turn the owner's Stop can cancel. */
  const viaAgent = async (wall_s: number): Promise<WatchReading> => {
    readingTurn = true;
    try {
      return await watchViaAgent(s, run, req, spec, target, wall_s, undefined, held());
    } finally {
      readingTurn = false;
    }
  };
  try {
    for (;;) {
      let at = t0 + k * everyMs;
      if (at > deadline) break;
      // a check by the agent takes seconds: every grid point inside the last WATCH_FINAL_READ_S becomes ONE final check that starts that
      // long before the end time, so its read can finish and the watch still ends exactly at for_min (a node's own page reading has no such wait)
      const reserve = !nodeRead && forMs > WATCH_FINAL_READ_S * 1000 ? WATCH_FINAL_READ_S * 1000 : 0;
      const final = reserve > 0 && at >= deadline - reserve;
      if (final) at = deadline - reserve;
      await wait(at - clock.now());
      if (stopped || clock.now() > deadline) break;
      n++;
      const guarded = async (read: () => Promise<WatchReading>): Promise<WatchReading> => {
        try {
          return await read();
        } catch (err) {
          s.onError(err);
          return { readable: false, detail: err instanceof Error ? err.message : String(err) };
        }
      };
      let reading: WatchReading;
      if (nodeRead) {
        const following = held();
        const read = nodeRead;
        reading = ofPick(await guarded(() => read({ pane_id: run.pane_id, step: spec, ...(target ? { target } : {}), ...(following ? { pick: following } : {}) })));
        // The command gave no reading (an empty track, no aircraft to read it for): the app's page is read at once, in this same check
        if (commandRead && !reading.readable && !stopped) {
          nodeRead = undefined;
          const why = reading.detail;
          await report(clip(NO_PICK_RE.test(why) ? `The app command has no aircraft to follow (${why}), so I follow it on the app's screen.` : `The app command gave no reading${target ? ` for ${target}` : ""} (${clip(why, 90)}), so I read it on the app's screen.`, 200));
          reading = await guarded(() => viaAgent(Math.max(1, Math.min(WATCH_READ_WALL_S, Math.floor((deadline - clock.now()) / 1000)))));
        }
      } else {
        reading = await guarded(() => viaAgent(final ? WATCH_FINAL_READ_S : Math.max(1, Math.min(WATCH_READ_WALL_S, Math.floor((deadline - reserve - clock.now()) / 1000)))));
      }
      if (stopped) break;
      reading = ofPick(reading);
      if (n === 1) await picture("start");
      const same = reading.readable && sigOf(reading) === lastSig ? sameRun + 1 : 1;
      let why = judge(reading, same);
      const line = why
        ? notLiveLine({ n, at_s: sec(), of_s: forMs / 1000, reading, why })
        : checkLine({ n, at_s: sec(), of_s: forMs / 1000, reading, ...(prev ? { prev } : {}) });
      lines.push(line);
      await report(line);
      let live = reading;
      if (reading.readable) readAt = clock.now();
      if (why && !tried) {
        // Another way, ONCE for this stretch of not-live data: a fresh pick (the find command again), else the agent reads the live page
        tried = true;
        const reason = why.kind === "old" ? `its data is from ${why.words}` : `its reading has not changed for ${why.checks} checks`;
        const alt = await watchOtherWay(s, { run, req, port, spec, target: reading.target, reason, viaAgent: nodeRead !== undefined, fresh: (r) => r.readable && !judge(r, 1), now: clock.now, deadline, turning: (on) => (readingTurn = on) });
        if (stopped) break;
        if (alt && alt.readable && !judge(alt, 1)) {
          await report(clip(`The data was not current, so I looked another way and now have fresh data${alt.target ? ` on ${alt.target}` : ""}: ${alt.detail}`, 200));
          // The agent read the live screen because the command's data was old: the command is not read again, the screen is followed
          if (alt.screen && commandRead && nodeRead) {
            nodeRead = undefined;
            await report("The app command's data was old, so I follow the aircraft on the app's screen from now on.");
          }
          live = alt;
          why = undefined;
          lastSig = undefined;
          sameRun = 0;
        } else {
          await report(clip(`I looked another way and found nothing fresher: the data is still not current.`, 200));
        }
      }
      if (why) {
        // not live and nothing fresher: nothing is followed, and two such checks ask the owner
        lastSig = reading.readable ? sigOf(reading) : lastSig;
        sameRun = same;
        misses++;
        notLive = `${reading.target ? `${reading.target}: ` : ""}${why.kind === "old" ? `the data is from ${why.words}` : `the data has not changed for ${why.checks} checks`}`;
        lastDetail = notLive;
        if (misses >= 2) {
          const got = await askOwner(watchStaleQuestion({ step: spec.n, steps: total, instruction: spec.instruction, at_s: sec(), detail: notLive }));
          tried = false; // the owner said Retry: one more other try
          if (got === "skip") break;
          if (got) return got;
        }
      } else if (live.readable) {
        misses = 0;
        notLive = undefined;
        if (live === reading) {
          lastSig = sigOf(reading);
          sameRun = same;
        }
        // fresh and changing again: a later not-live stretch gets its own other try
        if (live !== reading || same === 1) tried = false;
        if (n > 1 && live.target !== undefined && live.target !== target) await picture("change");
        if (live.target) {
          const at_s = Math.round(sec());
          const cur = spans.at(-1);
          if (cur && cur.target === live.target) {
            cur.to_s = at_s;
            cur.last_detail = live.detail;
          } else {
            spans.push({ target: live.target, from_s: at_s, to_s: at_s, first_detail: live.detail, last_detail: live.detail });
          }
        }
        target = live.target;
        prev = { ...(live.target ? { target: live.target } : {}), detail: live.detail };
        lastDetail = live.detail;
      } else {
        lastDetail = reading.detail;
        if (clock.now() - readAt >= WATCH_NO_READING_MS) {
          ended = "unread";
          break;
        }
      }
      if (final) break;
      k++;
    }
    if (stopped) {
      const out = await stoppedOut();
      await report(clip(`Watch stopped as you said at ${clockText(sec())}.`));
      return out;
    }
    if (ended === "time") {
      await wait(deadline - clock.now()); // a grid that does not end on for_min: the watch still ends exactly at it
      if (stopped) return stoppedOut();
    }
    await picture("end");
  } finally {
    run.watching = undefined;
  }
  const readable = lines.length > 0 && prev !== undefined;
  const targets = targetsOf();
  const watch: WatchResult = { checks: n, lines, pictures, ended, ...(target ? { target } : {}), ...(targets.length > 0 ? { targets } : {}) };
  if (ended === "unread") {
    const evidence = `could not read ${target ?? "the page"} for ${WATCH_NO_READING_MS / 60_000} minutes (${lastDetail || "nothing shows"})`;
    await report(clip(`Watch ended after ${n} check${n === 1 ? "" : "s"}: ${evidence}.`));
    return { result: { step: spec.n, instruction: spec.instruction, way: "agent", tried: ["agent"], confirmed: false, evidence: clip(evidence, 160), watch } };
  }
  // A watch that ends on data that is not live says that, never "following"; it is not a confirmed watch
  const evidence = notLive ? `the data is not current: ${notLive}` : prev ? `${target ? `following ${target}: ` : "nothing followed: "}${prev.detail}` : lastDetail || "the page could not be read";
  await report(clip(`Watch done after ${n} check${n === 1 ? "" : "s"}${ended === "skipped" ? " (ended early as you said)" : ""}. ${evidence}`));
  return { result: { step: spec.n, instruction: spec.instruction, way: "agent", tried: ["agent"], confirmed: readable && !notLive, evidence: clip(evidence, 160), ...(ended === "skipped" ? { skipped: true } : {}), watch } };
}

/**
 * The data a watch reads is not live (old or frozen): ONE other try. First the port's fresh pick (the find command run again, never
 * the target that went old); when that gives nothing fresh and the watch is read by a command, the agent reads the live page itself.
 * Never changes anything in the app. Undefined when neither found fresh data.
 */
async function watchOtherWay(s: RunnerState, p: {
  run: Run;
  req: minion.TurnRequest;
  port: StepPort;
  spec: StepSpec;
  target: string | undefined;
  reason: string;
  viaAgent: boolean;
  fresh: (r: WatchReading) => boolean;
  now: () => number;
  deadline: number;
  turning: (on: boolean) => void;
}): Promise<WatchReading | undefined> {
  if (p.port.watchRefresh) {
    try {
      const got = await p.port.watchRefresh({ pane_id: p.run.pane_id, step: p.spec, ...(p.target ? { target: p.target } : {}) });
      if (got && p.fresh(got)) return got;
    } catch (err) {
      s.onError(err);
    }
  }
  const left_s = Math.floor((p.deadline - p.now()) / 1000);
  if (!p.viaAgent || left_s < 5) return undefined;
  p.turning(true);
  try {
    const got = await watchViaAgent(s, p.run, p.req, p.spec, undefined, Math.max(1, Math.min(WATCH_READ_WALL_S, left_s)), { target: p.target, reason: p.reason });
    return p.fresh(got) ? { ...got, screen: true } : undefined;
  } catch (err) {
    s.onError(err);
    return undefined;
  } finally {
    p.turning(false);
  }
}

/** One watch check done by the machine's agent: it looks at the page, keeps the target while it shows, else picks a new one that fits the goal. */
async function watchViaAgent(s: RunnerState, run: Run, req: minion.TurnRequest, spec: StepSpec, target: string | undefined, wall_s: number, notLive?: { target: string | undefined; reason: string }, pick?: StepPick): Promise<WatchReading> {
  const quiet: TurnIO = { step: async () => run.steers.splice(0) };
  const out = await s.missions.of(run.mission_id).step(() => s.o.agent.runTurn(turnOf(s, run, req, watchTurnText(run, spec, target, notLive, pick), wall_s), quiet));
  if (out.stop_reason !== "end") return { readable: false, detail: clip(out.detail ?? `the agent stopped (${out.stop_reason})`, 100) };
  return readingOf(out.text);
}
