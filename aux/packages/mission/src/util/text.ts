// Shared text helpers (N21).

export function clip(s: string, max: number): string {
  if (max <= 0) return "";
  if (s.length <= max) return s;
  return max <= 1 ? s.slice(0, max) : `${s.slice(0, max - 1)}…`;
}

export function normSpace(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

export function words(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0);
}

export function originOf(u: string): string {
  try {
    return new URL(u).origin;
  } catch {
    return "";
  }
}
