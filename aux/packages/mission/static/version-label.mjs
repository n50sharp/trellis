// Shared helper that inserts the running Trellis release version into page <title> and <h1> (R26).

export function formatVersionTag(version) {
  if (typeof version !== "string") return "";
  const trimmed = version.trim().replace(/^v(?=\d)/i, "");
  return trimmed ? `v${trimmed}` : "";
}

export function insertVersionInBrand(text, version) {
  const tag = formatVersionTag(version);
  if (!tag || typeof text !== "string") return text;
  const re = /^(Trellis(?:\s+minion)?\s+beta)(?!\s+v\d)(\b|$)/;
  return re.test(text) ? text.replace(re, `$1 ${tag}`) : text;
}

export function applyVersionLabel(doc, version) {
  if (!doc) return;
  const tag = formatVersionTag(version);
  if (!tag) return;
  if (typeof doc.title === "string") {
    doc.title = insertVersionInBrand(doc.title, version);
  }
  const headings = typeof doc.querySelectorAll === "function" ? doc.querySelectorAll("h1") : [];
  for (const h1 of headings) {
    if (h1.firstChild && h1.firstChild.nodeType === 3 && typeof h1.firstChild.nodeValue === "string") {
      h1.firstChild.nodeValue = insertVersionInBrand(h1.firstChild.nodeValue, version);
    } else if ((!h1.children || h1.children.length === 0) && typeof h1.textContent === "string") {
      h1.textContent = insertVersionInBrand(h1.textContent, version);
    }
  }
}

export async function initVersionLabel({
  doc = typeof document !== "undefined" ? document : null,
  fetchFn = typeof fetch === "function" ? fetch : null,
  endpoint = "/mission/api/version",
} = {}) {
  if (!doc || !fetchFn) return;
  try {
    const res = await fetchFn(endpoint, { headers: { Accept: "application/json" } });
    if (!res || !res.ok) return;
    const data = await res.json();
    if (data && typeof data.version === "string" && data.version.trim()) {
      applyVersionLabel(doc, data.version);
    }
  } catch {
    // Keep the plain title when the version endpoint is unreachable.
  }
}

if (typeof document !== "undefined" && typeof fetch === "function") {
  void initVersionLabel();
}
