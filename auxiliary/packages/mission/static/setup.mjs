// Trellis first-run setup page (/mission/static/setup.html).
// Implements specs/010-ops-setup/spec.md scenarios 1 & 2 and specs/010-ops-setup/tasks.md "HTTP shapes" (/ops/setup/*, GET /mission/api/machines).
// Plain ES module, no build step. All DOM text updates use textContent only.

import { node as el } from "./page-kit.mjs";

export const POLL_INTERVAL_MS = 2000;

function setStepClasses(node, { done, cur }) {
  if (!node) return;
  node.classList.toggle("done", Boolean(done));
  node.classList.toggle("cur", Boolean(cur && !done));
}

function setFeedback(node, text, tone = "") {
  if (!node) return;
  node.textContent = text;
  node.className = tone ? `feedback-line ${tone}` : "feedback-line";
}

/** GET /ops/setup has the field network only in a group on a local network (docs/v1.5.0/ax20-tailscale-optional.md D4). */
export const isLocalGroup = (setupInfo) => setupInfo?.network === "local";

/**
 * Derive the UI step model from GET /ops/setup and local setup state.
 */
export function deriveStepModel(setupInfo, state = {}) {
  const ownerLogin = setupInfo?.owner_login || "";
  // a local group needs no key
  const authkeyPresent = Boolean(isLocalGroup(setupInfo) || setupInfo?.authkey_present || state.authkeySaved);
  const machines = Array.isArray(state.machines) ? state.machines : [];
  const hasJoinedMinion = machines.some((m) => m.role === "minion" && m.state === "active" && Boolean(m.online));

  let joinStatus = "loading";
  let joinMessage = "Checking machines…";
  if (state.machinesStatus === 501) {
    joinStatus = "not_ready";
    joinMessage = "join list not ready";
  } else if (state.machinesError) {
    joinStatus = "error";
    joinMessage = state.machinesError;
  } else if (state.machinesStatus === 200) {
    joinStatus = "ready";
    const onlineCount = machines.filter((m) => m.online).length;
    joinMessage = `Live · ${onlineCount} ${onlineCount === 1 ? "machine" : "machines"} online`;
  }

  return {
    ownerText: ownerLogin ? `You are ${ownerLogin}` : "Loading owner…",
    overlordHost: setupInfo?.overlord_host || "—",
    getDirOk: setupInfo ? setupInfo.get_dir_ok !== false : true,
    showAuthKey: Boolean(setupInfo && !authkeyPresent),
    step1Done: Boolean(ownerLogin),
    step2Done: Boolean(setupInfo && authkeyPresent),
    step3Done: Boolean(state.installLine?.line),
    step4Done: hasJoinedMinion,
    joinStatus,
    joinMessage,
  };
}

/**
 * Classify a machine entry from GET /mission/api/machines for the join list.
 */
export function classifyMachine(machine) {
  const state = machine?.state || "";
  const online = Boolean(machine?.online);
  const role = machine?.role || "minion";
  if (state === "quarantined") {
    return { canApprove: true, isJoined: false, badgeText: "quarantined", badgeKind: "attn" };
  }
  if (role === "minion" && state === "active" && online) {
    return { canApprove: false, isJoined: true, badgeText: "joined", badgeKind: "ok" };
  }
  if (state === "active" && online) {
    return { canApprove: false, isJoined: false, badgeText: "online", badgeKind: "ok" };
  }
  if (state === "active" && !online) {
    return { canApprove: false, isJoined: false, badgeText: "offline", badgeKind: "off" };
  }
  return {
    canApprove: false,
    isJoined: false,
    badgeText: state || (online ? "online" : "offline"),
    badgeKind: state === "revoked" ? "block" : "off",
  };
}

/**
 * Render the machine join list into listEl using textContent only.
 */
