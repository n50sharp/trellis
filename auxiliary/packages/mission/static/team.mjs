// Trellis Team setup page (/mission/static/team.html).
// Implements specs/015-ui-flow/spec.md scenario 3 & design decision 5 and specs/015-ui-flow/tasks.md "HTTP shapes"
// (/mission/api/team, /ops/setup/install-line, /ops/setup/approve, /mission/api/flow).
// No -/number/+ size controls for the team,
// "Add machine" is one button that adds a row and shows its one-time install line in a copy box (outside the chat);
// "Open X's Kheira" is a small link icon; the wizard step nav shows
// only while setup is not complete and "Finish setup" becomes "Done" after it. The auth key is saved only by its button.
// In a group on a local network (docs/v1.5.0/ax20-tailscale-optional.md D4 "Built by ax29", screens 8 to 11a) it also has
// Connection in the place of the auth key, and Your devices under Machines: createLocalGroup.
// Plain ES module, no build step. All DOM text updates use textContent only.

import {
  copyText,
  deleteDevice,
  deriveStepModel,
  fetchDevices,
  fetchSetupInfo,
  isLocalGroup,
  postApproveNode,
  postAuthKey,
  postDeviceCode,
  postInstallLine,
  postSignOut,
  readJsonSafe,
} from "./setup.mjs";
import { createPageLoader, setButtonLoading } from "./loading.mjs";
import { node as el, navigate as pageNavigate } from "./page-kit.mjs";

export const TEAM_POLL_INTERVAL_MS = 3000;
const MAX_TEAM_SIZE = 50;

export const SAMPLE_TEAM_FIXTURE = {
  owner_login: "owner@example.test",
  members: [
    { member_id: "sample-1", name: "Workstation 1", agent_no: 1, state: "joined", node_id: "sample-node-1" },
    { member_id: "sample-2", name: "Laptop 2", agent_no: 2, state: "request_sent", expires_at: "2026-11-26T00:00:00Z" },
    { member_id: "sample-3", name: "Builder 3", agent_no: 3, state: "not_sent" },
  ],
};

const BADGE_LABELS = {
  not_sent: "Not sent",
  request_sent: "Request sent",
  pending: "Joined - approve",
  joined: "Joined",
  expired: "Expired",
};

const FLOW_ROUTES = {
  welcome: "/mission/static/welcome.html",
  mission: "/mission/static/mission-setup.html",
  team: "/mission/static/team.html",
  operate: "/mission/static/operate.html",
};

function setFeedback(node, text, tone = "") {
  if (!node) return;
  node.textContent = text;
  node.className = tone ? `feedback-line ${tone}` : "feedback-line";
}

export function badgeLabelForState(state) {
  return BADGE_LABELS[state] || BADGE_LABELS.not_sent;
}

export function isProtectedMember(member) {
  return member?.state === "joined" || member?.state === "pending";
}

export function flowTargetHref(step) {
  return FLOW_ROUTES[step] || FLOW_ROUTES.operate;
}

function lastProtectedIndex(members) {
  for (let i = members.length - 1; i >= 0; i--) {
    if (isProtectedMember(members[i])) return i;
  }
  return -1;
}

function nextAgentNo(members) {
  let max = 0;
  for (const m of members) {
    if (typeof m.agent_no === "number" && m.agent_no > max) max = m.agent_no;
  }
  return Math.max(max, members.length) + 1;
}

function memberKey(member, index) {
  return member?.member_id || `idx:${index}`;
}

function newMember(members) {
  return { member_id: "", name: "", agent_no: nextAgentNo(members), state: "not_sent", node_id: "", expires_at: "" };
}

const SIGN_IN_PAGE = "/mission/static/signin.html";
const SAME_NETWORK = "The new machine must be on the same network as this one.";
const NEW_DEVICE_MS = 10 * 60_000;
const ADDRESS_CHANGED_MS = 7 * 24 * 60 * 60_000;
/** Ids of the devices the owner answered "Yes" to. */
const KNOWN_DEVICES_KEY = "trellis-team-known-devices";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FINGERPRINT_HELP = [
  ["Windows (Edge, Chrome):", ' press "Not secure" in the address bar, then the line about the certificate. The window that opens shows the SHA-256 fingerprint of the certificate.'],
  ["iPhone, iPad (Safari):", ' tap Show Details, then "view the certificate". The fingerprints are at the end of the details.'],
  ["Android (Chrome):", " tap the warning sign in the address bar, then Details, then Certificate information."],
];

