// The one page kit (v1.2 card N30, research/v1.2/03-thermo-nuclear.md): DOM builder, stylesheet link, navigate.
// A minion serves it too: it is listed in aux-node minion_pages.ts.

/** One element with a class and plain text. */
export function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== "") e.textContent = String(text);
  return e;
}

/** Link a stylesheet that sits next to the pages, once: found again by `attr`, or without one by its file name. */
export function ensureCss(doc, file, attr) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (doc.querySelector?.(attr ? `link[${attr}="1"]` : `link[href*="${file}"]`)) return;
  const href = new URL(`./${file}`, import.meta.url).href;
  // A page loaded from disk (the node tests) links nothing.
  if (!href.startsWith("http:") && !href.startsWith("https:")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  if (attr) link.setAttribute(attr, "1");
  doc.head.append(link);
}

export function navigate(url) {
  if (typeof globalThis.location === "undefined") return;
  if (typeof globalThis.location.assign === "function") globalThis.location.assign(url);
  else globalThis.location.href = url;
}
