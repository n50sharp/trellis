// v1.1.1 D14 (R194, Cheng 10 Dec: "do not have cross talk. Approval will go to the mission chat only"; bug 10 Dec "I talking to the
// mission not overlord"). Design 05-v1.1.1-design.md D14 and decision 8: in a mission's chat, the plain words that answer the step that
// waits for the owner (Retry / Skip / Stop) are handled in code, never by a model, and go to that run's task the chat steer way
// (chat/api.ts MissionChat.answerWaiting -> task.steer -> runner/run.ts steer -> run.asking.answer). The word list is the runner's own
// (runner/steps.ts replyOf): shared, not copied, so the chat and the runner always agree on what "try again" means.
// v1.1.1 D19 (R195, Cheng 10 Dec: "I should be able to say the mission is successful thru the chat agent"): the mission's done words
// ("the mission is done", "mission successful", "it worked": "done", handled by missions.ts ownerConfirm), a step's ("step 4 worked",
// "step 4 is done": "worked:4", the runner confirms that step by the owner) and "go to step 5" ("goto:5", the runner moves there).
import { MISSION_DONE_RE, replyOf, stepNamedIn } from "../runner/steps.ts";

/**
 * A word in a mission's chat that is handled in code: the runner's Retry / Skip / Stop, R195's "done" (the whole mission), "worked" /
 * "worked:<n>" (the waiting step, or step n, worked) and "goto:<n>" (go to step n).
 */
export type MissionWord = "retry" | "skip" | "stop" | "done" | "worked" | `worked:${number}` | `goto:${number}`;

/** At most this many words: "try again", "please skip this step"; a longer sentence is a message, not an answer. */
const MAX_WORDS = 4;
/** "don't stop", "no, do not retry", "why did it stop?": never an answer. */
const NOT_AN_ANSWER = /\b(?:don'?t|do\s+not|never|not|why|what|how|when)\b|\?\s*$/i;

/** The answer the owner's words give to a waiting step, or undefined when they are not one (a question, a sentence, other words). */
export function missionWordOf(text: unknown): MissionWord | undefined {
  if (typeof text !== "string") return undefined;
  const t = text.trim();
  if (!t || t.split(/\s+/).length > MAX_WORDS || NOT_AN_ANSWER.test(t)) return undefined;
  const r = replyOf(t);
  if (r === "goto") {
    const n = stepNamedIn(t);
    return n === undefined ? undefined : `goto:${n}`;
  }
  if (r === "worked") {
    const n = stepNamedIn(t);
    if (n !== undefined) return `worked:${n}`;
    return MISSION_DONE_RE.test(t) ? "done" : "worked";
  }
  return r;
}

// R202 (Cheng 11 Dec: "Using voice or typing approved instead of clicking on the approval button seem to create a new session while the
// approval still wait for the button click"; docs/e2e-effibit01/2026-12-11/r202-approve-by-words.md section 5): the words that press a
// waiting card's Approve or Deny button. A fixed list, never a model; a bare "no" is not on it (too common in normal talk).
const APPROVAL_MAX_WORDS = 5;
const OBJECT = "(?: (?:it|the mission|the plan|step \\d+))?";
const TAIL = "(?: please)?(?: thanks| thank you)?";
const APPROVE_RE = new RegExp(`^(?:please )?(?:(?:yes|ok|okay) )?(?:please )?(?:yes|(?:ok|okay) go(?: ahead)?|go ahead|(?:i )?approved?${OBJECT})${TAIL}$`);
const DENY_RE = new RegExp(`^(?:please )?(?:(?:ok|okay) )?(?:please )?(?:i )?(?:deny|denied|reject)${OBJECT}${TAIL}$`);

/** R202: "approved", "Yes, approve it.", "reject": the button the owner's typed or spoken words press, or undefined when they are not one. */
export function approvalWordOf(text: unknown): "approve" | "deny" | undefined {
  if (typeof text !== "string" || NOT_AN_ANSWER.test(text.trim())) return undefined;
  const words = text.toLowerCase().replace(/[,.!;:]+/g, " ").trim().split(/\s+/);
  if (words.length > APPROVAL_MAX_WORDS) return undefined;
  const t = words.join(" ");
  return APPROVE_RE.test(t) ? "approve" : DENY_RE.test(t) ? "deny" : undefined;
}

/** R195: the step number a "worked:<n>" / "goto:<n>" word names, or undefined. */
export function wordStep(word: MissionWord): number | undefined {
  const m = /^(?:worked|goto):(\d+)$/.exec(word);
  return m ? Number(m[1]) : undefined;
}

/** The plain line said back when the words answered the waiting step ("Retrying step 4 on effibit01.", "Going to step 5 on effibit01, as you said."). */
export function missionWordReply(word: MissionWord, p: { step?: number; machine?: string }): string {
  const step = p.step !== undefined ? `step ${p.step}` : "the step";
  const on = p.machine ? ` on ${p.machine}` : "";
  if (word === "retry") return `Retrying ${step}${on}.`;
  if (word === "skip") return `Skipping ${step}${on}; going on to the next step.`;
  if (word === "stop") return `Stopping the mission at ${step}${on}.`;
  const named = wordStep(word);
  if (word.startsWith("goto:")) return `Going to step ${named}${on}, as you said.`;
  if (word === "done") return `Marking ${step} as done${on}: you said the mission is done.`;
  return `Marking ${named !== undefined ? `step ${named}` : step} as done${on}: you said it worked.`;
}

/** R194: the Overlord chat never answers or forwards for a mission; it points the owner at that mission's own chat. */
export function belongsToMissionLine(name: string): string {
  return `That belongs to ${name}'s chat (Talk to -> ${name}).`;
}

/** The live mission the Overlord chat's words are about: one that waits for these words, or one named in them. Undefined: none. */
export function missionAbout<M extends { name: string; waiting?: boolean }>(text: string, live: readonly M[]): M | undefined {
  if (missionWordOf(text)) {
    const waiting = live.find((m) => m.waiting);
    if (waiting) return waiting;
  }
  const lower = text.toLowerCase();
  return live.find((m) => {
    const name = m.name.trim().toLowerCase();
    if (name.length < 3) return false;
    const at = lower.indexOf(name);
    if (at < 0) return false;
    const before = at === 0 ? "" : lower[at - 1]!;
    const after = lower[at + name.length] ?? "";
    return !/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after);
  });
}

/** R194 / D14: the helper of a mission's chat cannot read the mission machine's tab in this turn. */
export function cannotSeeTabLine(machine: string): string {
  return `I cannot see ${machine}'s tab right now.`;
}
