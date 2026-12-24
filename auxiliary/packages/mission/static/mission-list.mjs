// The header mission list (open, keyboard, pick) and the "needs you" chip both Operation pages have (v1.2 card N31,
// research/v1.2/03-thermo-nuclear.md). Each page draws its own rows. A minion serves it too (aux-node minion_pages.ts).
// `stopClicks` (minion page): a click here never reaches the page's click-outside handler, so other open lists stay open.
import { node } from "./page-kit.mjs";

/**
 * `render` draws the rows (it calls redrawn() when done), `count` is how many, `currentIndex` the row of what is shown.
 * `typeName(i)`: the name type-ahead matches, "" for a row it skips. `canOpen`: the page has the button and the list.
 */
export function createMissionList({ button, list, canOpen, render, count, currentIndex, typeName, pick, stopClicks = false }) {
  let open = false;
  let active = 0;

  function setActive(i) {
    active = i;
    const rows = [...(list?.querySelectorAll?.('[role="option"]') ?? [])];
    for (let k = 0; k < rows.length; k++) rows[k].classList?.toggle?.("is-active", k === i);
    const row = rows[i];
    list?.setAttribute("aria-activedescendant", row ? row.id : "");
    row?.scrollIntoView?.({ block: "nearest" });
  }

  function redrawn() {
    if (open) setActive(Math.min(Math.max(active, 0), count() - 1));
  }

  function setOpen(next, { focus = true } = {}) {
    if (!canOpen()) return;
    open = Boolean(next);
    list.hidden = !open;
    button.setAttribute("aria-expanded", open ? "true" : "false");
    button.classList?.toggle?.("is-open", open);
    if (open) {
      render();
      const current = currentIndex();
      setActive(current >= 0 ? current : 0);
      if (focus) list.focus?.();
    } else {
      list.setAttribute("aria-activedescendant", "");
      if (focus) button.focus?.();
    }
  }

  function bindRow(row, i) {
    row.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      // the list may be drawn again under the pointer: this click is never an outside click
      ev?.stopPropagation?.();
      void pick(i);
    });
  }

  function onButtonClick(ev) {
    if (stopClicks) ev?.stopPropagation?.();
    // a click the keyboard made (detail 0) right after Enter / Space opened the list must not close it again
    if (ev?.detail === 0 && open) return;
    setOpen(!open);
  }

  function onButtonKeyDown(ev) {
    if (!["Enter", " ", "Spacebar", "ArrowDown", "ArrowUp"].includes(ev?.key)) return;
    ev.preventDefault?.();
    setOpen(true);
  }

  function onListKeyDown(ev) {
    const key = ev?.key ?? "";
    const n = count();
    if (!n) return;
    const move = (to) => {
      ev.preventDefault?.();
      setActive(((to % n) + n) % n);
    };
    if (key === "ArrowDown") return move(active + 1);
    if (key === "ArrowUp") return move(active - 1);
    if (key === "Home") return move(0);
    if (key === "End") return move(n - 1);
    if (key === "Enter" || key === " " || key === "Spacebar") {
      ev.preventDefault?.();
      void pick(active);
      return;
    }
    if (key === "Escape") {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      setOpen(false);
      return;
    }
    if (key === "Tab") {
      setOpen(false, { focus: false });
      return;
    }
    // type-ahead: the next row whose name starts with that letter
    if (key.length === 1 && /\S/.test(key)) {
      const want = key.toLowerCase();
      for (let k = 1; k <= n; k++) {
        const idx = (active + k) % n;
        if (typeName(idx).toLowerCase().startsWith(want)) return move(idx);
      }
    }
  }

  if (canOpen()) {
    button.addEventListener("click", onButtonClick);
    button.addEventListener("keydown", onButtonKeyDown);
    list.addEventListener("keydown", onListKeyDown);
  }

  return { isOpen: () => open, setOpen, setActive, redrawn, bindRow };
}

/**
 * "N need you": one waiting mission opens at a tap, more show a short list. `waiting()` gives [{missionId, name}].
 * `redrawOpenList` (minion page): an open list follows the waiting set; the overlord page redraws it on reopen only.
 */
export function createNeedsYou({ doc, chip, list, waiting, choose, stopClicks = false, redrawOpenList = false }) {
  let open = false;

  function fill() {
    list.replaceChildren(
      ...waiting().map((w) => {
        const b = node(doc, "button", "needs-you-row", `${w.name} · waiting for you`);
        b.type = "button";
        b.addEventListener("click", (ev) => {
          if (stopClicks) ev?.stopPropagation?.();
          setOpen(false);
          choose(w.missionId);
        });
        return b;
      }),
    );
  }

  function setOpen(next) {
    if (!list) return;
    open = Boolean(next);
    list.hidden = !open;
    chip?.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) fill();
  }

  function render() {
    if (!chip) return;
    const rows = waiting();
    const n = rows.length;
    chip.hidden = n === 0;
    chip.textContent = n === 0 ? "" : `${n} ${n === 1 ? "needs" : "need"} you`;
    chip.setAttribute("title", n === 1 ? `Open the chat of ${rows[0].name}: it waits for you` : "Missions waiting for you");
    chip.setAttribute("aria-haspopup", n > 1 ? "true" : "false");
    if (n < 2) setOpen(false);
    else if (redrawOpenList && open) fill();
  }

  chip?.addEventListener("click", (ev) => {
    if (stopClicks) ev?.stopPropagation?.();
    const rows = waiting();
    if (rows.length === 1) {
      setOpen(false);
      choose(rows[0].missionId);
    } else if (rows.length > 1) {
      setOpen(!open);
    }
  });

  return { isOpen: () => open, setOpen, render };
}
