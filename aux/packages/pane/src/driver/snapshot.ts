// Accessibility snapshot with viewport filtering, stable e<N> refs, character budgets, and untrusted tagging.
// Implements docs/spec/05-design.md section 10, specs/008-app-control-slice/spec.md scenarios 3 & 7,
// and docs/spec/notes/e16-from-hermes-browser-extension.md.
// Adapted from abundantbeing/hermes-browser-extension@d6ba322 (MIT)
// (browser-control-refs.mjs, browser-control-snapshot-view.mjs).

import type { Box } from "../index.ts";
import { ensureFlutterSemantics } from "./flutter.ts";

export interface Point {
  x: number;
  y: number;
}
import type { CdpClient, CdpParams, CdpSession } from "./cdp.ts";
import {
  UNTRUSTED_PANE_OVERHEAD,
  compactText,
  escapeUntrustedFence,
  fenceUntrustedPageText,
  isSensitiveTarget,
  redactSensitiveText,
} from "./sensitive.ts";

/** Character budgets for rendered page snapshots (E16-S02). */
export const SNAPSHOT_BUDGETS = {
  turn: 6_000,
  postAction: 12_000,
  snapshot: 15_000,
  full: 60_000,
} as const;

export type SnapshotBudgetKind = keyof typeof SNAPSHOT_BUDGETS;

export interface RefScope {
  paneId: string;
  leaseId: string;
  frameId: string;
  documentGeneration: number;
}

export interface SnapshotElementInput {
  backendDOMNodeId?: number;
  frameId?: string;
  role: string;
  name: string;
  label?: string;
  tagName?: string;
  /** Nearest heading above the element in document order (re-finds a stale ref). */
  heading?: string;
  inputType?: string;
  type?: string;
  autocomplete?: string;
  placeholder?: string;
  formAction?: string;
  /** Where a link goes: absolute http(s) only (see linkTarget). Lets the exploring guard see a link leave the site or point at a file. */
  href?: string;
  buttonText?: string;
  disabled?: boolean;
  focused?: boolean;
  editable?: boolean;
  hasValue?: boolean;
  value?: string;
  checked?: boolean | "mixed";
  pressed?: boolean | "mixed";
  expanded?: boolean;
  selected?: boolean;
  box?: Box;
  point?: Point;
}

export interface BoundRef {
  ref: string;
  role: string;
  name: string;
  sensitive: boolean;
  frameId: string;
  paneId: string;
  leaseId: string;
  documentGeneration: number;
  backendDOMNodeId?: number;
  tagName?: string;
  heading?: string;
  inputType?: string;
  autocomplete?: string;
  placeholder?: string;
  formAction?: string;
  href?: string;
  disabled?: boolean;
  focused?: boolean;
  editable?: boolean;
  hasValue?: boolean;
  value?: string;
  checked?: boolean | "mixed";
  pressed?: boolean | "mixed";
  expanded?: boolean;
  selected?: boolean;
  box?: Box;
  point?: Point;
}

export interface RenderedRef {
  ref: string;
  role: string;
  name: string;
  sensitive?: boolean;
  frameId?: string;
  /** A link's address (absolute http/https, no credentials); only links carry it. */
  href?: string;
  /** On/off state: exploring reads these refs, not the text, so a press that flips one can be seen. */
  checked?: boolean | "mixed";
  pressed?: boolean | "mixed";
  expanded?: boolean;
  selected?: boolean;
  box?: Box;
  point?: Point;
}

export interface SnapshotHeading {
  level?: number;
  name: string;
}

export interface RawSnapshotData {
  url: string;
  title: string;
  viewport: { w: number; h: number };
  nodes: SnapshotElementInput[];
  headings: SnapshotHeading[];
  text: string;
  frameText?: string;
  element_count?: number;
  truncated?: boolean;
  /** Elements listed without a position because the page did not answer in time. */
  unplaced?: number;
}

export interface SnapshotResult {
  url: string;
  title: string;
  untrusted: true;
  text: string;
  refs: RenderedRef[];
  truncated: boolean;
  element_count: number;
  viewport: { w: number; h: number };
  scope: RefScope;
  /** The page was busy and some elements are listed without a position (a partial read, taken in time). */
  partial?: boolean;
}

export type RefResolveResult =
  | { ok: true; target: BoundRef }
  | { ok: false; error: "invalid_ref" | "unknown_ref" | "stale_ref" };

const REF_FORMAT_RE = /^e[1-9]\d*$/;
const MAX_REMEMBERED_REFS_PER_PANE = 2_000;

/**
 * One spelling for refs: "e29", "@e29" and "[e29]" (also "[@e29]") all name the same element.
 * Returns the canonical `e<N>` form, or the trimmed input when it is not a ref (the caller rejects it).
 */
export function normalizeRef(raw: unknown): string {
  let ref = typeof raw === "string" ? raw.trim() : "";
  ref = ref.replace(/^\[\s*/, "").replace(/\s*\]$/, "").trim();
  if (ref.startsWith("@")) ref = ref.slice(1).trim();
  return ref.toLowerCase();
}
const MAX_REFS_PER_DOCUMENT = 500;
const MAX_DOCUMENTS = 32;
const FRAME_ELEMENT_SHARE = 0.25;
const FRAME_TEXT_SHARE = 0.3;
const MIN_VIEW_CHARS = 500;
const HINT_RESERVE_CHARS = 120;
const SECTION_RESERVE_MAX = 3_000;
const SECTION_RESERVE_FRACTION = 0.25;
const HEADINGS_FRACTION = 0.35;
const HEADINGS_MAX_CHARS = 1_500;
const HEADINGS_MAX_COUNT = 40;
const EXCERPT_FRACTION = 0.3;
const NAME_MAX_CHARS = 120;
const VALUE_SHOW_MAX = 60;
const HEADING_MAX_CHARS = 120;
const EXCERPT_LINE_MAX_CHARS = 600;
const FULL_EXCERPT_LINE_MAX_CHARS = 5_000;
const FRAME_TEXT_HEADER = "[text inside embedded frames]";
const FRAME_SECTION_OVERHEAD = FRAME_TEXT_HEADER.length + 3;

function normalizeScope(value: RefScope): RefScope | null {
  const paneId = compactText(value.paneId, 160);
  const leaseId = compactText(value.leaseId, 160);
  const frameId = compactText(value.frameId || "main", 160) || "main";
  const documentGeneration = Number(value.documentGeneration);
  if (!paneId || !leaseId || !Number.isInteger(documentGeneration) || documentGeneration < 1) {
    return null;
  }
  return { paneId, leaseId, frameId, documentGeneration };
}

