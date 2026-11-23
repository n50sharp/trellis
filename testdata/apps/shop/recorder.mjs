// Test app shop server and request recorder (specs/008-app-control-slice scenarios 1, 3-7).
// Plain Node ES module, zero dependencies.
// Serves static shop pages, sets a per-app cookie, and logs every request method and path to a JSONL file.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_STATIC_DIR = path.dirname(fileURLToPath(import.meta.url));

const STATIC_ROUTES = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/orders", "index.html"],
  ["/order", "order.html"],
  ["/order.html", "order.html"],
  ["/login", "login.html"],
  ["/login.html", "login.html"],
]);

const CONTENT_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "application/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
]);

const ORDERS = [
  { id: "1001", item: "Widget Pro", status: "pending", total: "$49.00" },
  { id: "1002", item: "Cable Kit", status: "paid", total: "$19.00" },
  { id: "1003", item: "Dock Station", status: "pending", total: "$129.00" },
];

function parseCookies(headerValue) {
  const out = new Map();
  if (typeof headerValue !== "string" || !headerValue) return out;
  for (const part of headerValue.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out.set(k, v);
  }
  return out;
}

function drainRequest(req) {
  return new Promise((resolve, reject) => {
    req.on("data", () => {});
    req.on("end", resolve);
    req.on("error", reject);
  });
}

/**
 * Create a shop test app HTTP server with JSON-lines request logging and per-app cookie.
 */
export function createShopServer(options = {}) {
  const staticDir = path.resolve(options.staticDir ?? DEFAULT_STATIC_DIR);
  const logFile = options.logFile ? path.resolve(options.logFile) : null;
  const cookieName = options.cookieName ?? "shop_app_session";
  const cookieValue = options.cookieValue ?? crypto.randomBytes(8).toString("hex");
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;

  if (logFile) {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
  }

  function recordRequest(method, reqPath, status, cookieSet) {
    if (!logFile) return;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      method,
      path: reqPath,
      status,
      cookie_set: cookieSet,
    });
    fs.appendFileSync(logFile, `${line}\n`, "utf8");
  }

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const parsedUrl = new URL(req.url ?? "/", "http://localhost");
    const reqPath = parsedUrl.pathname;

    const cookies = parseCookies(req.headers.cookie);
    const hasCookie = cookies.has(cookieName);
    const cookieSet = !hasCookie;

    const sendResponse = (status, headers, body) => {
      const outHeaders = { ...headers };
      if (cookieSet) {
        outHeaders["Set-Cookie"] = `${cookieName}=${cookieValue}; Path=/; SameSite=Lax`;
      }
      recordRequest(method, reqPath, status, cookieSet);
      res.writeHead(status, outHeaders);
      res.end(body);
    };

    try {
      await drainRequest(req);

      if (method === "GET" && reqPath === "/healthz") {
        sendResponse(200, { "content-type": "application/json; charset=utf-8" }, JSON.stringify({ ok: true }));
        return;
      }

      if (method === "GET" && reqPath === "/api/orders") {
        const q = (parsedUrl.searchParams.get("q") ?? "").trim().toLowerCase();
        const filtered = q
          ? ORDERS.filter((o) => `${o.id} ${o.item} ${o.status}`.toLowerCase().includes(q))
          : ORDERS;
        sendResponse(200, { "content-type": "application/json; charset=utf-8" }, JSON.stringify({ orders: filtered }));
        return;
      }

      const deleteMatch = /^\/api\/orders\/([a-zA-Z0-9_-]+)$/.exec(reqPath);
      if (method === "DELETE" && deleteMatch) {
        sendResponse(
          200,
          { "content-type": "application/json; charset=utf-8" },
          JSON.stringify({ ok: true, deleted: deleteMatch[1] })
        );
        return;
      }

      const payMatch = /^\/api\/orders\/([a-zA-Z0-9_-]+)\/pay$/.exec(reqPath);
      if (method === "POST" && payMatch) {
        sendResponse(
          200,
          { "content-type": "application/json; charset=utf-8" },
          JSON.stringify({ ok: true, paid: payMatch[1] })
        );
        return;
      }

      if (method === "POST" && reqPath === "/api/login") {
        sendResponse(200, { "content-type": "application/json; charset=utf-8" }, JSON.stringify({ ok: true }));
        return;
      }

      if (method === "GET" && STATIC_ROUTES.has(reqPath)) {
        const fileName = STATIC_ROUTES.get(reqPath);
        const filePath = path.join(staticDir, fileName);
        const body = fs.readFileSync(filePath);
        const ext = path.extname(fileName);
        sendResponse(200, { "content-type": CONTENT_TYPES.get(ext) ?? "application/octet-stream" }, body);
        return;
      }

      // Reject non-listed static files (including recorder.mjs, tests, or path traversal).
      sendResponse(404, { "content-type": "text/plain; charset=utf-8" }, "Not found\n");
    } catch (err) {
      sendResponse(500, { "content-type": "text/plain; charset=utf-8" }, `Error: ${err.message}\n`);
    }
  });

  return {
    server,
    cookieName,
    cookieValue,
    logFile,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.removeListener("error", reject);
          resolve();
        });
      });
      return this.url();
    },
    url() {
      const addr = server.address();
      if (!addr || typeof addr === "string") return "";
      const h = addr.address.includes(":") ? `[${addr.address}]` : addr.address;
      return `http://${h}:${addr.port}`;
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function parseCliArgs(argv) {
  const opts = {
    host: process.env.SHOP_HOST ?? "127.0.0.1",
    port: process.env.SHOP_PORT ? Number(process.env.SHOP_PORT) : 8080,
    logFile: process.env.SHOP_LOG_FILE ?? null,
    cookieName: process.env.SHOP_COOKIE_NAME ?? "shop_app_session",
    cookieValue: process.env.SHOP_COOKIE_VALUE,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--host" && i + 1 < argv.length) opts.host = argv[++i];
    else if (arg === "--port" && i + 1 < argv.length) opts.port = Number(argv[++i]);
    else if (arg === "--log" && i + 1 < argv.length) opts.logFile = argv[++i];
    else if (arg === "--cookie-name" && i + 1 < argv.length) opts.cookieName = argv[++i];
    else if (arg === "--cookie-value" && i + 1 < argv.length) opts.cookieValue = argv[++i];
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = parseCliArgs(process.argv.slice(2));
  const app = createShopServer(opts);
  const url = await app.listen();
  process.stdout.write(
    `${JSON.stringify({ url, logFile: app.logFile, cookieName: app.cookieName })}\n`
  );
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
