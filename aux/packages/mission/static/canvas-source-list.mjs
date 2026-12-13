// The canvas "Showing" list both Operation pages have (v1.2 card N31, research/v1.2/03-thermo-nuclear.md): the button,
// its list and the grouped rows (canvas-slots.mjs buildCanvasSourceGroups). A minion serves it too (aux-node minion_pages.ts).
import { node } from "./page-kit.mjs";

export function createSourceList({ doc, button, list, label }) {
  let open = false;

  function setOpen(next, { focus = false } = {}) {
    open = Boolean(next);
    if (list) list.hidden = !open;
    if (button) {
      button.setAttribute("aria-expanded", String(open));
      button.classList?.toggle?.("is-open", open);
      if (!open && focus) button.focus?.();
    }
    if (open) {
      const selected = list?.querySelector?.('[aria-selected="true"]');
      (selected || list)?.focus?.();
    }
  }

  /** The button's words for the picked entry of `byKey`; none is "No pane". */
  function showLabel(info) {
    if (!label) return;
    label.textContent = info?.displayLabel || "No pane";
    if (button) button.title = info?.displayLabel || "No pane";
  }

  /** One group and its rows; each entry is also put in `byKey` with the words the button shows for it. */
  function group(data, { byKey, selected, onPick }) {
    const groupEl = node(doc, "div", "canvas-source-group");
    groupEl.setAttribute("role", "group");
    groupEl.setAttribute("aria-label", data.label);
    const head = node(doc, "div", "canvas-source-group-label", data.label);
    head.setAttribute("role", "presentation");
    groupEl.append(head);
    for (const item of data.items) {
      byKey.set(item.key, { ...item, displayLabel: item.kind === "terminal" ? `${data.label} · ${item.label}` : item.label });
      const btn = node(doc, "button", "canvas-source-item");
      btn.type = "button";
      btn.setAttribute("role", "option");
      btn.setAttribute("data-key", item.key);
      if (btn.dataset) btn.dataset.key = item.key;
      btn.setAttribute("aria-selected", item.key === selected ? "true" : "false");
      btn.append(node(doc, "span", "canvas-source-item-label", item.label));
      if (item.badge) btn.append(node(doc, "span", "canvas-source-badge", item.badge));
      btn.addEventListener("click", () => {
        setOpen(false);
        onPick(item.key);
      });
      groupEl.append(btn);
    }
    return groupEl;
  }

  button?.addEventListener("click", (ev) => {
    ev?.stopPropagation?.();
    if (ev?.detail === 0 && open) return;
    setOpen(!open);
  });
  button?.addEventListener("keydown", (ev) => {
    if (ev?.key === "ArrowDown" || ev?.key === "Enter" || ev?.key === " ") {
      ev?.preventDefault?.();
      setOpen(true);
    }
  });

  return { isOpen: () => open, setOpen, showLabel, group };
}
