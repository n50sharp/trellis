// Accessibility snapshot with stable e<N> refs (one spelling; "@e<N>" and "[e<N>]" are accepted on input), 15k default budget, and sensitive-field masking.
// Adapted from abundantbeing/hermes-browser-extension@d6ba322 (MIT)
// (browser-control-refs.mjs, browser-control-snapshot-view.mjs).

import { compactText, isSensitiveTarget, redactSensitiveText } from "./sensitive.ts";

export const SNAPSHOT_BUDGETS = {
  turn: 6_000,
  postAction: 12_000,
  snapshot: 15_000,
  full: 60_000,
} as const;

export type SnapshotBudgetKind = keyof typeof SNAPSHOT_BUDGETS;

export interface SnapshotElementInput {
  backendDOMNodeId?: number;
  frameId?: string;
  role: string;
  name: string;
  /** Nearest heading above the element, used to re-find a stale ref (R25). */
  heading?: string;
  label?: string;
  inputType?: string;
  type?: string;
  autocomplete?: string;
  placeholder?: string;
  disabled?: boolean;
  focused?: boolean;
  editable?: boolean;
  hasValue?: boolean;
  checked?: boolean | "mixed";
  expanded?: boolean;
  selected?: boolean;
}

export interface BoundRef {
  ref: string;
  role: string;
  name: string;
  sensitive: boolean;
  heading?: string;
  tabId: number;
  documentGeneration: number;
  backendDOMNodeId?: number;
  disabled?: boolean;
  focused?: boolean;
  editable?: boolean;
  hasValue?: boolean;
  checked?: boolean | "mixed";
  expanded?: boolean;
  selected?: boolean;
}

export interface SnapshotHeading {
  level?: number;
  name: string;
}

export interface RenderedSnapshot {
  url: string;
  title: string;
  text: string;
  refs: BoundRef[];
  truncated: boolean;
  document_generation: number;
  /** Page size in CSS px, the units of x/y clicks. */
  viewport?: { w: number; h: number };
}

/**
 * One spelling for refs: "e29", "@e29", "[e29]" and "[@e29]" name the same element. Returns the canonical
 * lower-case `e<N>` form, or the trimmed input when it is not a ref (the caller rejects it).
 */
export function normalizeRef(raw: unknown): string {
  let ref = typeof raw === "string" ? raw.trim() : "";
  ref = ref.replace(/^\[\s*/, "").replace(/\s*\]$/, "").trim();
  if (ref.startsWith("@")) ref = ref.slice(1).trim();
  return ref.toLowerCase();
}

export function isRefFormat(ref: string): boolean {
  return /^e[1-9]\d*$/.test(ref);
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
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "slider",
  "spinbutton",
  "clickable", // not an ARIA role: a div/span with cursor:pointer, a click handler or tabindex (R25)
]);

export function isInteractiveRole(role: string): boolean {
  return INTERACTIVE_ROLES.has(compactText(role, 60).toLowerCase());
}

export function resolveBudget(budget?: number | SnapshotBudgetKind): number {
  if (typeof budget === "number" && Number.isFinite(budget) && budget > 0) {
    return Math.min(Math.max(500, Math.floor(budget)), SNAPSHOT_BUDGETS.full);
  }
  if (typeof budget === "string" && budget in SNAPSHOT_BUDGETS) {
    return SNAPSHOT_BUDGETS[budget as SnapshotBudgetKind];
  }
  return SNAPSHOT_BUDGETS.snapshot;
}

const MAX_REMEMBERED_REFS = 2_000;

export class RefStore {
  private byTab = new Map<number, { generation: number; refs: Map<string, BoundRef> }>();
  // Numbers are tab-wide and never reused, so an old ref never silently names another element (R25).
  private nextNumber = new Map<number, number>();
  private numberByBackend = new Map<number, Map<number, number>>();
  // Every ref ever bound in a tab: the role, name and heading a stale ref had.
  private remembered = new Map<number, Map<string, BoundRef>>();

  nextGeneration(tabId: number): number {
    const cur = this.byTab.get(tabId);
    const next = (cur?.generation ?? 0) + 1;
    this.byTab.set(tabId, { generation: next, refs: new Map() });
    return next;
  }