function scopeKey(scope: RefScope): string {
  return `${scope.paneId}\u0000${scope.leaseId}\u0000${scope.frameId}\u0000${scope.documentGeneration}`;
}

function nodeIdentity(node: SnapshotElementInput, seen: Map<string, number>): string {
  const frame = compactText(node.frameId || "main", 160) || "main";
  const backendId = Number(node.backendDOMNodeId);
  if (Number.isInteger(backendId) && backendId > 0) {
    return `b:${frame}:${backendId}`;
  }
  const base = `n:${frame}:${compactText(node.role, 80)}\u0000${compactText(node.name || node.label, 300)}`;
  const occurrence = seen.get(base) ?? 0;
  seen.set(base, occurrence + 1);
  return `${base}\u0000${occurrence}`;
}

function selectNodes(input: SnapshotElementInput[], limit: number, mainFrameId: string): SnapshotElementInput[] {
  if (input.length <= limit) return input;
  const isChild = (n: SnapshotElementInput) => Boolean(n.frameId && n.frameId !== mainFrameId);
  const framed = input.filter(isChild).length;
  if (!framed) return input.slice(0, limit);
  const own = input.length - framed;
  const framedKept = Math.min(framed, Math.max(Math.min(framed, Math.floor(limit * FRAME_ELEMENT_SHARE)), limit - own));
  const ownKept = Math.min(own, limit - framedKept);
  let ownSeen = 0;
  let framedSeen = 0;
  return input.filter((n) => (isChild(n) ? framedSeen++ < framedKept : ownSeen++ < ownKept));
}

interface StoredDoc {
  scope: RefScope;
  byRef: Map<string, BoundRef>;
  numbers: Map<string, number>;
  next: number;
}

/**
 * Stable ref store bound to (paneId, leaseId, frameId, documentGeneration).
 * Tracks previously issued refs per pane so stale refs return `stale_ref` rather than `unknown_ref`.
 */
export class RefStore {
  private readonly maxRefsPerDocument: number;
  private readonly maxDocuments: number;
  private readonly documents = new Map<string, StoredDoc>();
  // ref -> document generation it was minted in (a ref from an older document is stale_ref).
  private readonly issuedByPane = new Map<string, Map<string, number>>();
  // Ref numbers are pane-wide and never reused, so a new document never reissues an old ref name.
  private readonly nextByPane = new Map<string, number>();
  // Every ref ever bound in a pane keeps its role, name and heading so a stale ref can be re-found.
  private readonly boundByPane = new Map<string, Map<string, BoundRef>>();

  constructor(options: { maxRefsPerDocument?: number; maxDocuments?: number } = {}) {
    this.maxRefsPerDocument = Math.max(1, Math.floor(options.maxRefsPerDocument ?? MAX_REFS_PER_DOCUMENT));
    this.maxDocuments = Math.max(1, Math.floor(options.maxDocuments ?? MAX_DOCUMENTS));
  }

  replace(
    rawScope: RefScope,
    inputNodes: SnapshotElementInput[],
  ): { ok: true; refs: BoundRef[]; truncated: boolean } | { ok: false; error: "invalid_ref_scope" } {
    const scope = normalizeScope(rawScope);
    if (!scope) return { ok: false, error: "invalid_ref_scope" };

    const key = scopeKey(scope);
    const previous = this.documents.get(key);
    const known = previous?.numbers ?? new Map<string, number>();
    let next = Math.max(previous?.next ?? 1, this.nextByPane.get(scope.paneId) ?? 1);
    const seen = new Map<string, number>();
    const numbers = new Map<string, number>();

    let paneIssued = this.issuedByPane.get(scope.paneId);
    if (!paneIssued) {
      paneIssued = new Map<string, number>();
      this.issuedByPane.set(scope.paneId, paneIssued);
    }

    const selected = selectNodes(inputNodes, this.maxRefsPerDocument, scope.frameId);
    const visible: BoundRef[] = selected.map((node) => {
      const identity = nodeIdentity(node, seen);
      let number = known.get(identity);
      if (number === undefined || numbers.has(identity)) {
        number = next;
        next += 1;
      }
      if (!numbers.has(identity)) numbers.set(identity, number);

      const ref = `e${number}`;
      paneIssued.set(ref, scope.documentGeneration);
      const sensitive = isSensitiveTarget(node);
      const role = compactText(node.role || "generic", 80) || "generic";
      const rawName = compactText(node.name || node.label, 300);
      const bound: BoundRef = {
        ref,
        role,
        name: sensitive ? "Sensitive field" : rawName,
        sensitive,
        frameId: compactText(node.frameId || scope.frameId, 160) || scope.frameId,
        paneId: scope.paneId,
        leaseId: scope.leaseId,
        documentGeneration: scope.documentGeneration,
      };
      const backendId = Number(node.backendDOMNodeId);
      if (Number.isInteger(backendId) && backendId > 0) bound.backendDOMNodeId = backendId;
      if (node.tagName) bound.tagName = compactText(node.tagName, 40).toLowerCase();
      if (node.heading) bound.heading = compactText(node.heading, 160);
      if (node.inputType) bound.inputType = compactText(node.inputType, 40).toLowerCase();
      if (node.autocomplete) bound.autocomplete = compactText(node.autocomplete, 120);
      if (node.placeholder) bound.placeholder = compactText(node.placeholder, 200);
      if (node.formAction) bound.formAction = compactText(node.formAction, 300);
      if (node.href) bound.href = node.href;
      if (node.disabled === true) bound.disabled = true;
      if (node.focused === true) bound.focused = true;
      if (node.editable === true) bound.editable = true;
      const value = !sensitive ? compactText(node.value, 300) : "";
      if (!sensitive && (node.value !== undefined ? value !== "" : node.hasValue === true)) bound.hasValue = true;
      if (value) bound.value = value;
      if (node.checked === true || node.checked === false || node.checked === "mixed") bound.checked = node.checked;
      if (node.pressed === true || node.pressed === false || node.pressed === "mixed") bound.pressed = node.pressed;
      if (node.expanded === true || node.expanded === false) bound.expanded = node.expanded;
      if (node.selected === true || node.selected === false) bound.selected = node.selected;
      if (node.box) bound.box = { ...node.box };
      if (node.point) bound.point = { ...node.point };
      return bound;
    });

    let remembered = this.boundByPane.get(scope.paneId);
    if (!remembered) {
      remembered = new Map<string, BoundRef>();
      this.boundByPane.set(scope.paneId, remembered);
    }
    for (const r of visible) {
      remembered.delete(r.ref);
      remembered.set(r.ref, { ...r });
    }
    while (remembered.size > MAX_REMEMBERED_REFS_PER_PANE) {
      const oldest = remembered.keys().next().value;
      if (oldest === undefined) break;
      remembered.delete(oldest);
    }

    const byRef = new Map<string, BoundRef>(visible.map((r) => [r.ref, r]));
    this.documents.delete(key);
    this.documents.set(key, { scope, byRef, numbers, next });
    this.nextByPane.set(scope.paneId, next);
    while (this.documents.size > this.maxDocuments) {
      const oldest = this.documents.keys().next().value;
      if (oldest !== undefined) this.documents.delete(oldest);
    }

    return {
      ok: true,
      refs: visible.map((r) => ({ ...r })),
      truncated: inputNodes.length > this.maxRefsPerDocument,
    };
  }

