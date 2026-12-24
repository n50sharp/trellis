/** The text size setting in the side panel's menu (docs/v1.3.0/k52-addon-scope.md section 3.2): sidepanel.css reads data-text-size. */
const SIZES = ["12", "13", "14"];
const KEY = "trellis.sidepanel.textSize";

export function mountTextSize(doc: Document, menu: HTMLElement, storage: Pick<Storage, "getItem" | "setItem"> | null): void {
  const row = doc.createElement("div");
  row.className = "sp-text-size";
  const label = doc.createElement("span");
  label.textContent = "Text size";
  row.append(label);
  const buttons = SIZES.map((size) => {
    const btn = doc.createElement("button");
    btn.className = "sp-text-size-btn";
    btn.type = "button";
    btn.textContent = size;
    btn.addEventListener("click", () => {
      storage?.setItem(KEY, size);
      apply(size);
    });
    row.append(btn);
    return btn;
  });
  function apply(size: string): void {
    // optional: the unit tests' fake documents have no root element
    doc.documentElement?.setAttribute("data-text-size", size);
    buttons.forEach((btn, i) => btn.setAttribute?.("aria-pressed", String(SIZES[i] === size)));
  }
  const saved = storage?.getItem(KEY) ?? "";
  apply(SIZES.includes(saved) ? saved : "13");
  menu.append(row);
}
