// In chat, an out-of-date add-on is named plainly when asked about the add-on or when an add-on action fails; same version shows nothing.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createAssist } from "./assist.ts";
import { BrowserExtService, extUpdateMessage } from "../browserext/service.ts";
import type { acceptWebSocket } from "../browserext/ws.ts";

/** Writes the release state GET /mission/api/version reads, so the Kheira side of the comparison is a known version. */
function seedRelease(dir: string, version: string): string {
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(path.join(dir, "aux"), { recursive: true });
  fs.writeFileSync(path.join(dir, "aux", "state.json"), JSON.stringify({ current: "slot1", slots: { slot1: { version } } }));
  return stateDir;
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(check(), what);
}

class FakeSocket {
  sent: string[] = [];
  closed = false;
  private msgCb: ((text: string) => void) | null = null;
  private closeCb: ((code: number) => void) | null = null;
  onMessage(fn: (text: string) => void): void {
    this.msgCb = fn;
  }
  onClose(fn: (code: number) => void): void {
    this.closeCb = fn;
  }
  say(msg: unknown): void {
    this.msgCb?.(JSON.stringify(msg));
  }
  send(text: string): boolean {
    if (this.closed) return false;
    this.sent.push(text);
    return true;
  }
  close(code = 1000): void {
    if (this.closed) return;
    this.closed = true;
    this.closeCb?.(code);
  }
}

const NOTICE_IN_PROMPT = /add-on update notice|Your Edge add-on is|press Reload on the Kheira add-on|trellis-browser-ext\.zip/i;

test("D100: chat prompt never carries the update line (older, equal or newer add-on); the reply still names it after a failed add-on step", async () => {
  const prompts: string[] = [];
  const mismatchAssist = createAssist({
    runTurn: async (p) => {
      prompts.push(p);
      return '{"say":"The add-on is connected.","patch":null}';
    },
    browserStatus: () => ({
      connected: true,
      browser: "Edge",
      ext_version: "1.0.3",
      current_ext_version: "1.0.4",
      download: "/get/trellis-browser-ext.zip",
    }),
  });
  const r1 = await mismatchAssist.ask({ screen: "operate", text: "why is my Edge add-on not working?" });
  // the notice is a chat/UI line only: the model prompt never carries it
  assert.doesNotMatch(prompts[0]!, NOTICE_IN_PROMPT);
  assert.match(r1.say, /The add-on is connected\./);
  assert.doesNotMatch(r1.say, NOTICE_IN_PROMPT, "nothing failed, so no notice line in the reply");

  const matchPrompts: string[] = [];
  const matchAssist = createAssist({
    runTurn: async (p) => {
      matchPrompts.push(p);
      return '{"say":"Your add-on is up to date.","patch":null}';
    },
    browserStatus: () => ({
      connected: true,
      browser: "Edge",
      ext_version: "1.0.4",
      current_ext_version: "1.0.4",
      download: "/get/trellis-browser-ext.zip",
    }),
  });
  await matchAssist.ask({ screen: "operate", text: "what version is my add-on?" });
  assert.doesNotMatch(matchPrompts[0]!, NOTICE_IN_PROMPT);
});

test("D100: when a browser add-on action fails in chat while version differs, the reply names the out-of-date add-on and how to update", async () => {
  const a = createAssist({
    runTurn: async () => JSON.stringify({
      say: "Clicking Save.",
      patch: null,
      pane_act: { node: "effibit01", pane_id: "x-7-s1", kind: "click", ref: "e1" },
    }),
    browserTabs: () => [{ node: "effibit01", pane_id: "x-7-s1", app: "example", url: "https://example.com", title: "Example" }],
    browserStatus: () => ({
      connected: true,
      browser: "Edge",
      ext_version: "1.0.3",
      current_ext_version: "1.0.4",
      download: "/get/trellis-browser-ext.zip",
    }),
    paneAct: async () => {
      throw new Error("click failed");
    },
  });
  const r = await a.ask({ screen: "operate", text: "click Save in my tab", mission_id: "m1" });
  assert.match(
    r.say,
    /Your Edge add-on is 1\.0\.3, Kheira is 1\.0\.4: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here/,
  );
  assert.match(r.say, /\/get\/trellis-browser-ext\.zip/);

  // Same version: no update message appended on failure
  const b = createAssist({
    runTurn: async () => JSON.stringify({
      say: "Clicking Save.",
      patch: null,
      pane_act: { node: "effibit01", pane_id: "x-7-s1", kind: "click", ref: "e1" },
    }),
    browserTabs: () => [{ node: "effibit01", pane_id: "x-7-s1", app: "example", url: "https://example.com", title: "Example" }],
    browserStatus: () => ({
      connected: true,
      browser: "Edge",
      ext_version: "1.0.4",
      current_ext_version: "1.0.4",
      download: "/get/trellis-browser-ext.zip",
    }),
    paneAct: async () => {
      throw new Error("click failed");
    },
  });
  const r2 = await b.ask({ screen: "operate", text: "click Save in my tab", mission_id: "m1" });
  assert.doesNotMatch(r2.say, /extensions page and press Reload/);
});

