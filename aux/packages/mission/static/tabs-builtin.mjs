// Built-in tabs of the /mission/ page (T109, E36-S04), registered through the tab registry like any plugin would.
// Specification references:
// - specs/010-ops-setup/spec.md design decision 1 (operations pages only: Mission, Live, Findings, Machines, Approvals)
// - specs/009-missions/spec.md design decision 6 (tabs)
// - Live, Findings, Machines, Approvals are placeholders filled by replaceTab.
//   later() and LATER are kept exported for sprint 14, unused in sprint 11.

import { mountKanban } from "./kanban.mjs";
import { registerTab as sharedRegister } from "./tabs.mjs";

export const LATER = "Coming in a later sprint";

/**
 * Support screens that exist today, by tab id. None is served yet (the old dashboard screens move in with E17 in
 * sprint 13); a host can pass ctx.routes = {approvals: "/approvals/", ...} to link the ones it has.
 */
export const SUPPORT_ROUTES = {};

export function later(id) {
  return (el, ctx) => {
    const route = ctx?.routes?.[id] ?? SUPPORT_ROUTES[id];
    const p = el.ownerDocument.createElement("p");
    p.className = "tabs-later";
    if (route) {
      const a = el.ownerDocument.createElement("a");
      a.href = route;
      a.textContent = "Open the existing screen";
      p.append(a);
    } else {
      p.textContent = LATER;
    }
    el.append(p);
  };
}

/** Mission tab: the kanban above the chat. Reuses the page's #kanban/#chat when the page already has them. */
export function renderMission(el, ctx = {}) {
  const doc = el.ownerDocument;
  let kanban = doc.getElementById?.("kanban") ?? null;
  let chat = doc.getElementById?.("chat") ?? null;
  if (kanban && kanban.parentNode && kanban.parentNode !== el) {
    const legacy = kanban.parentNode;
    for (const c of [...legacy.children]) el.append(c);
    if (legacy.id === "tab-mission" && legacy !== el) legacy.remove();
  }
  if (!kanban) {
    kanban = doc.createElement("section");
    kanban.id = "kanban";
    kanban.className = "card panel kanban-section";
    el.append(kanban);
  }
  if (!chat) {
    chat = doc.createElement("section");
    chat.id = "chat";
    chat.className = "card panel chat-section";
    el.append(chat);
  }
  if (!kanban.dataset.kanbanMounted) {
    mountKanban(kanban, { missionId: ctx.missionId, minionId: ctx.minionId, apiBase: ctx.api?.base, ...(ctx.kanban ?? {}) });
  }
  // The chat module (T110) mounts itself on #chat when the page loads it; nothing to do here if it is absent.
}

const placeholder = () => {};

export const PAGE_TABS = [
  { id: "mission", label: "Mission", surfaces: ["page"], order: 10, render: renderMission },
  { id: "live", label: "Live", surfaces: ["page", "overlord_panel", "minion_panel"], order: 20, render: placeholder },
  { id: "findings", label: "Findings", surfaces: ["page", "overlord_panel"], order: 30, render: placeholder },
  { id: "machines", label: "Machines", surfaces: ["page"], order: 40, render: placeholder },
  { id: "approvals", label: "Approvals", surfaces: ["page", "overlord_panel"], order: 50, render: placeholder },
];

/** Register the page tabs on a registry (default: the shared one in tabs.mjs). */
export function registerBuiltinTabs(register = sharedRegister) {
  for (const t of PAGE_TABS) register(t);
}

registerBuiltinTabs();