  bind(tabId: number, inputs: SnapshotElementInput[], maxRefs = 250): { generation: number; refs: BoundRef[] } {
    const previousNumbers = this.numberByBackend.get(tabId) ?? new Map<number, number>();
    const generation = this.nextGeneration(tabId);
    const map = this.byTab.get(tabId)!.refs;
    const numbers = new Map<number, number>();
    const memory = this.remembered.get(tabId) ?? new Map<string, BoundRef>();
    this.remembered.set(tabId, memory);
    const list: BoundRef[] = [];
    for (const node of inputs.slice(0, maxRefs)) {
      const backendId = typeof node.backendDOMNodeId === "number" && node.backendDOMNodeId > 0 ? node.backendDOMNodeId : undefined;
      let n = backendId !== undefined && !Array.from(numbers.values()).includes(previousNumbers.get(backendId) ?? -1) ? previousNumbers.get(backendId) : undefined;
      if (n === undefined) {
        n = this.nextNumber.get(tabId) ?? 1;
        this.nextNumber.set(tabId, n + 1);
      }
      if (backendId !== undefined) numbers.set(backendId, n);
      const ref = `e${n}`;
      const sensitive = isSensitiveTarget(node);
      const bound: BoundRef = {
        ref,
        role: compactText(node.role || "generic", 80),
        name: sensitive ? "Sensitive field" : compactText(node.name || node.label, 300),
        sensitive,
        ...(node.heading && !sensitive ? { heading: compactText(node.heading, 160) } : {}),
        tabId,
        documentGeneration: generation,
        ...(backendId !== undefined ? { backendDOMNodeId: backendId } : {}),
        ...(node.disabled === true ? { disabled: true } : {}),
        ...(node.focused === true ? { focused: true } : {}),
        ...(node.editable === true ? { editable: true } : {}),
        ...(node.hasValue === true ? { hasValue: true } : {}),
        ...(node.checked !== undefined ? { checked: node.checked } : {}),
        ...(node.expanded !== undefined ? { expanded: node.expanded } : {}),
        ...(node.selected === true ? { selected: true } : {}),
      };
      map.set(ref, bound);
      memory.delete(ref);
      memory.set(ref, bound);
      list.push(bound);
    }
    this.numberByBackend.set(tabId, numbers);
    while (memory.size > MAX_REMEMBERED_REFS) {
      const oldest = memory.keys().next().value;
      if (oldest === undefined) break;
      memory.delete(oldest);
    }
    return { generation, refs: list };
  }

  /** The element a ref names in the current document, or null (any spelling of the ref). */
  resolve(tabId: number, ref: string): BoundRef | null {
    const entry = this.byTab.get(tabId);
    if (!entry) return null;
    return entry.refs.get(normalizeRef(ref)) ?? null;
  }

  /** What a ref named when it was issued, even after the document changed. */
  lookupBound(tabId: number, ref: string): BoundRef | null {
    return this.remembered.get(tabId)?.get(normalizeRef(ref)) ?? null;
  }

  /** Every element bound in the current document (not only the ones the rendered text kept). */
  list(tabId: number): BoundRef[] {
    return Array.from(this.byTab.get(tabId)?.refs.values() ?? []);
  }

  clearTab(tabId: number): void {
    this.byTab.delete(tabId);
    this.nextNumber.delete(tabId);
    this.numberByBackend.delete(tabId);
    this.remembered.delete(tabId);
  }
}

const NATIVE_INTERACTIVE_TAGS = new Set(["a", "button", "input", "select", "textarea", "option", "optgroup", "label", "summary", "html", "body", "head", "script", "style"]);
const MAX_POINTER_NODES = 40;

/**
 * Elements a person can click that the accessibility tree does not call interactive (custom div menus, R25), read from a
 * DOMSnapshot.captureSnapshot answer taken with computedStyles ["cursor"]: cursor:pointer (outermost only, the cursor is
 * inherited), a click handler (isClickable or an onclick attribute) or a tabindex. They need a visible name; native
 * controls, containers of real controls and elements already in `axBackendIds` are skipped.
 */
