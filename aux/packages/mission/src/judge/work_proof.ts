// What the runner confirmed in this run of a mission, as proof for the goal check beside the findings
// (docs/v1.4.7/README.md, nc6). A finding is never needed to finish a step, so a mission that went well may have none.
// Steps and accepted cards are listed to the judge with an id it can cite; only a fully checked one proves a goal alone.

import type { CardReport, MissionCard } from "../card/types.ts";
import type { StepResult } from "../runner/steps.ts";
import { clip } from "../util/text.ts";

/** One thing the runner confirmed, as the judge may cite it. */
export interface WorkProof {
  id: string;
  text: string;
  /** False = not fully checked: listed, but never the only proof of a met goal. */
  checked: boolean;
}

/** The most lines of confirmed work one judge prompt lists. */
export const PROOF_CAP = 40;

/** Agent and page words on one line, so none of them can pose as a listed line of their own. */
const oneLine = (s: string, max: number): string => clip(s.replace(/\s+/g, " ").trim(), max);

/** A step that was confirmed; null for a skipped or unconfirmed one. */
export function stepProof(task_id: string, r: StepResult): WorkProof | null {
  if (!r.confirmed || r.skipped) return null;
  return { id: `step:${task_id}:${r.step}`, text: `step ${r.step} (${oneLine(r.instruction, 80)}): ${oneLine(r.evidence, 160)}`, checked: !r.doubt && !r.lenient };
}

/**
 * An accepted card: its answer fields and the gates the runner met with evidence. `open` says what was not fully checked ("" for
 * nothing); a card with no gate met had nothing checked either.
 */
export function cardProof(task_id: string, card: MissionCard, report: CardReport, result: Record<string, unknown>, open: string): WorkProof {
  const answer = Object.entries(result).map(([name, v]) => `${name}=${clip(JSON.stringify(v) ?? "", 80)}`);
  const met = card.gates.flatMap((gate) => {
    const g = report.gates.find((x) => x.id === gate.id);
    return g && g.met === "yes" && g.by === "runner" && g.evidence.trim() ? [`${gate.id} (${clip(gate.says, 80)}): ${clip(g.evidence, 120)}`] : [];
  });
  const said = [answer.length ? `answer ${answer.join(", ")}` : "", met.length ? `checks met: ${met.join(", ")}` : "no check met", open].filter(Boolean).join("; ");
  return { id: `card:${task_id}`, text: oneLine(`card ${card.card_no} of ${card.cards} (${clip(card.title, 80)}): ${said}`, 400), checked: open === "" && met.length > 0 };
}

/** At most PROOF_CAP lines: the fully checked ones first, the newest first among them; the listed ones keep their order. */
export function capProof(all: readonly WorkProof[]): { listed: WorkProof[]; left_out: number } {
  const keep = new Set([...all].reverse().sort((a, b) => Number(b.checked) - Number(a.checked)).slice(0, PROOF_CAP));
  return { listed: all.filter((p) => keep.has(p)), left_out: all.length - keep.size };
}
