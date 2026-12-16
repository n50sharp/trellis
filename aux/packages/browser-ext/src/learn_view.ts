// Learn view controller for the side panel (own view with Back to chat, Teach a new skill, Keep/Drop review card,
// Skills learned with Run / Try again, and What Learn can do).

import { type AttachedTabInfo, normalizeNodeOrigin } from "./protocol.ts";
import {
  type AssistChatMessage,
  type ExtLearnStatus,
  authHeaders,
  fetchLearnStatus as defaultFetchLearnStatus,
  formatWatchLearnTimer as defaultFormatWatchLearnTimer,
  isLearnCapReached as defaultIsLearnCapReached,
  startWatchLearn as defaultStartWatchLearn,
  stopWatchLearn as defaultStopWatchLearn,
} from "./sidepanel_api.ts";
import { createSidepanelReviews } from "./sidepanel_review.ts";

export interface LearnSkillItem {
  id: string;
  title: string;
  name?: string;
  app?: { name?: string; origin?: string };
  steps: number;
  updated_at?: string;
  test?: { status?: string; reason?: string; at?: string };
  test_words?: string;
}

export interface LearnViewApi {
  fetchLearnStatus: typeof defaultFetchLearnStatus;
  startWatchLearn: typeof defaultStartWatchLearn;
  stopWatchLearn: typeof defaultStopWatchLearn;
  isLearnCapReached: typeof defaultIsLearnCapReached;
  formatWatchLearnTimer: typeof defaultFormatWatchLearnTimer;
}

export interface LearnViewDeps {
  doc: Document;
  node: () => {
    nodeOrigin: string;
    sessionToken?: string;
    status?: string;
    attachedTabs?: AttachedTabInfo[];
  };
  activeTab: () => AttachedTabInfo | null;
  onBackToChat?: () => void;
  onRecordingChange?: (recording: boolean) => void;
  pollChat?: () => void;
  api?: Partial<LearnViewApi>;
  fetchImpl?: typeof fetch;
}

export function isSkillStopped(skill: LearnSkillItem): boolean {
  if (skill.test?.status === "not_working") return true;
  if (typeof skill.test_words === "string" && /^not working\b/i.test(skill.test_words.trim())) return true;
  return false;
}

export function formatSkillSubline(skill: LearnSkillItem): string {
  if (isSkillStopped(skill)) {
    return skill.test?.reason || skill.test_words || "Last run stopped.";
  }
  const n = Number.isFinite(skill.steps) ? skill.steps : 0;
  const parts = [`${n} step${n === 1 ? "" : "s"}`];
  if (skill.test?.status === "working") parts.push("last run worked");
  const stamp = skill.test?.at || skill.updated_at;
  if (stamp) {
    const d = new Date(stamp);
    if (!Number.isNaN(d.getTime())) {
      parts.push(d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }));
    }
  }
  return parts.join(" · ");
}

