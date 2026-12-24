// Plain-text card renderer: the task-level card of docs/v1.3.2/cz0-task-level-card.md option B, "The card the agent reads" (card cz1;
// first version docs/v1.3.0/mission-cards-design.md 2.3). The agent reads the task: the outcome, the app and where it runs, the inputs and
// earlier cards' results, the owner's own rules, and what to report. The bookkeeping stays in the stored card and in code
// (runner/card_loop.ts): ids, card x of y, after, mode, plan approval, limits, skills hint, learned, and the gates, which the runner
// checks itself. The tab, reload and mode rules reach the agent once, from the runner (turn_text.ts appRuleLines and the fixed rules).

import type { AppWhere, CardApp, MissionCard } from "./types.ts";

export const CARD_REPORT_FENCE = "card-report";

const WHERE: Record<AppWhere, string> = {
  attached_tab: "in the owner's browser tab",
  canvas: "in Kheira's canvas pane",
  either: "in the owner's browser tab or Kheira's canvas pane",
};

function formatValue(v: unknown): string {
  return typeof v === "string" ? v : JSON.stringify(v);
}

function appLine(app: CardApp): string {
  const target = app.origin ?? app.command;
  return `App: ${app.name ?? app.app_id}${target ? ` (${target})` : ""}, ${WHERE[app.where]}.`;
}

function pushKeyValues(lines: string[], heading: string, record: Record<string, unknown>): void {
  const entries = Object.entries(record);
  if (entries.length === 0) return;
  lines.push(`${heading}: ${entries.map(([k, v]) => `${k}=${formatValue(v)}`).join("; ")}`);
}

/** A `returns` kind in the report rule's words: "string" reads "text", a trailing "?" reads "may be left out". */
function kindWords(kind: string): string {
  const bare = kind.trim().replace(/\?$/, "").trim();
  const said = bare.toLowerCase() === "string" ? "text" : bare;
  return kind.trim().endsWith("?") ? `${said}, may be left out` : said;
}

/** Renders a validated MissionCard into the plain-text prompt sent once to the minion agent. */
export function renderCard(card: MissionCard): string {
  const lines = [`Task: ${card.objective}`];
  for (const app of card.apps) lines.push(appLine(app));
  pushKeyValues(lines, "Inputs", card.information.inputs);
  pushKeyValues(lines, "From earlier cards", card.information.from_cards);
  const rules = [...card.constraints, ...card.information.owner_notes];
  if (rules.length > 0) lines.push("Owner rules:", ...rules.map((r) => `- ${r}`));
  const result = Object.entries(card.returns).map(([k, v]) => `"${k}": ${kindWords(v)}`);
  lines.push(
    `Report: end with one \`\`\`${CARD_REPORT_FENCE} block: {"status": "done"|"needs_info"|"blocked"|"failed", "summary", ` +
      (result.length > 0 ? `"result": {${result.join(", ")}}, ` : "") +
      `"evidence": [the lines on the page that show the result, copied exactly], "reason" when not done, "question": {"ask"} when you need the owner}`,
  );
  return lines.join("\n");
}
