// R69 (v0.10.15): ONE plain-reply rule for every Trellis agent reply to the owner (overlord Chat helper, mission agent,
// machine agents, the runner's mission turns). It lives in code prompts (assist + runner), not only in machine config
// files, so a machine without the rule in its config still answers plainly.
export const PLAIN_REPLY =
  "Plain-reply rule: start with the outcome in one short plain line. Use everyday words and keep it short. " +
  "Leave out ids, file paths and error codes unless the owner asks for them.";

/**
 * The machine agent's side of R69: a prompt handed to a machine's agent (Agent Chat, a tell from the mission agent) gets the
 * rule in front of it once, in code. A watch check (session `work:...`) answers a JSON object, so it is left as it is.
 */
export function withPlainRule(prompt: string, session_id?: string): string {
  if (prompt.includes(PLAIN_REPLY) || (session_id ?? "").startsWith("work:")) return prompt;
  return `${PLAIN_REPLY}\n\n${prompt}`;
}
