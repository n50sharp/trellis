// Flutter web (CanvasKit) semantics enabler (CHANGELOG D40, v0.11.0).
//
// A Flutter web app (Google Earth, ...) paints every control on a canvas. Its accessibility tree stays empty until
// the page's hidden <flt-semantics-placeholder> ("Enable accessibility") receives a click it accepts. Flutter
// ignores a bare .click() on some builds and a mouse press at the placeholder's own 1px box off the viewport on
// others, so this tries, in order: (1) focus + a synthetic click on the placeholder, (2) a REAL pointer click at the
// placeholder's own box (moved into the viewport for the click, restored after), (3) focus + Enter. Each attempt
// is checked by polling for <flt-semantics> nodes; nothing is claimed enabled until they exist.
//
// Open by default: no allow-list, no approval. Never throws; a page that is not Flutter costs one Runtime.evaluate.
// The extension has its own copy of this logic in browser-ext/src/snapshot.ts (separate package, no shared import).

export type FlutterSend = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

export interface FlutterProbe {
  /** True when flt-semantics-placeholder, flt-scene-host, flt-glass-pane or flt-semantics-host is present. */
  flutter: boolean;
  /** The "Enable accessibility" placeholder is still in the page. */
  placeholder: boolean;
  /** Number of <flt-semantics> nodes (the app's named controls) in the page. */
  semantics: number;
  /** Placeholder border box in CSS pixels, when present. */
  box?: { x: number; y: number; w: number; h: number };
}

export interface FlutterEnableResult {
  flutter: boolean;
  enabled: boolean;
  /** Which attempt produced the semantics tree: "already" | "click" | "pointer" | "keyboard". */
  via?: "already" | "click" | "pointer" | "keyboard";
  semantics: number;
}

const FLUTTER_FIND = `
  const roots = [document];
  const pane = document.querySelector("flt-glass-pane");
  if (pane && pane.shadowRoot) roots.push(pane.shadowRoot);
  const find = (sel) => { for (const r of roots) { const e = r.querySelector(sel); if (e) return e; } return null; };
  const count = (sel) => { let n = 0; for (const r of roots) n += r.querySelectorAll(sel).length; return n; };
`;

/** In-page expression: reports whether this is a Flutter web page and the state of its semantics tree. */
export const FLUTTER_PROBE_EXPRESSION = `(() => {${FLUTTER_FIND}
  const ph = find("flt-semantics-placeholder");
  const flutter = !!(ph || pane || find("flt-scene-host") || find("flt-semantics-host"));
  if (!flutter) return { flutter: false };
  const out = { flutter: true, placeholder: !!ph, semantics: count("flt-semantics") };
  if (ph) { const r = ph.getBoundingClientRect(); out.box = { x: r.x, y: r.y, w: r.width, h: r.height }; }
  return out;
})()`;

/** Attempt 1: focus the placeholder and dispatch the click Flutter listens for. */
export const FLUTTER_CLICK_EXPRESSION = `(() => {${FLUTTER_FIND}
  const ph = find("flt-semantics-placeholder");
  if (!ph) return false;
  try { ph.focus({ preventScroll: true }); } catch {}
  ph.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, view: window }));
  return true;
})()`;

/** Attempt 2 prep: bring the placeholder into the viewport so a real pointer press lands on it. Returns its new box. */
export const FLUTTER_SURFACE_EXPRESSION = `(() => {${FLUTTER_FIND}
  const ph = find("flt-semantics-placeholder");
  if (!ph) return null;
  if (ph.__trellisSaved === undefined) ph.__trellisSaved = ph.getAttribute("style") || "";
  ph.style.cssText += ";position:fixed !important;left:0 !important;top:0 !important;width:24px !important;height:24px !important;z-index:2147483647 !important;pointer-events:auto !important;opacity:1 !important";
  const r = ph.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
})()`;

/** Attempt 2 cleanup: put the placeholder's style back (it may already be gone after a successful enable). */
export const FLUTTER_RESTORE_EXPRESSION = `(() => {${FLUTTER_FIND}
  const ph = find("flt-semantics-placeholder");
  if (ph && ph.__trellisSaved !== undefined) { ph.setAttribute("style", ph.__trellisSaved); delete ph.__trellisSaved; }
  return true;
})()`;

/** Attempt 3 prep: focus the placeholder so Enter activates it. */
export const FLUTTER_FOCUS_EXPRESSION = `(() => {${FLUTTER_FIND}
  const ph = find("flt-semantics-placeholder");
  if (!ph) return false;
  try { ph.focus({ preventScroll: true }); } catch {}
  return true;
})()`;

function evalValue(res: unknown): unknown {
  return (res as { result?: { value?: unknown } } | null | undefined)?.result?.value;
}

