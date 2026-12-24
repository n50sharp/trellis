// "Open app..." on each Operation canvas header: the owner opens ANY app in a canvas.
// A small form: machine (joined minions), app address (typed, or picked from that machine's known apps) and Open.
// A host that is not yet allowed for that machine in this mission shows an allow box (default off); Open stays disabled
// until it is ticked. Server: POST /mission/api/missions/:id/open-app {node_id, url, allow} -> {pane_id, node_id, url}.
// In prototype open mode (GET answers {open:true}) there is no allow box at all: any http(s) address opens directly.
// Plain ES module, no build step. All text goes in through textContent; errors read body.error.code and show the
// machine's own message plainly (a Windows pane defect is shown, never hidden).

import { node as el } from "./page-kit.mjs";

const API_BASE = "/mission/api";
const DEFAULT_PORT = { "http:": 80, "https:": 443 };

/** "host:port" (default port filled in) of an http(s) address, or "" when it is not one. Mirrors mission/src/openapp/url.ts. */
export function hostKeyOf(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    if (!u.hostname || u.username || u.password) return "";
    return `${u.hostname.toLowerCase()}:${u.port || DEFAULT_PORT[u.protocol]}`;
  } catch {
    return "";
  }
}

/** True when the input starts with http:// or https:// (case-insensitive); everything else is a desktop app name. */
export function isWebAddress(raw) {
  return /^https?:\/\//i.test(String(raw || "").trim());
}

const BROWSER_PROGRAMS = new Set(["msedge", "msedge_proxy", "chrome", "chrome_proxy", "brave", "firefox"]);

function splitArgs(s) {
  const out = [];
  let cur = "";
  let q = "";
  let any = false;
  for (const ch of s) {
    if (q) {
      if (ch === q) q = "";
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      any = true;
    } else if (/\s/.test(ch)) {
      if (cur !== "" || any) out.push(cur);
      cur = "";
      any = false;
    } else cur += ch;
  }
  if (cur !== "" || any) out.push(cur);
  return out;
}