/** "24 Dec 2026", in the time zone of this device. */
function dayText(time) {
  const d = new Date(time);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** "24 Dec 2026, 18:12"; with a clock to compare, "today 18:12" on the same day. */
function timeText(time, now) {
  const d = new Date(time);
  const clock = [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
  return now !== undefined && dayText(now) === dayText(time) ? `today ${clock}` : `${dayText(time)}, ${clock}`;
}

/** The keyboard's place over a redraw: a control has a name, and the new control of that name gets the focus back. */
function createFocus(doc) {
  const named = new Map();
  return {
    to: (name) => named.get(name)?.focus?.(),
    name(name, control) {
      named.set(name, control);
      return control;
    },
    /** fallback gets the focus when the control is gone. */
    keep(redraw, fallback) {
      const held = [...named].find(([, control]) => control === doc.activeElement)?.[0];
      redraw();
      if (held) named.get(named.get(held).isConnected === false ? fallback : held)?.focus?.({ preventScroll: true });
    },
  };
}

/**
 * What only a group on a local network has on this page: Connection, Your devices and the Owner badge (screens 8 and 10
 * of docs/v1.5.0/ax20-screens.html). In a Tailscale group it draws nothing. onLocal runs once, when the kind is known.
 */
function createLocalGroup({ doc, root, byId, doFetch, loadSetup, onLocal, clipboard, navigate, focus, opts }) {
  const now = opts.now ?? Date.now;
  const loc = opts.location ?? globalThis.location;
  const setInt = opts.setInterval ?? globalThis.setInterval.bind(globalThis);
  const clrInt = opts.clearInterval ?? globalThis.clearInterval.bind(globalThis);
  const dom = {
    connection: byId("connection"),
    section: byId("devices-section"),
    title: byId("devices-title"),
    count: byId("devices-count"),
    add: byId("add-device-btn"),
    list: byId("devices"),
    feedback: byId("devices-feedback"),
    notice: byId("device-notice"),
  };
  const st = {
    /** "" until GET /ops/setup or the device list tells it. */
    kind: "",
    info: null,
    infoLost: false,
    detailsOpen: false,
    copyText: "Copy",
    devices: null,
    devicesLost: false,
    known: new Set(),
    /** The open code: { text, until, before (ids of the devices then), dead, box, timer }. */
    code: null,
    adding: false,
    confirmId: "",
    removingId: "",
    signingOut: false,
    retrying: "",
    message: ["", ""],
    /** How far the core's clock is ahead of this device's. */
    ahead: 0,
    /** Counts removals: a list asked for before one is old. */
    removals: 0,
    left: false,
  };
  const drawn = new Map();
  let timerId = null;

  const coreNow = () => now() + st.ahead;
  const bold = (text) => el(doc, "b", "", text);
  const mono = (text) => el(doc, "span", "mono", text);

  /** An element from strings and elements. */
  function mixed(tag, cls, ...parts) {
    const e = el(doc, tag, cls);
    e.append(...parts);
    return e;
  }

  function button(name, cls, text, press, label) {
    const b = el(doc, "button", cls, text);
    b.type = "button";
    if (label) b.setAttribute("aria-label", label);
    b.addEventListener("click", press);
    return focus.name(name, b);
  }

  /** Draws only what changed: a poll must not take the owner's text selection or close the open help. */
  function draw(host, key, fallback, build) {
    if (drawn.get(host) === key) return;
    drawn.set(host, key);
    focus.keep(() => host.replaceChildren(...build()), fallback);
  }

  function render() {
    if (st.kind !== "local") return;
    drawConnection();
    drawDevices();
    drawNotice();
  }

  function turnLocal() {
    if (st.kind === "local") return;
    st.kind = "local";
    try {
      st.known = new Set(JSON.parse(store().getItem(KNOWN_DEVICES_KEY)));
    } catch {
      // nothing remembered: the notice shows once more
    }
    root.classList.add("local-group");
    byId("authkey-section").remove();
    byId("owner-login").hidden = true;
    byId("owner-devices").hidden = false;
    byId("owner-devices").addEventListener("click", () => {
      dom.section.scrollIntoView?.();
      dom.title.focus();
    });
    dom.add.addEventListener("click", () => void addDevice());
    focus.name("devices-title", dom.title);
    focus.name("add-device", dom.add);
    dom.section.hidden = false;
    onLocal();
  }

  const store = () => opts.storage ?? globalThis.localStorage;

  function leave(page) {
    st.left = true;
    close();
    navigate(page);
  }

  /** One call to the core's owner routes. null: no answer, or this browser is not signed in any more. */
  async function call(work, signedOutPage = SIGN_IN_PAGE) {
    try {
      const res = await work(doFetch);
      if (res.status === 401) {
        leave(signedOutPage);
        return null;
      }
      st.ahead = Number.isNaN(res.served) ? 0 : res.served - now();
      return res;
    } catch {
      return null;
    }
  }

  async function retry(what, load) {
    if (st.retrying) return;
    st.retrying = what;
    render();
    await load();
    st.retrying = "";
    render();
  }

  /* ---- connection ---- */

  function pageUrl(host) {
    return `https://${host.includes(":") ? `[${host}]` : host}${loc?.port ? `:${loc.port}` : ""}`;
  }

  function drawConnection() {
    const info = st.info;
    const from = info?.addr_changed_from;
    const moved = Boolean(from && from !== info.addr && coreNow() - Date.parse(info.addr_changed_at) < ADDRESS_CHANGED_MS);
    const lost = st.infoLost;
    if (!info && !lost) return;
    dom.connection.hidden = false;
    dom.connection.classList.toggle("warn", lost || moved);
    draw(dom.connection, JSON.stringify([lost || info, moved, st.detailsOpen, st.copyText, st.retrying]), "connection-title", () => {
      const [title, parts] = lost
        ? ["Connection", lostCard()]
        : moved
          ? ["Connection: local network · the address changed", movedCard(info)]
          : ["Connection: local network", connectedCard(info)];
      const heading = el(doc, "h3", "", title);
      heading.tabIndex = -1;
      return [focus.name("connection-title", heading), ...parts];
    });
  }

  function lostCard() {
    return [
      el(doc, "p", "feedback-line err", "Kheira could not read how this group is connected. The page tries again by itself."),
      button("retry-connection", "btn sm conn-retry", st.retrying === "connection" ? "Trying…" : "Try now", () => void retry("connection", loadSetup)),
    ];
  }

  function connectedCard(info) {
    const name = info.local_name;
    const parts = [
      mixed(
        "p",
        "",
        "Machines and devices reach this main machine ",
        ...(name ? ["by its name, ", bold(name), ", or at "] : ["at "]),
        bold(info.addr),
        ". They must be on the same network. Kheira keeps the machines' traffic on your network; your AI provider is still reached over the internet, as today.",
      ),
    ];
    if (!name) {
      parts.push(el(doc, "p", "hint", "This machine does not announce its name on the network, so devices use the address. If the address changes, your devices sign in again with a new code: reserve the address in your router."));
    }
    const buttons = el(doc, "div", "btn-row");
    if (st.detailsOpen) {
      parts.push(factList(info));
      if (name) parts.push(el(doc, "p", "hint", "If your router gives this machine a new address, machines and devices that use the name find it again. For the surest result, reserve the address in your router."));
      const steps = el(doc, "a", "btn sm", "Stop the browser's warning on a device");
      steps.href = `${SIGN_IN_PAGE}#cert`;
      buttons.append(focus.name("cert-steps", steps));
    }
    const toggle = button("details", "btn sm ghost conn-toggle", st.detailsOpen ? "Hide details" : "Details", () => {
      st.detailsOpen = !st.detailsOpen;
      render();
    });
    toggle.setAttribute("aria-expanded", String(st.detailsOpen));
    buttons.append(toggle);
    return [...parts, buttons];
  }

  function factList(info) {
    const facts = el(doc, "dl", "conn-facts");
    const fact = (name, ...parts) => facts.append(el(doc, "dt", "", name), mixed("dd", "", ...parts));
    if (info.local_name) fact("By name", mono(pageUrl(info.local_name)));
    fact("By address", mono(pageUrl(info.addr)), ...(info.local_name ? [" (for a device that does not find the name)"] : []));
    if (info.subnets?.length) fact("Kheira answers only to", `${info.subnets.join(" and ")}. Addresses outside ${info.subnets.length > 1 ? "them" : "it"} are refused.`);
    fact("Encryption", `On, with Kheira's own certificate, valid until ${dayText(info.cert_not_after)}. Kheira renews it by itself.`);
    fact("Fingerprint", mono(info.page_fingerprint), el(doc, "p", "", "A new device shows this at its browser's warning. It changes when Kheira renews the certificate."));
    return facts;
  }

  function movedCard(info) {
    const name = info.local_name;
    const command = `trellisd realm set-address ${info.addr}`;
    const copy = button("copy-address", "btn pri copy-btn", st.copyText, async () => {
      try {
        st.copyText = (await copyText(clipboard, command)) ? "Copied" : "Copy failed";
      } catch {
        st.copyText = "Copy failed";
      }
      render();
    });
    return [
      mixed("p", "", "This main machine's address was ", bold(info.addr_changed_from), " and is now ", bold(info.addr), ". Your router gave it a new one."),
      mixed(
        "p",
        "",
        bold("Your devices."),
        ...(name ? [" A device that opens Kheira by its name, ", mono(pageUrl(name)), ", stays signed in."] : []),
        " A device that used the old address must open ",
        ...(name ? ["the name or "] : []),
        mono(pageUrl(info.addr)),
        " and sign in again with a new code.",
      ),
      mixed(
        "p",
        "",
        bold("Your machines"),
        name ? " find the main machine again by its name, usually within a minute. A" : ": a",
        ' machine whose own page says "Cannot reach the main machine" needs one line, run on that machine (as Administrator on Windows, with sudo on Linux):',
      ),
      mixed("div", "codeline", el(doc, "pre", "install-box cmd", command), copy),
      el(doc, "p", "hint", "To stop this from happening, reserve the address in your router."),
    ];
  }

  /* ---- your devices ---- */

  /** Signed in less than 10 minutes ago, after this browser, and the owner has not said Yes to it. */
  function newDevices() {
    if (st.devicesLost || !st.devices) return [];
    const mine = Date.parse(st.devices.find((d) => d.this_browser)?.added);
    return st.devices.filter((d) => {
      const added = Date.parse(d.added);
      return !d.this_browser && added > mine && coreNow() - added < NEW_DEVICE_MS && !st.known.has(d.id);
    });
  }

  function deviceLine(d, isNew) {
    if (d.this_browser) return `signed in ${dayText(d.added)} · in use now`;
    const from = d.last_addr ? ` from ${d.last_addr}` : "";
    if (!isNew) return `signed in ${dayText(d.added)} · last used ${timeText(d.last_used, coreNow())}${from}`;
    const minutes = Math.floor((coreNow() - Date.parse(d.added)) / 60_000);
    return `signed in ${minutes < 1 ? "just now" : minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`}${from}`;
  }

  function drawDevices() {
    const list = st.devicesLost ? null : st.devices;
    dom.count.textContent = list ? `· ${list.length}` : "";
    dom.add.disabled = !list || st.adding || Boolean(st.code);
    const [text, tone] = st.message;
    if (dom.feedback.textContent !== text) setFeedback(dom.feedback, text, tone);
    if (st.devicesLost) {
      draw(dom.list, `lost ${st.retrying}`, "devices-title", () => [
        el(doc, "p", "feedback-line err", "The list of devices could not be read. You are still signed in. The page tries again by itself."),
        button("retry-devices", "btn sm devices-retry", st.retrying === "devices" ? "Trying…" : "Try now", () => void retry("devices", loadDevices)),
      ]);
      return;
    }
    if (!list) return;
    const fresh = newDevices();
    const rows = list.map((d) => ({ id: d.id, name: d.name, mine: d.this_browser, isNew: fresh.includes(d), line: deviceLine(d, fresh.includes(d)) }));
    const key = [rows, st.confirmId, st.removingId, st.signingOut, st.code?.text, st.code?.dead, text];
    draw(dom.list, JSON.stringify(key), "devices-title", () => {
      const parts = rows.map(deviceRow);
      if (st.code || text) return parts;
      if (rows.length > 1) return [...parts, el(doc, "p", "hint", "A device that is not used for 90 days is signed out by itself.")];
      return [
        el(doc, "p", "hint", "The browsers that may open this Kheira. Everybody else on the network sees a sign-in page and nothing more."),
        ...parts,
        el(doc, "p", "hint", "Only this device is signed in. Want Kheira on your phone? Add a device."),
      ];
    });
  }

  function deviceRow({ id, name, mine, isNew, line }) {
    const wrap = el(doc, "div", isNew ? "pair-wrap device-row new" : "pair-wrap device-row");
    wrap.dataset.id = id;
    const removing = st.removingId === id;
    const label = mixed("span", "device-name", name);
    if (!removing) label.append(el(doc, "span", "sub", line));
    const chip = mine
      ? el(doc, "span", "self-chip", "this device")
      : el(doc, "span", "badge", removing ? "Removing…" : isNew ? "new" : "signed in");
    const actions = el(doc, "div", "row-actions");
    if (mine) {
      actions.append(button("sign-out", "btn sm signout-btn", st.signingOut ? "Signing out…" : "Sign out", () => void signOut()));
    } else if (!removing && st.confirmId !== id) {
      actions.append(button(`remove ${id}`, "btn sm danger remove-btn", "Remove", () => askRemove(id), `Remove ${name}`));
    }
    wrap.append(mixed("div", "pair", label, chip, actions));
    if (mine && st.code) wrap.append(st.code.box);
    if (st.confirmId === id) wrap.append(removeQuestion(id, name));
    return wrap;
  }

  function removeQuestion(id, name) {
    const box = mixed(
      "div",
      "row-note err",
      `Remove "${name}"? It is signed out at once and needs a new code to come back.`,
      mixed(
        "div",
        "btn-row",
        button("confirm-remove", "btn sm danger confirm-remove", "Remove", () => void removeDevice(id, name), `Remove ${name} now`),
        button("cancel-remove", "btn sm ghost confirm-cancel", "Cancel", () => {
          st.confirmId = "";
          render();
          focus.to(`remove ${id}`);
        }),
      ),
    );
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", `Remove ${name}?`);
    return box;
  }

  function askRemove(id) {
    if (st.removingId) return;
    st.confirmId = id;
    st.message = ["", ""];
    render();
    focus.to("cancel-remove");
  }

  async function removeDevice(id, name) {
    st.confirmId = "";
    st.removingId = id;
    render();
    const res = await call((f) => deleteDevice(f, id));
    if (st.left) return;
    st.removingId = "";
    if (res?.ok || res?.status === 404) { // 404: another device removed it first
      st.removals++;
      st.devices = st.devices.filter((d) => d.id !== id);
      st.message = [`"${name}" is removed and signed out.`, "ok"];
    } else {
      st.message = [`Kheira could not remove "${name}". Try again.`, "err"];
    }
    render();
  }

  async function signOut() {
    if (st.signingOut) return;
    st.signingOut = true;
    st.message = ["", ""];
    render();
    const signedOutPage = `${SIGN_IN_PAGE}#out`;
    const res = await call(postSignOut, signedOutPage);
    if (st.left) return;
    if (res?.ok) {
      leave(signedOutPage);
      return;
    }
    st.signingOut = false;
    st.message = ["Kheira could not sign this device out. Try again.", "err"];
    render();
  }

  function drawNotice() {
    const fresh = newDevices();
    dom.notice.hidden = fresh.length === 0;
    draw(dom.notice, JSON.stringify(fresh.map((d) => [d.id, d.name, d.last_addr])), "devices-title", () =>
      fresh.map((d) => {
        const words = mixed("span", "", bold("A new device signed in just now:"), ` ${d.name}${d.last_addr ? `, from ${d.last_addr}` : ""}. Was that you?`);
        const yes = button(`yes ${d.id}`, "btn sm notice-yes", "Yes", () => {
          st.known.add(d.id);
          try {
            store().setItem(KNOWN_DEVICES_KEY, JSON.stringify(st.devices.map((x) => x.id).filter((id) => st.known.has(id))));
          } catch {
            // not remembered: a reload within the 10 minutes asks again
          }
          render();
        });
        const no = button(`no ${d.id}`, "btn sm danger notice-no", "No, remove it", () => askRemove(d.id));
        const box = mixed("div", "notice", words, mixed("div", "btn-row", yes, no));
        box.setAttribute("role", "alert");
        return box;
      }),
    );
  }

  /* ---- a code for a new device ---- */

  async function addDevice() {
    if (st.adding) return;
    st.adding = true;
    st.message = ["", ""];
    render();
    // The box shows the fingerprint and the addresses of this moment, and a device that is not in this list used the code.
    await Promise.all([loadSetup(), loadDevices()]);
    const res = st.left || st.infoLost || st.devicesLost ? null : await call(postDeviceCode);
    if (st.left) return;
    st.adding = false;
    endCode();
    if (res?.ok && res.data?.code) {
      const { code, expires_at } = res.data;
      st.code = { text: `${code.slice(0, 4)}-${code.slice(4)}`, until: Date.parse(expires_at), before: new Set(st.devices.map((d) => d.id)), dead: false };
      st.code.box = codeBox();
      timerId = setInt(() => countDown(), 1000);
    } else if (!st.devicesLost) {
      st.message = ["A code could not be made. Press Add a device to try again.", "err"];
    }
    render();
    focus.to(st.code ? "code-box" : "add-device");
  }

  function endCode() {
    st.code = null;
    if (timerId !== null) clrInt(timerId);
    timerId = null;
  }

  function timeLeft() {
    const left = Math.max(0, Math.floor((st.code.until - coreNow()) / 1000));
    const minutes = Math.floor(left / 60);
    return { left, text: `Works once. Valid for ${minutes ? `${minutes} min ` : ""}${left % 60} s.` };
  }

  async function countDown() {
    const code = st.code;
    if (!code || code.dead) return;
    const { left, text } = timeLeft();
    code.timer.textContent = text;
    if (left > 0) return;
    code.dead = true;
    await loadDevices(); // somebody may have used it in its last seconds; then the box is gone
    if (st.code !== code) return;
    code.box = codeBox();
    drawn.delete(dom.list);
    render();
  }

  function codeBox() {
    const { text, dead } = st.code;
    const box = el(doc, "div", "row-install code-box");
    box.tabIndex = -1;
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Add a device");
    focus.name("code-box", box);
    const buttons = mixed(
      "div",
      "btn-row",
      button("new-code", dead ? "btn sm pri code-new" : "btn sm code-new", "New code", () => void addDevice()),
      button("close-code", "btn sm ghost code-close", "Close", () => {
        endCode();
        render();
        focus.to("add-device");
      }),
    );
    const bigCode = mixed("p", "code-line", el(doc, "span", dead ? "codebig dead" : "codebig", text));
    if (dead) {
      const gone = el(doc, "p", "feedback-line warn", "This code has run out. Nobody used it.");
      gone.setAttribute("role", "status");
      box.append(mixed("p", "install-lead", bold("Add a device.")), bigCode, gone, buttons);
      return box;
    }
    const { local_name: name, addr, page_fingerprint: print } = st.info;
    const help = el(doc, "details", "more");
    help.append(
      focus.name("fingerprint-help", el(doc, "summary", "", "How to see the fingerprint in the browser")),
      mixed("ul", "steps", ...FINGERPRINT_HELP.map(([browser, words]) => mixed("li", "", bold(browser), words))),
    );
    const steps = mixed(
      "ol",
      "steps",
      mixed("li", "", "Open ", mono(pageUrl(name || addr)), " in its browser.", ...(name ? [" If the browser cannot find it, open ", mono(pageUrl(addr)), "."] : [])),
      mixed("li", "", "The browser warns about the certificate. Before you continue, compare the fingerprint the browser shows with this one:", el(doc, "span", "fp", print), help),
      el(doc, "li", "", "Type this code:"),
    );
    st.code.timer = el(doc, "span", "code-timer", timeLeft().text);
    box.append(
      mixed("p", "install-lead", bold("Add a device."), " On the new device, connected to the same network:"),
      steps,
      bigCode,
      mixed("div", "install-meta", st.code.timer),
      el(doc, "p", "hint", 'On the sign-in page there, "Stop the browser\'s warning on this device" removes the warning for good.'),
      buttons,
    );
    return box;
  }

  /* ---- what the page reads ---- */

  /** Also tells the kind when GET /ops/setup could not: a Tailscale group has no device list and answers 404. */
  async function loadDevices() {
    if (st.left) return;
    const removals = st.removals;
    const res = await call(fetchDevices);
    if (st.left || removals !== st.removals) return;
    const list = res?.ok && Array.isArray(res.data?.devices) ? res.data.devices : null;
    if (st.kind !== "local") {
      if (res?.status === 404) st.kind = "tailscale";
      if (!list || st.kind) return;
      st.infoLost = true;
      turnLocal();
    }
    st.devicesLost = !list;
    if (list) {
      st.devices = [...list.filter((d) => d.this_browser), ...list.filter((d) => !d.this_browser)];
      if (st.code && list.some((d) => !st.code.before.has(d.id))) endCode(); // a code works once
    }
    render();
  }

  /** GET /ops/setup answered. */
  function setupRead(info) {
    if (!isLocalGroup(info)) {
      st.kind = "tailscale";
      return;
    }
    st.info = info;
    st.infoLost = false;
    turnLocal();
    render();
  }

  /** GET /ops/setup failed in a local group. */
  function setupLost() {
    st.infoLost = true;
    render();
  }

  function close() {
    if (timerId !== null) clrInt(timerId);
    timerId = null;
  }

  return { kind: () => st.kind, isLocal: () => st.kind === "local", setupRead, setupLost, loadDevices, close };
}

export function mountTeam(root, opts = {}) {
  const doc = opts.doc ?? root?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const clipboard = opts.clipboard ?? (typeof navigator !== "undefined" ? navigator.clipboard : null);
  const setInt = opts.setInterval ?? globalThis.setInterval.bind(globalThis);
  const clrInt = opts.clearInterval ?? globalThis.clearInterval.bind(globalThis);
  const pollMs = opts.pollMs ?? TEAM_POLL_INTERVAL_MS;
  const navigate = opts.navigate ?? pageNavigate;
  const pageLoader = createPageLoader(doc);

  const byId = (id) => root?.querySelector?.(`#${id}`) ?? doc?.getElementById?.(id) ?? null;
  const dom = {
    sampleTag: byId("sample-tag"),
    ownerBadge: byId("owner-login"),
    authkeySection: byId("authkey-section"),
    authkeyForm: byId("authkey-form"),
    authkeyInput: byId("authkey-input"),
    authkeySave: byId("authkey-save"),
    authkeyFeedback: byId("authkey-feedback"),
    flowSlot: byId("flow-slot"),
    teamCount: byId("team-count"),
    addMachineBtn: byId("add-machine-btn"),
    summary: byId("team-summary"),
    pairs: byId("pairs"),
    status: byId("status"),
    nextBtn: byId("next-btn"),
    assistSlot: byId("assist-slot"),
  };

  const state = {
    setupInfo: null,
    authkeySaved: false,
    sampleData: false,
    overlord: null,
    members: [],
    installLines: new Map(),
    pendingRequestIndex: null,
    approvingNodeId: "",
    statusText: "",
    /** From GET /mission/api/flow; after setup the step nav hides and Finish setup becomes Done. */
    setupComplete: false,
    /** Local group: the row whose install line is being made (-1: none), and the machine whose "i" is open. */
    making: -1,
    aboutOpen: "",
  };

  let timerId = null;
  let setupTried = false;
  let setupProblem = "";
  const focus = createFocus(doc);
  focus.name("add-machine", dom.addMachineBtn);
  const group = createLocalGroup({
    doc,
    root,
    byId,
    doFetch,
    loadSetup,
    clipboard,
    navigate,
    focus,
    opts,
    onLocal() {
      // the Connection card says it when /ops/setup could not be read
      if (state.statusText === setupProblem) state.statusText = "";
      render();
    },
  });

  function authkeyReady() {
    return Boolean(group.isLocal() || state.setupInfo?.authkey_present || state.authkeySaved);
  }

  function renderHeaderAndCounter() {
    const model = deriveStepModel(state.setupInfo, { authkeySaved: state.authkeySaved });
    if (dom.sampleTag) dom.sampleTag.hidden = !state.sampleData;
    if (dom.ownerBadge) {
      dom.ownerBadge.textContent =
        state.setupInfo?.owner_login || (state.sampleData ? SAMPLE_TEAM_FIXTURE.owner_login : "—");
    }
    if (dom.authkeySection) {
      dom.authkeySection.hidden = state.setupInfo ? !model.showAuthKey : true;
    }

    if (dom.teamCount) dom.teamCount.textContent = `· ${state.members.length}`;
    if (dom.addMachineBtn) dom.addMachineBtn.disabled = state.members.length >= MAX_TEAM_SIZE || state.making >= 0;
    if (dom.summary) {
      const joined = state.members.filter((m) => m.state === "joined").length;
      const waiting = state.members.length - joined;
      dom.summary.textContent = waiting > 0 ? `${joined} joined · ${waiting} not joined yet` : "";
      dom.summary.hidden = waiting === 0;
    }
    if (dom.flowSlot) dom.flowSlot.hidden = state.setupComplete;
    if (dom.nextBtn) {
      dom.nextBtn.textContent = state.setupComplete ? "Done" : "Finish setup";
      dom.nextBtn.title = state.setupComplete ? "Back to Operation" : "";
    }
    if (dom.status) dom.status.textContent = state.statusText;
  }

  function renderInstallBox(wrap, member, index) {
    const key = memberKey(member, index);
    const info = state.installLines.get(key);
    if (!info) return;

    const box = el(doc, "div", "row-install");
    const lead = el(
      doc,
      "p",
      "install-lead",
      `Install line for this machine. Shown once, kept out of the chat history; run it on the new machine before it expires.${group.isLocal() ? ` ${SAME_NETWORK}` : ""}`,
    );
    const tabs = el(doc, "div", "ostabs");
    tabs.setAttribute("role", "tablist");

    for (const os of ["linux", "windows"]) {
      const active = info.os === os;
      const btn = el(doc, "button", active ? "os-btn act" : "os-btn", os === "linux" ? "Linux" : "Windows");
      btn.type = "button";
      btn.dataset.os = os;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(active));
      btn.addEventListener("click", () => void sendRequest(index, os));
      focus.name(`${os} ${key}`, btn);
      tabs.append(btn);
    }

    const codeline = el(doc, "div", "codeline");
    const pre = el(doc, "pre", "install-box", info.line || "");
    pre.tabIndex = 0;
    const copyBtn = el(doc, "button", info.copied ? "btn pri copy-btn copied" : "btn pri copy-btn", info.copied ? "Copied" : "Copy");
    copyBtn.type = "button";
    focus.name(`copy ${key}`, copyBtn);
    copyBtn.addEventListener("click", async () => {
      try {
        await copyText(clipboard, info.line);
        info.copied = true;
        info.feedback = "Copied install line to clipboard.";
        info.feedbackTone = "ok";
        render();
      } catch (err) {
        info.feedback = `Copy failed: ${err?.message ?? err}`;
        info.feedbackTone = "err";
        render();
      }
    });
    // Hide drops the line for good (a new one needs Send request again)
    const hideBtn = el(doc, "button", "btn install-hide", "Hide");
    hideBtn.type = "button";
    focus.name(`hide ${key}`, hideBtn);
    hideBtn.addEventListener("click", () => {
      state.installLines.delete(key);
      render();
    });
    codeline.append(pre, copyBtn, hideBtn);

    const meta = el(doc, "div", "install-meta");
    const expires = info.expires_at && group.isLocal() ? timeText(info.expires_at) : info.expires_at;
    meta.append(el(doc, "span", "install-expiry", expires ? `Expires: ${expires}` : ""));
    if (info.feedback) {
      meta.append(el(doc, "span", `feedback-line ${info.feedbackTone || ""}`, info.feedback));
    }

    box.append(lead, tabs, codeline, meta);
    wrap.append(box);
  }

  /** A small link icon to that machine's own page; the full words stay as label and tooltip. */
  function trellisLink(name, pageUrl) {
    if (typeof pageUrl !== "string" || !/^https?:\/\//i.test(pageUrl)) return null;
    const words = `Open ${name || "machine"}'s Kheira`;
    const a = el(doc, "a", "trellis-link icon-link", "↗");
    a.setAttribute("aria-label", words);
    a.title = words;
    a.href = pageUrl;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }

  function browserOverlord() {
    if (typeof window === "undefined") return null;
    const loc = window.location;
    if (!loc || !/^https?:$/i.test(loc.protocol || "") || !loc.origin || loc.origin === "null") return null;
    return { name: "Overlord", page_url: `${loc.origin}/mission/` };
  }

  function renderOverlordRow() {
    const ov = state.overlord?.page_url ? state.overlord : browserOverlord();
    const local = group.isLocal();
    const openLink = ov ? trellisLink(local ? "the main machine" : ov.name || "Overlord", ov.page_url) : null;
    if (!openLink) return null;
    const wrap = el(doc, "div", "pair-wrap overlord-wrap");
    const row = el(doc, "div", "pair overlord-row");
    const nameEl = el(doc, "span", "overlord-name", `${local ? "Main machine" : ov.name || "Overlord"} · this machine`);
    const self = el(doc, "span", "self-chip", "this machine");
    const actions = el(doc, "div", "row-actions");
    actions.append(focus.name("open main", openLink));
    row.append(nameEl, self, actions);
    wrap.append(row);
    return wrap;
  }

  /** Screen 11a: a joined machine of a local group has no page this device could open; the small i says why. */
  function aboutPage(name, key) {
    const open = state.aboutOpen === key;
    const btn = el(doc, "button", "icon-link about-btn", "i");
    btn.type = "button";
    btn.setAttribute("aria-label", `About ${name}'s own Kheira page`);
    btn.setAttribute("aria-expanded", String(open));
    btn.addEventListener("click", () => {
      state.aboutOpen = open ? "" : key;
      renderRows();
    });
    focus.name(`about ${key}`, btn);
    if (!open) return { btn };
    const own = el(doc, "p");
    own.append(el(doc, "b", "", `${name}'s own Kheira page`), ` opens on that machine only: sit at ${name} and open `, el(doc, "span", "mono", "http://127.0.0.1:4480"), ".");
    const operate = el(doc, "p");
    operate.append("From this device, use ", el(doc, "b", "", "Operate"), `: it shows ${name}'s screens and lets you take over, stop and approve.`);
    const link = el(doc, "a", "btn sm pri", "Open Operate");
    link.href = FLOW_ROUTES.operate;
    const row = el(doc, "div", "btn-row");
    row.append(focus.name(`operate ${key}`, link));
    const note = el(doc, "div", "row-note");
    note.append(own, operate, row);
    return { btn, note };
  }

  function badgeText(member, index) {
    return state.making === index ? "Making the install line…" : badgeLabelForState(member.state);
  }

  /** The poll draws the rows anew every 3 seconds; in a local group the keyboard keeps its place. */
  function renderRows() {
    if (!dom.pairs) return;
    const draw = () => dom.pairs.replaceChildren(...machineRows());
    if (group.isLocal()) focus.keep(draw, "add-machine");
    else draw();
  }

  function machineRows() {
    const ovRow = renderOverlordRow();
    if (state.members.length === 0) {
      const words = "No machines yet. Add machine gives you a one-time install line for the new machine.";
      const hint = el(doc, "p", "hint", group.isLocal() ? `${words} ${SAME_NETWORK}` : words);
      return ovRow ? [ovRow, hint] : [hint];
    }

    const rows = state.members.map((m, i) => {
      const wrap = el(doc, "div", "pair-wrap");
      wrap.dataset.index = String(i);
      if (m.member_id) wrap.dataset.memberId = m.member_id;

      const row = el(doc, "div", "pair");

      const nameInput = el(doc, "input", "member-name");
      nameInput.type = "text";
      nameInput.placeholder = "Machine name";
      nameInput.value = m.name || "";
      nameInput.dataset.index = String(i);
      nameInput.setAttribute("aria-label", `Machine ${i + 1} name`);
      nameInput.addEventListener("input", (ev) => {
        m.name = ev?.target?.value ?? nameInput.value ?? "";
      });
      nameInput.addEventListener("blur", () => {
        void saveTeam();
      });

      const agentNo = m.agent_no || i + 1;
      const badge = el(doc, "span", "badge", badgeText(m, i));
      const key = memberKey(m, i);
      // the install line is there, or it is being made
      const lineOnTheWay = group.isLocal() && (state.making === i || state.installLines.has(key));

      const actions = el(doc, "div", "row-actions");
      if (m.state === "pending" && m.node_id) {
        const isApproving = state.approvingNodeId === m.node_id;
        const approveBtn = el(doc, "button", "btn pri approve-btn", isApproving ? "Approving…" : "Approve");
        approveBtn.type = "button";
        approveBtn.disabled = isApproving;
        approveBtn.addEventListener("click", () => void approveMember(m.node_id));
        actions.append(focus.name(`approve ${key}`, approveBtn));
      } else if (m.state !== "joined" && !lineOnTheWay) {
        const sendBtn = el(doc, "button", "btn send-btn", "Send request");
        sendBtn.type = "button";
        sendBtn.addEventListener("click", () => void sendRequest(i));
        actions.append(focus.name(`send ${key}`, sendBtn));
      }
      const name = m.name || `Agent #${agentNo}`;
      const openLink = trellisLink(name, m.page_url);
      if (openLink) actions.append(focus.name(`open ${key}`, openLink));
      const about = !openLink && group.isLocal() && m.state === "joined" ? aboutPage(name, key) : null;
      if (about) actions.append(about.btn);

      row.append(nameInput, badge, actions);
      wrap.append(row);
      if (about?.note) wrap.append(about.note);
      renderInstallBox(wrap, m, i);
      return wrap;
    });

    return ovRow ? [ovRow, ...rows] : rows;
  }

  function render() {
    renderHeaderAndCounter();
    renderRows();
  }

  async function loadSetup() {
    if (!doFetch) return;
    try {
      const { ok, status, data } = await fetchSetupInfo(doFetch);
      if (ok && (isLocalGroup(data) || !group.isLocal())) {
        state.setupInfo = data;
        group.setupRead(data);
        renderHeaderAndCounter();
        return;
      }
      setupProblem = data?.message || `Unable to load setup (${status})`;
    } catch (err) {
      setupProblem = `Setup unavailable: ${err?.message ?? err}`;
    }
    if (group.isLocal()) group.setupLost();
    else state.statusText = setupProblem;
    renderHeaderAndCounter();
  }

  async function firstLoad() {
    await loadSetup();
    setupTried = true;
    if (doFetch && group.kind() !== "tailscale") await group.loadDevices();
  }

  /**
   * What a poll reads besides the team: nothing in a Tailscale group. When the first GET /ops/setup failed the kind is
   * still open, and the device list tells it.
   */
  async function pollGroup() {
    if (!setupTried || group.kind() === "tailscale") return;
    await Promise.all([group.isLocal() && loadSetup(), group.loadDevices()]);
  }

  async function saveAuthKey(explicitKey) {
    if (!doFetch) return;
    const raw = explicitKey !== undefined ? explicitKey : dom.authkeyInput?.value || "";
    const authkey = String(raw).trim();
    if (!authkey) {
      setFeedback(dom.authkeyFeedback, "Enter a Tailscale auth key first.", "err");
      return;
    }
    setButtonLoading(dom.authkeySave, true);
    pageLoader.start();
    setFeedback(dom.authkeyFeedback, "Saving auth key…");
    try {
      const { ok, status, data, alreadyConfigured } = await postAuthKey(doFetch, authkey);
      if (!ok && !alreadyConfigured) {
        setFeedback(dom.authkeyFeedback, data?.message || `Save failed (${status})`, "err");
        return;
      }
      state.authkeySaved = true;
      state.setupInfo = { ...(state.setupInfo || {}), authkey_present: true };
      if (dom.authkeyInput) dom.authkeyInput.value = "";
      setFeedback(dom.authkeyFeedback, alreadyConfigured ? "Auth key is already configured." : "Auth key saved.", "ok");
      renderHeaderAndCounter();
      if (state.pendingRequestIndex !== null) {
        const idx = state.pendingRequestIndex;
        state.pendingRequestIndex = null;
        await sendRequest(idx);
      }
    } catch (err) {
      setFeedback(dom.authkeyFeedback, `Save failed: ${err?.message ?? err}`, "err");
    } finally {
      pageLoader.stop();
      setButtonLoading(dom.authkeySave, false);
    }
  }

  function normalizeMembers(list) {
    return (Array.isArray(list) ? list : []).map((m, idx) => ({
      member_id: m.member_id || "",
      name: m.name || "",
      agent_no: m.agent_no || idx + 1,
      state: m.state || "not_sent",
      node_id: m.node_id || "",
      expires_at: m.expires_at || "",
      page_url: m.page_url || "",
    }));
  }

  function applySampleFixture(reason) {
    state.sampleData = true;
    state.members = normalizeMembers(SAMPLE_TEAM_FIXTURE.members);
    state.statusText = reason ? `${reason} (showing sample data)` : "Showing sample data";
    render();
  }

  async function loadTeam({ fromPoll = false } = {}) {
    if (!doFetch) return;
    try {
      const res = await doFetch("/mission/api/team", { headers: { Accept: "application/json" } });
      const data = await readJsonSafe(res);
      if (!res.ok) {
        if (!fromPoll) {
          applySampleFixture(data?.error?.message || data?.message || `Unable to load team (${res.status})`);
        }
        return;
      }
      state.sampleData = false;
      state.overlord = data?.overlord || null;
      const next = normalizeMembers(data?.members);
      const active = doc?.activeElement;
      const editingIdx =
        fromPoll && active?.classList?.contains?.("member-name") ? Number(active.dataset?.index) : -1;
      if (editingIdx >= 0 && next[editingIdx] && state.members[editingIdx]) {
        next[editingIdx].name = state.members[editingIdx].name;
      }
      state.members = next;
      if (editingIdx >= 0) {
        renderHeaderAndCounter();
        const wraps = dom.pairs?.querySelectorAll?.(".pair-wrap") || [];
        for (const wrap of wraps) {
          const i = Number(wrap.dataset?.index);
          const badge = wrap.querySelector?.(".badge");
          if (badge && state.members[i]) {
            badge.textContent = badgeText(state.members[i], i);
          }
        }
      } else {
        render();
      }
    } catch (err) {
      if (!fromPoll) {
        applySampleFixture(`Team unavailable: ${err?.message ?? err}`);
      }
    }
  }

  async function saveTeam() {
    if (!doFetch) return true;
    try {
      const res = await doFetch("/mission/api/team", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          members: state.members.map((m) =>
            m.member_id ? { member_id: m.member_id, name: m.name || "" } : { name: m.name || "" },
          ),
        }),
      });
      const data = await readJsonSafe(res);
      if (!res.ok) {
        state.statusText = data?.error?.message || data?.message || `Save failed (${res.status})`;
        if (res.status === 409) await loadTeam();
        else renderHeaderAndCounter();
        return false;
      }
      state.sampleData = false;
      state.members = normalizeMembers(data?.members);
      state.statusText = "Saved";
      render();
      return true;
    } catch (err) {
      state.statusText = `Save failed: ${err?.message ?? err}`;
      renderHeaderAndCounter();
      return false;
    }
  }

  /**
   * "Add machine" replaces the -/number/+ size controls. One new row, saved, then its one-time install line
   * (the copy box). With no auth key saved yet it asks for the key first and never saves the typed one by itself.
   * A local group needs no key.
   */
  async function addMachine() {
    if (state.members.length >= MAX_TEAM_SIZE) return false;
    const pressed = doc?.activeElement === dom.addMachineBtn;
    state.members.push(newMember(state.members));
    if (group.isLocal()) state.making = state.members.length - 1;
    render();
    try {
      const ok = await saveTeam();
      if (!ok) return false;
      await sendRequest(state.members.length - 1);
      return true;
    } finally {
      setMaking(-1);
      if (pressed && group.isLocal()) focus.to("add-machine"); // it was off while the line was made
    }
  }

  /** Screen 9b, in a local group only. */
  function setMaking(index) {
    if (!group.isLocal() || state.making === index) return;
    state.making = index;
    render();
  }

  /** Is setup complete? (GET /mission/api/flow; missing or failing means not yet.) */
  async function loadFlow() {
    if (!doFetch) return;
    try {
      const res = await doFetch("/mission/api/flow", { headers: { Accept: "application/json" } });
      const data = res?.ok ? await readJsonSafe(res) : null;
      state.setupComplete = data?.setup_complete === true;
    } catch {
      state.setupComplete = false;
    }
    renderHeaderAndCounter();
  }

  async function sendRequest(index, osOverride) {
    const member = state.members[index];
    if (!member) return;

    if (!authkeyReady()) {
      state.pendingRequestIndex = index;
      if (dom.authkeySection) dom.authkeySection.hidden = false;
      setFeedback(dom.authkeyFeedback, "Save a Tailscale auth key first before sending a request.", "err");
      dom.authkeyInput?.focus?.();
      return;
    }

    if (!member.member_id) {
      const ok = await saveTeam();
      if (!ok || !state.members[index]?.member_id) return;
    }

    const current = state.members[index];
    const key = memberKey(current, index);
    const existing = state.installLines.get(key);
    // In a local group Windows comes first: the core refuses the Linux line while install.sh cannot join such a group
    // (localNoLinux in core/internal/fleetd/invite.go), and the tabs come only with a line.
    const firstOs = group.isLocal() ? "windows" : "linux";
    const os = osOverride === "windows" || osOverride === "linux" ? osOverride : existing?.os || firstOs;

    if (!doFetch) return;
    if (!existing) setMaking(index);
    try {
      const { ok, status, data } = await postInstallLine(doFetch, { os, label: current.member_id });
      if (!ok) {
        state.statusText = data?.error?.message || data?.message || `Install line failed (${status})`;
        renderHeaderAndCounter();
        return;
      }
      state.installLines.set(key, {
        os: data?.os || os,
        line: data?.line || "",
        expires_at: data?.expires_at || "",
        copied: false,
        feedback: "",
        feedbackTone: "",
      });
      // a poll may have brought a new list in the meantime
      const row = state.members.find((m) => m.member_id === current.member_id) ?? current;
      if (row.state === "not_sent" || row.state === "expired") {
        row.state = "request_sent";
        if (data?.expires_at) row.expires_at = data.expires_at;
      }
      if (group.isLocal()) state.statusText = ""; // an older refusal is over
      render();
    } catch (err) {
      state.statusText = `Install line error: ${err?.message ?? err}`;
      renderHeaderAndCounter();
    } finally {
      setMaking(-1);
    }
  }

  async function approveMember(nodeId) {
    if (!doFetch || !nodeId) return;
    state.approvingNodeId = nodeId;
    render();
    try {
      const { ok, status, data } = await postApproveNode(doFetch, nodeId);
      if (!ok) {
        state.statusText = data?.error?.message || data?.message || `Approve failed (${status})`;
        return;
      }
      await loadTeam();
    } catch (err) {
      state.statusText = `Approve failed: ${err?.message ?? err}`;
    } finally {
      state.approvingNodeId = "";
      render();
    }
  }

  async function applyPatch(patch) {
    if (!patch || typeof patch !== "object") return;
    const minAllowed = lastProtectedIndex(state.members) + 1;
    let targetSize = state.members.length;
    if (typeof patch.size === "number" && Number.isFinite(patch.size)) {
      targetSize = Math.max(minAllowed, Math.min(MAX_TEAM_SIZE, Math.trunc(patch.size)));
    } else if (Array.isArray(patch.members)) {
      targetSize = Math.max(minAllowed, Math.min(MAX_TEAM_SIZE, patch.members.length));
    }

    while (state.members.length < targetSize) {
      state.members.push(newMember(state.members));
    }
    if (targetSize < state.members.length) {
      state.members = state.members.slice(0, targetSize);
    }

    if (Array.isArray(patch.members)) {
      for (let i = 0; i < Math.min(patch.members.length, state.members.length); i++) {
        const entry = patch.members[i];
        if (entry && typeof entry.name === "string") {
          state.members[i].name = entry.name;
        }
      }
    }

    render();
    await saveTeam();
  }

  /** Finish setup: POST /mission/api/flow/finish, then open the Operation page. A 409 shows its reason. */
  async function finish() {
    // After setup the button is "Done": back to Operation, nothing to finish
    if (state.setupComplete) {
      navigate(FLOW_ROUTES.operate);
      return true;
    }
    if (!doFetch) {
      navigate(FLOW_ROUTES.operate);
      return false;
    }
    setButtonLoading(dom.nextBtn, true);
    pageLoader.start();
    try {
      const res = await doFetch("/mission/api/flow/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: "{}",
      });
      const data = await readJsonSafe(res);
      if (res.ok) {
        state.statusText = "Setup finished";
        render();
        navigate(FLOW_ROUTES.operate);
        return true;
      }
      state.statusText = data?.error?.message || data?.message || `Could not finish setup (${res.status})`;
    } catch (err) {
      state.statusText = `Could not finish setup: ${err?.message ?? err}`;
    } finally {
      pageLoader.stop();
      setButtonLoading(dom.nextBtn, false);
    }
    render();
    return false;
  }

  async function initAssist() {
    if (!dom.assistSlot) return;
    let mountFn = opts.mountAssist;
    if (!mountFn) {
      try {
        const mod = await import("./assist-panel.mjs");
        mountFn = mod?.mountAssist;
      } catch {
        return;
      }
    }
    if (typeof mountFn === "function") {
      mountFn(dom.assistSlot, {
        screen: "team",
        doc,
        fetch: doFetch,
        getForm: () => ({
          size: state.members.length,
          members: state.members.map((m) => ({ name: m.name || "" })),
        }),
        onApplyPatch: applyPatch,
      });
    }
  }

  if (dom.authkeyForm) {
    dom.authkeyForm.addEventListener("submit", (ev) => {
      ev?.preventDefault?.();
      void saveAuthKey();
    });
  }
  if (dom.authkeySave && !dom.authkeyForm) {
    dom.authkeySave.addEventListener("click", () => void saveAuthKey());
  }
  if (dom.addMachineBtn) {
    dom.addMachineBtn.addEventListener("click", () => void addMachine());
  }
  if (dom.nextBtn) {
    dom.nextBtn.addEventListener("click", () => void finish());
  }

  render();
  const ready = pageLoader.track(() => Promise.all([firstLoad(), loadTeam(), loadFlow(), initAssist()]));
  timerId = setInt(() => Promise.all([loadTeam({ fromPoll: true }), pollGroup()]), pollMs);

  return {
    ready,
    loadSetup,
    saveAuthKey,
    loadTeam,
    saveTeam,
    addMachine,
    sendRequest,
    approveMember,
    applyPatch,
    finish,
    goNext: finish,
    state: () => ({ ...state, members: state.members.map((m) => ({ ...m })) }),
    close() {
      if (timerId !== null) {
        clrInt(timerId);
        timerId = null;
      }
      group.close();
    },
  };
}

if (typeof document !== "undefined") {
  import("./flow-nav.mjs")
    .then((m) => m.mountFlowNav(document.getElementById("flow-slot"), { current: "team" }))
    .catch(() => {});
}

if (typeof document !== "undefined") {
  const root = document.getElementById("team-root");
  if (root) mountTeam(root);
}