export function renderJoinList(listEl, machines, opts = {}) {
  if (!listEl) return;
  const doc = opts.doc ?? listEl.ownerDocument;
  if (opts.status && opts.status !== 200) {
    listEl.replaceChildren();
    return;
  }
  const items = Array.isArray(machines) ? machines : [];
  if (items.length === 0) {
    listEl.replaceChildren(el(doc, "p", "step-desc", "No machines have reported in yet."));
    return;
  }
  const approvingId = opts.approvingId || "";
  const rows = items.map((m) => {
    const info = classifyMachine(m);
    const rowCls = info.isJoined
      ? "jrow joined"
      : info.canApprove
        ? "jrow quarantined"
        : "jrow";
    const row = el(doc, "div", rowCls);
    if (m.node_id) row.dataset.nodeId = m.node_id;

    const left = el(doc, "div", "jrow-info");
    left.append(el(doc, "span", "jrow-host", m.host || m.node_id || "unknown"));
    const metaParts = [m.role || "minion", m.os || "unknown", m.online ? "online" : "offline"];
    left.append(el(doc, "span", "jrow-meta", metaParts.join(" · ")));

    const actions = el(doc, "div", "jrow-actions");
    actions.append(el(doc, "span", `status-chip ${info.badgeKind}`, info.badgeText));

    if (info.canApprove && m.node_id) {
      const btn = el(doc, "button", "btn pri approve-btn", approvingId === m.node_id ? "Approving…" : "Approve");
      btn.type = "button";
      btn.disabled = approvingId === m.node_id;
      btn.addEventListener("click", () => {
        if (opts.onApprove) void opts.onApprove(m.node_id);
      });
      actions.append(btn);
    }

    row.append(left, actions);
    return row;
  });
  listEl.replaceChildren(...rows);
}

export async function readJsonSafe(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchSetupInfo(doFetch) {
  const res = await doFetch("/ops/setup", { headers: { Accept: "application/json" } });
  const data = await readJsonSafe(res);
  return { ok: res.ok, status: res.status, data };
}

export async function postAuthKey(doFetch, authkey) {
  const res = await doFetch("/ops/setup/authkey", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ authkey }),
  });
  const data = await readJsonSafe(res);
  return { ok: res.ok, status: res.status, data, alreadyConfigured: res.status === 409 };
}