export async function fetchLearnedSkills(
  opts: { nodeOrigin: string; sessionToken?: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<LearnSkillItem[]> {
  if (!opts.nodeOrigin) return [];
  try {
    const origin = normalizeNodeOrigin(opts.nodeOrigin);
    const res = await fetchImpl(`${origin}/mission/api/learn/skills`, {
      method: "GET",
      headers: authHeaders(opts.sessionToken),
    });
    if (!res.ok) return [];
    const data = (await res.json().catch(() => null)) as { skills?: LearnSkillItem[] } | null;
    return Array.isArray(data?.skills) ? data.skills : [];
  } catch {
    return [];
  }
}

export async function runLearnedSkill(
  opts: { nodeOrigin: string; sessionToken?: string; skillId: string; paneId: string; retry?: boolean },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ status?: string; message?: string; reason?: string }> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  const action = opts.retry ? "relearn" : "replay";
  const res = await fetchImpl(`${origin}/mission/api/learn/skills/${encodeURIComponent(opts.skillId)}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(opts.sessionToken) },
    body: JSON.stringify({ pane_id: opts.paneId }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    status?: string;
    message?: string;
    reason?: string;
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(data.error?.message || `Could not run skill (${res.status}).`);
  }
  return data;
}

const REVIEW_TRIGGER_TEXT = "Keep or Drop each one";

export function createLearnView(deps: LearnViewDeps) {
  const { doc } = deps;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const api: LearnViewApi = {
    fetchLearnStatus: deps.api?.fetchLearnStatus ?? defaultFetchLearnStatus,
    startWatchLearn: deps.api?.startWatchLearn ?? defaultStartWatchLearn,
    stopWatchLearn: deps.api?.stopWatchLearn ?? defaultStopWatchLearn,
    isLearnCapReached: deps.api?.isLearnCapReached ?? defaultIsLearnCapReached,
    formatWatchLearnTimer: deps.api?.formatWatchLearnTimer ?? defaultFormatWatchLearnTimer,
  };

  const byId = <T extends HTMLElement>(id: string): T => doc.getElementById(id) as T;
  const learnBackBtn = byId<HTMLButtonElement>("learn-back-btn");
  const learnTabChip = byId<HTMLElement>("learn-tab-chip");
  const reviewSlot = byId<HTMLDivElement>("learn-review-slot");
  const teachCard = byId<HTMLDivElement>("learn-teach-card");
  const teachTitle = byId<HTMLElement>("learn-teach-title");
  const learnCap = byId<HTMLElement>("learn-cap");
  const recNameInput = byId<HTMLInputElement>("rec-name-input");
  const watchLearnBtn = byId<HTMLButtonElement>("watch-learn-btn");
  const learnTimer = byId<HTMLDivElement>("learn-timer");
  const learnProgress = byId<HTMLDivElement>("learn-progress");
  const learnProgressFill = byId<HTMLElement>("learn-progress-fill");
  const learnRecHint = byId<HTMLParagraphElement>("learn-rec-hint");
  const learnMsg = byId<HTMLParagraphElement>("learn-msg");
  const learnError = byId<HTMLParagraphElement>("learn-error");
  const skillsList = byId<HTMLUListElement>("learn-skills-list");
  const skillsCount = byId<HTMLElement>("learn-skills-count");
  const skillsEmpty = byId<HTMLElement>("learn-skills-empty");
  const canCard = byId<HTMLElement>("learn-can-card");

  let learnStatus: ExtLearnStatus | null = null;
  let skills: LearnSkillItem[] = [];
  let runningSkillId = "";
  let capStopping = false;
  let reviewSeq = 0;

  const reviewCards = createSidepanelReviews(
    {
      doc,
      node: () => {
        const n = deps.node();
        return { nodeOrigin: n.nodeOrigin, sessionToken: n.sessionToken ?? "" };
      },
      errorLine: learnError,
      redraw: () => renderReview(),
    },
    fetchImpl,
  );

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function isConnected(): boolean {
    const n = deps.node();
    return Boolean(n.nodeOrigin && n.sessionToken && n.status === "connected");
  }

  function isActiveAttached(): boolean {
    if (!isConnected()) return false;
    const tab = deps.activeTab();
    if (!tab) return false;
    const tabs = deps.node().attachedTabs;
    if (Array.isArray(tabs)) return tabs.some((t) => t.tab_id === tab.tab_id);
    return Boolean(learnStatus?.attached);
  }

  function isRecording(): boolean {
    return Boolean((learnStatus?.rec.recording && learnStatus.rec.session) || (learnStatus?.api.learning && learnStatus.api.session));
  }

  function renderReview(): void {
    if (!isConnected() || isRecording() || reviewSeq === 0) {
      reviewSlot.textContent = "";
      reviewSlot.hidden = true;
      return;
    }
    const triggerMsg: AssistChatMessage = {
      msg_id: `learn-view-review-${reviewSeq}`,
      role: "agent",
      text: REVIEW_TRIGGER_TEXT,
      at: "9999-12-31T23:59:59.999Z",
    };
    const cards = reviewCards.under([triggerMsg]);
    const card = cards.get(triggerMsg.msg_id);
    reviewSlot.textContent = "";
    if (card && (card as { dataset?: { review?: string } }).dataset?.review !== "closed") {
      reviewSlot.append(card);
      reviewSlot.hidden = false;
    } else {
      reviewSlot.hidden = true;
    }
  }

  function renderSkills(): void {
    skillsList.textContent = "";
    skillsCount.textContent = String(skills.length);
    skillsEmpty.hidden = skills.length > 0;

    const busy = runningSkillId !== "" || isRecording();
    for (const s of skills) {
      const li = el("li", "sp-skill-row");
      const meta = el("div", "sp-skill-meta");
      const stopped = isSkillStopped(s);
      meta.append(
        el("span", "sp-skill-name", s.name || s.title),
        el("span", stopped ? "sp-skill-sub is-bad" : "sp-skill-sub", formatSkillSubline(s)),
      );
      const btn = el(
        "button",
        stopped ? "sp-btn sp-btn-sm sp-btn-primary" : "sp-btn sp-btn-sm",
        stopped ? "Try again" : "Run",
      );
      btn.type = "button";
      btn.disabled = busy;
      btn.addEventListener("click", () => void handleRunSkill(s, stopped));
      li.append(meta, btn);
      skillsList.append(li);
    }
  }

  function updateProgressBar(st: ExtLearnStatus | null): void {
    const session = st?.rec.recording ? st.rec.session : st?.api.learning ? st.api.session : null;
    const startedAt = session ? Date.parse(session.started_at) : NaN;
    const endsAt = st?.rec.recording
      ? st.rec.ends_at ? Date.parse(st.rec.ends_at) : startedAt + (st.cap_ms ?? 15 * 60 * 1000)
      : st?.api.session?.ends_at ? Date.parse(st.api.session.ends_at) : startedAt + (st?.cap_ms ?? 15 * 60 * 1000);
    if (!Number.isFinite(startedAt) || !Number.isFinite(endsAt) || endsAt <= startedAt) return;
    const pct = Math.max(0, Math.min(100, ((Date.now() - startedAt) / (endsAt - startedAt)) * 100));
    if (learnProgressFill.style) learnProgressFill.style.width = `${pct.toFixed(1)}%`;
  }

  function render(): void {
    const connected = isConnected();
    const tab = deps.activeTab();
    const attached = isActiveAttached();
    const active = isRecording();

    if (!connected) {
      learnTabChip.textContent = "Not connected";
    } else if (attached && tab) {
      learnTabChip.textContent = `on ${tab.title || `Tab ${tab.tab_id}`}`;
    } else {
      learnTabChip.textContent = "Attach a tab first";
    }

    if (!connected || !attached) {
      if (!active) learnStatus = null;
    }

    teachCard.className = active ? "sp-learn card is-recording" : "sp-learn card";
    const recName = learnStatus?.rec.session?.name || recNameInput.value.trim() || "Skill";
    teachTitle.textContent = active ? `Learning: ${recName}` : "Teach a new skill";
    learnCap.textContent = active ? "REC" : "15 min cap";

    recNameInput.disabled = active;
    recNameInput.hidden = active;
    watchLearnBtn.textContent = active ? "Stop and save" : "Start learning";
    watchLearnBtn.className = active ? "sp-btn sp-btn-sm sp-btn-danger" : "sp-btn sp-btn-sm sp-btn-primary";
    watchLearnBtn.disabled = !active && !attached;

    const timerText = api.formatWatchLearnTimer(learnStatus);
    if (active && timerText) {
      learnTimer.textContent = timerText;
      learnTimer.hidden = false;
      learnProgress.hidden = false;
      updateProgressBar(learnStatus);
      learnRecHint.textContent = `Do the task now in the ${tab?.title || "attached"} tab. Press Stop and save when you are done.`;
      learnRecHint.hidden = false;
    } else {
      learnTimer.hidden = true;
      learnProgress.hidden = true;
      learnRecHint.hidden = true;
    }

    canCard.hidden = active;
    deps.onRecordingChange?.(active);
    renderSkills();
    renderReview();
  }

  async function refreshStatus(): Promise<void> {
    const n = deps.node();
    const tab = deps.activeTab();
    if (!isConnected() || !tab) {
      learnStatus = null;
      render();
      return;
    }
    if (Array.isArray(n.attachedTabs) && !n.attachedTabs.some((t) => t.tab_id === tab.tab_id)) {
      learnStatus = null;
      render();
      return;
    }
    try {
      learnStatus = await api.fetchLearnStatus(
        { nodeOrigin: n.nodeOrigin, sessionToken: n.sessionToken, tabId: tab.tab_id },
        fetchImpl,
      );
      render();
    } catch {
      /* next poll retries */
    }
  }

  async function refreshSkills(): Promise<void> {
    const n = deps.node();
    if (!isConnected()) {
      skills = [];
      renderSkills();
      return;
    }
    skills = await fetchLearnedSkills({ nodeOrigin: n.nodeOrigin, sessionToken: n.sessionToken }, fetchImpl);
    renderSkills();
  }

  async function refresh(): Promise<void> {
    learnError.textContent = "";
    reviewSeq += 1;
    await Promise.all([refreshStatus(), refreshSkills()]);
    render();
  }

  async function handleRunSkill(skill: LearnSkillItem, retry: boolean): Promise<void> {
    const n = deps.node();
    const tab = deps.activeTab();
    if (!isConnected()) return;
    let paneId = learnStatus?.pane_id ?? "";
    if (!paneId && tab) {
      await refreshStatus();
      paneId = learnStatus?.pane_id ?? "";
    }
    if (!paneId) {
      learnError.textContent = "Attach this tab first to run a skill.";
      return;
    }
    runningSkillId = skill.id;
    learnError.textContent = "";
    learnMsg.textContent = `${retry ? "Retrying" : "Running"} ${skill.name || skill.title}…`;
    renderSkills();
    try {
      const res = await runLearnedSkill(
        { nodeOrigin: n.nodeOrigin, sessionToken: n.sessionToken, skillId: skill.id, paneId, retry },
        fetchImpl,
      );
      learnMsg.textContent = res.message || (res.status === "working" || res.status === "done" ? "Done." : "Stopped.");
    } catch (err) {
      learnError.textContent = (err as Error).message;
      learnMsg.textContent = "";
    } finally {
      runningSkillId = "";
      await refreshSkills();
    }
  }

  async function stopActiveWatchLearn(prefixMsg = ""): Promise<void> {
    const tab = deps.activeTab();
    const n = deps.node();
    if (!tab || !n.nodeOrigin || !n.sessionToken) return;
    const recOn = Boolean(learnStatus?.rec.recording);
    const apiOn = Boolean(learnStatus?.api.learning);
    const res = await api.stopWatchLearn(
      { nodeOrigin: n.nodeOrigin, sessionToken: n.sessionToken, tabId: tab.tab_id, recOn, apiOn },
      fetchImpl,
    );
    learnMsg.textContent = prefixMsg || res.message;
    if (res.error) learnError.textContent = res.error;
    await refresh();
  }

  async function handleWatchLearnClick(): Promise<void> {
    const tab = deps.activeTab();
    const n = deps.node();
    if (!tab || !n.nodeOrigin || !n.sessionToken) return;
    learnError.textContent = "";
    learnMsg.textContent = "";
    const active = isRecording();
    watchLearnBtn.disabled = true;
    try {
      if (active) {
        await stopActiveWatchLearn();
      } else {
        const name = recNameInput.value.trim();
        if (!name) {
          learnError.textContent = "Enter a skill name first.";
          return;
        }
        const p = api.startWatchLearn(
          { nodeOrigin: n.nodeOrigin, sessionToken: n.sessionToken, tabId: tab.tab_id, name },
          fetchImpl,
        );
        setTimeout(() => {
          void refreshStatus();
          deps.pollChat?.();
        }, 150);
        const res = await p;
        learnMsg.textContent = res.message;
        learnError.textContent = res.error;
        await refresh();
      }
    } catch (err) {
      learnError.textContent = (err as Error).message;
    } finally {
      watchLearnBtn.disabled = !isRecording() && !isActiveAttached();
    }
  }

  function tick(): void {
    if (isRecording() || (learnStatus?.approvals.length ?? 0) > 0) {
      render();
      if (!capStopping && api.isLearnCapReached(learnStatus)) {
        capStopping = true;
        void stopActiveWatchLearn("15 min cap reached. Stopped.").finally(() => {
          capStopping = false;
        });
        return;
      }
      void refreshStatus();
    }
  }

  learnBackBtn.addEventListener("click", () => deps.onBackToChat?.());
  watchLearnBtn.addEventListener("click", () => void handleWatchLearnClick());

  return {
    refresh,
    refreshStatus,
    render,
    tick,
    isRecording,
  };
}
