// The line that code prompts (assist, runner, planner) carry for what the owner reads. The style itself is REPLY_STYLE in every
// owner-facing system prompt (@trellis/agent-runtime reply_style.ts); the planner has none, so the ids/paths sentence stays here.
export const PLAIN_REPLY = "Follow the reply style in your rules. Leave out ids, file paths and error codes unless the owner asks for them.";

/**
 * The machine agent's side of plain replies: a prompt handed to a machine's agent (Agent Chat, a tell from the mission agent) gets the
 * rule in front of it once, in code. A watch check (session `work:...`) answers a JSON object, so it is left as it is.
 */
export function withPlainRule(prompt: string, session_id?: string): string {
  if (prompt.includes(PLAIN_REPLY) || (session_id ?? "").startsWith("work:")) return prompt;
  return `${PLAIN_REPLY}\n\n${prompt}`;
}