export function pointerOnlyElements(res: unknown, axBackendIds: Set<number>): Array<{ backendDOMNodeId: number; name: string }> {
  const out: Array<{ backendDOMNodeId: number; name: string }> = [];
  const r = (res ?? {}) as { documents?: unknown[]; strings?: unknown[] };
  const strings = Array.isArray(r.strings) ? r.strings : [];
  const str = (i: unknown): string => (typeof i === "number" && i >= 0 ? String(strings[i] ?? "") : "");
  for (const rawDoc of Array.isArray(r.documents) ? r.documents : []) {
    const doc = (rawDoc ?? {}) as {
      nodes?: { parentIndex?: number[]; nodeType?: number[]; nodeName?: number[]; nodeValue?: number[]; backendNodeId?: number[]; attributes?: number[][]; isClickable?: { index?: number[] } };
      layout?: { nodeIndex?: number[]; styles?: number[][] };
    };
    const nodes = doc.nodes;
    const backend = nodes?.backendNodeId ?? [];
    if (!nodes || !backend.length) continue;
    const parent = nodes.parentIndex ?? [];
    const types = nodes.nodeType ?? [];
    const cursorOf = new Map<number, string>();
    (doc.layout?.nodeIndex ?? []).forEach((nodeIdx, i) => cursorOf.set(nodeIdx, str(doc.layout?.styles?.[i]?.[0])));
    const clickable = new Set(nodes.isClickable?.index ?? []);
    const attrsOf = (i: number): Record<string, string> => {
      const o: Record<string, string> = {};
      const a = nodes.attributes?.[i] ?? [];
      for (let k = 0; k + 1 < a.length; k += 2) o[str(a[k]).toLowerCase()] = str(a[k + 1]);
      return o;
    };
    const holdsControl = new Set<number>();
    backend.forEach((bid, i) => {
      if (!axBackendIds.has(bid)) return;
      for (let p = parent[i] ?? -1, guard = 0; p >= 0 && guard < 64; p = parent[p] ?? -1, guard += 1) holdsControl.add(p);
    });
    const picked = new Map<number, { attrs: Record<string, string>; text: string[] }>();
    for (let i = 0; i < backend.length; i += 1) {
      if (types[i] !== 1 || axBackendIds.has(backend[i]!)) continue;
      const tag = str(nodes.nodeName?.[i]).toLowerCase();
      if (!tag || NATIVE_INTERACTIVE_TAGS.has(tag) || tag.startsWith("#") || holdsControl.has(i)) continue;
      const attrs = attrsOf(i);
      const pointer = cursorOf.get(i) === "pointer";
      const parentPointer = (parent[i] ?? -1) >= 0 && cursorOf.get(parent[i]!) === "pointer";
      const tabindex = attrs.tabindex !== undefined && attrs.tabindex.trim() !== "" && attrs.tabindex.trim() !== "-1";
      if (attrs.onclick !== undefined || clickable.has(i) || tabindex || (pointer && !parentPointer)) picked.set(i, { attrs, text: [] });
    }
    if (!picked.size) continue;
    for (let i = 0; i < backend.length; i += 1) {
      if (types[i] !== 3) continue;
      const value = str(nodes.nodeValue?.[i]).trim();
      if (!value) continue;
      for (let p = parent[i] ?? -1, guard = 0; p >= 0 && guard < 8; p = parent[p] ?? -1, guard += 1) picked.get(p)?.text.push(value);
    }
    for (const [i, info] of picked) {
      const name = compactText(info.attrs["aria-label"] || info.attrs.title || info.text.join(" "), 120);
      if (!name) continue;
      out.push({ backendDOMNodeId: backend[i]!, name });
      if (out.length >= MAX_POINTER_NODES) return out;
    }
  }
  return out;
}

function elementFlags(node: BoundRef): string[] {
  const flags: string[] = [];
  if (node.disabled) flags.push("disabled");
  if (node.checked === true) flags.push("checked");
  else if (node.checked === "mixed") flags.push("mixed");
  if (node.expanded === true) flags.push("expanded");
  else if (node.expanded === false) flags.push("collapsed");
  if (node.selected) flags.push("selected");
  if (node.focused) flags.push("focused");
  if (node.hasValue && !node.sensitive) flags.push("has value");
  return flags;
}

function formatElementLine(node: BoundRef): string {
  const name = node.sensitive ? "Sensitive field" : redactSensitiveText(compactText(node.name, 120));
  const flags = elementFlags(node);
  return [
    `[${node.ref}]`,
    node.role,
    name ? `"${name.replace(/"/g, '\\"')}"` : "",
    flags.length ? `(${flags.join(", ")})` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function renderSnapshot(input: {
  url: string;
  title: string;
  refs: BoundRef[];
  headings?: SnapshotHeading[];
  excerpt?: string;
  budget?: number | SnapshotBudgetKind;
  documentGeneration: number;
  viewport?: { w: number; h: number };
}): RenderedSnapshot {
  const budget = resolveBudget(input.budget);
  const url = redactSensitiveText(compactText(input.url, 500));
  const title = redactSensitiveText(compactText(input.title, 200));

  const lines: string[] = [`Page: ${title || "(untitled)"}`, `URL: ${url}`];
  if (input.viewport) lines.push(`Viewport: ${input.viewport.w}x${input.viewport.h} CSS px (x and y clicks use these units)`);
  const headingList = (input.headings ?? []).slice(0, 40);
  if (headingList.length > 0) {
    lines.push("", "Headings:");
    for (const h of headingList) {
      const n = redactSensitiveText(compactText(h.name, 120));
      if (n) lines.push(`## ${n}`);
    }
  }

  lines.push("", "Interactive elements:");
  const keptRefs: BoundRef[] = [];
  let used = lines.join("\n").length;
  let truncated = false;

  for (const r of input.refs) {
    const line = formatElementLine(r);
    if (used + line.length + 1 > budget - 80) {
      truncated = true;
      break;
    }
    lines.push(line);
    used += line.length + 1;
    keptRefs.push(r);
  }

  const excerpt = redactSensitiveText(String(input.excerpt ?? "").trim());
  if (excerpt && used + 40 < budget) {
    const remaining = budget - used - 24;
    const clipped = excerpt.length > remaining ? `${excerpt.slice(0, Math.max(0, remaining - 1))}…` : excerpt;
    if (clipped) {
      lines.push("", "Text:", clipped);
      if (excerpt.length > remaining) truncated = true;
    }
  }

  let text = lines.join("\n");
  if (text.length > budget) {
    text = `${text.slice(0, budget - 1)}…`;
    truncated = true;
  }

  return {
    url,
    title,
    text,
    refs: keptRefs,
    truncated,
    document_generation: input.documentGeneration,
    ...(input.viewport ? { viewport: input.viewport } : {}),
  };
}