function splitProgram(line) {
  const t = line.trim();
  const quoted = /^(["'])(.*?)\1\s*(.*)$/s.exec(t);
  if (quoted) return { program: quoted[2], rest: quoted[3] };
  const exe = /^(.*?\.exe)(?=\s|$)\s*(.*)$/is.exec(t);
  if (exe) return { program: exe[1], rest: exe[2] };
  const word = /^(\S+)\s*(.*)$/s.exec(t);
  return { program: word?.[1] ?? "", rest: word?.[2] ?? "" };
}

/**
 * When `line` starts a known browser (msedge, chrome, brave, firefox, by file name, any path) and carries
 * exactly one http(s) address (--app=URL or a bare URL argument), returns that address; else null.
 */
export function browserLineUrl(line) {
  if (typeof line !== "string" || line.trim() === "") return null;
  const { program, rest } = splitProgram(line);
  const file = program.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, "");
  if (!BROWSER_PROGRAMS.has(file)) return null;
  const urls = new Set();
  for (const a of splitArgs(rest)) {
    const v = a.replace(/^--?app=/i, "");
    if (/^https?:\/\//i.test(v)) urls.add(v);
  }
  return urls.size === 1 ? [...urls][0] : null;
}

/**
 * A line that starts a known browser with --app-id=<id>, --app=URL or a web address is a BROWSER APP. Returns {url, appId}
 * (url: its one web address or null; appId: the id of an installed Edge/Chrome app or null), or null for anything else.
 */
export function browserAppLine(line) {
  if (typeof line !== "string" || line.trim() === "") return null;
  const { program, rest } = splitProgram(line);
  const file = program.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, "");
  if (!BROWSER_PROGRAMS.has(file)) return null;
  let appId = null;
  const urls = new Set();
  for (const a of splitArgs(rest)) {
    const id = /^--?app-id=(.+)$/i.exec(a);
    if (id && appId === null) appId = id[1];
    const v = a.replace(/^--?app=/i, "");
    if (/^https?:\/\//i.test(v)) urls.add(v);
  }
  const url = urls.size === 1 ? [...urls][0] : null;
  return appId === null && url === null ? null : { url, appId };
}

/** What the form says for a browser app on a minion. */
export const BROWSER_APP_NOTE = "Opens in your browser with the add-on";

// "<address> in/inside/within/on [the] [Kheira['s]] canvas / Kheira" asks for Kheira's own browser; chat_actions.ts reads the same words
const IN_CANVAS = /(?:,\s*)?\s+(?:in|inside|within|on)\s+(?:the\s+)?(?:kheira(?:'s)?\s+canvas|kheira|canvas)\b(?:\s*,?\s*(?:please|not\s+(?:in\s+)?(?:a\s+)?browser\w*))?/i;

/** The allow box is needed when the address is a valid http(s) address whose host:port the fleet does not know for this machine. */
export function needsAllow(url, knownApps, protoOpen = false) {
  const key = hostKeyOf(url);
  if (!key || protoOpen) return false; // prototype open mode: any address opens, nothing to allow
  return !(knownApps || []).some((a) => a.host === key || hostKeyOf(a.url) === key);
}

/** Open is enabled when a machine and an app (valid http(s) address or desktop app name) are set and, for a new host, the allow box is ticked. */
export function canOpen({ node, url, allowNeeded, allowed, busy }) {
  const val = String(url || "").trim();
  if (busy || !node || !val) return false;
  if (isWebAddress(val)) {
    if (!hostKeyOf(val)) return false;
    return !allowNeeded || allowed === true;
  }
  // Reject non-http(s) URI schemes (e.g. javascript:, ftp:, file:) while allowing Windows drive paths (C:\...).
  if (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(val)) return false;
  return true;
}

async function errorOf(res) {
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* not json */
  }
  const code = body?.error?.code || `HTTP_${res.status}`;
  return Object.assign(new Error(body?.error?.message || `request failed (${res.status})`), { code, status: res.status, pane_id: body?.error?.pane_id || "" });
}

/** POST open-app; resolves {pane_id,node_id,url}; rejects with an Error carrying .code and .status. */
export async function postOpenApp(doFetch, apiBase, missionId, input) {
  const res = await doFetch(`${apiBase}/missions/${encodeURIComponent(missionId)}/open-app`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await errorOf(res);
  return res.json();
}

/** POST close-app; best effort for the caller, rejects with .code/.status. */
export async function postCloseApp(doFetch, apiBase, missionId, input) {
  const res = await doFetch(`${apiBase}/missions/${encodeURIComponent(missionId)}/close-app`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await errorOf(res);
  return res.json();
}

/**
 * Mounts the button and form into `slot`.
 * opts: { canvas, getMissionId(), apiBase, fetch, onOpened(pane), onClose(), machines?: () => Promise<Machine[]> }
 * Machine = {node_id, host, online, state}. Returns { open(), cancel(), setClosable(bool), state(), close() }.
 */
export function mountOpenApp(doc, slot, opts = {}) {
  const apiBase = opts.apiBase ?? API_BASE;
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const canvas = opts.canvas || "main";
  const s = { open: false, busy: false, machines: [], known: [], proto: false, allowed: false, realBrowser: true, error: "", errorCode: "", started: "" };

  const root = el(doc, "span", "open-app");
  root.dataset.canvas = canvas;
  const toggle = el(doc, "button", "btn btn-small open-app-btn", "Open app...");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  const closeBtn = el(doc, "button", "btn btn-small open-app-close", "Close app");
  closeBtn.type = "button";
  closeBtn.hidden = true;

  const form = el(doc, "div", "open-app-form");
  form.setAttribute("role", "group");
  form.setAttribute("aria-label", "Open an app in this canvas");
  form.hidden = true;
  const id = (n) => `open-app-${canvas}-${n}`;
  const row = (labelText, control, forId) => {
    const r = el(doc, "label", "open-app-row");
    r.setAttribute("for", forId);
    r.append(el(doc, "span", "open-app-label", labelText), control);
    return r;
  };
  const machineSel = el(doc, "select", "open-app-machine");
  machineSel.id = id("machine");
  const knownSel = el(doc, "select", "open-app-known");
  knownSel.id = id("known");
  const urlIn = el(doc, "input", "open-app-url");
  urlIn.id = id("url");
  urlIn.type = "text";
  urlIn.setAttribute("placeholder", "http://host:3000/path or notepad");
  urlIn.setAttribute("autocomplete", "off");
  const hintEl = el(doc, "p", "open-app-hint", "Windows machines can also start a desktop app by name (notepad, calc, an installed program).");
  hintEl.id = id("hint");
  urlIn.setAttribute("aria-describedby", hintEl.id);
  const knownRow = row("Known apps", knownSel, id("known"));
  knownRow.hidden = true;

  const realRow = el(doc, "label", "open-app-allow open-app-real");
  realRow.setAttribute("for", id("real"));
  realRow.hidden = true;
  const realBox = el(doc, "input", "open-app-real-box");
  realBox.id = id("real");
  realBox.type = "checkbox";
  realBox.checked = true;
  const realText = el(doc, "span", "open-app-real-text", "Open in my real browser");
  realRow.append(realBox, realText);

  // A browser app on a minion always opens in the real browser: no box, just this plain line
  const browserNote = el(doc, "p", "open-app-browser-note", BROWSER_APP_NOTE);
  browserNote.hidden = true;

  const allowRow = el(doc, "label", "open-app-allow");
  allowRow.setAttribute("for", id("allow"));
  allowRow.hidden = true;
  const allowBox = el(doc, "input", "open-app-allow-box");
  allowBox.id = id("allow");
  allowBox.type = "checkbox";
  allowBox.checked = false;
  const allowText = el(doc, "span", "open-app-allow-text");
  allowRow.append(allowBox, allowText);

  const startedEl = el(doc, "p", "open-app-started");
  startedEl.setAttribute("role", "status");
  startedEl.hidden = true;
  const errorEl = el(doc, "p", "open-app-error");
  errorEl.setAttribute("role", "alert");
  errorEl.hidden = true;
  const actions = el(doc, "div", "open-app-actions");
  const openBtn = el(doc, "button", "btn btn-primary btn-small open-app-open", "Open");
  openBtn.type = "button";
  const cancelBtn = el(doc, "button", "btn btn-small open-app-cancel", "Cancel");
  cancelBtn.type = "button";
  actions.append(openBtn, cancelBtn);
  form.append(row("Machine", machineSel, id("machine")), knownRow, row("App", urlIn, id("url")), hintEl, realRow, browserNote, allowRow, startedEl, errorEl, actions);
  root.append(toggle, closeBtn, form);
  slot.appendChild(root);

  const machineName = (m) => m.host || m.node_id;
  const node = () => machineSel.value || "";
  const typed = () => String(urlIn.value || "").trim();
  const inCanvas = () => IN_CANVAS.test(typed()) && isWebAddress(typed());
  const url = () => (inCanvas() ? typed().replace(IN_CANVAS, "").trim() : typed());
  const allowNeeded = () => needsAllow(url(), s.known, s.proto);

  // A browser app (--app-id, --app=URL or an address after a browser program) picked for a minion
  const browserAppOnMinion = () => {
    const cur = url();
    if (isWebAddress(cur) || !browserAppLine(cur)) return false;
    const m = s.machines.find((x) => x.node_id === node());
    return Boolean(m) && m.role !== "overlord";
  };

  function refreshState() {
    const cur = url();
    const appOnMinion = browserAppOnMinion();
    browserNote.hidden = !appOnMinion;
    const showReal = !appOnMinion && !inCanvas() && (isWebAddress(cur) || Boolean(browserLineUrl(cur)));
    realRow.hidden = !showReal;
    if (!showReal) {
      realBox.checked = true;
      s.realBrowser = true;
    }
    const need = allowNeeded();
    allowRow.hidden = !need;
    if (!need) {
      allowBox.checked = false;
      s.allowed = false;
    }
    const m = s.machines.find((x) => x.node_id === node());
    allowText.textContent = need ? `Allow ${hostKeyOf(url()).replace(/:(80|443)$/, "")} on ${m ? machineName(m) : "this machine"} for this mission?` : "";
    openBtn.disabled = !canOpen({ node: node(), url: url(), allowNeeded: need, allowed: s.allowed, busy: s.busy });
    startedEl.hidden = !s.started;
    startedEl.textContent = s.started;
    errorEl.hidden = !s.error;
    errorEl.textContent = s.error;
    errorEl.dataset.code = s.errorCode;
  }

  function renderMachines() {
    machineSel.textContent = "";
    const none = el(doc, "option", "", "Choose a machine");
    none.value = "";
    machineSel.appendChild(none);
    // the main machine (overlord) first: "This main machine (<hostname>)", then the joined minions
    const ordered = [...s.machines.filter((m) => m.role === "overlord"), ...s.machines.filter((m) => m.role !== "overlord")];
    for (const m of ordered) {
      const online = m.online === true && (m.state ?? "active") === "active";
      const o = el(doc, "option", "", `${m.role === "overlord" ? `This main machine (${machineName(m)})` : machineName(m)}${online ? "" : " (offline)"}`);
      o.value = m.node_id;
      if (!online) o.disabled = true;
      machineSel.appendChild(o);
    }
    const firstOnline = s.machines.filter((m) => m.online === true && (m.state ?? "active") === "active");
    if (firstOnline.length === 1) machineSel.value = firstOnline[0].node_id;
  }

  function renderKnown() {
    knownSel.textContent = "";
    const none = el(doc, "option", "", "Pick a known app, or type an address");
    none.value = "";
    knownSel.appendChild(none);
    for (const a of s.known) {
      const o = el(doc, "option", "", a.url);
      o.value = a.url;
      knownSel.appendChild(o);
    }
    knownRow.hidden = s.known.length === 0;
  }

  async function loadKnown() {
    s.known = [];
    s.proto = false;
    const mission = opts.getMissionId?.();
    if (doFetch && mission && node()) {
      try {
        const res = await doFetch(`${apiBase}/missions/${encodeURIComponent(mission)}/open-app?node_id=${encodeURIComponent(node())}`, { headers: { Accept: "application/json" } });
        if (res.ok) {
          const body = await res.json();
          s.known = body?.apps ?? [];
          s.proto = body?.open === true;
        }
      } catch {
        /* the form still works without the list */
      }
    }
    renderKnown();
    refreshState();
  }

  function setToggleOpen(isOpen) {
    toggle.className = isOpen ? "btn btn-small open-app-btn btn-primary" : "btn btn-small open-app-btn";
    toggle.setAttribute("aria-expanded", isOpen ? "true" : "false");
  }

  async function open() {
    opts.onOpen?.();
    s.open = true;
    s.error = "";
    s.errorCode = "";
    s.started = "";
    form.hidden = false;
    setToggleOpen(true);
    refreshState();
    try {
      s.machines = opts.machines ? await opts.machines() : doFetch ? ((await (await doFetch(`${apiBase}/machines`, { headers: { Accept: "application/json" } })).json())?.machines ?? []) : [];
    } catch (err) {
      s.machines = [];
      s.error = `Machines unavailable: ${err?.message ?? err}`;
    }
    renderMachines();
    await loadKnown();
  }

  function cancel() {
    s.open = false;
    form.hidden = true;
    setToggleOpen(false);
  }

  async function submit() {
    const mission = opts.getMissionId?.();
    if (!mission || !doFetch || openBtn.disabled) return;
    const val = url();
    const isAddr = isWebAddress(val);
    const lineUrl = isAddr ? null : browserLineUrl(val);
    const appOnMinion = browserAppOnMinion();
    const web = isAddr || Boolean(lineUrl);
    const own = inCanvas() || !s.realBrowser;
    // ticked (the start) says nothing: the machine uses the real browser when its add-on can, else its own with a note
    const browser = own ? { real_browser: false } : {};
    s.busy = true;
    s.error = "";
    s.errorCode = "";
    s.started = (web && !own) || appOnMinion ? "Opening in your browser..." : "";
    refreshState();
    try {
      const payload = isAddr
        ? { node_id: node(), url: val, canvas, ...(allowNeeded() ? { allow: s.allowed === true } : {}), ...browser }
        : appOnMinion
          ? { node_id: node(), desktop_app: val, canvas, real_browser: true } // always the real browser on a minion
          : lineUrl
            ? { node_id: node(), desktop_app: val, canvas, ...browser }
            : { node_id: node(), desktop_app: val, canvas };
      const out = await postOpenApp(doFetch, apiBase, mission, payload);
      // the main machine answers with its real id, the picker lists it as "overlord": name the pane after the machine picked
      const m = s.machines.find((x) => x.node_id === out.node_id) || s.machines.find((x) => x.node_id === node());
      const mName = m ? machineName(m) : out.node_id || node();
      s.busy = false;
      s.started = "";
      urlIn.value = "";
      // A browser app the add-on attached answers as a real-browser tab, not a desktop window; read it from the
      // answer alone, because the main machine reaches the same code (service.openDesktop -> localMinion)
      const attachedApp = out?.opened_in === "real_browser" && !String(out?.pane_id || "").startsWith("desktop:");
      const isDesktop = !attachedApp && (!web || String(out?.pane_id || "").startsWith("desktop:") || Boolean(out?.desktop_app));
      if (isDesktop) {
        const appName = out?.desktop_app || val;
        const winTitle = out?.window?.title || out?.title || appName;
        const reach = typeof out?.note === "string" && out.note.trim() ? out.note.trim() : "";
        // A browser app that opened but cannot be reached says so in the minion's own plain words
        s.started = reach ? reach : `${appName} started on ${mName} (window "${winTitle}"); the agent can read and use it.`;
        refreshState();
        opts.onOpened?.({
          pane_id: out.pane_id,
          node_id: out.node_id || node(),
          node_name: mName,
          title: winTitle,
          desktop_app: appName,
          ...(out.window ? { window: out.window } : {}),
          ...(out.source ? { source: out.source } : {}),
          ...(out.opened_by ? { opened_by: out.opened_by } : {}),
          canvas,
        });
        return;
      }
      const pane = {
        pane_id: out.pane_id,
        node_id: out.node_id,
        node_name: mName,
        url: out.url,
        title: out.title || out.url,
        origin: out.url,
        ...(out.source ? { source: out.source } : {}),
        ...(out.opened_by ? { opened_by: out.opened_by } : {}),
        ...(out.opened_in ? { opened_in: out.opened_in } : {}),
        ...(out.note ? { note: out.note } : {}),
        canvas,
      };
      const note = typeof out?.note === "string" && out.note.trim() ? out.note.trim() : "";
      if (note || out?.opened_in === "real_browser") {
        s.started = note || "Opened in your browser";
        refreshState();
        opts.onOpened?.(pane);
        return;
      }
      cancel();
      opts.onOpened?.(pane);
    } catch (err) {
      s.busy = false;
      s.started = "";
      s.errorCode = err?.code || "";
      s.error = err?.message || String(err);
      // the machine kept the pane although the address was unreachable: hand it over so the canvas says why, not a blank frame
      if (err?.pane_id) {
        const m = s.machines.find((x) => x.node_id === node());
        opts.onFailed?.({ pane_id: err.pane_id, node_id: node(), node_name: m ? machineName(m) : node(), url: url(), title: url(), origin: url(), canvas, nav_error: s.error });
      }
      // the server wants the owner's OK (the list was stale): show the box instead of a dead end
      if (err?.code === "E_APPROVAL_REQUIRED") s.known = s.known.filter((a) => hostKeyOf(a.url) !== hostKeyOf(url()));
      refreshState();
    }
  }

  toggle.addEventListener("click", () => {
    if (s.open) cancel();
    else void open();
  });
  cancelBtn.addEventListener("click", cancel);
  openBtn.addEventListener("click", () => void submit());
  closeBtn.addEventListener("click", () => opts.onClose?.());
  machineSel.addEventListener("change", () => void loadKnown());
  knownSel.addEventListener("change", () => {
    if (knownSel.value) urlIn.value = knownSel.value;
    refreshState();
  });
  urlIn.addEventListener("input", () => {
    s.error = "";
    s.errorCode = "";
    s.started = "";
    refreshState();
  });
  realBox.addEventListener("change", () => {
    s.realBrowser = realBox.checked === true;
    refreshState();
  });
  allowBox.addEventListener("change", () => {
    s.allowed = allowBox.checked === true;
    refreshState();
  });

  function isInside(container, target) {
    if (!target) return false;
    if (typeof container.contains === "function") return container.contains(target);
    for (let cur = target; cur; cur = cur.parentNode) {
      if (cur === container) return true;
    }
    return false;
  }

  const eventTarget = typeof doc.addEventListener === "function" ? doc : doc.body;
  const onKeyDown = (ev) => {
    if (s.open && ev?.key === "Escape") cancel();
  };
  const onDocClick = (ev) => {
    if (s.open && !isInside(root, ev?.target)) cancel();
  };
  eventTarget?.addEventListener?.("keydown", onKeyDown);
  eventTarget?.addEventListener?.("click", onDocClick);

  return {
    open,
    cancel,
    setClosable(on) {
      closeBtn.hidden = !on;
    },
    state: () => ({ ...s, openDisabled: openBtn.disabled, allowVisible: !allowRow.hidden, allowLabel: allowText.textContent, realBrowserVisible: !realRow.hidden }),
    /** "Try again" on a failed pane: fill the machine and address and submit once more (the old pane is closed first). */
    async retry({ node_id, url: again }) {
      if (!s.open) await open();
      if (node_id) machineSel.value = node_id;
      urlIn.value = again || "";
      // only Kheira's own browser keeps a failed pane, so it is tried there again
      realBox.checked = false;
      s.realBrowser = false;
      await loadKnown();
      await submit();
    },
    close() {
      eventTarget?.removeEventListener?.("keydown", onKeyDown);
      eventTarget?.removeEventListener?.("click", onDocClick);
      root.remove();
    },
  };
}
