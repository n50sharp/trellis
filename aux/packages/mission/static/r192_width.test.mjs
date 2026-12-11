// D21 / R192: Agent Chat keeps a fixed width; extra window width goes to the canvas (overlord and minion).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FILES = ["operate.css", "minion-operate.css"];
const CHROME = "/opt/trellis/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell";

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function declsFor(css, selector) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css)) !== null) {
    const list = m[1].split(",").map((s) => s.trim().replace(/\s+/g, " "));
    if (!list.includes(selector)) continue;
    for (const part of m[2].split(";")) {
      const i = part.indexOf(":");
      if (i < 0) continue;
      out.push([part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim().replace(/\s+/g, " ")]);
    }
  }
  return out;
}

function lastValue(css, selector, prop) {
  const hits = declsFor(css, selector).filter(([p]) => p === prop);
  return hits.length ? hits[hits.length - 1][1] : undefined;
}

for (const file of FILES) {
  const css = stripComments(readFileSync(new URL(`./${file}`, import.meta.url), "utf8"));

  test(`D21/R192 ${file}: .operate-shell gives extra width to canvas and fixes chat to var(--chat-w, 420px)`, () => {
    assert.equal(lastValue(css, ".operate-shell", "grid-template-columns"), "minmax(0, 1fr) var(--chat-w, 420px)");
    assert.equal(lastValue(css, ".operate-left", "grid-column"), "1");
    assert.equal(lastValue(css, "#assist-panel", "grid-column"), "2");
  });

  test(`D21/R192 ${file}: phone width (<= 899px) keeps stacked flex column layout`, () => {
    assert.match(
      css,
      /@media\s*\(\s*max-width:\s*899px\s*\)\s*\{[\s\S]*?\.operate-shell,\s*\.operate-left\s*\{[^}]*display:\s*flex;\s*flex-direction:\s*column/s,
    );
  });
}

test("D21/R192: the overlord's maximize rule spans all columns; the minion page has no maximize rule left (R198-E)", () => {
  const startBar = stripComments(readFileSync(new URL("./start-bar.css", import.meta.url), "utf8"));
  const minionHtml = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.equal(lastValue(startBar, ".operate-shell.assist-maximized > #assist-panel", "grid-column"), "1 / -1");
  assert.doesNotMatch(minionHtml, /assist-maximized|assist-maximize/);
});

const MIME = {
  ".html": "text/html",
  ".mjs": "text/javascript",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

async function measureInBrowser(pages) {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname.startsWith("/mission/api/") || u.pathname.startsWith("/api/") || u.pathname.startsWith("/ops/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    const rel = u.pathname.replace(/^\/+/, "");
    const file = rel.startsWith("theme/")
      ? join(HERE, "../../canvas/static/theme", rel.slice(6))
      : join(HERE, rel);
    if (!existsSync(file)) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const prof = mkdtempSync(join(tmpdir(), "r192-width-"));
  const port = 9400 + Math.floor(Math.random() * 400);
  const ch = spawn(
    CHROME,
    ["--no-sandbox", "--headless", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, "about:blank"],
    { stdio: "ignore" },
  );
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let sock;
  try {
    let ws;
    for (let i = 0; i < 50; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const target = list.find((x) => x.type === "page");
        if (target) {
          ws = target.webSocketDebuggerUrl;
          break;
        }
      } catch {}
      await sleep(100);
    }
    if (!ws) throw new Error("headless chrome did not open a page target");
    sock = new WebSocket(ws);
    await new Promise((r) => sock.addEventListener("open", r));
    let id = 0;
    const pend = new Map();
    sock.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) {
        pend.get(m.id)(m);
        pend.delete(m.id);
      }
    });
    const send = (method, params = {}) =>
      new Promise((r) => {
        const i = ++id;
        pend.set(i, r);
        sock.send(JSON.stringify({ id: i, method, params }));
      });
    const evalJs = async (expression) =>
      (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.result?.value;
    await send("Page.enable");

    const results = {};
    for (const page of pages) {
      results[page] = {};
      for (const [label, width, height, maximize] of [
        ["1440", 1440, 900, false],
        ["2560", 2560, 1440, false],
        ...(page === "operate.html" ? [["2560max", 2560, 1440, true]] : []),
        ["390", 390, 844, false],
      ]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
        await send("Page.navigate", { url: `${base}/${page}` });
        for (let i = 0; i < 40 && !(await evalJs("!!document.querySelector('#assist-panel')")); i++) await sleep(50);
        await sleep(100);
        if (maximize) {
          await evalJs("document.querySelector('.operate-shell').classList.add('assist-maximized')");
          await sleep(50);
        }
        results[page][label] = await evalJs(`(() => {
          const shell = document.querySelector('.operate-shell');
          const left = document.querySelector('.operate-left');
          const chat = document.querySelector('#assist-panel');
          const lr = left.getBoundingClientRect();
          const cr = chat.getBoundingClientRect();
          return {
            shellDisplay: getComputedStyle(shell).display,
            leftDisplay: getComputedStyle(left).display,
            leftWidth: Math.round(lr.width),
            leftBottom: Math.round(lr.bottom),
            chatWidth: Math.round(cr.width),
            chatTop: Math.round(cr.top),
          };
        })()`);
      }
    }
    return results;
  } finally {
    try { sock?.close(); } catch {}
    try { ch.kill("SIGKILL"); } catch {}
    try { srv.close(); } catch {}
    try { rmSync(prof, { recursive: true, force: true }); } catch {}
  }
}

test("D21/R192 browser check: chat width stays 420px at 1440 and 2560, canvas grows, maximize spans full width, 390 stacks", { skip: !existsSync(CHROME) }, async () => {
  const res = await measureInBrowser(["operate.html", "minion-operate.html"]);
  for (const page of ["operate.html", "minion-operate.html"]) {
    const r1440 = res[page]["1440"];
    const r2560 = res[page]["2560"];
    const r2560max = res[page]["2560max"]; // overlord only: the minion page has no maximize
    const r390 = res[page]["390"];
    assert.equal(r1440.chatWidth, 420, `${page} 1440px chat width`);
    assert.equal(r2560.chatWidth, r1440.chatWidth, `${page} 2560px chat width equals 1440px`);
    assert.ok(r2560.leftWidth > r1440.leftWidth, `${page} canvas grows at 2560px (${r2560.leftWidth} > ${r1440.leftWidth})`);
    if (page === "operate.html") {
      assert.equal(r2560max.leftDisplay, "none", `${page} maximized hides .operate-left`);
      assert.ok(r2560max.chatWidth > 2000, `${page} maximized chat spans full width (${r2560max.chatWidth})`);
    } else {
      assert.equal(r2560max, undefined, `${page} has no maximize step`);
    }
    assert.equal(r390.shellDisplay, "flex", `${page} 390px uses flex column`);
    assert.ok(r390.chatTop >= r390.leftBottom, `${page} 390px stacks chat (${r390.chatTop}) below canvas (${r390.leftBottom})`);
  }
});