export function parseFlutterProbe(res: unknown): FlutterProbe {
  const v = evalValue(res) as Partial<FlutterProbe> | null | undefined;
  if (!v || v.flutter !== true) return { flutter: false, placeholder: false, semantics: 0 };
  const b = v.box;
  const box =
    b && [b.x, b.y, b.w, b.h].every((n) => typeof n === "number" && Number.isFinite(n))
      ? { x: b.x, y: b.y, w: b.w, h: b.h }
      : undefined;
  return {
    flutter: true,
    placeholder: v.placeholder === true,
    semantics: typeof v.semantics === "number" && v.semantics > 0 ? v.semantics : 0,
    ...(box ? { box } : {}),
  };
}

export interface EnableOptions {
  /** How long to wait for the semantics tree after each attempt. Default 1500 ms. */
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** True for the error a driver throws when the tab is gone; those must not be swallowed. */
function isFatal(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === "detached" || code === "aborted" || (err as { name?: string } | null)?.name === "AbortError";
}

// Per sender: how many snapshots in a row found a Flutter page with a placeholder that never enabled. Stops a
// broken app from costing ~4 s on every snapshot.
const failures = new WeakMap<object, number>();
const MAX_FAILED_ROUNDS = 2;

/**
 * Detects a Flutter web page and enables its semantics tree so the app's buttons get names in the snapshot.
 * Safe to call before every snapshot: a non-Flutter page returns after one probe, an enabled one after one probe.
 */
export async function ensureFlutterSemantics(
  send: FlutterSend,
  key: object = send,
  options: EnableOptions = {},
): Promise<FlutterEnableResult> {
  const sleep = options.sleep ?? defaultSleep;
  const waitMs = options.waitMs ?? 1500;
  const pollMs = options.pollMs ?? 100;

  const probe = async (): Promise<FlutterProbe> => {
    try {
      return parseFlutterProbe(await send("Runtime.evaluate", { expression: FLUTTER_PROBE_EXPRESSION, returnByValue: true }));
    } catch (err) {
      if (isFatal(err)) throw err;
      return { flutter: false, placeholder: false, semantics: 0 };
    }
  };
  const evaluate = async (expression: string): Promise<unknown> => {
    try {
      return evalValue(await send("Runtime.evaluate", { expression, returnByValue: true }));
    } catch (err) {
      if (isFatal(err)) throw err;
      return undefined;
    }
  };
  // Flutter builds the tree in stages (Earth: a dialog first, the toolbar a moment later); wait until the count stops growing.
  const stable = async (seen: number): Promise<number> => {
    for (let i = 0; i < 5; i++) {
      await sleep(pollMs * 2);
      const n = (await probe()).semantics;
      if (n === seen) return n;
      seen = Math.max(seen, n);
    }
    return seen;
  };
  const settled = async (): Promise<number> => {
    for (let waited = 0; ; waited += pollMs) {
      const p = await probe();
      if (p.semantics > 0) return stable(p.semantics);
      if (waited >= waitMs) return 0;
      await sleep(pollMs);
    }
  };

  const first = await probe();
  if (!first.flutter) {
    failures.delete(key);
    return { flutter: false, enabled: false, semantics: 0 };
  }
  if (first.semantics > 0) {
    failures.delete(key);
    return { flutter: true, enabled: true, via: "already", semantics: first.semantics };
  }
  if (!first.placeholder) return { flutter: true, enabled: false, semantics: 0 };
  if ((failures.get(key) ?? 0) >= MAX_FAILED_ROUNDS) return { flutter: true, enabled: false, semantics: 0 };

  try {
    // 1. focus + synthetic click.
    await evaluate(FLUTTER_CLICK_EXPRESSION);
    let n = await settled();
    if (n > 0) {
      failures.delete(key);
      return { flutter: true, enabled: true, via: "click", semantics: n };
    }

    // 2. real pointer click at the placeholder's own box.
    const box = (await evaluate(FLUTTER_SURFACE_EXPRESSION)) as { x: number; y: number; w: number; h: number } | null | undefined;
    if (box && box.w > 0 && box.h > 0) {
      const x = Math.round(box.x + box.w / 2);
      const y = Math.round(box.y + box.h / 2);
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      n = await settled();
      await evaluate(FLUTTER_RESTORE_EXPRESSION);
      if (n > 0) {
        failures.delete(key);
        return { flutter: true, enabled: true, via: "pointer", semantics: n };
      }
    }

    // 3. keyboard: focus the placeholder and press Enter.
    await evaluate(FLUTTER_FOCUS_EXPRESSION);
    const keyBase = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...keyBase });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...keyBase });
    n = await settled();
    if (n > 0) {
      failures.delete(key);
      return { flutter: true, enabled: true, via: "keyboard", semantics: n };
    }
  } catch (err) {
    if (isFatal(err)) throw err;
  }
  failures.set(key, (failures.get(key) ?? 0) + 1);
  return { flutter: true, enabled: false, semantics: 0 };
}
