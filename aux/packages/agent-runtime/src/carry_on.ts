// R125 (CHANGELOG.md row R125, Kheira v1.0.7; E20 turn caps): a long task does not stop at the step limit. An owner chat turn
// that reaches caps.tool_calls says one plain line, carries on to CARRY_ON_TIMES the limit, and only then asks "keep going?".
// This file holds the words; the counting is in loop.ts takeStep.

/** An owner chat turn may use this many times its tool_calls cap before it stops and asks. */
export const CARRY_ON_TIMES = 3;

const ASK_MAX = 100;
const GO_AHEAD = /^(yes|yes please|yep|ok|okay|sure|go|go on|go ahead|continue|carry on|keep going|proceed|please continue|yes continue|yes keep going)[.! ]*$/i;

/** "yes", "continue", "keep going": the owner lets the earlier task go on; it names no task of its own. */
export function isGoAhead(ask: string): boolean {
  return GO_AHEAD.test(ask.trim());
}

/**
 * The owner's words inside a turn's text, as one short line. Kheira wraps them: the assist prompt has an "Owner: <words>" line
 * before its answer rule, and a chat note about tasks is fenced in <untrusted> in front of the words.
 */
export function ownerAsk(text: string): string {
  let t = text;
  const wrapped = [...t.matchAll(/^Owner: ([\s\S]*?)\n+Answer with JSON/gm)].at(-1)?.[1];
  if (wrapped !== undefined) t = wrapped;
  else if (t.includes("</untrusted>") || t.startsWith("Browser add-on update notice")) {
    // a note in front (task block, add-on notice): the owner's words are the last paragraph after it
    const after = t.includes("</untrusted>") ? t.slice(t.lastIndexOf("</untrusted>") + "</untrusted>".length) : t;
    t = after.trim().split(/\n\s*\n/).at(-1) ?? "";
  }
  const line = t.replace(/\s+/g, " ").trim();
  return line.length > ASK_MAX ? `${line.slice(0, ASK_MAX - 1).trimEnd()}…` : line;
}

export function stillWorkingLine(steps: number, ask: string): string {
  return `${steps} steps used; still working on: ${ask || "your task"}`;
}

export function keepGoingLine(steps: number, ask: string): string {
  return `${steps} steps used and the task is not finished yet (still working on: ${ask || "your task"}). Keep going?`;
}
