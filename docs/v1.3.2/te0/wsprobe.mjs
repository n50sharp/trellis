// K63: bare voice socket probe (no page): open, send hello, log every frame and the close code.
const U = "wss://trellis-overlord-ryzen.tail0abc12.ts.net/mission/api/voice";
const t0 = Date.now(), log = (...a) => console.log(String(Date.now() - t0).padStart(6) + "ms", ...a);
const ws = new WebSocket(U, { protocols: ["trellis-voice.v1"], headers: { origin: "https://trellis-overlord-ryzen.tail0abc12.ts.net" } });
ws.onopen = () => { log("open proto=" + ws.protocol); if (!process.argv.includes("nohello")) { ws.send(JSON.stringify({ t: "hello", lang: "auto" })); log("sent hello"); } };
ws.onmessage = (e) => { log("<-", String(e.data).slice(0, 200));
  // "quick": close cleanly (close frame) on ready. A probe killed mid-session (no close frame) leaks a server slot (K63).
  if (process.argv.includes("quick") && String(e.data).includes('"ready"')) ws.close(1000); };
ws.onerror = (e) => log("error", e.message ?? "");
ws.onclose = (e) => { log("close", e.code, JSON.stringify(e.reason), "clean=" + e.wasClean); process.exit(0); };
setTimeout(() => { log("timeout, closing"); ws.close(); }, 30000);
