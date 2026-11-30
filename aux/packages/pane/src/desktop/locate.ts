// Finds one control in a snapshot. The ladder of the spike (section 8): AutomationId first, then Name + ControlType, then
// ClassName. A name is matched exactly (case-insensitive) first, then as a containing match: that second rung is the
// "heal" when an app renames a control a little ("Display is 15" -> "Display is 425").

import type { UiaLocator, UiaNode } from "./types.ts";

export type LocateVia = "id" | "name" | "name~" | "class";
export interface Located {
  node: UiaNode;
  via: LocateVia;
}

const lc = (s: string): string => s.trim().toLowerCase();
const typeOk = (n: UiaNode, t: string | undefined): boolean => !t || lc(n.controlType) === lc(t);
/** Visible, enabled controls beat the same control off screen or disabled. */
const rank = (n: UiaNode): number => (n.offscreen ? 2 : 0) + (n.enabled ? 0 : 1);
const best = (xs: UiaNode[]): UiaNode | undefined => xs.slice().sort((a, b) => rank(a) - rank(b))[0];

/**
 * @param loose also try the containing-name rung. A first try uses loose=false; the heal after a failure uses true.
 */
export function locateIn(nodes: readonly UiaNode[], loc: UiaLocator, loose = true): Located | undefined {
  if (loc.id) {
    const hit = best(nodes.filter((n) => n.automationId === loc.id && typeOk(n, loc.type)));
    if (hit) return { node: hit, via: "id" };
  }
  if (loc.name) {
    const want = lc(loc.name);
    const exact = best(nodes.filter((n) => lc(n.name) === want && typeOk(n, loc.type) && (!loc.cls || n.className === loc.cls)));
    if (exact) return { node: exact, via: "name" };
    if (loose && want.length >= 3) {
      const part = best(nodes.filter((n) => n.name !== "" && (lc(n.name).includes(want) || (n.name.length >= 3 && want.includes(lc(n.name)))) && typeOk(n, loc.type)));
      if (part) return { node: part, via: "name~" };
    }
  }
  if (loc.cls) {
    const hit = best(nodes.filter((n) => n.className === loc.cls && typeOk(n, loc.type)));
    if (hit) return { node: hit, via: "class" };
  }
  if (!loc.id && !loc.name && !loc.cls && loc.type) {
    const hit = best(nodes.filter((n) => typeOk(n, loc.type)));
    if (hit) return { node: hit, via: "class" };
  }
  return undefined;
}

export function describeLocator(loc: UiaLocator): string {
  const bits = [loc.type, loc.name ? `"${loc.name}"` : "", loc.id ? `id=${loc.id}` : "", loc.cls ? `class=${loc.cls}` : ""].filter(Boolean);
  return bits.join(" ") || "(any)";
}
