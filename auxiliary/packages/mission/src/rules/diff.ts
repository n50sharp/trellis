// Line diff of two bundle files (specs/013-fleet-safety-tail/tasks.md 'HTTP shapes', rules/diff).
export interface DiffLine {
  op: "+" | "-" | " ";
  text: string;
}

export type BundleFiles = Record<string, unknown>;

const FILE_ORDER = ["schema", "policies", "golden"] as const;

function splitLines(s: string): string[] {
  if (s === "") return [];
  return s.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
}

function formatFileValue(v: unknown): string {
  if (typeof v === "string") return v;
  if (v == null) return "";
  return JSON.stringify(v, null, 2);
}

/** LCS line diff between two texts, emitting deletions before insertions. */
export function diffLines(a: string, b: string): DiffLine[] {
  const aLines = splitLines(a);
  const bLines = splitLines(b);

  let prefix = 0;
  const minLen = Math.min(aLines.length, bLines.length);
  while (prefix < minLen && aLines[prefix] === bLines[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    aLines[aLines.length - 1 - suffix] === bLines[bLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const out: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) out.push({ op: " ", text: aLines[i]! });

  const aMid = aLines.slice(prefix, aLines.length - suffix);
  const bMid = bLines.slice(prefix, bLines.length - suffix);
  const m = aMid.length;
  const n = bMid.length;

  if (m === 0) {
    for (const line of bMid) out.push({ op: "+", text: line });
  } else if (n === 0) {
    for (const line of aMid) out.push({ op: "-", text: line });
  } else {
    const stride = n + 1;
    const dp = new Int32Array((m + 1) * stride);
    for (let i = m - 1; i >= 0; i--) {
      const ai = aMid[i]!;
      const row = i * stride;
      const nextRow = (i + 1) * stride;
      for (let j = n - 1; j >= 0; j--) {
        dp[row + j] =
          ai === bMid[j]
            ? 1 + dp[nextRow + j + 1]!
            : Math.max(dp[nextRow + j]!, dp[row + j + 1]!);
      }
    }

    let i = 0;
    let j = 0;
    while (i < m || j < n) {
      if (i < m && j < n && aMid[i] === bMid[j]) {
        out.push({ op: " ", text: aMid[i]! });
        i++;
        j++;
      } else if (i < m && (j === n || dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!)) {
        out.push({ op: "-", text: aMid[i]! });
        i++;
      } else {
        out.push({ op: "+", text: bMid[j]! });
        j++;
      }
    }
  }

  for (let i = aLines.length - suffix; i < aLines.length; i++) {
    out.push({ op: " ", text: aLines[i]! });
  }
  return out;
}

/** Diff two policy bundle file maps in a fixed file order (schema, policies, golden, then any extras sorted). */
export function diffFiles(fromFiles: BundleFiles, toFiles: BundleFiles): DiffLine[] {
  const known = new Set<string>(FILE_ORDER);
  const extras = [...new Set([...Object.keys(fromFiles), ...Object.keys(toFiles)])]
    .filter((k) => !known.has(k))
    .sort();
  const keys = [...FILE_ORDER, ...extras];

  const lines: DiffLine[] = [];
  for (const key of keys) {
    if (!(key in fromFiles) && !(key in toFiles)) continue;
    const aText = formatFileValue(fromFiles[key]);
    const bText = formatFileValue(toFiles[key]);
    lines.push({ op: " ", text: `=== ${key} ===` });
    lines.push(...diffLines(aText, bText));
  }
  return lines;
}
