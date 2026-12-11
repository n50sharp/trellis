// Trellis Team setup page (/mission/static/team.html).
// Implements specs/015-ui-flow/spec.md scenario 3 & design decision 5 and specs/015-ui-flow/tasks.md "HTTP shapes"
// (/mission/api/team, /ops/setup/install-line, /ops/setup/approve, /mission/api/flow).
// R198-F (docs/ux/v112/r198-spec.md section 1 "Setup pages", card F; audit T1-T9): no -/number/+ size controls for the team,
// "Add machine" is one button that adds a row and shows its one-time install line in a copy box (outside the chat);
// "Open X's Kheira" is a small link icon; fast readings and the cap sit under More details; the wizard step nav shows
// only while setup is not complete and "Finish setup" becomes "Done" after it. The auth key is saved only by its button.
// Plain ES module, no build step. All DOM text updates use textContent only.

import {
  copyText,
  deriveStepModel,
  fetchSetupInfo,
  postApproveNode,
  postAuthKey,
  postInstallLine,
  readJsonSafe,
} from "./setup.mjs";
import { createPageLoader, setButtonLoading } from "./loading.mjs";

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

function el(doc, tag, cls, text) {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null && text !== "") node.textContent = String(text);
  return node;
}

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

export function mountTeam(root, opts = {}) {
  const doc = opts.doc ?? root?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const clipboard = opts.clipboard ?? (typeof navigator !== "undefined" ? navigator.clipboard : null);
  const setInt = opts.setInterval ?? globalThis.setInterval.bind(globalThis);
  const clrInt = opts.clearInterval ?? globalThis.clearInterval.bind(globalThis);
  const pollMs = opts.pollMs ?? TEAM_POLL_INTERVAL_MS;
  const navigate =
    opts.navigate ?? ((href) => { if (typeof window !== "undefined") window.location.assign(href); });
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
    fastSection: byId("fast-section"),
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
    fast: null,
    fastReason: "",
    fastSaving: false,
    /** R198-F: the owner's open/closed choice for the fast-decisions More details (kept across redraws). */
    fastMoreOpen: false,
    /** R198-F: from GET /mission/api/flow; after setup the step nav hides and Finish setup becomes Done. */
    setupComplete: false,
  };

  let timerId = null;

  function authkeyReady() {
    return Boolean(state.setupInfo?.authkey_present || state.authkeySaved);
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
    if (dom.addMachineBtn) dom.addMachineBtn.disabled = state.members.length >= MAX_TEAM_SIZE;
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
      "Install line for this machine. Shown once, kept out of the chat history; run it on the new machine before it expires.",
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
      tabs.append(btn);
    }

    const codeline = el(doc, "div", "codeline");
    const pre = el(doc, "pre", "install-box", info.line || "");
    pre.tabIndex = 0;
    const copyBtn = el(doc, "button", info.copied ? "btn pri copy-btn copied" : "btn pri copy-btn", info.copied ? "Copied" : "Copy");
    copyBtn.type = "button";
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
    // R198-F: Hide drops the line for good (a new one needs Send request again)
    const hideBtn = el(doc, "button", "btn install-hide", "Hide");
    hideBtn.type = "button";
    hideBtn.addEventListener("click", () => {
      state.installLines.delete(key);
      render();
    });
    codeline.append(pre, copyBtn, hideBtn);

    const meta = el(doc, "div", "install-meta");
    meta.append(el(doc, "span", "install-expiry", info.expires_at ? `Expires: ${info.expires_at}` : ""));
    if (info.feedback) {
      meta.append(el(doc, "span", `feedback-line ${info.feedbackTone || ""}`, info.feedback));
    }

    box.append(lead, tabs, codeline, meta);
    wrap.append(box);
  }

  /** R53 + R198-F: a small link icon to that machine's own page; the full words stay as label and tooltip. */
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
    const openLink = ov ? trellisLink(ov.name || "Overlord", ov.page_url) : null;
    if (!openLink) return null;
    const wrap = el(doc, "div", "pair-wrap overlord-wrap");
    const row = el(doc, "div", "pair overlord-row");
    const nameEl = el(doc, "span", "overlord-name", `${ov.name || "Overlord"} · this machine`);
    const self = el(doc, "span", "self-chip", "this machine");
    const actions = el(doc, "div", "row-actions");
    actions.append(openLink);
    row.append(nameEl, self, actions);
    wrap.append(row);
    return wrap;
  }

  function renderRows() {
    if (!dom.pairs) return;
    const ovRow = renderOverlordRow();
    if (state.members.length === 0) {
      const hint = el(doc, "p", "hint", "No machines yet. Add machine gives you a one-time install line for the new machine.");
      dom.pairs.replaceChildren(...(ovRow ? [ovRow, hint] : [hint]));
      return;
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
      const badge = el(doc, "span", "badge", badgeLabelForState(m.state));

      const actions = el(doc, "div", "row-actions");
      if (m.state === "pending" && m.node_id) {
        const isApproving = state.approvingNodeId === m.node_id;
        const approveBtn = el(doc, "button", "btn pri approve-btn", isApproving ? "Approving…" : "Approve");
        approveBtn.type = "button";
        approveBtn.disabled = isApproving;
        approveBtn.addEventListener("click", () => void approveMember(m.node_id));
        actions.append(approveBtn);
      } else if (m.state !== "joined") {
        const sendBtn = el(doc, "button", "btn send-btn", "Send request");
        sendBtn.type = "button";
        sendBtn.addEventListener("click", () => void sendRequest(i));
        actions.append(sendBtn);
      }
      const openLink = trellisLink(m.name || `Agent #${agentNo}`, m.page_url);
      if (openLink) actions.append(openLink);

      row.append(nameInput, badge, actions);
      wrap.append(row);
      renderInstallBox(wrap, m, i);
      return wrap;
    });

    dom.pairs.replaceChildren(...(ovRow ? [ovRow, ...rows] : rows));
  }

  function fastAgreementGate(agreement) {
    const cases = Number(agreement?.cases ?? 0);
    const agrees = Number(agreement?.agrees ?? 0);
    if (cases <= 0) {
      return { ok: false, why: "Needs at least 50 watched cases with 95% agreement before On can be used." };
    }
    if (cases < 50) {
      return { ok: false, why: `Only ${cases} of 50 watched cases so far; needs 50 with 95% agreement before On can be used.` };
    }
    const pct = Math.floor((agrees / cases) * 100);
    if (agrees / cases < 0.95) {
      return { ok: false, why: `Agreement is ${pct}% (${agrees} of ${cases}); needs 95% before On can be used.` };
    }
    return { ok: true, why: "" };
  }

  function formatCostUsd(usd) {
    const n = Number(usd ?? 0);
    if (!Number.isFinite(n) || n <= 0) return "US$0";
    if (n < 0.01) return `US$${n.toFixed(5).replace(/0+$/, "").replace(/\.$/, "")}`;
    return `US$${n.toFixed(2)}`;
  }

  function renderFastCard() {
    const host = dom.fastSection;
    if (!host || !doc) return;
    const f = state.fast ?? {
      mode: "off",
      readings: "off",
      daily_cap_usd: 1,
      agreement: { cases: 0, agrees: 0, model: "" },
      today: { decisions: 0, avg_ms: 0, cost_usd: 0, fell_back: 0 },
    };
    const gate = fastAgreementGate(f.agreement);

    const heading = doc.createElement("h3");
    heading.textContent = "Fast decisions (JEV)";

    const modeRow = doc.createElement("div");
    modeRow.className = "fast-mode-row";
    const modeLabel = doc.createElement("span");
    modeLabel.className = "fast-label";
    modeLabel.textContent = "Mode";
    const modeGroup = doc.createElement("div");
    modeGroup.className = "fast-mode-group";
    for (const [val, label] of [
      ["off", "Off"],
      ["shadow", "Watch only"],
      ["on", "On"],
    ]) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "btn fast-mode-btn";
      btn.dataset.fastMode = val;
      btn.textContent = label;
      const active = f.mode === val;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      if (active) btn.classList.add("active");
      if (val === "on" && !gate.ok) {
        btn.disabled = true;
        btn.title = gate.why;
      } else {
        btn.disabled = state.fastSaving;
      }
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        void saveFastSettings({ mode: val });
      });
      modeGroup.append(btn);
    }
    modeRow.append(modeLabel, modeGroup);

    const reasonEl = doc.createElement("p");
    reasonEl.id = "fast-reason";
    reasonEl.className = "feedback-line warn";
    const reasonText = state.fastReason || (!gate.ok ? gate.why : "");
    reasonEl.textContent = reasonText;
    reasonEl.hidden = !reasonText;

    const optsRow = doc.createElement("div");
    optsRow.className = "fast-opts-row";

    const readingsLabel = doc.createElement("label");
    readingsLabel.className = "fast-toggle";
    const readingsInput = doc.createElement("input");
    readingsInput.id = "fast-readings";
    readingsInput.type = "checkbox";
    readingsInput.checked = f.readings === "reduced";
    readingsInput.disabled = state.fastSaving;
    readingsInput.addEventListener("change", () => {
      void saveFastSettings({ readings: readingsInput.checked ? "reduced" : "off" });
    });
    const readingsText = doc.createElement("span");
    readingsText.textContent = "Send reduced readings";
    readingsLabel.append(readingsInput, readingsText);

    const capLabel = doc.createElement("label");
    capLabel.className = "fast-cap-label";
    capLabel.setAttribute("for", "fast-cap");
    const capText = doc.createElement("span");
    capText.textContent = "Daily cap (US$)";
    const capInput = doc.createElement("input");
    capInput.id = "fast-cap";
    capInput.type = "number";
    capInput.min = "0.01";
    capInput.max = "100";
    capInput.step = "0.5";
    capInput.value = String(f.daily_cap_usd ?? 1);
    capInput.disabled = state.fastSaving;
    capInput.addEventListener("change", () => {
      const nextCap = Number(capInput.value);
      if (!Number.isFinite(nextCap) || nextCap <= 0 || nextCap > 100) {
        state.fastReason = "Daily cap must be between US$0.01 and US$100.";
        renderFastCard();
        return;
      }
      void saveFastSettings({ daily_cap_usd: nextCap });
    });
    capLabel.append(capText, capInput);
    optsRow.append(readingsLabel, capLabel);

    const t = f.today ?? {};
    // (the stats below go into the fold too)
    const decisions = Number(t.decisions ?? 0);
    const avgSec = (Number(t.avg_ms ?? 0) / 1000).toFixed(1);
    const fellBack = Number(t.fell_back ?? 0);
    const todayEl = doc.createElement("p");
    todayEl.id = "fast-today";
    todayEl.className = "fast-stat";
    todayEl.textContent = `Today: ${decisions} decisions, average ${avgSec} s, ${formatCostUsd(t.cost_usd)}, fell back ${fellBack} times`;

    const a = f.agreement ?? {};
    const cases = Number(a.cases ?? 0);
    const agrees = Number(a.agrees ?? 0);
    const pct = cases > 0 ? Math.floor((agrees / cases) * 100) : 0;
    const agreeEl = doc.createElement("p");
    agreeEl.id = "fast-agreement";
    agreeEl.className = "fast-stat";
    agreeEl.textContent = `Agreement: ${agrees} of ${cases} (${pct}%), needs 95%`;

    // R198-F (T7): fast readings, the cap and the numbers are rarely touched: under a closed More details
    const more = doc.createElement("details");
    more.id = "fast-more";
    more.className = "more-details";
    more.open = state.fastMoreOpen;
    more.addEventListener("toggle", () => {
      state.fastMoreOpen = Boolean(more.open);
    });
    const summary = doc.createElement("summary");
    const summaryCount = doc.createElement("span");
    summaryCount.className = "more-count";
    summaryCount.textContent = ` · fast readings ${f.readings === "reduced" ? "on" : "off"} · cap US$${f.daily_cap_usd ?? 1}`;
    summary.append("More details", summaryCount);
    more.append(summary, optsRow, todayEl, agreeEl);

    host.replaceChildren(heading, modeRow, reasonEl, more);
  }

  async function loadFastSettings() {
    if (!doFetch || !dom.fastSection) return;
    try {
      const res = await doFetch("/mission/api/fast/settings", { headers: { Accept: "application/json" } });
      const data = await readJsonSafe(res);
      if (res.ok && data) {
        state.fast = data;
        state.fastReason = "";
      }
    } catch {
      // keep default view if fast settings route is unavailable
    }
    renderFastCard();
  }

  async function saveFastSettings(patch) {
    if (!doFetch || !dom.fastSection || state.fastSaving) return;
    state.fastSaving = true;
    state.fastReason = "";
    renderFastCard();
    try {
      const res = await doFetch("/mission/api/fast/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await readJsonSafe(res);
      if (res.ok && data) {
        state.fast = data;
        state.fastReason = data?.refused?.why || "";
      } else {
        state.fastReason = data?.error?.message || data?.message || `Could not save settings (${res.status})`;
      }
    } catch (err) {
      state.fastReason = `Could not save settings: ${err?.message ?? err}`;
    } finally {
      state.fastSaving = false;
      renderFastCard();
    }
  }

  function render() {
    renderHeaderAndCounter();
    renderRows();
  }

  async function loadSetup() {
    if (!doFetch) return;
    try {
      const { ok, status, data } = await fetchSetupInfo(doFetch);
      if (!ok) {
        state.statusText = data?.message || `Unable to load setup (${status})`;
        renderHeaderAndCounter();
        return;
      }
      state.setupInfo = data;
      renderHeaderAndCounter();
    } catch (err) {
      state.statusText = `Setup unavailable: ${err?.message ?? err}`;
      renderHeaderAndCounter();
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
            badge.textContent = badgeLabelForState(state.members[i].state);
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
   * R198-F: "Add machine" replaces the -/number/+ size controls. One new row, saved, then its one-time install line
   * (the copy box). With no auth key saved yet it asks for the key first and never saves the typed one by itself.
   */
  async function addMachine() {
    if (state.members.length >= MAX_TEAM_SIZE) return false;
    state.members.push(newMember(state.members));
    render();
    const ok = await saveTeam();
    if (!ok) return false;
    await sendRequest(state.members.length - 1);
    return true;
  }

  /** R198-F: is setup complete? (GET /mission/api/flow; missing or failing means not yet.) */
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
    const os = osOverride === "windows" || osOverride === "linux" ? osOverride : existing?.os || "linux";

    if (!doFetch) return;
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
      if (current.state === "not_sent" || current.state === "expired") {
        current.state = "request_sent";
        if (data?.expires_at) current.expires_at = data.expires_at;
      }
      render();
    } catch (err) {
      state.statusText = `Install line error: ${err?.message ?? err}`;
      renderHeaderAndCounter();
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

  /** Finish setup (card T216): POST /mission/api/flow/finish, then open the Operation page. A 409 shows its reason. */
  async function finish() {
    // R198-F: after setup the button is "Done": back to Operation, nothing to finish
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
  renderFastCard();
  const ready = pageLoader.track(() => Promise.all([loadSetup(), loadTeam(), loadFastSettings(), loadFlow(), initAssist()]));
  timerId = setInt(() => loadTeam({ fromPoll: true }), pollMs);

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
