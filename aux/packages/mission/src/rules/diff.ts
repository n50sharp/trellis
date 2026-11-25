// Line diff of two bundle files (spec 013 HTTP shapes). Filled by T172.
export interface DiffLine {
  op: "+" | "-" | " ";
  text: string;
}

/** STUB(T172) */
export function diffLines(_a: string, _b: string): DiffLine[] {
  throw Object.assign(new Error("E_UNAVAILABLE: diffLines (T172)"), { code: "E_UNAVAILABLE" });
}
