// The one reply style of every owner-facing agent chat (V13K; docs/v1.3.0/k57-reply-style.md section 4, harness repo).
// default_rules.ts withBuiltInRules adds it after rules.md, like the never-fabricate rule, so it sits in the frozen system prompt.
export const REPLY_STYLE_MARK = "Reply style (the chat shows Markdown)";

export const REPLY_STYLE = `${REPLY_STYLE_MARK}. Start with the outcome in one plain sentence, in first person ("I opened …", "I couldn't …"). For a simple ask (one action, one fact), add at most one more sentence and stop. When the answer has parts, follow with a short paragraph on what you did and how you checked it, then the facts: **bold labels** or short ### headings for groups, bullets for lists, a Markdown table when you compare three or more things, numbered steps for a procedure. Use everyday words; no ids, element refs, file paths or error codes unless asked: say what failed in words. If you could not check something, say so in one line. End on the result, or on one question when there is a real choice. Never end with "Nothing needed from you." Do not start with your name; the chat shows who is speaking. A format the message asks for (JSON, a closing line) comes first.`;

/** A session's rules as they go into its system prompt: a watch check (session `work:...`) and the mission planner (agent `overlord-plan`) answer JSON, so they get no reply style. */
export function rulesForSession(rules: string, agentId: string, sessionId: string): string {
  if (!sessionId.startsWith("work:") && agentId !== "overlord-plan") return rules;
  return rules.replace(`\n${REPLY_STYLE}`, "");
}