export async function postInstallLine(doFetch, { os, label } = {}) {
  const payload = label ? { os, label } : { os };
  const res = await doFetch("/ops/setup/install-line", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await readJsonSafe(res);
  return { ok: res.ok, status: res.status, data };
}

export async function postApproveNode(doFetch, nodeId) {
  const res = await doFetch(`/ops/setup/approve/${encodeURIComponent(nodeId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: undefined,
  });
  const data = await readJsonSafe(res);
  return { ok: res.ok, status: res.status, data };
}

/**
 * A call to the owner's devices, which only a local group has (core/internal/fleetd/owner_devices.go). served is the
 * core's clock at the answer, NaN when it is not told: the times in the answers are the core's, not this device's.
 */
async function ownerCall(doFetch, method, path) {
  const init = { method, headers: { Accept: "application/json" } };
  if (method === "POST") {
    init.headers["Content-Type"] = "application/json"; // the core refuses a POST without it
    init.body = "{}";
  }
  const res = await doFetch(`/ops/owner/${path}`, init);
  const data = await readJsonSafe(res);
  return { ok: res.ok, status: res.status, data, served: Date.parse(res.headers?.get?.("Date")) };
}

export const fetchDevices = (doFetch) => ownerCall(doFetch, "GET", "devices");
export const postDeviceCode = (doFetch) => ownerCall(doFetch, "POST", "devices/code");
export const deleteDevice = (doFetch, id) => ownerCall(doFetch, "DELETE", `devices/${encodeURIComponent(id)}`);
export const postSignOut = (doFetch) => ownerCall(doFetch, "POST", "signout");

export async function copyText(clipboard, text) {
  if (!text) return false;
  if (clipboard?.writeText) {
    await clipboard.writeText(text);
    return true;
  }
  return false;
}

/**
 * Mount the interactive first-run setup controller onto root.
 */
export function mountSetup(root, opts = {}) {
  const doc = opts.doc ?? root?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const clipboard = opts.clipboard ?? (typeof navigator !== "undefined" ? navigator.clipboard : null);
  const setInt = opts.setInterval ?? globalThis.setInterval.bind(globalThis);
  const clrInt = opts.clearInterval ?? globalThis.clearInterval.bind(globalThis);
  const pollMs = opts.pollMs ?? POLL_INTERVAL_MS;

  const byId = (id) => root.querySelector(`#${id}`) ?? doc?.getElementById?.(id) ?? null;
  const dom = {
    ownerBadge: byId("owner-login"),
    ownerGreeting: byId("owner-greeting"),
    overlordHost: byId("overlord-host"),
    getDirWarn: byId("getdir-warning"),
    step1: byId("step-owner"),
    step2: byId("step-authkey"),
    step3: byId("step-install"),
    step4: byId("step-join"),
    authkeyForm: byId("authkey-form"),
    authkeyInput: byId("authkey-input"),
    authkeySave: byId("authkey-save"),
    authkeyDone: byId("authkey-done"),
    authkeyFeedback: byId("authkey-feedback"),
    osLinux: byId("os-linux"),
    osWindows: byId("os-windows"),
    installLine: byId("install-line"),
    copyBtn: byId("copy-btn"),
    installExpiry: byId("install-expiry"),
    installFeedback: byId("install-feedback"),
    joinList: byId("join-list"),
    joinNote: byId("join-note"),
  };

  const state = {
    setupInfo: null,
    authkeySaved: false,
    selectedOs: "linux",
    installLine: null,
    machines: [],
    machinesStatus: 0,
    machinesError: "",
    approvingId: "",
  };

  let timerId = null;

  function render() {
    const model = deriveStepModel(state.setupInfo, state);
    if (dom.ownerBadge) dom.ownerBadge.textContent = state.setupInfo?.owner_login || "—";
    if (dom.ownerGreeting) dom.ownerGreeting.textContent = model.ownerText;
    if (dom.overlordHost) dom.overlordHost.textContent = model.overlordHost;
    if (dom.getDirWarn) dom.getDirWarn.hidden = model.getDirOk;

    if (dom.authkeyForm) dom.authkeyForm.hidden = !model.showAuthKey;
    if (dom.authkeyDone) dom.authkeyDone.hidden = !state.setupInfo || model.showAuthKey;

    if (dom.osLinux) {
      const active = state.selectedOs === "linux";
      dom.osLinux.classList.toggle("act", active);
      dom.osLinux.setAttribute("aria-selected", String(active));
    }
    if (dom.osWindows) {
      const active = state.selectedOs === "windows";
      dom.osWindows.classList.toggle("act", active);
      dom.osWindows.setAttribute("aria-selected", String(active));
    }

    setStepClasses(dom.step1, { done: model.step1Done, cur: !model.step1Done });
    setStepClasses(dom.step2, { done: model.step2Done, cur: model.step1Done && !model.step2Done });
    setStepClasses(dom.step3, { done: model.step3Done, cur: model.step2Done && !model.step3Done });
    setStepClasses(dom.step4, { done: model.step4Done, cur: model.step3Done && !model.step4Done });

    renderJoinList(dom.joinList, state.machines, {
      doc,
      status: state.machinesStatus,
      approvingId: state.approvingId,
      onApprove: approveNode,
    });
    if (dom.joinNote) dom.joinNote.textContent = model.joinMessage;
  }

  async function loadSetup() {
    if (!doFetch) return;
    try {
      const { ok, status, data } = await fetchSetupInfo(doFetch);
      if (!ok) {
        if (dom.ownerGreeting) {
          dom.ownerGreeting.textContent = data?.message || `Unable to load setup (${status})`;
        }
        return;
      }
      state.setupInfo = data;
      render();
      if (data?.authkey_present && !state.installLine) {
        await selectOs(state.selectedOs, { quiet: true });
      }
    } catch (err) {
      if (dom.ownerGreeting) dom.ownerGreeting.textContent = `Setup unavailable: ${err?.message ?? err}`;
    }
  }

  async function saveAuthKey(explicitKey) {
    if (!doFetch) return;
    const raw = explicitKey !== undefined ? explicitKey : dom.authkeyInput?.value || "";
    const authkey = String(raw).trim();
    if (!authkey) {
      setFeedback(dom.authkeyFeedback, "Enter a Tailscale auth key first.", "err");
      return;
    }
    if (dom.authkeySave) dom.authkeySave.disabled = true;
    setFeedback(dom.authkeyFeedback, "Saving auth key…");
    try {
      const { ok, status, data, alreadyConfigured } = await postAuthKey(doFetch, authkey);
      if (!ok) {
        if (alreadyConfigured) {
          state.authkeySaved = true;
          if (state.setupInfo) state.setupInfo = { ...state.setupInfo, authkey_present: true };
          setFeedback(dom.authkeyFeedback, "Auth key is already configured.", "ok");
          render();
          return;
        }
        setFeedback(dom.authkeyFeedback, data?.message || `Save failed (${status})`, "err");
        return;
      }
      state.authkeySaved = true;
      if (state.setupInfo) state.setupInfo = { ...state.setupInfo, authkey_present: true };
      if (dom.authkeyInput) dom.authkeyInput.value = "";
      setFeedback(dom.authkeyFeedback, "Auth key saved.", "ok");
      render();
      if (!state.installLine) {
        await selectOs(state.selectedOs, { quiet: true });
      }
    } catch (err) {
      setFeedback(dom.authkeyFeedback, `Save failed: ${err?.message ?? err}`, "err");
    } finally {
      if (dom.authkeySave) dom.authkeySave.disabled = false;
    }
  }

  async function selectOs(os, { quiet = false } = {}) {
    if (os !== "linux" && os !== "windows") return;
    state.selectedOs = os;
    render();
    if (!doFetch) return;
    if (!quiet) setFeedback(dom.installFeedback, `Generating ${os} install line…`);
    try {
      const { ok, status, data } = await postInstallLine(doFetch, { os });
      if (!ok) {
        if (!quiet) setFeedback(dom.installFeedback, data?.message || `Failed (${status})`, "err");
        return;
      }
      state.installLine = data;
      if (dom.installLine) dom.installLine.textContent = data.line || "";
      if (dom.installExpiry) {
        dom.installExpiry.textContent = data.expires_at ? `Expires: ${data.expires_at}` : "";
      }
      if (dom.copyBtn) {
        dom.copyBtn.textContent = "Copy";
        dom.copyBtn.classList.remove("copied");
      }
      setFeedback(dom.installFeedback, "");
      render();
    } catch (err) {
      if (!quiet) setFeedback(dom.installFeedback, `Install line error: ${err?.message ?? err}`, "err");
    }
  }

  async function copyInstallLine() {
    const line = state.installLine?.line || dom.installLine?.textContent || "";
    if (!line) return;
    try {
      await copyText(clipboard, line);
      if (dom.copyBtn) {
        dom.copyBtn.textContent = "Copied";
        dom.copyBtn.classList.add("copied");
      }
      setFeedback(dom.installFeedback, "Copied install line to clipboard.", "ok");
    } catch (err) {
      setFeedback(dom.installFeedback, `Copy failed: ${err?.message ?? err}`, "err");
    }
  }

  async function refreshMachines() {
    if (!doFetch) return;
    try {
      const res = await doFetch("/mission/api/machines", { headers: { Accept: "application/json" } });
      state.machinesStatus = res.status;
      if (res.status === 501) {
        state.machinesError = "";
        state.machines = [];
        render();
        return;
      }
      const data = await readJsonSafe(res);
      if (!res.ok) {
        state.machinesError = data?.message || `Join list unavailable (${res.status})`;
        render();
        return;
      }
      state.machinesError = "";
      state.machines = Array.isArray(data?.machines) ? data.machines : [];
      render();
    } catch (err) {
      state.machinesStatus = 0;
      state.machinesError = `Join list unavailable: ${err?.message ?? err}`;
      render();
    }
  }

  async function approveNode(nodeId) {
    if (!doFetch || !nodeId) return;
    state.approvingId = nodeId;
    render();
    try {
      const { ok, status, data } = await postApproveNode(doFetch, nodeId);
      if (!ok) {
        state.machinesError = data?.message || `Approve failed (${status})`;
        return;
      }
      await refreshMachines();
    } catch (err) {
      state.machinesError = `Approve failed: ${err?.message ?? err}`;
    } finally {
      state.approvingId = "";
      render();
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
  if (dom.osLinux) dom.osLinux.addEventListener("click", () => void selectOs("linux"));
  if (dom.osWindows) dom.osWindows.addEventListener("click", () => void selectOs("windows"));
  if (dom.copyBtn) dom.copyBtn.addEventListener("click", () => void copyInstallLine());

  render();
  const ready = Promise.all([loadSetup(), refreshMachines()]);
  timerId = setInt(() => void refreshMachines(), pollMs);

  return {
    ready,
    loadSetup,
    saveAuthKey,
    selectOs,
    copyInstallLine,
    refreshMachines,
    approveNode,
    state: () => ({ ...state }),
    close() {
      if (timerId !== null) {
        clrInt(timerId);
        timerId = null;
      }
    },
  };
}

if (typeof document !== "undefined") {
  const root = document.getElementById("setup-root");
  if (root) mountSetup(root);
}
