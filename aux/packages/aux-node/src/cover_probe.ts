// R154: the pane's hit test for a skill replay. Asks the page which element is on top at a click target's point; when it is not the target and
// it sits inside an overlay (a dialog, an aria-modal box, a big fixed layer) that does not hold the target, the overlay is reported with its
// text and its named controls (and their points). Nothing is clicked here. Page words never count: only what is really on top.
import type { CoverProbe } from "../../mission/src/learn/types.ts";

/** The page-side function, as source. Returns null (not covered / cannot tell) or the overlay's facts. */
export const COVER_PROBE_FN = `(x, y, want) => {
  const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim().toLowerCase();
  const own = (e) => (e.getAttribute && (e.getAttribute("aria-label") || e.getAttribute("title"))) || "";
  const label = (e) => norm(own(e) || e.innerText || e.textContent || e.value || "");
  let top = document.elementFromPoint(x, y);
  for (let i = 0; i < 8 && top && top.shadowRoot; i++) {
    const n = top.shadowRoot.elementFromPoint(x, y);
    if (!n || n === top) break;
    top = n;
  }
  if (!top || top === document.body || top === document.documentElement) return null;
  const w = norm(want);
  const root = document.documentElement, body = document.body;
  for (let e = top; e && e !== body && e !== root; e = e.parentElement) {
    const l = label(e);
    if (w && l && l.length <= w.length + 60 && (l === w || l.includes(w) || w.includes(l))) return null;
  }
  const vw = window.innerWidth, vh = window.innerHeight;
  const isOverlay = (e) => {
    const role = e.getAttribute && e.getAttribute("role");
    if (role === "dialog" || role === "alertdialog" || e.tagName === "DIALOG" || (e.getAttribute && e.getAttribute("aria-modal") === "true")) return true;
    if (getComputedStyle(e).position !== "fixed") return false;
    const b = e.getBoundingClientRect();
    return b.width * b.height >= vw * vh * 0.2;
  };
  let cover = null;
  for (let e = top; e && e !== body && e !== root; e = e.parentElement) if (isOverlay(e)) cover = e;
  if (!cover) return null;
  const holds = cover.querySelectorAll('button,a,input,select,textarea,[role],[tabindex]');
  if (w) for (const e of holds) { if (label(e) === w) return null; }
  const text = (cover.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 600);
  const head = cover.querySelector("h1,h2,h3,[role=heading]");
  const words = (own(cover) || (head && head.innerText) || text.slice(0, 40)).replace(/\\s+/g, " ").trim().slice(0, 60);
  const alert = cover.getAttribute("role") === "alertdialog" || !!cover.querySelector('[role="alertdialog"]') || !!cover.closest('[role="alertdialog"]');
  const modal = cover.getAttribute("aria-modal") === "true" || cover.tagName === "DIALOG";
  const controls = [], names = [];
  for (const e of cover.querySelectorAll('button,[role="button"],a[href],input[type=button],input[type=submit],[tabindex]:not([tabindex="-1"])')) {
    const b = e.getBoundingClientRect();
    if (b.width <= 0 || b.height <= 0) continue;
    const name = (own(e) || e.innerText || e.value || "").replace(/\\s+/g, " ").trim().slice(0, 80);
    if (!name) continue;
    names.push(name);
    if (controls.length < 30) controls.push({ name, x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
  }
  return { by: label(top).slice(0, 60), words, text, alert, modal, controls, names: names.slice(0, 60) };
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
    controls,
    ...(Array.isArray(o.names) ? { names: o.names.filter((n): n is string => typeof n === "string") } : {}),
  };
}

/** Asks the page (CDP Runtime.evaluate) what covers the target at (x, y); null when nothing does or the page cannot say. */
export async function coverProbe(page: Sender, at: { x: number; y: number; name: string }): Promise<CoverProbe | null> {
  const expression = `(${COVER_PROBE_FN})(${JSON.stringify(Math.round(at.x))}, ${JSON.stringify(Math.round(at.y))}, ${JSON.stringify(at.name)})`;
  try {
    const r = (await page.send("Runtime.evaluate", { expression, returnByValue: true, timeout: 1500 })) as { result?: { value?: unknown }; exceptionDetails?: unknown } | undefined;
    if (!r || r.exceptionDetails) return null;
    return parseCover(r.result?.value);
  } catch {
    return null;
  }
}