  /** The binding a ref had when it was issued in this pane, even after the document changed (null if never issued). */
  lookupBound(paneId: string, rawRef: string): BoundRef | null {
    const found = this.boundByPane.get(paneId)?.get(normalizeRef(rawRef));
    return found ? { ...found } : null;
  }

  /** Every element bound in the document of this scope (not only the ones the rendered snapshot kept). */
  list(rawScope: RefScope): BoundRef[] {
    const scope = normalizeScope(rawScope);
    if (!scope) return [];
    const doc = this.documents.get(scopeKey(scope));
    return doc ? Array.from(doc.byRef.values(), (r) => ({ ...r })) : [];
  }

  resolve(rawScope: RefScope, rawRef: string): RefResolveResult {
    const ref = compactText(normalizeRef(rawRef), 32);
    if (!REF_FORMAT_RE.test(ref)) {
      return { ok: false, error: "invalid_ref" };
    }
    const scope = normalizeScope(rawScope);
    if (!scope) {
      return { ok: false, error: "stale_ref" };
    }

    const issued = this.issuedByPane.get(scope.paneId);
    const doc = this.documents.get(scopeKey(scope));
    if (!doc) {
      return issued?.has(ref) ? { ok: false, error: "stale_ref" } : { ok: false, error: "unknown_ref" };
    }
    const target = doc.byRef.get(ref);
    if (!target) {
      return issued?.has(ref) ? { ok: false, error: "stale_ref" } : { ok: false, error: "unknown_ref" };
    }
    // Document-bound: a ref minted in an older document generation never resolves on the current one.
    const mintedIn = issued?.get(ref);
    if (target.documentGeneration !== scope.documentGeneration || (mintedIn !== undefined && mintedIn !== scope.documentGeneration)) {
      return { ok: false, error: "stale_ref" };
    }
    return { ok: true, target: { ...target } };
  }

  invalidatePane(paneId: string): number {
    let removed = 0;
    for (const [key, doc] of this.documents) {
      if (doc.scope.paneId !== paneId) continue;
      this.documents.delete(key);
      removed += 1;
    }
    return removed;
  }

