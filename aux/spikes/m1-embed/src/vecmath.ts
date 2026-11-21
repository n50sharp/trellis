// Spike M1 vector helpers: normalise, Matryoshka truncate + renormalise, int8 quantise, RRF, recall@k.
// Spec: docs/spec/research/13-memory-context-selfmod.md section 1.4 (re-normalise after truncation, int8 default,
// RRF k = 60), docs/spec/05-design.md section 6.1 (VectorIndex).

export const RRF_K = 60;

export function l2norm(v: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  return Math.sqrt(s);
}

/** Returns a new unit-length copy. A zero vector stays zero. */
export function normalize(v: ArrayLike<number>): Float32Array {
  const n = l2norm(v);
  const out = new Float32Array(v.length);
  if (n === 0) return out;
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/** Matryoshka: keep the first `dim` components and renormalise. Queries and documents must use the same `dim`. */
export function truncateRenorm(v: ArrayLike<number>, dim: number): Float32Array {
  if (dim <= 0 || dim > v.length) throw new RangeError(`dim ${dim} out of range 1..${v.length}`);
  return normalize(Array.prototype.slice.call(v, 0, dim) as number[]);
}

/**
 * Scale for symmetric int8 quantisation, calibrated on the document vectors: the `quantile` of |x| maps to 127.
 * Components of unit vectors are small (about 1/sqrt(dim)), so a fixed scale of 127 would waste most of the range.
 */
export function calibrateInt8Scale(vectors: ArrayLike<number>[], quantile = 0.999): number {
  const abs: number[] = [];
  for (const v of vectors) for (let i = 0; i < v.length; i++) abs.push(Math.abs(v[i]));
  if (abs.length === 0) return 127;
  abs.sort((a, b) => a - b);
  const q = abs[Math.min(abs.length - 1, Math.floor(quantile * (abs.length - 1)))];
  return q > 0 ? 127 / q : 127;
}

/** x -> round(x * scale), clipped to [-127, 127]. */
export function quantizeInt8(v: ArrayLike<number>, scale: number): Int8Array {
  const out = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) {
    const q = Math.round(v[i] * scale);
    out[i] = q > 127 ? 127 : q < -127 ? -127 : q;
  }
  return out;
}

export function dequantizeInt8(q: ArrayLike<number>, scale: number): Float32Array {
  const out = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) out[i] = q[i] / scale;
  return out;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  const n = l2norm(a) * l2norm(b);
  return n === 0 ? 0 : dot / n;
}

export interface Fused {
  id: string;
  score: number;
  ranks: Array<number | null>;
}

/**
 * Reciprocal rank fusion: score(d) = sum over lists of w_list / (k + rank), rank starting at 1, w_list = 1 unless
 * `weights` is given. Ties keep first-seen order.
 */
export function rrf(lists: string[][], k = RRF_K, weights?: number[]): Fused[] {
  if (weights && weights.length !== lists.length) throw new RangeError("one weight per list");
  const byId = new Map<string, Fused>();
  const order: string[] = [];
  lists.forEach((list, li) => {
    list.forEach((id, idx) => {
      let f = byId.get(id);
      if (!f) {
        f = { id, score: 0, ranks: lists.map(() => null) };
        byId.set(id, f);
        order.push(id);
      }
      if (f.ranks[li] === null) {
        f.ranks[li] = idx + 1;
        f.score += (weights ? weights[li] : 1) / (k + idx + 1);
      }
    });
  });
  const pos = new Map(order.map((id, i) => [id, i]));
  return [...byId.values()].sort((a, b) => b.score - a.score || pos.get(a.id)! - pos.get(b.id)!);
}

/** Fraction of relevant ids found in the first k results. */
export function recallAt(ranked: string[], relevant: string[], k: number): number {
  if (relevant.length === 0) return 1;
  const top = new Set(ranked.slice(0, k));
  return relevant.filter((r) => top.has(r)).length / relevant.length;
}

export function mean(xs: number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * True when a query looks like it names an identifier (snake_case, camelCase, dotted or numbered names, codes such
 * as EACCES, ids and hashes). Used by the gated fusion: BM25 joins the vector list only for such queries.
 */
export function looksLikeIdentifier(query: string): boolean {
  return query.split(/\s+/).some((t) =>
    /[A-Za-z0-9]_[A-Za-z0-9]/.test(t) ||
    /[a-z][A-Z]/.test(t) ||
    /\d/.test(t) ||
    /[A-Za-z]\.[A-Za-z]/.test(t) ||
    /^[A-Z][A-Z0-9_]{3,}$/.test(t) ||
    /^--?[a-z]/.test(t) ||
    /^[A-Za-z]+(-[A-Za-z0-9]+)+$/.test(t) && /[A-Z]/.test(t.slice(1))
  );
}
