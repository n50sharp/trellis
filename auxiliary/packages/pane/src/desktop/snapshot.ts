// The UIA tree snapshot as the agent reads it (rung 2 of the desktop source): one line per control with a ref, the
// ControlType, Name, AutomationId and the patterns it supports. Redaction is on by default (spike section 3): Windows 11
// Notepad restores the owner's tabs, drafts included, on every launch, so window titles, tab and list item names and what
// is below them, and the status bar are replaced. A Document or Edit value is never part of a snapshot.

import { ELEVATED_REASON, UIA_MAX_NODES, type UiaNode, type UiaSnapshot, type UiaWindow, type UiaWindowQuery } from "./types.ts";

const REDACTED = "[redacted]";
/** Controls that hold the owner's own content: their names, and the names of everything under them, are hidden. */
const OWNER_CONTENT = new Set(["tabitem", "listitem", "dataitem", "statusbar"]);

export function matchWindow(wins: readonly UiaWindow[], q: UiaWindowQuery): UiaWindow[] {
  const name = q.name?.toLowerCase();
  const proc = q.process?.toLowerCase().replace(/\.exe$/, "");
  return wins.filter(
    (w) => (q.handle === undefined || w.handle === q.handle) && (!name || w.title.toLowerCase().includes(name)) && (!q.cls || w.className === q.cls) && (!proc || w.process.toLowerCase().replace(/\.exe$/, "") === proc),
  );
}

/** A copy of the snapshot with the owner's own content hidden. The live nodes (used to find and act) are never changed. */
export function redactSnapshot(snap: UiaSnapshot): UiaSnapshot {
  const hidden = new Set<string>();
  const byRef = new Map(snap.nodes.map((n) => [n.ref, n]));
  const isHidden = (n: UiaNode): boolean => {
    if (hidden.has(n.ref)) return true;
    for (let p = n.parent ? byRef.get(n.parent) : undefined; p; p = p.parent ? byRef.get(p.parent) : undefined) {
      if (OWNER_CONTENT.has(p.controlType.toLowerCase()) || hidden.has(p.ref)) return true;
    }
    return OWNER_CONTENT.has(n.controlType.toLowerCase());
  };
  const nodes = snap.nodes.map((n) => {
    if (!n.parent) return { ...n, name: REDACTED }; // the window title
    if (!isHidden(n)) return n;
    hidden.add(n.ref);
    return { ...n, name: n.name ? REDACTED : "" };
  });
  return { ...snap, window: { ...snap.window, title: REDACTED }, nodes };
}

/** The refs, as text. Redacted by default. */
export function formatSnapshot(snap: UiaSnapshot, o: { redact?: boolean; maxNodes?: number } = {}): string {
  const s = o.redact === false ? snap : redactSnapshot(snap);
  const cap = o.maxNodes ?? UIA_MAX_NODES;
  // cu27: the handle is in the first line, so the model can name this exact window back (window {handle})
  const lines = [`window ${s.window.className}${s.window.process ? ` (${s.window.process}, pid ${s.window.pid})` : ""} handle ${s.window.handle}${o.redact === false ? ` "${s.window.title}"` : ""}: ${s.nodes.length} controls${s.truncated ? ", list cut short" : ""}`];
  for (const n of s.nodes.slice(0, cap)) {
    const pats = n.patterns.length ? ` [${n.patterns.join(",")}]` : "";
    const flags = `${n.enabled ? "" : " disabled"}${n.offscreen ? " offscreen" : ""}${n.selected ? " selected" : ""}`;
    lines.push(`${"  ".repeat(Math.min(n.depth, 8))}${n.ref} ${n.controlType}${n.name ? ` "${n.name}"` : ""}${n.automationId ? ` id=${n.automationId}` : ""}${n.className && !n.automationId ? ` class=${n.className}` : ""}${pats}${flags}`);
  }
  return lines.join("\n");
}

/**
 * An elevated app seen from a normal process (UIPI): the window and its pid are there, but the tree is a handful of
 * nameless HWND panes (spike section 7: regedit gave 5 nodes). Used only when the helper cannot read the process token.
 */
export function looksElevated(snap: UiaSnapshot): boolean {
  const rest = snap.nodes.filter((n) => n.parent);
  return rest.length > 0 && rest.length <= 8 && rest.every((n) => !n.name && !n.automationId);
}

export const elevatedMessage = (app: string): string => `${app}: ${ELEVATED_REASON}`;