  invalidateLease(paneId: string, leaseId: string): number {
    let removed = 0;
    for (const [key, doc] of this.documents) {
      if (doc.scope.paneId === paneId && doc.scope.leaseId === leaseId) {
        this.documents.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  invalidateDocument(paneId: string, documentGeneration?: number): number {
    let removed = 0;
    for (const [key, doc] of this.documents) {
      if (doc.scope.paneId !== paneId) continue;
      if (documentGeneration !== undefined && doc.scope.documentGeneration !== documentGeneration) continue;
      this.documents.delete(key);
      removed += 1;
    }
    return removed;
  }

  clear(): void {
    this.documents.clear();
    this.issuedByPane.clear();
    this.boundByPane.clear();
  }
}

function clipped(value: unknown, limit: number): string {
  const text = compactText(value, limit + 1);
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function redactedLine(value: unknown, limit: number): string {
  return clipped(redactSensitiveText(compactText(value, limit * 4)), limit);
}

function elementFlags(node: BoundRef): string[] {
  const flags: string[] = [];
  if (node.disabled === true) flags.push("disabled");
  if (node.checked === true) flags.push("checked");
  if (node.pressed === true) flags.push("pressed");
  else if (node.pressed === false) flags.push("not pressed");
  if (node.checked === "mixed" || node.pressed === "mixed") flags.push("mixed");
  if (node.expanded === true) flags.push("expanded");
  else if (node.expanded === false) flags.push("collapsed");
  if (node.selected === true) flags.push("selected");
  if (node.focused === true) flags.push("focused");
  if (!node.sensitive) {
    const val = node.value ? redactedLine(node.value, VALUE_SHOW_MAX) : "";
    if (val) flags.push(`value "${val.replace(/"/g, '\\"')}"`);
    else if (node.hasValue === true && node.value === undefined) flags.push("has value");
  }
  return flags;
}

function elementLine(node: BoundRef): string {
  const name = node.sensitive ? "Sensitive field" : redactedLine(node.name, NAME_MAX_CHARS);
  const flags = elementFlags(node);
  return [
    `[${compactText(node.ref, 32)}]`,
    compactText(node.role || "generic", 40),
    name ? `"${name.replace(/"/g, '\\"')}"` : "",
    flags.length ? `(${flags.join(", ")})` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function headingLines(headings: SnapshotHeading[], budget: number): string[] {
  const lines: string[] = [];
  let used = 0;
  let previous = "";
  for (const h of headings) {
    if (lines.length >= HEADINGS_MAX_COUNT) break;
    const name = redactedLine(h?.name, HEADING_MAX_CHARS);
    if (!name || name === previous) continue;
    const line = `## ${name}`;
    if (used + line.length + 1 > budget) break;
    lines.push(line);
    used += line.length + 1;
    previous = name;
  }
  return lines;
}

function excerptText(
  text: string,
  skip: Set<string>,
  budget: number,
  lineLimit: number,
): { text: string; cut: boolean } {
  if (budget < 40) return { text: "", cut: Boolean(compactText(text, 1)) };
  const lines = redactSensitiveText(String(text || ""))
    .split(/\r?\n/)
    .map((l) => compactText(l, lineLimit))
    .filter((l) => l && !skip.has(l.toLowerCase()));
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length + 1 > budget) {
      const room = budget - used - 1;
      if (room >= 40) kept.push(`${line.slice(0, room - 1)}…`);
      return { text: kept.join("\n"), cut: true };
    }
    kept.push(line);
    used += line.length + 1;
  }
  return { text: kept.join("\n"), cut: false };
}

/**
 * A link's target as the exploring guard needs it: the absolute http(s) address, trimmed, with secrets in the query
 * removed. Anything else (javascript:, mailto:, an address with a password in it, or a relative one with no page to resolve
 * against) is dropped, so a ref either carries a real address or none.
 */
export function linkTarget(raw: string | undefined, base: string): string | undefined {
  const t = String(raw ?? "").trim();
  if (!t) return undefined;
  let u: URL;
  try {
    u = new URL(t, base || undefined);
  } catch {
    return undefined;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
  if (u.username || u.password) return undefined;
  u.hash = "";
  const out = u.href.length > 600 ? u.origin + u.pathname : u.href;
  return redactSensitiveText(out);
}

export function sanitizePageUrl(value: string): string {
  const raw = compactText(value, 2_000);
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) {
      return `${parsed.origin}/(omitted by privacy guard)`;
    }
  } catch {
    // Non-URL strings still undergo secret redaction.
  }
  return redactSensitiveText(raw);
}

/**
 * Renders an accessibility + text snapshot within the chosen budget (6k/12k/15k/60k chars)
 * and fences all page content inside `<untrusted source="pane">...</untrusted>`.
 */
export function renderSnapshot(
  raw: RawSnapshotData,
  mintedRefs: BoundRef[],
  scope: RefScope,
  options: { budget?: SnapshotBudgetKind; maxChars?: number; full?: boolean; truncated?: boolean } = {},
): SnapshotResult {
  const full = options.full === true;
  const rawLimit =
    options.maxChars ??
    SNAPSHOT_BUDGETS[options.budget ?? (full ? "full" : "snapshot")];
  const totalLimit = Math.max(MIN_VIEW_CHARS, Math.floor(rawLimit));
  // Reserve space for the `<untrusted source="pane">` fence so final `text.length <= totalLimit`.
  const innerLimit = Math.max(200, totalLimit - UNTRUSTED_PANE_OVERHEAD);

  const elementCount = Math.max(mintedRefs.length, Math.floor(Number(raw.element_count ?? mintedRefs.length)) || 0);
  const sectionReserve = Math.min(SECTION_RESERVE_MAX, Math.floor(innerLimit * SECTION_RESERVE_FRACTION));
  const elementBudget = Math.max(120, innerLimit - sectionReserve - HINT_RESERVE_CHARS);

  const own = mintedRefs.filter((n) => n.frameId === scope.frameId);
  const framed = mintedRefs.filter((n) => n.frameId !== scope.frameId);
  const framedLines = framed.map(elementLine);
  const framedWanted = framedLines.reduce((sum, l) => sum + l.length + 1, 0);
  const framedReserve = Math.min(framedWanted, Math.floor(elementBudget * FRAME_ELEMENT_SHARE));

  const shown: string[] = [];
  const refs: RenderedRef[] = [];
  let used = 0;

  const pushNode = (node: BoundRef, line: string, budget: number): boolean => {
    if (used + line.length + 1 > budget) return false;
    shown.push(line);
    const renderedName = node.sensitive ? "Sensitive field" : redactedLine(node.name, NAME_MAX_CHARS);
    const entry: RenderedRef = {
      ref: node.ref,
      role: node.role,
      name: renderedName,
      ...(node.sensitive ? { sensitive: true } : {}),
      ...(node.frameId !== scope.frameId ? { frameId: node.frameId } : {}),
      ...(node.href && !node.sensitive ? { href: node.href } : {}),
      ...(node.checked !== undefined ? { checked: node.checked } : {}),
      ...(node.pressed !== undefined ? { pressed: node.pressed } : {}),
      ...(node.expanded !== undefined ? { expanded: node.expanded } : {}),
      ...(node.selected !== undefined ? { selected: node.selected } : {}),
      ...(node.box ? { box: node.box } : {}),
      ...(node.point ? { point: node.point } : {}),
    };
    refs.push(entry);
    used += line.length + 1;
    return true;
  };

  for (const node of own) {
    if (!pushNode(node, elementLine(node), elementBudget - framedReserve)) break;
  }
  for (let i = 0; i < framed.length; i += 1) {
    if (!pushNode(framed[i]!, framedLines[i]!, elementBudget)) break;
  }

  const omitted = elementCount - shown.length;
  const hint =
    omitted > 0
      ? `… ${omitted} more element${omitted === 1 ? "" : "s"} — ${full ? "scroll to reveal more" : "scroll or take snapshot with full=true"}`
      : "";
  const unplaced = Math.max(0, Math.floor(Number(raw.unplaced ?? 0)) || 0);
  // A busy page (a map drawing thousands of items) answered too slowly to place every element: say so, plainly, once
  const busy = unplaced > 0 ? `(the page was busy: ${unplaced} of ${elementCount} element${elementCount === 1 ? "" : "s"} could not be placed in time and are listed without checking they are on screen)` : "";
  const elementBlock = shown.length
    ? [...(busy ? [busy] : []), ...shown, ...(hint ? [hint] : [])].join("\n")
    : [busy, hint].filter(Boolean).join("\n") || "(no interactive elements)";

  const remaining = Math.max(0, innerLimit - elementBlock.length - 4);
  const headingBudget = Math.min(HEADINGS_MAX_CHARS, Math.floor(remaining * HEADINGS_FRACTION));
  const headings = headingLines(raw.headings ?? [], headingBudget);
  const headingChars = headings.reduce((sum, l) => sum + l.length + 1, 0);

  const skip = new Set([
    ...refs.map((r) => r.name.toLowerCase()),
    ...headings.map((h) => h.slice(3).toLowerCase()),
  ]);

  const excerptBudget = full
    ? Math.max(0, remaining - headingChars)
    : Math.min(Math.max(0, remaining - headingChars), Math.max(MIN_VIEW_CHARS, Math.floor(innerLimit * EXCERPT_FRACTION)));
  const lineLimit = full ? FULL_EXCERPT_LINE_MAX_CHARS : EXCERPT_LINE_MAX_CHARS;

  const frameSource = typeof raw.frameText === "string" ? raw.frameText : "";
  const frameLen = frameSource ? compactText(frameSource, excerptBudget + 1).length : 0;
  const frameReserve = frameSource
    ? Math.min(frameLen + FRAME_SECTION_OVERHEAD, Math.floor(excerptBudget * FRAME_TEXT_SHARE))
    : 0;
  const excerpt = excerptText(raw.text || "", skip, excerptBudget - frameReserve, lineLimit);
  const frameRoom = excerptBudget - excerpt.text.length - FRAME_SECTION_OVERHEAD;
  const frameExcerpt = frameSource
    ? excerptText(frameSource, skip, frameRoom >= frameLen ? Math.max(frameRoom, 40) : frameRoom, lineLimit)
    : { text: "", cut: false };

  let innerText = [
    elementBlock,
    headings.join("\n"),
    excerpt.text,
    frameExcerpt.text ? `${FRAME_TEXT_HEADER}\n${frameExcerpt.text}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  let truncated =
    omitted > 0 || excerpt.cut || frameExcerpt.cut || raw.truncated === true || options.truncated === true;

  // Escape any untrusted fence tags BEFORE clipping so escaping cannot push text past totalLimit.
  innerText = escapeUntrustedFence(innerText);
  if (innerText.length > innerLimit) {
    innerText = `${innerText.slice(0, Math.max(0, innerLimit - 1))}…`;
    // Ensure clipping cannot leave an unescaped `<untrusted` sequence; already escaped before slice.
    truncated = true;
  }

  return {
    url: sanitizePageUrl(raw.url),
    title: escapeUntrustedFence(redactSensitiveText(compactText(raw.title, 500))),
    untrusted: true,
    text: fenceUntrustedPageText(innerText),
    refs,
    truncated,
    element_count: elementCount,
    viewport: raw.viewport,
    scope,
    ...(unplaced > 0 ? { partial: true } : {}),
  };
}

// --- CDP AX Tree + DOM.getBoxModel collector ---

interface CdpAxValue {
  type?: string;
  value?: unknown;
}

interface CdpAxProperty {
  name?: string;
  value?: CdpAxValue;
}

export interface CdpAxNode {
  nodeId: string;
  ignored?: boolean;
  role?: CdpAxValue;
  name?: CdpAxValue;
  value?: CdpAxValue;
  properties?: CdpAxProperty[];
  childIds?: string[];
  backendDOMNodeId?: number;
  frameId?: string;
}

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem",
  "gridcell",
  "clickable", // not an ARIA role: a div/span with cursor:pointer, a click handler or tabindex (R25)
]);

const NON_INTERACTIVE_ROLES = new Set([
  "rootwebarea",
  "webarea",
  "generic",
  "none",
  "presentation",
  "statictext",
  "inlinetextbox",
  "linebreak",
  "paragraph",
  "heading",
  "region",
  "main",
  "navigation",
  "banner",
  "contentinfo",
  "list",
  "listitem",
  "table",
  "row",
  "group",
]);

function axProp(node: CdpAxNode, propName: string): unknown {
  const prop = node.properties?.find((p) => p.name === propName);
  return prop?.value?.value;
}

/** An on/off/mixed state (checked, pressed): Chrome sends it as the words "true", "false" and "mixed". */
function axTristate(node: CdpAxNode, propName: string): boolean | "mixed" | undefined {
  const raw = axProp(node, propName);
  if (raw === true || raw === "true") return true;
  if (raw === false || raw === "false") return false;
  return raw === "mixed" ? "mixed" : undefined;
}

function axString(v?: CdpAxValue): string {
  return typeof v?.value === "string" ? v.value : v?.value != null ? String(v.value) : "";
}

function quadToBox(quad: number[]): Box | null {
  if (!Array.isArray(quad) || quad.length < 8) return null;
  const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!];
  const ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!];
  if (!xs.every(Number.isFinite) || !ys.every(Number.isFinite)) return null;
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    x: Math.round(minX * 100) / 100,
    y: Math.round(minY * 100) / 100,
    w: Math.round((maxX - minX) * 100) / 100,
    h: Math.round((maxY - minY) * 100) / 100,
  };
}

function boxInViewport(box: Box, viewport: { w: number; h: number }): boolean {
  if (box.w <= 0 || box.h <= 0) return false;
  return box.x + box.w > 0 && box.y + box.h > 0 && box.x < viewport.w && box.y < viewport.h;
}

function parseAttributes(attrs?: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(attrs)) return out;
  for (let i = 0; i + 1 < attrs.length; i += 2) {
    const k = String(attrs[i] ?? "").toLowerCase();
    const v = String(attrs[i + 1] ?? "");
    if (k) out[k] = v;
  }
  return out;
}

function isInteractiveAxNode(node: CdpAxNode): boolean {
  if (node.ignored) return false;
  const role = axString(node.role).toLowerCase();
  if (INTERACTIVE_ROLES.has(role)) return true;
  if (NON_INTERACTIVE_ROLES.has(role)) return false;
  return axProp(node, "editable") === true || axProp(node, "focusable") === true;
}

export type CdpCaller = Pick<CdpClient | CdpSession, "send">;

const MAX_POINTER_NODES = 40;
const NATIVE_INTERACTIVE_TAGS = new Set(["a", "button", "input", "select", "textarea", "option", "optgroup", "label", "summary", "html", "body", "head", "script", "style"]);

interface DomSnapshotDocument {
  nodes?: {
    parentIndex?: number[];
    nodeType?: number[];
    nodeName?: number[];
    nodeValue?: number[];
    backendNodeId?: number[];
    attributes?: number[][];
    isClickable?: { index?: number[] };
  };
  layout?: { nodeIndex?: number[]; styles?: number[][] };
}

/**
 * Elements a person can click but the accessibility tree does not call interactive (custom div menus):
 * cursor:pointer (outermost only, the cursor is inherited), a click handler (DOMSnapshot isClickable or an
 * onclick attribute) or a tabindex. Needs a visible name; skips native controls and containers of AX controls.
 * Best effort: a browser without DOMSnapshot gives none.
 */
export async function findPointerNodes(cdp: CdpCaller, axBackendIds: Set<number>, callOpts: { timeoutMs?: number; signal?: AbortSignal }): Promise<CdpAxNode[]> {
  let res: DomSnapshotResult | null;
  try {
    res = await cdp.send<DomSnapshotResult>("DOMSnapshot.captureSnapshot", { computedStyles: ["cursor"] }, callOpts);
  } catch {
    return [];
  }
  return pointerNodesOf(res, axBackendIds);
}

interface DomSnapshotResult {
  documents?: DomSnapshotDocument[];
  strings?: string[];
}

/** The elements under a <canvas> (the drawn map's own fallback content): never controls the agent can name or click. */
function underCanvas(parent: number[], tagOf: (i: number) => string): Set<number> {
  const out = new Set<number>();
  for (let i = 0; i < parent.length; i += 1) {
    for (let p = parent[i] ?? -1, guard = 0; p >= 0 && guard < 64; p = parent[p] ?? -1, guard += 1) {
      if (tagOf(p) === "canvas") {
        out.add(i);
        break;
      }
    }
  }
  return out;
}

/** The pointer-only elements of one DOMSnapshot answer (see findPointerNodes). */
export function pointerNodesOf(res: DomSnapshotResult | null | undefined, axBackendIds: Set<number>): CdpAxNode[] {
  const strings = Array.isArray(res?.strings) ? res!.strings! : [];
  const str = (i: number | undefined): string => (typeof i === "number" && i >= 0 ? strings[i] ?? "" : "");
  const out: CdpAxNode[] = [];
  for (const doc of res?.documents ?? []) {
    const nodes = doc.nodes;
    const parent = nodes?.parentIndex ?? [];
    const types = nodes?.nodeType ?? [];
    const backend = nodes?.backendNodeId ?? [];
    if (!nodes || !backend.length) continue;
    const cursorOf = new Map<number, string>();
    const layoutNodes = doc.layout?.nodeIndex ?? [];
    const styles = doc.layout?.styles ?? [];
    layoutNodes.forEach((nodeIdx, i) => cursorOf.set(nodeIdx, str(styles[i]?.[0])));
    const clickable = new Set(nodes.isClickable?.index ?? []);
    const attrsOf = (i: number): Record<string, string> => {
      const out: Record<string, string> = {};
      const a = nodes.attributes?.[i] ?? [];
      for (let k = 0; k + 1 < a.length; k += 2) out[str(a[k]).toLowerCase()] = str(a[k + 1]);
      return out;
    };
    const tagOf = (i: number): string => str(nodes.nodeName?.[i]).toLowerCase();
    // A map drawn on a canvas is pictures, not controls: nothing inside a <canvas> is listed
    const canvased = underCanvas(parent, tagOf);
    // Ancestors of real AX controls: a wrapper around a button is not a second control.
    const holdsControl = new Set<number>();
    backend.forEach((bid, i) => {
      if (!axBackendIds.has(bid)) return;
      for (let p = parent[i] ?? -1, guard = 0; p >= 0 && guard < 64; p = parent[p] ?? -1, guard += 1) holdsControl.add(p);
    });
    const picked = new Map<number, { attrs: Record<string, string>; text: string[] }>();
    for (let i = 0; i < backend.length; i += 1) {
      if (types[i] !== 1 || axBackendIds.has(backend[i]!)) continue;
      const tag = tagOf(i);
      if (!tag || NATIVE_INTERACTIVE_TAGS.has(tag) || tag === "canvas" || tag.startsWith("#") || holdsControl.has(i) || canvased.has(i)) continue;
      const attrs = attrsOf(i);
      const pointer = cursorOf.get(i) === "pointer";
      const parentPointer = (parent[i] ?? -1) >= 0 && cursorOf.get(parent[i]!) === "pointer";
      const tabindex = attrs.tabindex !== undefined && attrs.tabindex.trim() !== "" && attrs.tabindex.trim() !== "-1";
      if (attrs.onclick !== undefined || clickable.has(i) || tabindex || (pointer && !parentPointer)) {
        picked.set(i, { attrs, text: [] });
      }
    }
    if (!picked.size) continue;
    for (let i = 0; i < backend.length; i += 1) {
      if (types[i] !== 3) continue;
      const value = str(nodes.nodeValue?.[i]).trim();
      if (!value) continue;
      for (let p = parent[i] ?? -1, guard = 0; p >= 0 && guard < 8; p = parent[p] ?? -1, guard += 1) {
        picked.get(p)?.text.push(value);
      }
    }
    for (const [i, info] of picked) {
      const name = compactText(info.attrs["aria-label"] || info.attrs.title || info.text.join(" "), 120);
      if (!name) continue;
      out.push({ nodeId: `ptr-${backend[i]}`, role: { value: "clickable" }, name: { value: name }, backendDOMNodeId: backend[i] });
      if (out.length >= MAX_POINTER_NODES) return out;
    }
  }
  return out;
}

/** Each element's tag and attributes from the one DOMSnapshot answer, so the read asks no DOM.describeNode per element. */
function elementFacts(res: DomSnapshotResult | null | undefined): Map<number, { tag: string; attrs: Record<string, string> }> {
  const out = new Map<number, { tag: string; attrs: Record<string, string> }>();
  const strings = Array.isArray(res?.strings) ? res!.strings! : [];
  const str = (i: number | undefined): string => (typeof i === "number" && i >= 0 ? strings[i] ?? "" : "");
  for (const doc of res?.documents ?? []) {
    const nodes = doc.nodes;
    const backend = nodes?.backendNodeId ?? [];
    for (let i = 0; i < backend.length; i += 1) {
      if (nodes?.nodeType?.[i] !== 1) continue;
      const tag = str(nodes.nodeName?.[i]).toLowerCase();
      if (!tag) continue;
      const a = nodes.attributes?.[i] ?? [];
      const attrs: Record<string, string> = {};
      for (let k = 0; k + 1 < a.length; k += 2) {
        const key = str(a[k]).toLowerCase();
        if (key) attrs[key] = str(a[k + 1]);
      }
      out.set(backend[i]!, { tag, attrs });
    }
  }
  return out;
}

/**
 * The longest one page read spends placing its elements (ms, from the start of the read). On a busy page (a map drawing 11.6K aircraft)
 * each DOM answer waits for the page's next frame; past this the elements not yet placed are listed without a position and the read says so.
 * Kept under the step check's 4 s cap (mission runner CHECK_CAP_MS) so that check reads the same page the agent does.
 */
export const SNAPSHOT_DEADLINE_MS = 2_500;
/** Element look-ups (DOM.getBoxModel, and DOM.describeNode when the DOM snapshot has no facts) in flight at once. */
export const SNAPSHOT_LOOKUPS_IN_FLIGHT = 8;

export interface CaptureSnapshotOptions {
  cdp: CdpCaller;
  refs: RefStore;
  scope: RefScope;
  budget?: SnapshotBudgetKind;
  maxChars?: number;
  full?: boolean;
  url?: string;
  title?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Time for placing the elements (default SNAPSHOT_DEADLINE_MS); the read then returns what it has. */
  deadlineMs?: number;
}

/** What one read of the page collected, before refs are minted and the text is rendered (two callers may share it). */
export interface CollectedSnapshot {
  url: string;
  title: string;
  viewport: { w: number; h: number };
  candidates: SnapshotElementInput[];
  headings: SnapshotHeading[];
  textLines: string[];
  frameTextLines: string[];
  /** Elements listed without a position because the page did not answer in time. */
  unplaced: number;
}

const isLate = (err: unknown): boolean => {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "timeout" || code === "aborted";
};

/**
 * Collects the page over CDP: `Accessibility.getFullAXTree` (with the layout metrics, the frame tree and one `DOMSnapshot.captureSnapshot`,
 * asked together), then each interactive element's box (`DOM.getBoxModel`) with up to SNAPSHOT_LOOKUPS_IN_FLIGHT look-ups at once, until
 * the deadline. An element not placed in time is still listed (no box, not filtered to the viewport) and counted in `unplaced`.
 */
export async function collectSnapshot(options: Omit<CaptureSnapshotOptions, "refs" | "budget" | "maxChars">): Promise<CollectedSnapshot> {
  const { cdp, scope, full = false, timeoutMs, signal } = options;
  const started = Date.now();
  const deadline = started + Math.max(1, Math.floor(options.deadlineMs ?? SNAPSHOT_DEADLINE_MS));
  const left = (): number => deadline - Date.now();
  const callOpts = { ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(signal ? { signal } : {}) };
  // a look-up never outlives the read's deadline (nor its own time limit)
  const boundedOpts = () => ({ timeoutMs: Math.max(1, Math.min(timeoutMs ?? Number.MAX_SAFE_INTEGER, left())), ...(signal ? { signal } : {}) });

  // A Flutter web app paints its own buttons; turn its semantics tree on first so they show up here with names.
  await ensureFlutterSemantics((method, params) => cdp.send(method, params ?? {}, callOpts), cdp);

  const [axRes, metricsRes, frameTreeRes, domSnap] = await Promise.all([
    cdp.send<{ nodes?: CdpAxNode[] }>("Accessibility.getFullAXTree", {}, callOpts),
    cdp
      .send<{
        cssLayoutViewport?: { clientWidth?: number; clientHeight?: number };
        layoutViewport?: { clientWidth?: number; clientHeight?: number };
        cssVisualViewport?: { clientWidth?: number; clientHeight?: number };
        visualViewport?: { clientWidth?: number; clientHeight?: number };
      }>("Page.getLayoutMetrics", {}, callOpts)
      .catch(() => null),
    cdp
      .send<{ frameTree?: { frame?: { id?: string; url?: string; name?: string } } }>("Page.getFrameTree", {}, callOpts)
      .catch(() => null),
    // Asked with the tree, not after it: pointer-only elements and every element's tag and attributes come from this one answer
    cdp.send<DomSnapshotResult>("DOMSnapshot.captureSnapshot", { computedStyles: ["cursor"] }, boundedOpts()).catch(() => null),
  ]);

  const lv = metricsRes?.cssLayoutViewport ?? metricsRes?.layoutViewport ?? metricsRes?.cssVisualViewport ?? metricsRes?.visualViewport;
  const viewport = {
    w: Number(lv?.clientWidth) > 0 ? Number(lv!.clientWidth) : 1280,
    h: Number(lv?.clientHeight) > 0 ? Number(lv!.clientHeight) : 720,
  };

  const axNodes = Array.isArray(axRes?.nodes) ? axRes.nodes : [];
  const rootNode = axNodes.find((n) => {
    const r = axString(n.role).toLowerCase();
    return r === "rootwebarea" || r === "webarea";
  });

  const url = options.url ?? (typeof axProp(rootNode ?? ({ nodeId: "" } as CdpAxNode), "url") === "string"
    ? String(axProp(rootNode!, "url"))
    : frameTreeRes?.frameTree?.frame?.url ?? "");
  const title = options.title ?? (rootNode ? axString(rootNode.name) : "");

  const headings: SnapshotHeading[] = [];
  const textLines: string[] = [];
  const frameTextLines: string[] = [];
  const candidates: SnapshotElementInput[] = [];

  const axBackendIds = new Set<number>();
  for (const n of axNodes) if (!n.ignored && isInteractiveAxNode(n) && typeof n.backendDOMNodeId === "number") axBackendIds.add(n.backendDOMNodeId);
  const pointerNodes = pointerNodesOf(domSnap, axBackendIds);
  const facts = elementFacts(domSnap);
  const all = [...axNodes, ...pointerNodes];

  // Every element's box, up to SNAPSHOT_LOOKUPS_IN_FLIGHT at a time (one by one, each answer waited for a frame of a busy page), until the deadline
  type Looked = { box?: Box; noBox?: true; late?: true; desc?: { nodeName?: string; attributes?: string[] } | null };
  const looked = new Map<number, Looked>();
  const ids = [...new Set(all.filter((n) => !n.ignored && isInteractiveAxNode(n) && typeof n.backendDOMNodeId === "number" && n.backendDOMNodeId > 0).map((n) => n.backendDOMNodeId!))];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < ids.length) {
      if (left() <= 0 || signal?.aborted) return;
      const backendNodeId = ids[next++]!;
      const bm = await cdp
        .send<{ model?: { border?: number[]; content?: number[] } }>("DOM.getBoxModel", { backendNodeId }, boundedOpts())
        .then((r) => ({ r }), (err: unknown) => ({ err }));
      if ("err" in bm) {
        looked.set(backendNodeId, isLate(bm.err) ? { late: true } : { noBox: true });
        if (!full || isLate(bm.err)) continue;
      }
      const quad = "r" in bm ? (bm.r?.model?.border ?? bm.r?.model?.content) : undefined;
      const box = quad ? quadToBox(quad) ?? undefined : undefined;
      const shown = full ? !box || (box.w > 0 && box.h > 0) : !!box && boxInViewport(box, viewport);
      // the tag and attributes of a listed element: from the DOM snapshot, else asked (only for an element that is listed)
      const desc = shown && !facts.has(backendNodeId) && left() > 0
        ? await cdp.send<{ node?: { nodeName?: string; attributes?: string[] } }>("DOM.describeNode", { backendNodeId }, boundedOpts()).then((r) => r?.node ?? null, () => null)
        : null;
      looked.set(backendNodeId, "err" in bm ? { noBox: true, desc } : box ? { box, desc } : { desc });
    }
  };
  await Promise.all(Array.from({ length: Math.min(SNAPSHOT_LOOKUPS_IN_FLIGHT, ids.length) }, () => worker()));
  let unplaced = 0;

  let lastHeading = "";
  for (const node of all) {
    if (node.ignored) continue;
    const role = axString(node.role);
    const roleLower = role.toLowerCase();
    const name = axString(node.name);
    const frameId = compactText(node.frameId || scope.frameId, 160) || scope.frameId;

    if (roleLower === "heading") {
      if (name) lastHeading = name;
      if (name) {
        const level = Number(axProp(node, "level"));
        headings.push({ ...(Number.isFinite(level) ? { level } : {}), name });
      }
      continue;
    }

    if (roleLower === "statictext") {
      if (name) {
        if (frameId !== scope.frameId) frameTextLines.push(name);
        else textLines.push(name);
      }
      continue;
    }

    if (!isInteractiveAxNode(node)) continue;

    let box: Box | undefined;
    let point: Point | undefined;
    const backendNodeId = typeof node.backendDOMNodeId === "number" ? node.backendDOMNodeId : undefined;
    let placedInTime = true;
    let desc: { nodeName?: string; attributes?: string[] } | null | undefined;

    if (backendNodeId !== undefined && backendNodeId > 0) {
      const got = looked.get(backendNodeId);
      desc = got?.desc;
      if (!got || got.late) {
        // The page did not answer in time: listed without a position, never dropped
        placedInTime = false;
      } else if (got.noBox) {
        // Node has no layout box (hidden/detached): skip in viewport-only mode.
        if (!full) continue;
      } else if (got.box) {
        box = got.box;
        point = {
          x: Math.round((got.box.x + got.box.w / 2) * 100) / 100,
          y: Math.round((got.box.y + got.box.h / 2) * 100) / 100,
        };
      }
    }

    if (placedInTime) {
      if (!full) {
        if (!box || !boxInViewport(box, viewport)) continue;
      } else if (box && (box.w <= 0 || box.h <= 0)) {
        continue;
      }
    } else {
      unplaced += 1;
    }

    let inputType = typeof axProp(node, "inputType") === "string" ? String(axProp(node, "inputType")) : undefined;
    let autocomplete = typeof axProp(node, "autocomplete") === "string" ? String(axProp(node, "autocomplete")) : undefined;
    let placeholder = typeof axProp(node, "placeholder") === "string" ? String(axProp(node, "placeholder")) : undefined;
    let formAction: string | undefined;
    let href: string | undefined;
    let tagName: string | undefined;

    const known = backendNodeId !== undefined ? facts.get(backendNodeId) : undefined;
    const fact = known ?? (desc?.nodeName ? { tag: desc.nodeName.toLowerCase(), attrs: parseAttributes(desc.attributes) } : undefined);
    if (fact) {
      tagName = fact.tag;
      const attrs = fact.attrs;
      if (!inputType && attrs.type) inputType = attrs.type;
      if (!autocomplete && attrs.autocomplete) autocomplete = attrs.autocomplete;
      if (!placeholder && attrs.placeholder) placeholder = attrs.placeholder;
      if (attrs.formaction) formAction = attrs.formaction;
      // a link in another frame resolves against that frame's own page, which is not known here: only an absolute address counts
      if ((tagName === "a" || tagName === "area") && attrs.href) href = linkTarget(attrs.href, frameId === scope.frameId ? url : "");
    }

    const axVal = compactText(axString(node.value), 300);
    const hasValue = Boolean(axVal) || axProp(node, "hasValue") === true;
    const disabled = axProp(node, "disabled") === true;
    const focused = axProp(node, "focused") === true;
    const editable = axProp(node, "editable") === true || roleLower === "textbox" || roleLower === "searchbox";
    const checked = axTristate(node, "checked");
    const pressed = axTristate(node, "pressed");
    const expandedRaw = axProp(node, "expanded");
    const expanded = typeof expandedRaw === "boolean" ? expandedRaw : undefined;
    const selectedRaw = axProp(node, "selected");
    const selected = typeof selectedRaw === "boolean" ? selectedRaw : undefined;

    candidates.push({
      backendDOMNodeId: backendNodeId,
      frameId,
      role: roleLower || "generic",
      name,
      tagName,
      ...(lastHeading && roleLower !== "clickable" ? { heading: lastHeading } : {}),
      inputType,
      autocomplete,
      placeholder,
      formAction,
      ...(href ? { href } : {}),
      disabled,
      focused,
      editable,
      hasValue,
      ...(axVal ? { value: axVal } : {}),
      checked,
      pressed,
      expanded,
      selected,
      box,
      point,
    });
  }

  return { url, title, viewport, candidates, headings, textLines, frameTextLines, unplaced };
}

/** Mints the refs of a collected read and renders it within the budget. */
export function renderCollected(
  c: CollectedSnapshot,
  options: { refs: RefStore; scope: RefScope; budget?: SnapshotBudgetKind; maxChars?: number; full?: boolean },
): SnapshotResult {
  const full = options.full === true;
  const minted = options.refs.replace(options.scope, c.candidates);
  if (!minted.ok) {
    throw new Error(`Ref binding failed: ${minted.error}`);
  }
  const budgetKind: SnapshotBudgetKind = options.budget ?? (full ? "full" : "snapshot");
  return renderSnapshot(
    {
      url: c.url,
      title: c.title,
      viewport: c.viewport,
      nodes: c.candidates,
      headings: c.headings,
      text: c.textLines.join("\n"),
      frameText: c.frameTextLines.join("\n"),
      element_count: c.candidates.length,
      truncated: minted.truncated,
      ...(c.unplaced > 0 ? { unplaced: c.unplaced } : {}),
    },
    minted.refs,
    options.scope,
    { budget: budgetKind, maxChars: options.maxChars, full, truncated: minted.truncated },
  );
}

/**
 * Captures an accessibility snapshot over CDP (`Accessibility.getFullAXTree` + `DOM.getBoxModel`),
 * filters interactive elements to the viewport by default, binds stable `e<N>` refs, and returns
 * a budget-bounded, untrusted-fenced snapshot. Bounded in time (see collectSnapshot).
 */
export async function captureSnapshot(options: CaptureSnapshotOptions): Promise<SnapshotResult> {
  const collected = await collectSnapshot(options);
  return renderCollected(collected, options);
}
