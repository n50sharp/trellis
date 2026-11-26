// Accessibility snapshot with stable @e<N> refs, 15k default budget, and sensitive-field masking.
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

export class RefStore {
  private byTab = new Map<number, { generation: number; refs: Map<string, BoundRef> }>();

  nextGeneration(tabId: number): number {
    const cur = this.byTab.get(tabId);
    const next = (cur?.generation ?? 0) + 1;
    this.byTab.set(tabId, { generation: next, refs: new Map() });
    return next;
  }

  bind(tabId: number, inputs: SnapshotElementInput[], maxRefs = 250): { generation: number; refs: BoundRef[] } {
    const generation = this.nextGeneration(tabId);
    const map = this.byTab.get(tabId)!.refs;
    const list: BoundRef[] = [];
    for (const node of inputs.slice(0, maxRefs)) {
      const ref = `@e${list.length + 1}`;
      const sensitive = isSensitiveTarget(node);
      const bound: BoundRef = {
        ref,
        role: compactText(node.role || "generic", 80),
        name: sensitive ? "Sensitive field" : compactText(node.name || node.label, 300),
        sensitive,
        tabId,
        documentGeneration: generation,
        ...(typeof node.backendDOMNodeId === "number" && node.backendDOMNodeId > 0
          ? { backendDOMNodeId: node.backendDOMNodeId }
          : {}),
        ...(node.disabled === true ? { disabled: true } : {}),
        ...(node.focused === true ? { focused: true } : {}),
        ...(node.editable === true ? { editable: true } : {}),
        ...(node.hasValue === true ? { hasValue: true } : {}),
        ...(node.checked !== undefined ? { checked: node.checked } : {}),
        ...(node.expanded !== undefined ? { expanded: node.expanded } : {}),
        ...(node.selected === true ? { selected: true } : {}),
      };
      map.set(ref, bound);
      list.push(bound);
    }
    return { generation, refs: list };
  }

  resolve(tabId: number, ref: string): BoundRef | null {
    const entry = this.byTab.get(tabId);
    if (!entry) return null;
    return entry.refs.get(ref) ?? null;
  }

  clearTab(tabId: number): void {
    this.byTab.delete(tabId);
  }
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
}): RenderedSnapshot {
  const budget = resolveBudget(input.budget);
  const url = redactSensitiveText(compactText(input.url, 500));
  const title = redactSensitiveText(compactText(input.title, 200));

  const lines: string[] = [`Page: ${title || "(untitled)"}`, `URL: ${url}`];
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
  };
}
