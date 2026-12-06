// R134 SHARE-4: the fixture app the sharing cases save skills for. A tiny notes list with one read route and one change route,
// in memory, no files, no network but its own port. Start it on each machine the case needs:  node fixture-app.mjs [--port 42023]
//   GET  /api/fixture/notes  -> {count, notes:[...]}            (a read command)
//   POST /api/fixture/notes  {text} -> {ok, count}              (a change command: Kheira must ask before it runs)
//   GET  /health -> ok
// Listens on 127.0.0.1 only. Never reads or writes any real data or key.
import http from "node:http";
import { fileURLToPath } from "node:url";

export function createFixtureApp() {
  const notes = [];
  const server = http.createServer((req, res) => {
    const send = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/health") return send(200, { ok: true });
    if (url.pathname !== "/api/fixture/notes") return send(404, { error: "no such route" });
    if (req.method === "GET") return send(200, { count: notes.length, notes });
    if (req.method === "POST") {
      let n = 0; const chunks = [];
      req.on("data", (c) => { n += c.length; if (n < 4096) chunks.push(c); });
      req.on("end", () => {
        try { const b = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); notes.push(String(b.text ?? "note").slice(0, 80)); send(200, { ok: true, count: notes.length }); }
        catch { send(400, { error: "bad json" }); }
      });
      return;
    }
    return send(405, { error: "method not allowed" });
  });
  return { server, notes };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf("--port");
  const port = i > 0 ? Number(process.argv[i + 1]) : 42023;
  createFixtureApp().server.listen(port, "127.0.0.1", () => console.log(`share fixture app on http://127.0.0.1:${port}`));
}
