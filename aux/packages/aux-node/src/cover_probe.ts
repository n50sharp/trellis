// R154: the pane's hit test for a skill replay. Asks the page which element is on top at a click target's point; when it is not the target (found
// by its NODE, never by text: an input's accessible name is not its text) and it sits inside an overlay that does not hold the target, the overlay
// is reported with its text and its named controls (and their points). Nothing is clicked here. Page words never count: only what is on top.
import type { CoverProbe } from "../../mission/src/learn/types.ts";

/**
 * The shared tail of both page-side functions: given `top` (what is on top at the point) and `cover` (the overlay holding it), the facts
 * the replay needs (the overlay's words and text, whether it is an alert, its named controls with their points).
 */
const FACTS = `
  const own = (e) => (e.getAttribute && (e.getAttribute("aria-label") || e.getAttribute("title"))) || "";
  const facts = (top, cover) => {
    const text = (cover.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 600);
    const head = cover.querySelector("h1,h2,h3,[role=heading]");
    const words = (own(cover) || (head && head.innerText) || text.slice(0, 40)).replace(/\\s+/g, " ").trim().slice(0, 60);
    const alert = cover.getAttribute("role") === "alertdialog" || !!cover.querySelector('[role="alertdialog"]') || !!cover.closest('[role="alertdialog"]');
    const modal = cover.getAttribute("aria-modal") === "true" || cover.tagName === "DIALOG";
    let fields = 0, filled = false;
    for (const e of cover.querySelectorAll('input,textarea,select,[contenteditable],[role=textbox],[role=combobox],[role=searchbox]')) {
      const kind = String((e.getAttribute && e.getAttribute("type")) || "text").toLowerCase();
      if (e.tagName === "INPUT" && ["button", "submit", "reset", "image", "checkbox", "radio", "hidden"].includes(kind)) continue;
      if (e.getAttribute && e.getAttribute("contenteditable") === "false") continue;
      fields++;
      if (String(e.value || "").trim() || String(e.getAttribute("contenteditable") !== null ? e.innerText || "" : "").trim()) filled = true;
    }
    const controls = [], names = [];
    for (const e of cover.querySelectorAll('button,[role="button"],a[href],input[type=button],input[type=submit],[tabindex]:not([tabindex="-1"])')) {
      const b = e.getBoundingClientRect();
      if (b.width <= 0 || b.height <= 0) continue;
      const name = (own(e) || e.innerText || e.value || "").replace(/\\s+/g, " ").trim().slice(0, 80);
      if (!name) continue;
      names.push(name);
      if (controls.length < 30) controls.push({ name, x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
    }
    return { by: (own(top) || top.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 60), words, text, alert, modal, fields, filled, controls, names: names.slice(0, 60) };
  };
  const deepTop = (x, y) => {
    let top = document.elementFromPoint(x, y);
    for (let i = 0; i < 8 && top && top.shadowRoot; i++) {
      const n = top.shadowRoot.elementFromPoint(x, y);
      if (!n || n === top) break;
      top = n;
    }
    return top;
  };`;

/**
 * The page-side function for a click target, as source. It is called with the TARGET ELEMENT as `this` (the node the pane's ref is bound to,
 * not a text name: an input's accessibility name is not its text). Returns null (not covered / cannot tell) or the overlay's facts.
 * Covered = the element on top at (x, y) is not the target, does not contain it and is not inside it, and sits in an overlay (a dialog,
 * aria-modal, a big fixed layer) that does not hold the target.
 */
