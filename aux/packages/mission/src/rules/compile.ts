// Rows to Cedar and back (spec 013). Filled by T171.
import type { RuleRow } from "./model.ts";

function unavailable(what: string, card: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (${card})`), { code: "E_UNAVAILABLE" });
}

export interface CompileResult {
  cedar: string;
  errors: { file: string; line?: number; msg: string }[];
}

/** STUB(T171) */
export function compile(_input: { rows: RuleRow[]; raw: string }): CompileResult {
  return unavailable("compile", "T171");
}

/** STUB(T171) */
export function parse(_cedar: string): { rows: RuleRow[]; raw: string } {
  return unavailable("parse", "T171");
}