test("D100: createAssist without deps.browserStatus reads the active BrowserExtService registered in mission/browserext", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ext-chat-"));
  const stateDir = seedRelease(dir, "1.2.0");
  const svc = new BrowserExtService({ nodeId: "effibit01", stateDir });
  try {
    await until(() => svc.status().current_ext_version === "1.2.0", "the release version is read from the same source as /mission/api/version");
    const { ticket } = svc.issueTicket();
    const { session_token } = svc.pair(ticket);
    const ws = new FakeSocket();
    svc.connect(session_token, ws as unknown as ReturnType<typeof acceptWebSocket>);
    ws.say({ type: "hello", browser: "Edge", ext_version: "1.0.3", tabs: [] });

    const prompts: string[] = [];
    const a1 = createAssist({
      runTurn: async (p) => {
        prompts.push(p);
        return '{"say":"ok","patch":null}';
      },
      paneAct: async () => {
        throw new Error("click failed");
      },
    });
    await a1.ask({ screen: "operate", text: "why is my Edge add-on not working?" });
    assert.doesNotMatch(prompts[0]!, NOTICE_IN_PROMPT);

    const a2 = createAssist({
      runTurn: async () =>
        JSON.stringify({
          say: "Clicking Save.",
          patch: null,
          pane_act: { node: "effibit01", pane_id: "x-7-s1", kind: "click", ref: "e1" },
        }),
      paneAct: async () => {
        throw new Error("click failed");
      },
    });
    const r = await a2.ask({ screen: "operate", text: "click Save in my tab", mission_id: "m1" });
    assert.match(r.say, /Your Edge add-on is 1\.0\.3, Kheira is 1\.2\.0:/);
    assert.match(r.say, /\/get\/trellis-browser-ext\.zip/);

    svc.close();
    const afterClosePrompts: string[] = [];
    await createAssist({
      runTurn: async (p) => {
        afterClosePrompts.push(p);
        return '{"say":"ok","patch":null}';
      },
    }).ask({ screen: "operate", text: "why is my Edge add-on not working?" });
    assert.doesNotMatch(afterClosePrompts[0]!, /extensions page and press Reload/);
  } finally {
    svc.close();
  }
});

// V13A pins (rewritten for the new behaviour): the notice appears ONLY when the add-on is strictly older than the
// release version - equal and newer show nothing - and Kheira's side is the release version, not a hand-kept constant.
test("V13A: only an OLDER add-on gets the reload line; equal and newer show nothing", () => {
  // newer than Kheira: nothing at all
  assert.equal(extUpdateMessage({ connected: true, browser: "Edge", ext_version: "9.9.9", current_ext_version: "1.2.0" }, true), null,
    "a newer add-on is never told to reload");
  // older than Kheira: the plain line, with the URL form the chat uses
  const older = extUpdateMessage({ connected: true, browser: "Chrome", ext_version: "1.0.3", current_ext_version: "1.2.0" }, true);
  assert.equal(older,
    "Your Chrome add-on is 1.0.3, Kheira is 1.2.0: open Chrome's extensions page and press Reload on the Kheira add-on, or get the new one here (/get/trellis-browser-ext.zip)");
  // patch versions count too: 1.2.0 is older than 1.2.1
  assert.match(extUpdateMessage({ connected: true, ext_version: "1.2.0", current_ext_version: "1.2.1" }, false)!, /Kheira is 1\.2\.1:/);
  // equal, disconnected, or a status with no current version: nothing
  assert.equal(extUpdateMessage({ connected: true, browser: "Edge", ext_version: "1.2.0", current_ext_version: "1.2.0" }, true), null);
  assert.equal(extUpdateMessage({ connected: false, ext_version: "1.0.3", current_ext_version: "1.2.0" }, true), null);
  assert.equal(extUpdateMessage({ connected: true, ext_version: "1.0.3" }, true), null);
});

test("V13A: the status a node publishes names the release version (same source as GET /mission/api/version)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ext-chat-status-"));
  try {
    const stateDir = seedRelease(dir, "1.4.2");
    const svc = new BrowserExtService({ nodeId: "effibit01", stateDir });
    try {
      await until(() => svc.status().current_ext_version === "1.4.2", "the status names the release version from the state file");
    } finally {
      svc.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V13A: the chat prompt carries no update line for a newer add-on either, with or without a current version in the status", async () => {
  const prompts: string[] = [];
  const a = createAssist({
    runTurn: async (p) => {
      prompts.push(p);
      return '{"say":"ok","patch":null}';
    },
    // no current_ext_version: Kheira's side must come from the constant
    browserStatus: () => ({ connected: true, browser: "Edge", ext_version: "9.9.9", download: "/get/trellis-browser-ext.zip" }),
  });
  await a.ask({ screen: "operate", text: "why is my Edge add-on not working?" });
  assert.ok(prompts.length > 0, "the ask ran a turn");
  assert.doesNotMatch(prompts[0]!, NOTICE_IN_PROMPT, `a newer add-on: the prompt carries no notice text; got: ${prompts[0]}`);
});