export const COVER_PROBE_FN = `function (x, y) {
  const target = this;
  ${FACTS}
  const top = deepTop(x, y);
  if (!target || !target.contains || !top || top === document.body || top === document.documentElement) return null;
  if (target === top || target.contains(top) || top.contains(target)) return null;
  const body = document.body, root = document.documentElement;
  const vw = window.innerWidth, vh = window.innerHeight;
  const isOverlay = (e) => {
    const role = e.getAttribute && e.getAttribute("role");
    if (role === "dialog" || role === "alertdialog" || e.tagName === "DIALOG" || (e.getAttribute && e.getAttribute("aria-modal") === "true")) return true;
    if (getComputedStyle(e).position !== "fixed") return false;
    const b = e.getBoundingClientRect();
    return b.width * b.height >= vw * vh * 0.2;
  };
  let cover = null;
  for (let e = top; e && e !== body && e !== root; e = e.parentElement) {
    if (e.contains(target)) break; // an ancestor of the target is the page around it, never a cover
    if (isOverlay(e)) cover = e;
  }
  if (!cover) return null;
  return facts(top, cover);
}`;

/**
 * The page-side function for a page step with no target (the runner, before an agent works a page step): only a real dialog counts
 * (role dialog / alertdialog, aria-modal, <dialog>) at the middle of the page; a big fixed layer alone is the app itself.
 */
export const PAGE_COVER_FN = `function () {
  ${FACTS}
  const top = deepTop(Math.round(window.innerWidth / 2), Math.round(window.innerHeight / 2));
  if (!top) return null;
  const cover = top.closest('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog');
  if (!cover) return null;
  return facts(top, cover);
}`;

type Sender = { send(method: string, params?: Record<string, unknown>): Promise<unknown> };

/** Reads the page's answer into a CoverProbe (anything malformed is "not covered"). */
export function parseCover(v: unknown): CoverProbe | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.controls)) return null;
  const controls = o.controls
    .filter((c): c is { name: string; x: number; y: number } => !!c && typeof c === "object" && typeof (c as { name?: unknown }).name === "string" && Number.isFinite((c as { x?: unknown }).x) && Number.isFinite((c as { y?: unknown }).y))
    .map((c) => ({ name: c.name, x: c.x, y: c.y }));
  return {
    by: typeof o.by === "string" ? o.by : "",
    words: typeof o.words === "string" ? o.words : "",
    text: typeof o.text === "string" ? o.text : "",
    ...(o.alert === true ? { alert: true } : {}),
    ...(o.modal === true ? { modal: true } : {}),
    ...(typeof o.fields === "number" && o.fields > 0 ? { fields: Math.floor(o.fields), ...(o.filled === true ? { filled: true } : {}) } : {}),
    controls,
    ...(Array.isArray(o.names) ? { names: o.names.filter((n): n is string => typeof n === "string") } : {}),
  };
}

/**
 * Asks the page what covers the target at (x, y). The target is the node `backendNodeId` (the pane ref's node); without one the answer is
 * "not covered" (the safe direction). Null when nothing covers it or the page cannot say. Nothing is clicked here.
 */
export async function coverProbe(page: Sender, at: { x: number; y: number }, backendNodeId: number | undefined): Promise<CoverProbe | null> {
  if (backendNodeId === undefined) return null;
  try {
    const node = (await page.send("DOM.resolveNode", { backendNodeId })) as { object?: { objectId?: string } } | undefined;
    const objectId = node?.object?.objectId;
    if (!objectId) return null;
    const r = (await page.send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: COVER_PROBE_FN,
      arguments: [{ value: Math.round(at.x) }, { value: Math.round(at.y) }],
      returnByValue: true,
    })) as { result?: { value?: unknown }; exceptionDetails?: unknown } | undefined;
    if (!r || r.exceptionDetails) return null;
    return parseCover(r.result?.value);
  } catch {
    return null;
  }
}

/** The dialog in the middle of the page, if any (no target): for a page step the agent is about to work. */
export async function pageCover(page: Sender): Promise<CoverProbe | null> {
  try {
    const r = (await page.send("Runtime.evaluate", { expression: `(${PAGE_COVER_FN})()`, returnByValue: true, timeout: 1500 })) as { result?: { value?: unknown }; exceptionDetails?: unknown } | undefined;
    if (!r || r.exceptionDetails) return null;
    return parseCover(r.result?.value);
  } catch {
    return null;
  }
}
