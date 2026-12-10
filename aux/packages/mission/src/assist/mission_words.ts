// v1.1.1 D14 (R194, Cheng 10 Dec: "do not have cross talk. Approval will go to the mission chat only"; bug 10 Dec "I talking to the
// mission not overlord"). Design 05-v1.1.1-design.md D14 and decision 8: in a mission's chat, the plain words that answer the step that
// waits for the owner (Retry / Skip / Stop) are handled in code, never by a model, and go to that run's task the chat steer way
// (chat/api.ts MissionChat.answerWaiting -> task.steer -> runner/run.ts steer -> run.asking.answer). The word list is the runner's own
// (runner/steps.ts replyOf): shared, not copied, so the chat and the runner always agree on what "try again" means. Card D19 adds the
// "done" words here later.
import { replyOf, type OwnerReply } from "../runner/steps.ts";

/** A word that answers a waiting step: the runner's Retry / Skip / Stop (D19 adds "done"). */
export type MissionWord = OwnerReply;

/** At most this many words: "try again", "please skip this step"; a longer sentence is a message, not an answer. */
const MAX_WORDS = 4;
/** "don't stop", "no, do not retry", "why did it stop?": never an answer. */
const NOT_AN_ANSWER = /\b(?:don'?t|do\s+not|never|not|why|what|how|when)\b|\?\s*$/i;

/** The answer the owner's words give to a waiting step, or undefined when they are not one (a question, a sentence, other words). */
export function missionWordOf(text: unknown): MissionWord | undefined {
  if (typeof text !== "string") return undefined;
  const t = text.trim();
  if (!t || t.split(/\s+/).length > MAX_WORDS || NOT_AN_ANSWER.test(t)) return undefined;
  return replyOf(t);
}

/** The plain line said back when the words answered the waiting step ("Retrying step 4 on effibit01."). */
export function missionWordReply(word: MissionWord, p: { step?: number; machine?: string }): string {
  const step = p.step !== undefined ? `step ${p.step}` : "the step";
  const on = p.machine ? ` on ${p.machine}` : "";
  if (word === "retry") return `Retrying ${step}${on}.`;
  if (word === "skip") return `Skipping ${step}${on}; going on to the next step.`;
  return `Stopping the mission at ${step}${on}.`;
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
