// D96 (Kheira v1.0.4): every skill saved by exploring or by the owner's Watch/Learn gets ONE test run in the same pane, from the skill's
// start address. It is marked "working" only when the goal was met, else "not working yet" with the plain reason (which step, what the
// page showed). A skill that could save, send, submit, buy, pay, delete, remove or upload, or types into a password field, is never run:
// "untested: may change data". Everything here reads names and page structure, never a picture, and names no app.
// Used by service.ts (verify), aux-node/src/wire_learn.ts (the explore session's test pass) and assist/explore_chat.ts (the closing message).

import { checkWords } from "./objective.ts";
import { secretField } from "./redact.ts";
import { isRiskyByVerbAndObject } from "./risk.ts";
import type { LearnedSkillData, ReplayResult, SkillTest } from "./types.ts";

/** Words (in a skill's name, goal or what its steps touch) that mean the skill could change data (R120: reset/clear judged with object). */
const RISKY_WORDS = /\b(save|saves|saved|send|sends|submit|buy|pay|purchase|delete|remove|upload|erase|destroy|checkout|check out|place order|confirm|publish|transfer|sign out|log out|logout|unsubscribe|subscribe|reset|resets|clear|clears)\b/i;

/** The reason this skill must not be test-run, or null when it is safe to run. */
export function unsafeReason(data: LearnedSkillData): string | null {
  // R116: a tool that changes something is never called by a test run (it asks the owner at a real run)
  const change = data.tool?.steps.find((s) => s.kind !== "read");
  if (change) return `uses the app's tool "${change.tool}" that may change data`;
  const names: string[] = [data.name, data.goal?.text ?? ""];
  for (const s of data.steps) {
    if (s.kind === "type") {
      if (s.secret) return "types into a password or secret field";
      if (s.target && secretField(s.target)) return "types into a password or secret field";
    }
    if (s.kind === "click" || s.kind === "select") {
      if (secretField(s.target)) return "uses a password or secret field";
      names.push(s.target.name);
    } else if (s.kind === "type" && s.target) names.push(s.target.name);
  }
  for (const n of names) {
    if (isRiskyByVerbAndObject(n, RISKY_WORDS)) return `"${n.replace(/\s+/g, " ").trim().slice(0, 60)}" may change data`;
  }
  return null;
}

/** The test result in the owner's plain words: "working", "not working yet: <reason>", "untested: <reason>". */
export function testWords(t: SkillTest | undefined): string {
  if (!t || t.status === "untested") return t?.reason ? `untested: ${t.reason}` : "untested";
  if (t.status === "working") return t.reason ? `working (${t.reason})` : "working";
  return `not working yet${t.reason ? `: ${t.reason}` : ""}`;
}

/** The status of a skill as the agent reads it, with what it may do. */
export function testAdvice(t: SkillTest | undefined): string {
  if (t?.status === "working") return "Its test run worked, so you may run it without asking.";
  if (t?.status === "not_working") return `Its test run did not work (${t.reason ?? "no reason kept"}). Tell the owner so when you use it, and check the result yourself.`;
  return `It has not been test-run${t?.reason ? ` (${t.reason})` : ""}: ask the owner before you run it.`;
}

const noHandOver = (m: string): string => m.replace(/\s*(Goal:|The skill wanted:)[\s\S]*$/, "").trim();

/** The test result of one replay: working only when the run finished and (if the skill has an end state) the page showed it. */
export function outcomeOfReplay(res: ReplayResult, data: LearnedSkillData, at: string): SkillTest {
  if (res.status === "done") {
    // R154: an onboarding-only skill whose screen is already gone proves nothing either way: not "not working", just untested
    if (res.already_past) return { status: "untested", reason: "nothing to do: the app was already past this first-run screen", at };
    if (data.goal?.end && !res.confirmed) {
      const reason = /I could not see[^.]*\./.exec(res.message)?.[0] ?? `I ran every step but never saw "${data.goal.end.label}" on the page`;
      return { status: "not_working", reason: reason.replace(/^I could not see/, "I could not see").slice(0, 300), at };
    }
    // R115: an objective found by exploring is working only when its done-check showed
    if (data.goal?.check && !data.goal.end && !res.confirmed) return { status: "not_working", reason: `I ran every step but never saw that ${checkWords(data.goal.check)}`.slice(0, 300), at };
    // v1.0.12 (card t_13f3b8df item 6): a skill with no goal at all (exploring's leftovers) proves nothing by running: on Ryzen every click
    // was sent and the page never changed, yet it read "working". Never working then: untested, and the agent asks before it runs it.
    if (!data.goal?.text?.trim() && !data.goal?.end && !data.goal?.check && !res.confirmed) return { status: "untested", reason: "every step ran, but this skill has no goal, so I could not tell whether it worked", at };
    return { status: "working", ...(data.goal?.end || data.goal?.check ? {} : { reason: "every step ran; this skill has no end state to check" }), at };
  }
  const why = res.status === "needs_agent" ? noHandOver(res.message) : res.message;
  return { status: "not_working", reason: why.replace(/\s+/g, " ").slice(0, 300) || "the run stopped", at };
}
