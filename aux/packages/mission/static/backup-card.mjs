// Backup card in the Machines tab (spec 013, E23-S01).
// Plain ES module, no build. All text goes in through textContent; never writes HTML strings.

const API_BASE = "/mission/api";
const NO_KEY_MSG =
  "No owner backup key: run trellisd backup init-key --out <file> and keep that file off this machine.";

function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== "") e.textContent = String(text);
  return e;
}

function ensureStylesheet(doc) {
  if (!doc?.head || typeof doc.querySelector !== "function") return;
  if (doc.querySelector('link[href$="backup-card.css"]')) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  try {
    link.href = new URL("./backup-card.css", import.meta.url).href;
  } catch {
    link.href = "./backup-card.css";
  }
  doc.head.append(link);
}

function formatBytes(bytes) {
  const n = typeof bytes === "number" && Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** Build a display model from GET /mission/api/backup response. */
export function buildBackupCardModel(data) {
  const last = data?.last ?? null;
  const target = data?.target || "—";
  const nextRun = data?.next_run || "Not scheduled";
  const keyNotice = data?.key_fp ? null : NO_KEY_MSG;

  if (!last) {
    return {
      status: "never",
      summary: "No backup has run yet.",
      target,
      nextRun,
      keyNotice,
    };
  }

  const time = last.ts || last.at || last.created_at || last.backup_id || "unknown";
  if (last.ok === true && last.integrity === "ok") {
    const size = formatBytes(last.bytes);
    const kept = typeof last.kept === "number" ? last.kept : 7;
    return {
      status: "ok",
      summary: `Last backup ${time}: integrity ok, ${size}, kept ${kept}`,
      target,
      nextRun,
      keyNotice,
    };
  }

  const errMsg = last.error || `integrity ${last.integrity || "failed"}`;
  return {
    status: "failed",
    summary: `Last backup ${time} failed: ${errMsg}`,
    target,
    nextRun,
    keyNotice: errMsg.includes("init-key") ? null : keyNotice,
  };
}

/** Render a snapshot of backup status into `slot`. */
export function renderBackupCardState(slot, data, opts = {}) {
  const doc = opts.doc ?? slot.ownerDocument;
  const model = buildBackupCardModel(data);
  const statusCls = model.status === "failed" ? " is-failed" : model.status === "ok" ? " is-ok" : "";
  const card = node(doc, "section", `card backup-card${statusCls}`);

  const head = node(doc, "header", "backup-head");
  head.append(node(doc, "h3", "backup-title", "Overlord backup"));

  const btn = node(doc, "button", "backup-run-btn", opts.running ? "Backing up..." : "Back up now");
  btn.type = "button";
  if (opts.running) btn.disabled = true;
  if (typeof opts.onRun === "function") {
    btn.addEventListener("click", opts.onRun);
  }
  head.append(btn);
  card.append(head);

  card.append(node(doc, "p", "backup-summary", model.summary));
  if (model.keyNotice) {
    card.append(node(doc, "p", "backup-key-warn", model.keyNotice));
  }

  const details = node(doc, "div", "backup-details");
  const targetRow = node(doc, "span", "backup-detail");
  targetRow.append(node(doc, "span", "backup-detail-label", "Target:"));
  targetRow.append(node(doc, "span", "backup-target", model.target));
  details.append(targetRow);

  const nextRow = node(doc, "span", "backup-detail");
  nextRow.append(node(doc, "span", "backup-detail-label", "Next run:"));
  nextRow.append(node(doc, "span", "backup-next", model.nextRun));
  details.append(nextRow);
  card.append(details);

  slot.replaceChildren(card);
}

/** Fills the #backup-slot of the Machines tab. */
export function renderBackupCard(slot, ctx = {}) {
  const doc = slot.ownerDocument;
  ensureStylesheet(doc);

  const base = ctx.apiBase ?? ctx.api?.base ?? API_BASE;
  const statusUrl = `${base}/backup`;
  const runUrl = `${base}/backup/run`;
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);

  let stopped = false;
  let running = false;
  let lastData = null;

  async function load() {
    if (!doFetch || stopped) return;
    try {
      const res = await doFetch(statusUrl, { method: "GET" });
      if (stopped || !res?.ok) return;
      lastData = await res.json();
      if (!stopped) draw();
    } catch {
      // Keep last rendered state on transient fetch error.
    }
  }

  function runNow() {
    if (!doFetch || running || stopped) return Promise.resolve();
    running = true;
    draw();
    const p = (async () => {
      try {
        const res = await doFetch(runUrl, { method: "POST" });
        const runResult = res ? await res.json() : null;
        if (!stopped && runResult) {
          lastData = { ...(lastData ?? {}), last: runResult };
        }
        await load();
      } catch (e) {
        if (!stopped) {
          lastData = {
            ...(lastData ?? {}),
            last: { ok: false, integrity: "failed", error: String(e?.message ?? e) },
          };
        }
      } finally {
        running = false;
        if (!stopped) draw();
      }
    })();
    handle.pending = p;
    return p;
  }

  function draw() {
    renderBackupCardState(slot, lastData, { doc, running, onRun: runNow });
  }

  const handle = {
    ready: load(),
    pending: Promise.resolve(),
    refresh: load,
    stop: () => {
      stopped = true;
    },
  };

  if (ctx.signal) {
    ctx.signal.addEventListener("abort", handle.stop, { once: true });
  }

  draw();
  return handle;
}
