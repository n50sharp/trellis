// T204 Team page tests (DOM-free, run through src/ui/team.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import {
  SAMPLE_TEAM_FIXTURE,
  TEAM_POLL_INTERVAL_MS,
  badgeLabelForState,
  mountTeam,
} from "./team.mjs";
import { makeDoc, makeFakeFetch, makeMemoryStorage, sleep } from "./test-kit.mjs";

function makeTeamDom() {
  const doc = new FakeDocument();
  const root = doc.createElement("main");
  root.id = "team-root";

  const make = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    el.value = "";
    return el;
  };

  const sampleTag = make("span", "sample-tag", "sample-tag");
  sampleTag.textContent = "Sample data";
  sampleTag.hidden = true;
  const ownerBadge = make("span", "owner-login");
  const authkeySection = make("section", "authkey-section");
  authkeySection.hidden = true;
  const authkeyForm = make("form", "authkey-form");
  const authkeyInput = make("input", "authkey-input");
  const authkeySave = make("button", "authkey-save");
  const authkeyFeedback = make("p", "authkey-feedback");
  authkeyForm.append(authkeyInput, authkeySave);
  authkeySection.append(authkeyForm, authkeyFeedback);

  // R198-F: no -/number/+ size controls; one Add machine button and a machine count.
  const flowSlot = make("div", "flow-slot");
  const teamCount = make("span", "team-count");
  const addMachineBtn = make("button", "add-machine-btn");
  const summary = make("div", "team-summary");
  const pairs = make("div", "pairs");
  const status = make("span", "status");
  const nextBtn = make("button", "next-btn");
  const assistSlot = make("div", "assist-slot");

  root.append(
    sampleTag,
    ownerBadge,
    authkeySection,
    teamCount,
    addMachineBtn,
    summary,
    pairs,
    status,
    nextBtn,
    assistSlot,
  );
  doc.body.append(flowSlot, root);
  return { doc, root };
}

test("team.html links ember.css first, includes #flow-slot, and team.mjs avoids innerHTML and demo hosts", () => {
  const html = readFileSync(new URL("./team.html", import.meta.url), "utf8");
  const emberIdx = html.indexOf("./theme/ember.css");
  const teamCssIdx = html.indexOf("./team.css");
  assert.notEqual(emberIdx, -1, "must link ./theme/ember.css");
  assert.notEqual(teamCssIdx, -1, "must link ./team.css");
  assert.ok(emberIdx < teamCssIdx, "theme/ember.css must come before team.css");
  assert.match(html, /id="flow-slot"/);
  assert.match(html, /id="add-machine-btn"[^>]*>Add machine</);
  assert.doesNotMatch(html, /ryzen/i);

  const js = readFileSync(new URL("./team.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML/);
  assert.doesNotMatch(js, /ryzen/i);
});

test("badgeLabelForState maps all five states and badges share identical styling class", async () => {
  assert.equal(badgeLabelForState("not_sent"), "Not sent");
  assert.equal(badgeLabelForState("request_sent"), "Request sent");
  assert.equal(badgeLabelForState("pending"), "Joined - approve");
  assert.equal(badgeLabelForState("joined"), "Joined");
  assert.equal(badgeLabelForState("expired"), "Expired");

  const { doc, root } = makeTeamDom();
  const { fetch } = makeFakeFetch({
    "GET /ops/setup": () => ({
      status: 200,
      body: { owner_login: "alice@example.test", authkey_present: true },
    }),
    "GET /mission/api/team": () => ({
      status: 200,
      body: {
        size: 5,
        members: [
          { member_id: "m1", name: "Host 1", agent_no: 1, state: "not_sent" },
          { member_id: "m2", name: "Host 2", agent_no: 2, state: "request_sent" },
          { member_id: "m3", name: "Host 3", agent_no: 3, state: "pending", node_id: "node-3" },
          { member_id: "m4", name: "Host 4", agent_no: 4, state: "joined", node_id: "node-4" },
          { member_id: "m5", name: "Host 5", agent_no: 5, state: "expired" },
        ],
      },
    }),
  });

  const ctrl = mountTeam(root, { doc, fetch, setInterval: () => 1, clearInterval: () => {} });
  await ctrl.ready;

  const badges = root.querySelectorAll(".badge");
  assert.deepEqual(
    badges.map((b) => b.textContent),
    ["Not sent", "Request sent", "Joined - approve", "Joined", "Expired"],
  );
  for (const b of badges) {
    assert.equal(b.className, "badge");
  }
  ctrl.close();
});

test("R198-F: no team-size controls anywhere: no -/number/+ in team.html, none rendered, none wired in team.mjs", async () => {
  const html = readFileSync(new URL("./team.html", import.meta.url), "utf8");
  for (const gone of ["size-dec", "size-inc", "team-size", "size-reason", "counter-btn", "Team Size", "members + agents"]) {
    assert.ok(!html.includes(gone), `team.html still has ${gone}`);
  }
  const js = readFileSync(new URL("./team.mjs", import.meta.url), "utf8");
  for (const gone of ["size-dec", "size-inc", "team-size", "size-reason", "canDecrementSize"]) {
    assert.ok(!js.includes(gone), `team.mjs still has ${gone}`);
  }

  const { doc, root } = makeTeamDom();
  const { fetch } = makeFakeFetch({
    "GET /ops/setup": () => ({ status: 200, body: { owner_login: "alice@example.test", authkey_present: true } }),
    "GET /mission/api/team": () => ({ status: 200, body: { size: 1, members: [{ member_id: "m1", name: "Alpha", agent_no: 1, state: "joined", node_id: "n1" }] } }),
  });
  const ctrl = mountTeam(root, { doc, fetch, setInterval: () => 1, clearInterval: () => {} });
  await ctrl.ready;
  assert.equal(root.querySelectorAll(".counter-btn").length, 0);
  assert.equal(doc.getElementById("team-count").textContent, "· 1");
  assert.equal(typeof ctrl.setSize, "undefined", "the page has no size setter any more");
  ctrl.close();
});

test("R198-F: Add machine adds one row, saves the team, and shows its one-time install line in a copy box that Hide removes", async () => {
  const { doc, root } = makeTeamDom();
  let members = [{ member_id: "m1", name: "Alpha", agent_no: 1, state: "joined", node_id: "n1" }];
  const { fetch, calls } = makeFakeFetch({
    "GET /ops/setup": () => ({ status: 200, body: { owner_login: "alice@example.test", authkey_present: true } }),
    "GET /mission/api/team": () => ({ status: 200, body: { size: members.length, members } }),
    "PUT /mission/api/team": (body) => {
      members = body.members.map((m, idx) => ({
        member_id: m.member_id || `m${idx + 1}`,
        name: m.name,
        agent_no: idx + 1,
        state: members[idx]?.state || "not_sent",
        node_id: members[idx]?.node_id || "",
      }));
      return { status: 200, body: { size: members.length, members } };
    },
    "POST /ops/setup/install-line": (body) => ({
      status: 200,
      body: { os: body.os, line: `curl -fsSL https://hub.example.test/get/install.sh?l=${body.label} | sh`, expires_at: "2026-12-11T10:15:00Z" },
    }),
  });
  const ctrl = mountTeam(root, { doc, fetch, setInterval: () => 1, clearInterval: () => {} });
  await ctrl.ready;
  assert.equal(root.querySelectorAll(".pair-wrap").length, 1);

  doc.getElementById("add-machine-btn").click();
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(root.querySelectorAll(".pair-wrap").length, 2);
  assert.equal(doc.getElementById("team-count").textContent, "· 2");
  const put = calls.filter((c) => c.method === "PUT" && c.url === "/mission/api/team");
  assert.equal(put.length, 1);
  assert.equal(put[0].body.members.length, 2);
  const lines = calls.filter((c) => c.method === "POST" && c.url === "/ops/setup/install-line");
  assert.deepEqual(lines.map((c) => c.body), [{ os: "linux", label: "m2" }]);
  const box = root.querySelector(".row-install");
  assert.ok(box, "the copy box shows");
  assert.match(box.textContent, /Shown once/);
  assert.match(box.textContent, /kept out of the chat/);
  assert.match(root.querySelector(".install-box").textContent, /install\.sh\?l=m2/);
  assert.ok(root.querySelector(".copy-btn"));

  // Edit the new member name and blur -> PUT /mission/api/team
  const inputs = root.querySelectorAll(".member-name");
  inputs[1].value = "Beta";
  inputs[1].dispatch("input");
  inputs[1].dispatch("blur");
  await new Promise((r) => setTimeout(r, 10));
  const puts = calls.filter((c) => c.method === "PUT" && c.url === "/mission/api/team");
  assert.equal(puts[puts.length - 1].body.members[1].name, "Beta");

  root.querySelector(".install-hide").click();
  assert.equal(root.querySelectorAll(".row-install").length, 0, "Hide removes the line for good");
  ctrl.close();
});

test("R198-F: secrets are saved only by their Save button: Add machine, typing, blur and polls never send the auth key", async () => {
  const { doc, root } = makeTeamDom();
  let hasKey = false;
  let saved = [];
  const intervals = [];
  const { fetch, calls } = makeFakeFetch({
    "GET /ops/setup": () => ({ status: 200, body: { owner_login: "alice@example.test", authkey_present: hasKey } }),
    "POST /ops/setup/authkey": () => {
      hasKey = true;
      return { status: 200, body: { ok: true } };
    },
    "GET /mission/api/team": () => ({ status: 200, body: { size: saved.length, members: saved } }),
    "PUT /mission/api/team": (body) => {
      saved = body.members.map((m, i) => ({ member_id: `m${i + 1}`, name: m.name, agent_no: i + 1, state: "not_sent" }));
      return { status: 200, body: { members: saved } };
    },
    "POST /ops/setup/install-line": (body) => ({ status: 200, body: { os: body.os, line: "curl x | sh", expires_at: "" } }),
  });
  const ctrl = mountTeam(root, {
    doc,
    fetch,
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
  });
  await ctrl.ready;

  const keyInput = doc.getElementById("authkey-input");
  keyInput.value = "tskey-auth-secret";
  keyInput.dispatch("input");
  keyInput.dispatch("blur");
  doc.getElementById("add-machine-btn").click();
  await new Promise((r) => setTimeout(r, 10));
  await intervals[0].fn();

  const keyPosts = () => calls.filter((c) => c.method === "POST" && c.url === "/ops/setup/authkey");
  assert.equal(keyPosts().length, 0, "nothing saved the key yet");
  assert.equal(calls.filter((c) => c.url === "/ops/setup/install-line").length, 0, "no install line before a key is saved");
  assert.equal(doc.getElementById("authkey-section").hidden, false);
  assert.match(doc.getElementById("authkey-feedback").textContent, /Save a Tailscale auth key first/);
  assert.equal(keyInput.value, "tskey-auth-secret", "the typed key waits for Save");
  for (const c of calls) {
    assert.ok(!JSON.stringify(c.body ?? "").includes("tskey-auth-secret") || c.url === "/ops/setup/authkey", `${c.method} ${c.url} carried the key`);
  }

  // The Save button (form submit) saves it, then the waiting install line is made
  doc.getElementById("authkey-form").dispatch("submit");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(keyPosts().length, 1);
  assert.equal(calls.filter((c) => c.url === "/ops/setup/install-line").length, 1);
  ctrl.close();
});

test("Send request requires authkey when missing, posts label, shows OS tabs/copy/expiry, and polling flips Request sent to Joined", async () => {
  const { doc, root } = makeTeamDom();
  let hasKey = false;
  let memberState = "not_sent";
  let nodeId = "";
  const copied = [];
  const intervals = [];

  const { fetch, calls } = makeFakeFetch({
    "GET /ops/setup": () => ({
      status: 200,
      body: { owner_login: "alice@example.test", authkey_present: hasKey },
    }),
    "POST /ops/setup/authkey": (body) => {
      assert.equal(body.authkey, "tskey-auth-xyz");
      hasKey = true;
      return { status: 200, body: { ok: true } };
    },
    "GET /mission/api/team": () => ({
      status: 200,
      body: {
        size: 1,
        members: [
          {
            member_id: "mem-1",
            name: "Worker One",
            agent_no: 1,
            state: memberState,
            node_id: nodeId,
            expires_at: "2026-11-26T00:00:00Z",
          },
        ],
      },
    }),
    "POST /ops/setup/install-line": (body) => {
      memberState = "request_sent";
      return {
        status: 200,
        body: {
          os: body.os,
          line:
            body.os === "windows"
              ? `irm https://hub.example.test/get/install.ps1?l=${body.label} | iex`
              : `curl -fsSL https://hub.example.test/get/install.sh?l=${body.label} | sh`,
          expires_at: "2026-11-26T00:00:00Z",
        },
      };
    },
    "POST /ops/setup/approve/node-99": () => {
      memberState = "joined";
      return { status: 200, body: { ok: true, node_id: "node-99", state: "active" } };
    },
  });

  const ctrl = mountTeam(root, {
    doc,
    fetch,
    clipboard: { writeText: async (t) => copied.push(t) },
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
  });
  await ctrl.ready;

  assert.equal(intervals[0].ms, TEAM_POLL_INTERVAL_MS);
  assert.equal(doc.getElementById("authkey-section").hidden, false);

  // Clicking Send request before authkey is saved does not call install-line
  await ctrl.sendRequest(0);
  assert.equal(calls.filter((c) => c.url === "/ops/setup/install-line").length, 0);

  // Save authkey -> hides authkey section and automatically generates the pending install line
  doc.getElementById("authkey-input").value = "tskey-auth-xyz";
  await ctrl.saveAuthKey();
  assert.equal(doc.getElementById("authkey-section").hidden, true);

  const installCalls = calls.filter((c) => c.method === "POST" && c.url === "/ops/setup/install-line");
  assert.equal(installCalls.length, 1);
  assert.deepEqual(installCalls[0].body, { os: "linux", label: "mem-1" });
  assert.match(root.querySelector(".install-box").textContent, /install\.sh\?l=mem-1/);
  assert.match(root.querySelector(".install-expiry").textContent, /2026-11-26T00:00:00Z/);
  assert.equal(root.querySelector(".badge").textContent, "Request sent");

  // Copy button works
  root.querySelector(".copy-btn").click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(copied.length, 1);
  assert.match(copied[0], /install\.sh\?l=mem-1/);

  // Switch to Windows tab
  const winTab = root.querySelectorAll(".os-btn").find((b) => b.dataset.os === "windows");
  winTab.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.match(root.querySelector(".install-box").textContent, /install\.ps1\?l=mem-1/);

  // Poll sees pending -> shows Approve button; clicking Approve posts /ops/setup/approve/node-99 -> Joined
  memberState = "pending";
  nodeId = "node-99";
  await intervals[0].fn();
  assert.equal(root.querySelector(".badge").textContent, "Joined - approve");
  const approveBtn = root.querySelector(".approve-btn");
  assert.ok(approveBtn);
  approveBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(calls.some((c) => c.method === "POST" && c.url === "/ops/setup/approve/node-99"));
  assert.equal(root.querySelector(".badge").textContent, "Joined");

  // Polling flips Request sent -> Joined directly when server reports joined
  memberState = "request_sent";
  await intervals[0].fn();
  assert.equal(root.querySelector(".badge").textContent, "Request sent");
  memberState = "joined";
  await intervals[0].fn();
  assert.equal(root.querySelector(".badge").textContent, "Joined");
  ctrl.close();
});

test("assist patch updates members and Next navigates to step from GET /mission/api/flow", async () => {
  const { doc, root } = makeTeamDom();
  const navigated = [];
  let assistMountOpts = null;

  const { fetch } = makeFakeFetch({
    "GET /ops/setup": () => ({ status: 200, body: { owner_login: "alice@example.test", authkey_present: true } }),
    "GET /mission/api/team": () => ({ status: 200, body: { size: 0, members: [] } }),
    "PUT /mission/api/team": (body) => ({
      status: 200,
      body: {
        size: body.members.length,
        members: body.members.map((m, i) => ({
          member_id: `m-${i + 1}`,
          name: m.name,
          agent_no: i + 1,
          state: "not_sent",
        })),
      },
    }),
    "POST /mission/api/flow/finish": () => ({
      status: 200,
      body: { step: "operate", setup_complete: true },
    }),
  });

  const ctrl = mountTeam(root, {
    doc,
    fetch,
    setInterval: () => 1,
    clearInterval: () => {},
    navigate: (href) => navigated.push(href),
    mountAssist: (_el, opts) => {
      assistMountOpts = opts;
    },
  });
  await ctrl.ready;

  assert.equal(assistMountOpts.screen, "team");
  await assistMountOpts.onApplyPatch({ size: 2, members: [{ name: "Node A" }, { name: "Node B" }] });
  assert.equal(ctrl.state().members.length, 2);
  assert.equal(ctrl.state().members[0].name, "Node A");
  assert.equal(ctrl.state().members[1].name, "Node B");

  assert.equal(await ctrl.finish(), true);
  assert.deepEqual(navigated, ["/mission/static/operate.html"]);
  ctrl.close();
});

test("Finish setup posts finish, stays on the page on 409 and shows the reason in plain words", async () => {
  const { doc, root } = makeTeamDom();
  const navigated = [];
  let answer = { status: 409, body: { error: { code: "E_CONFLICT", message: "Create your mission first." } } };
  const { fetch, calls } = makeFakeFetch({
    "GET /ops/setup": () => ({ status: 200, body: { owner_login: "a@example.test", authkey_present: true } }),
    "GET /mission/api/team": () => ({ status: 200, body: { size: 0, members: [] } }),
    "POST /mission/api/flow/finish": () => answer,
  });
  const ctrl = mountTeam(root, { doc, fetch, setInterval: () => 1, clearInterval: () => {}, navigate: (h) => navigated.push(h), mountAssist: () => {} });
  await ctrl.ready;
  const btn = root.children.find((c) => c.id === "next-btn");
  assert.match(readFileSync(new URL("./team.html", import.meta.url), "utf8"), />Finish setup</);
  assert.equal(await ctrl.finish(), false);
  assert.deepEqual(navigated, []);
  assert.equal(root.children.find((c) => c.id === "status").textContent, "Create your mission first.");
  assert.notEqual(btn.disabled, true, "button is usable again after a refusal");
  assert.equal(calls.filter((c) => c.url === "/mission/api/flow/finish" && c.method === "POST").length, 1);
  answer = { status: 200, body: { step: "operate", setup_complete: true } };
  assert.equal(await ctrl.finish(), true);
  assert.deepEqual(navigated, ["/mission/static/operate.html"]);
  ctrl.close();
});

test("R198-F: once setup is complete the step nav hides and Finish setup becomes Done (back to Operation, no finish call)", async () => {
  const { doc, root } = makeTeamDom();
  const navigated = [];
  let complete = true;
  const { fetch, calls } = makeFakeFetch({
    "GET /ops/setup": () => ({ status: 200, body: { owner_login: "a@example.test", authkey_present: true } }),
    "GET /mission/api/team": () => ({ status: 200, body: { size: 0, members: [] } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: complete ? "operate" : "team", setup_complete: complete } }),
  });
  const ctrl = mountTeam(root, { doc, fetch, setInterval: () => 1, clearInterval: () => {}, navigate: (h) => navigated.push(h), mountAssist: () => {} });
  await ctrl.ready;
  assert.equal(doc.getElementById("flow-slot").hidden, true);
  const btn = root.children.find((c) => c.id === "next-btn");
  assert.equal(btn.textContent, "Done");
  btn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(navigated, ["/mission/static/operate.html"]);
  assert.equal(calls.filter((c) => c.url === "/mission/api/flow/finish").length, 0);
  ctrl.close();

  complete = false;
  const second = makeTeamDom();
  const ctrl2 = mountTeam(second.root, { doc: second.doc, fetch, setInterval: () => 1, clearInterval: () => {}, mountAssist: () => {} });
  await ctrl2.ready;
  assert.equal(second.doc.getElementById("flow-slot").hidden, false, "step nav shows while setup is not complete");
  assert.equal(second.root.children.find((c) => c.id === "next-btn").textContent, "Finish setup");
  ctrl2.close();
});

test("falls back to built-in sample fixture and shows Sample data tag when GET /mission/api/team fails", async () => {
  const { doc, root } = makeTeamDom();
  let teamAvailable = false;
  const intervals = [];

  const { fetch } = makeFakeFetch({
    "GET /ops/setup": () => ({ status: 404, body: { message: "not mounted" } }),
    "GET /mission/api/team": () => {
      if (!teamAvailable) {
        return { status: 404, body: { error: { code: "E_NOT_FOUND", message: "not found" } } };
      }
      return {
        status: 200,
        body: {
          size: 1,
          members: [{ member_id: "real-1", name: "Real Host", agent_no: 1, state: "joined", node_id: "n-1" }],
        },
      };
    },
  });

  const ctrl = mountTeam(root, {
    doc,
    fetch,
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
  });
  await ctrl.ready;

  assert.equal(ctrl.state().sampleData, true);
  assert.equal(ctrl.state().members.length, SAMPLE_TEAM_FIXTURE.members.length);
  assert.equal(doc.getElementById("sample-tag").hidden, false);
  assert.equal(doc.getElementById("sample-tag").textContent, "Sample data");
  assert.equal(root.querySelectorAll(".pair-wrap").length, SAMPLE_TEAM_FIXTURE.members.length);
  assert.equal(doc.getElementById("team-count").textContent, `· ${SAMPLE_TEAM_FIXTURE.members.length}`);
  assert.equal(doc.getElementById("owner-login").textContent, SAMPLE_TEAM_FIXTURE.owner_login);

  // When the API later succeeds on poll, Sample data tag hides and real members render
  teamAvailable = true;
  await intervals[0].fn();
  assert.equal(ctrl.state().sampleData, false);
  assert.equal(doc.getElementById("sample-tag").hidden, true);
  assert.equal(root.querySelectorAll(".pair-wrap").length, 1);
  assert.equal(ctrl.state().members[0].name, "Real Host");
  ctrl.close();
});

test("falls back to built-in sample fixture when fetch rejects", async () => {
  const { doc, root } = makeTeamDom();
  const fetch = async () => {
    throw new Error("network down");
  };

  const ctrl = mountTeam(root, {
    doc,
    fetch,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  await ctrl.ready;

  assert.equal(ctrl.state().sampleData, true);
  assert.equal(doc.getElementById("sample-tag").hidden, false);
  assert.equal(root.querySelectorAll(".pair-wrap").length, SAMPLE_TEAM_FIXTURE.members.length);
  ctrl.close();
});

test("R53 + R198-F: renders an Open <name>'s Kheira link icon in a new tab when page_url is known and for overlord; nothing when unknown", async () => {
  const { doc, root } = makeTeamDom();
  const { fetch } = makeFakeFetch({
    "GET /ops/setup": () => ({
      status: 200,
      body: { owner_login: "alice@example.test", authkey_present: true },
    }),
    "GET /mission/api/team": () => ({
      status: 200,
      body: {
        size: 2,
        overlord: { name: "Main Box", node_id: "ov-1", page_url: "https://main.tail0abc12.ts.net/mission/" },
        members: [
          {
            member_id: "m1",
            name: "Linux Minion",
            agent_no: 1,
            state: "joined",
            node_id: "n-1",
            page_url: "https://minion-1.tail0abc12.ts.net:4480/mission/",
          },
          {
            member_id: "m2",
            name: "Win Minion",
            agent_no: 2,
            state: "joined",
            node_id: "n-2",
          },
        ],
      },
    }),
  });

  const ctrl = mountTeam(root, { doc, fetch, setInterval: () => 1, clearInterval: () => {} });
  await ctrl.ready;

  // R198-F: the long "Open X's Kheira" buttons are now small link icons; the full words stay as the label and tooltip.
  const links = root.querySelectorAll(".trellis-link");
  assert.equal(links.length, 2);
  assert.equal(links[0].getAttribute("aria-label"), "Open Main Box's Kheira");
  assert.equal(links[0].getAttribute("title"), "Open Main Box's Kheira");
  assert.equal(links[0].textContent, "↗", "an icon, not a long button");
  assert.ok(!links[0].className.split(" ").includes("btn"), "not styled as a button");
  assert.equal(links[0].href, "https://main.tail0abc12.ts.net/mission/");
  assert.equal(links[0].target, "_blank");
  assert.equal(links[0].rel, "noopener noreferrer");

  assert.equal(links[1].getAttribute("aria-label"), "Open Linux Minion's Kheira");
  assert.equal(links[1].textContent, "↗");
  assert.equal(links[1].href, "https://minion-1.tail0abc12.ts.net:4480/mission/");
  assert.equal(links[1].target, "_blank");

  const m2Wrap = root.querySelectorAll(".pair-wrap").find((w) => w.dataset?.memberId === "m2");
  assert.ok(m2Wrap);
  assert.equal(m2Wrap.querySelectorAll(".trellis-link").length, 0);
  ctrl.close();
});

test("the team page has no Fast decisions card any more: nothing in the page, no settings call, an old slot stays empty", async () => {
  const html = readFileSync(new URL("./team.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("./team.mjs", import.meta.url), "utf8");
  const css = readFileSync(new URL("./team.css", import.meta.url), "utf8");
  for (const [name, text] of [["team.html", html], ["team.mjs", js], ["team.css", css]]) {
    assert.doesNotMatch(text, /fast-section|fast-card|Fast decisions|\/mission\/api\/fast/i, `${name} has no Fast decisions card`);
  }

  // A page cached by an older Kheira still has the empty slot: the script leaves it empty and asks for no fast settings.
  const { doc, root } = makeTeamDom();
  const slot = doc.createElement("section");
  slot.id = "fast-section";
  root.append(slot);
  const { fetch, calls } = makeFakeFetch({
    "GET /ops/setup": () => ({ status: 200, body: { owner_login: "alice@example.test", authkey_present: true } }),
    "GET /mission/api/team": () => ({ status: 200, body: { size: 1, members: [{ member_id: "m1", name: "Linux Minion", agent_no: 1, state: "joined", node_id: "n-1" }] } }),
  });
  let pollFn = null;
  const ctrl = mountTeam(root, { doc, fetch, setInterval: (fn) => { pollFn = fn; return 1; }, clearInterval: () => {} });
  await ctrl.ready;
  await pollFn();
  assert.deepEqual(calls.filter((c) => c.url.includes("/fast")), []);
  assert.equal(slot.textContent, "");
  assert.equal(slot.children?.length ?? 0, 0);
  assert.equal(root.querySelectorAll(".pair-wrap").length, 1, "the machines still render");
  ctrl.close();
});

/* ---------------- card ax29: the Team page of a group on a local network ----------------
 * Screens 8, 9, 10 and 11a of docs/v1.5.0/ax20-screens.html. The page is the real team.html, read by a small parser,
 * so an element that is missing there fails here. */

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** A moment of December 2026 in the time zone of this process, as the page shows it. */
const at = (day, h = 0, m = 0) => new Date(2026, 11, day, h, m).getTime();
const iso = (ms) => new Date(ms).toISOString();
const NOW = at(24, 18, 20);
const SIGNIN = "/mission/static/signin.html";
const FINGERPRINT = "7C1A 93B0 22F4 D0A1 5E6B 0C39 81AA 4F7D 19C2 6B08 E3D5 A410 77BE 9F02 44D1 0FE2";

const LOCAL_SETUP = {
  owner_login: "owner",
  authkey_present: false,
  get_dir_ok: true,
  overlord_host: "ngom-pc",
  network: "local",
  name: "ngom-pc",
  local_name: "ngom-pc.local",
  addr: "192.168.1.20",
  subnets: ["192.168.1.0/24"],
  page_fingerprint: FINGERPRINT,
  cert_not_after: iso(new Date(2028, 0, 25, 12).getTime()),
};
const TAILSCALE_SETUP = { owner_login: "alice@example.test", authkey_present: true, get_dir_ok: true, overlord_host: "hub" };

const EDGE = { id: "d1", name: "Windows · Edge", added: iso(at(24, 10)), last_used: iso(NOW), last_addr: "192.168.1.20", this_browser: true };
const PHONE = { id: "d2", name: "iPhone · Safari", added: iso(at(24, 12)), last_used: iso(at(24, 18, 12)), last_addr: "192.168.1.55", this_browser: false };
const phoneAdded = (ms) => ({ ...PHONE, added: iso(ms), last_used: iso(ms) });

const JOINED = { member_id: "m1", name: "effibit01", agent_no: 1, state: "joined", node_id: "n1" };
const LAPTOP = { member_id: "m2", name: "laptop-2", agent_no: 2, state: "request_sent" };
const OLD_BOX = { member_id: "m3", name: "old-box", agent_no: 3, state: "expired" };

const NETWORK_WORDS =
  "They must be on the same network. Kheira keeps the machines' traffic on your network; your AI provider is still reached over the internet, as today.";
const BY_NAME = `Machines and devices reach this main machine by its name, ngom-pc.local, or at 192.168.1.20. ${NETWORK_WORDS}`;
const NOT_READ = "Kheira could not read how this group is connected. The page tries again by itself.";
const LEAD = "Install line for this machine. Shown once, kept out of the chat history; run it on the new machine before it expires.";
const EMPTY = "No machines yet. Add machine gives you a one-time install line for the new machine.";
const SAME_NETWORK = "The new machine must be on the same network as this one.";
const NO_FILES =
  "The install line could not be made: the files for new machines are missing on this machine. Run the installer again on the main machine.";
const DEVICES_LEAD = "The browsers that may open this Kheira. Everybody else on the network sees a sign-in page and nothing more.";
const ONLY_THIS = "Only this device is signed in. Want Kheira on your phone? Add a device.";
const NINETY_DAYS = "A device that is not used for 90 days is signed out by itself.";
const NO_CODE = "A code could not be made. Press Add a device to try again.";
const NO_LIST = "The list of devices could not be read. You are still signed in. The page tries again by itself.";
const FINGERPRINT_HELP = [
  'Windows (Edge, Chrome): press "Not secure" in the address bar, then the line about the certificate. The window that opens shows the SHA-256 fingerprint of the certificate.',
  'iPhone, iPad (Safari): tap Show Details, then "view the certificate". The fingerprints are at the end of the details.',
  "Android (Chrome): tap the warning sign in the address bar, then Details, then Certificate information.",
];

const GET_SETUP = "GET /ops/setup";
const GET_TEAM = "GET /mission/api/team";
const GET_DEVICES = "GET /ops/owner/devices";
const POST_LINE = "POST /ops/setup/install-line";
const POST_CODE = "POST /ops/owner/devices/code";
const POST_SIGNOUT = "POST /ops/owner/signout";
const DELETE_PHONE = "DELETE /ops/owner/devices/d2";

const ok = (body) => ({ status: 200, body });
const fail = (status, message) => () => ({ status, body: { ok: false, error: "E_TEST", ...(message && { message }) } });
const settle = () => sleep(5);

/** The body of a page file as fake elements: tags, attributes, text and `hidden`. */
function parsePage(html) {
  const doc = makeDoc();
  const source = html.replace(/<!--[\s\S]*?-->/g, "").match(/<body[^>]*>([\s\S]*)<\/body>/)[1];
  let open = doc.body;
  for (const [, close, tag, attrs, single, text] of source.matchAll(/<(\/?)([\w-]+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)) {
    if (text !== undefined) {
      if (text.trim()) open.append(text.replaceAll("&nbsp;", " ").replaceAll("&amp;", "&"));
    } else if (close) {
      assert.equal(tag.toUpperCase(), open.tagName, "team.html closes its elements in order");
      open = open.parentNode;
    } else {
      const el = doc.createElement(tag);
      for (const [, name, value = ""] of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
        if (name === "hidden") el.hidden = true;
        else if (name.startsWith("data-")) el.dataset[name.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = value;
        else el.setAttribute(name, value);
      }
      el.value = "";
      open.append(el);
      if (!single && !["input", "br", "img", "hr"].includes(tag)) open = el;
    }
  }
  assert.ok(open === doc.body, "every element of team.html is closed");
  return doc;
}

/** team.html with its script on a small core. Change page.setup, page.members, page.devices or page.routes to change the answers. */
async function openTeam({ local = true, setup, members = [], devices = [EDGE], routes = {}, storage = makeMemoryStorage(), port = "4443" } = {}) {
  const origin = `https://ngom-pc.local:${port}`;
  const page = {
    doc: parsePage(readFileSync(new URL("./team.html", import.meta.url), "utf8")),
    now: NOW,
    setup: { ...(local ? LOCAL_SETUP : TAILSCALE_SETUP), ...setup },
    members,
    devices,
    navigated: [],
    copied: [],
    timers: new Map(),
  };
  const ownerRoutes = {
    [GET_DEVICES]: () => ok({ devices: page.devices }),
    [POST_CODE]: () => ok({ code: "K7QMR2XD", expires_at: iso(page.now + 10 * MIN) }),
    [POST_SIGNOUT]: () => ok({ ok: true }),
    [DELETE_PHONE]: () => {
      page.devices = page.devices.filter((d) => d.id !== "d2");
      return ok({ ok: true });
    },
  };
  page.routes = {
    [GET_SETUP]: () => ok(page.setup),
    [GET_TEAM]: () => ok({ size: page.members.length, overlord: { node_id: "ov", page_url: `${origin}/mission/` }, members: page.members }),
    "PUT /mission/api/team": (body) => {
      page.members = body.members.map((m, i) => ({ state: "not_sent", ...page.members[i], member_id: m.member_id || `m${i + 1}`, name: m.name }));
      return ok({ members: page.members });
    },
    [POST_LINE]: (body) => {
      page.members = page.members.map((m) => (m.member_id === body.label ? { ...m, state: "request_sent" } : m));
      return ok({ os: body.os, line: `the ${body.os} line of ${body.label}`, expires_at: iso(at(25, 19, 40)) });
    },
    ...(local && ownerRoutes),
    ...routes,
  };
  const { fetch, calls } = makeFakeFetch(page.routes);
  page.calls = calls;
  page.keys = (from = 0) => calls.slice(from).map((c) => `${c.method} ${c.url}`);
  page.count = (key) => page.keys().filter((k) => k === key).length;
  page.last = (key) => calls.findLast((c) => `${c.method} ${c.url}` === key);
  page.poll = async () => {
    await [...page.timers.values()].find((t) => t.ms === TEAM_POLL_INTERVAL_MS).fn();
    await settle();
  };
  /** The clock moves on by ms and the countdown of the code runs once. */
  page.wait = async (ms) => {
    page.now += ms;
    const countdowns = [...page.timers.values()].filter((t) => t.ms === 1000);
    assert.ok(countdowns.length > 0, "the code counts down every second");
    for (const t of countdowns) await t.fn();
    await settle();
  };
  let timerId = 0;
  const ctrl = mountTeam(page.doc.getElementById("team-root"), {
    doc: page.doc,
    fetch: (url, init) => {
      const answer = fetch(url, init);
      calls.at(-1).type = new Headers(init?.headers).get("content-type");
      return answer;
    },
    clipboard: { writeText: async (text) => page.copied.push(text) },
    setInterval: (fn, ms) => {
      page.timers.set(++timerId, { fn, ms });
      return timerId;
    },
    clearInterval: (id) => page.timers.delete(id),
    navigate: (href) => page.navigated.push(href),
    mountAssist: () => {},
    now: () => page.now,
    location: { protocol: "https:", port, origin },
    storage,
  });
  await ctrl.ready;
  await settle();
  return page;
}

/** Holds the answers of one route back; the returned function lets them go. */
function hold(page, key) {
  const route = page.routes[key];
  let go;
  const gate = new Promise((r) => (go = r));
  page.routes[key] = async (body) => {
    await gate;
    return route(body);
  };
  return async () => {
    go();
    await settle();
  };
}

const visible = (el) => !el || (!el.hidden && visible(el.parentNode));
/** What a person sees of this selector, in a page or in an element. */
const shown = (scope, sel) => (scope.doc?.body ?? scope).querySelectorAll(sel).filter(visible);
const one = (scope, sel) => {
  const [el] = shown(scope, sel);
  assert.ok(el, `${sel} should show`);
  return el;
};
const none = (scope, sel) => assert.equal(shown(scope, sel).length, 0, `${sel} should not show`);
const seenText = (el) => (el.hidden ? "" : el.text + el.children.map(seenText).join(""));
const say = (el) => seenText(el).replace(/\s+/g, " ").trim();
const has = (el, ...words) => words.forEach((w) => assert.ok(say(el).includes(w), `"${w}" is missing in "${say(el)}"`));
const lacks = (el, ...words) => words.forEach((w) => assert.ok(!say(el).includes(w), `"${w}" should not be in "${say(el)}"`));
const says = (scope, sel, words) => assert.equal(say(one(scope, sel)), words);
const press = async (scope, sel) => {
  const el = one(scope, sel);
  assert.ok(!el.disabled, `${sel} can be pressed`);
  el.click();
  await settle();
};
const byData = (page, sel, key, value) => {
  const el = shown(page, sel).find((e) => e.dataset[key] === value);
  assert.ok(el, `${sel} of ${value} should show`);
  return el;
};
const device = (page, id) => byData(page, ".device-row", "id", id);
const machine = (page, id) => byData(page, ".pair-wrap", "memberId", id);
const osTab = (page, os) => byData(page, ".os-btn", "os", os);
const linkWords = (scope, href) => shown(scope, "a").filter((a) => a.href === href).map(say);
const feedback = (page, tone, words) => {
  says(page, "#devices-feedback", words);
  assert.ok(one(page, "#devices-feedback").classList.contains(tone), `the words are shown as ${tone}`);
};
const connectionIs = (page, warn, ...words) => {
  has(one(page, "#connection"), ...words);
  assert.equal(one(page, "#connection").classList.contains("warn"), warn, "the warn class of Connection");
};

test("ax29: a local group shows Connection in the place of the key card (8a)", async () => {
  const page = await openTeam();
  connectionIs(page, false, "Connection: local network", BY_NAME);
  assert.equal(page.doc.getElementById("authkey-section"), null, "the key card is not in the page");
  assert.ok(one(page, "#team-root").classList.contains("local-group"));
  says(page, ".conn-toggle", "Details");
  assert.equal(one(page, ".conn-toggle").getAttribute("aria-expanded"), "false");
  none(page, ".conn-facts");
});

test("ax29: Details opens every fact of the connection and closes again (8b)", async () => {
  const page = await openTeam({ port: "5443" });
  await press(page, ".conn-toggle");
  await page.poll();
  says(page, ".conn-toggle", "Hide details");
  assert.equal(one(page, ".conn-toggle").getAttribute("aria-expanded"), "true");
  has(
    one(page, ".conn-facts"),
    "By name",
    "https://ngom-pc.local:5443",
    "By address",
    "https://192.168.1.20:5443 (for a device that does not find the name)",
    "Kheira answers only to",
    "192.168.1.0/24. Addresses outside it are refused.",
    "Encryption",
    "On, with Kheira's own certificate, valid until 25 Jan 2028. Kheira renews it by itself.",
    "Fingerprint",
    FINGERPRINT,
    "A new device shows this at its browser's warning. It changes when Kheira renews the certificate.",
  );
  connectionIs(
    page,
    false,
    BY_NAME,
    "If your router gives this machine a new address, machines and devices that use the name find it again. For the surest result, reserve the address in your router.",
  );
  assert.deepEqual(linkWords(one(page, "#connection"), `${SIGNIN}#cert`), ["Stop the browser's warning on a device"]);

  await press(page, ".conn-toggle");
  says(page, ".conn-toggle", "Details");
  none(page, ".conn-facts");
  assert.deepEqual(linkWords(one(page, "#connection"), `${SIGNIN}#cert`), [], "the link goes with the details");
});

test("ax29: a main machine that announces no name is reached by its address, and no sentence speaks of the name (8e)", async () => {
  const page = await openTeam({ setup: { local_name: undefined } });
  connectionIs(
    page,
    false,
    "Connection: local network",
    `Machines and devices reach this main machine at 192.168.1.20. ${NETWORK_WORDS}`,
    "This machine does not announce its name on the network, so devices use the address. If the address changes, your devices sign in again with a new code: reserve the address in your router.",
  );
  lacks(one(page, "#connection"), "by its name");
  await press(page, ".conn-toggle");
  has(one(page, ".conn-facts"), "By address", "https://192.168.1.20:4443");
  assert.doesNotMatch(say(one(page, "#connection")), /By name|the name|undefined/);
});

test("ax29: a changed address is told for 7 days, with the line for the machines and its Copy (8c)", async () => {
  const command = "trellisd realm set-address 192.168.1.37";
  const moved = { addr: "192.168.1.37", addr_changed_from: "192.168.1.20", addr_changed_at: iso(NOW - 7 * DAY + 60 * MIN) };
  const page = await openTeam({ setup: moved });
  connectionIs(
    page,
    true,
    "Connection: local network · the address changed",
    "This main machine's address was 192.168.1.20 and is now 192.168.1.37. Your router gave it a new one.",
    "Your devices. A device that opens Kheira by its name, https://ngom-pc.local:4443, stays signed in. A device that used the old address must open the name or https://192.168.1.37:4443 and sign in again with a new code.",
    'Your machines find the main machine again by its name, usually within a minute. A machine whose own page says "Cannot reach the main machine" needs one line, run on that machine (as Administrator on Windows, with sudo on Linux):',
    "To stop this from happening, reserve the address in your router.",
  );
  says(one(page, "#connection"), ".install-box", command);
  says(one(page, "#connection"), ".copy-btn", "Copy");
  await press(one(page, "#connection"), ".copy-btn");
  assert.deepEqual(page.copied, [command]);
  says(one(page, "#connection"), ".copy-btn", "Copied");

  page.now += 61 * MIN;
  await page.poll();
  connectionIs(page, false, BY_NAME.replace("192.168.1.20", "192.168.1.37"));
  lacks(one(page, "#connection"), "the address changed", command);

  const same = await openTeam({ setup: { ...moved, addr_changed_from: moved.addr } });
  connectionIs(same, false, "Connection: local network");
  lacks(one(same, "#connection"), "the address changed");

  const noName = await openTeam({ setup: { ...moved, local_name: undefined } });
  connectionIs(noName, true, "the address changed", command, "https://192.168.1.37:4443");
  assert.doesNotMatch(say(one(noName, "#connection")), /by its name|the name|undefined/);
});

test("ax29: a connection that cannot be read says so; Try now and the next poll bring it back (8d)", async () => {
  const page = await openTeam();
  const good = page.routes[GET_SETUP];
  const breakIt = async () => {
    page.routes[GET_SETUP] = fail(500);
    await page.poll();
    connectionIs(page, true, "Connection", NOT_READ);
    lacks(one(page, "#connection"), "local network");
    says(page, ".conn-retry", "Try now");
    page.routes[GET_SETUP] = good;
  };
  await breakIt();
  await press(page, ".conn-retry");
  connectionIs(page, false, BY_NAME);
  none(page, ".conn-retry");
  await breakIt();
  await page.poll();
  connectionIs(page, false, BY_NAME);
});

test("ax29: when the kind cannot be read at first, the list of devices tells it: a local group", async () => {
  const page = await openTeam({ routes: { [GET_SETUP]: fail(500) } });
  connectionIs(page, true, "Connection", NOT_READ);
  assert.equal(page.doc.getElementById("authkey-section"), null);
  says(page, "#devices-count", "· 1");
  has(device(page, "d1"), "Windows · Edge");
  page.routes[GET_SETUP] = () => ok(page.setup);
  await page.poll();
  connectionIs(page, false, BY_NAME);
});

test("ax29: when the kind cannot be read at first and the core has no list of devices, it is today's page, asked once", async () => {
  const page = await openTeam({ local: false, members: [JOINED], routes: { [GET_SETUP]: fail(500) } });
  await page.poll();
  const from = page.calls.length;
  await page.poll();
  assert.deepEqual(page.keys(from), [GET_TEAM]);
  assert.equal(page.count(GET_DEVICES), 1, "the list of devices is asked for once");
  for (const sel of ["#connection", "#devices-section", "#device-notice", "#owner-devices", "#authkey-section"]) none(page, sel);
  says(page, "#status", "Unable to load setup (500)");
  says(page, ".overlord-name", "Overlord · this machine");
});

test("ax29: Add machine makes the Windows line with no key saved and tells of the same network (9b, 9c, 9d)", async () => {
  const page = await openTeam();
  says(one(page, "#pairs"), ".hint", `${EMPTY} ${SAME_NETWORK}`);
  const release = hold(page, POST_LINE);
  await press(page, "#add-machine-btn");
  const row = () => machine(page, "m1");
  const making = () => {
    says(row(), ".badge", "Making the install line…");
    assert.equal(one(row(), ".badge").className, "badge");
    none(row(), "button");
    assert.equal(one(page, "#add-machine-btn").disabled, true);
  };
  making();
  await page.poll();
  making();
  assert.deepEqual(page.last(POST_LINE).body, { os: "windows", label: "m1" });

  await release();
  assert.equal(page.count(POST_LINE), 1);
  says(row(), ".badge", "Request sent");
  says(row(), ".install-lead", `${LEAD} ${SAME_NETWORK}`);
  says(row(), ".install-box", "the windows line of m1");
  says(row(), ".install-expiry", "Expires: 25 Dec 2026, 19:40");
  assert.equal(osTab(page, "windows").getAttribute("aria-selected"), "true");
  none(row(), ".send-btn");
  assert.equal(one(page, "#add-machine-btn").disabled, false);

  page.routes[POST_LINE] = fail(409, "The Linux line is not ready in this group yet.");
  osTab(page, "linux").click();
  await settle();
  assert.equal(page.last(POST_LINE).body.os, "linux");
  says(page, "#status", "The Linux line is not ready in this group yet.");
  says(row(), ".install-box", "the windows line of m1");

  await press(row(), ".install-hide");
  none(row(), ".row-install");
  says(row(), ".send-btn", "Send request");
});

test("ax29: a line the core refuses shows the core's words, and Send request asks again (9f)", async () => {
  const page = await openTeam({ routes: { [POST_LINE]: fail(409, NO_FILES) } });
  await press(page, "#add-machine-btn");
  says(page, "#status", NO_FILES);
  says(machine(page, "m1"), ".badge", "Not sent");
  none(page, ".row-install");
  assert.equal(one(page, "#add-machine-btn").disabled, false);
  await press(machine(page, "m1"), ".send-btn");
  const asked = page.calls.filter((c) => c.url === "/ops/setup/install-line").map((c) => `${c.body.os} ${c.body.label}`);
  assert.deepEqual(asked, ["windows m1", "windows m1"]);
});

test("ax29: the rows of a local group: Main machine, and the i of a joined machine explains where its page opens (9e, 11a)", async () => {
  const withPage = { ...JOINED, member_id: "m4", name: "box-4", page_url: "https://192.168.1.44:4480/mission/" };
  const page = await openTeam({ members: [JOINED, LAPTOP, OLD_BOX, withPage] });
  says(page, ".overlord-name", "Main machine · this machine");
  assert.equal(one(one(page, ".overlord-wrap"), ".trellis-link").getAttribute("aria-label"), "Open the main machine's Kheira");
  const badges = shown(one(page, "#pairs"), ".badge");
  assert.deepEqual(badges.map(say), ["Joined", "Request sent", "Expired", "Joined"]);
  assert.deepEqual(badges.map((b) => b.className), ["badge", "badge", "badge", "badge"]);
  says(machine(page, "m2"), ".send-btn", "Send request");
  says(machine(page, "m3"), ".send-btn", "Send request");

  assert.equal(shown(page, ".about-btn").length, 1, "only the joined machine with no page address has the i");
  const about = () => one(machine(page, "m1"), ".about-btn");
  assert.equal(about().tagName, "BUTTON");
  assert.equal(say(about()), "i");
  assert.equal(about().getAttribute("aria-label"), "About effibit01's own Kheira page");
  assert.equal(about().getAttribute("aria-expanded"), "false");
  none(page, ".row-note");
  await press(machine(page, "m1"), ".about-btn");
  await page.poll();
  assert.equal(about().getAttribute("aria-expanded"), "true");
  const note = one(machine(page, "m1"), ".row-note");
  has(
    note,
    "effibit01's own Kheira page opens on that machine only: sit at effibit01 and open http://127.0.0.1:4480.",
    "From this device, use Operate: it shows effibit01's screens and lets you take over, stop and approve.",
  );
  assert.deepEqual(linkWords(note, "/mission/static/operate.html"), ["Open Operate"]);
  await press(machine(page, "m1"), ".about-btn");
  assert.equal(about().getAttribute("aria-expanded"), "false");
  none(page, ".row-note");
});

test("ax29: Your devices with one device (10a)", async () => {
  const page = await openTeam();
  says(page, "#devices-title", "Your devices · 1");
  says(page, "#devices-count", "· 1");
  says(page, "#add-device-btn", "Add a device");
  has(one(page, "#devices-section"), DEVICES_LEAD, ONLY_THIS);
  lacks(one(page, "#devices-section"), NINETY_DAYS);
  const row = device(page, "d1");
  assert.ok(row.classList.contains("pair-wrap"));
  has(one(row, ".device-name"), "Windows · Edge");
  says(row, ".sub", "signed in 24 Dec 2026 · in use now");
  says(row, ".self-chip", "this device");
  says(row, ".signout-btn", "Sign out");
  none(row, ".remove-btn");
  none(page, "#device-notice");
});

test("ax29: Your devices with more devices: this browser first, the others can be removed (10b)", async () => {
  const page = await openTeam({ devices: [PHONE, EDGE] });
  assert.deepEqual(shown(page, ".device-row").map((r) => r.dataset.id), ["d1", "d2"]);
  says(page, "#devices-count", "· 2");
  has(one(page, "#devices-section"), NINETY_DAYS);
  lacks(one(page, "#devices-section"), DEVICES_LEAD, ONLY_THIS);
  const phone = () => device(page, "d2");
  has(one(phone(), ".device-name"), "iPhone · Safari");
  says(phone(), ".sub", "signed in 24 Dec 2026 · last used today 18:12 from 192.168.1.55");
  says(phone(), ".badge", "signed in");
  says(phone(), ".remove-btn", "Remove");
  assert.equal(one(phone(), ".remove-btn").getAttribute("aria-label"), "Remove iPhone · Safari");
  none(phone(), ".signout-btn");
  page.now += DAY;
  await page.poll();
  says(phone(), ".sub", "signed in 24 Dec 2026 · last used 24 Dec 2026, 18:12 from 192.168.1.55");
});

test("ax29: Add a device shows a code, the fingerprint and the closed help, and counts down (10c)", async () => {
  const page = await openTeam();
  const from = page.calls.length;
  await press(page, "#add-device-btn");
  const asked = page.keys(from);
  assert.deepEqual([asked.slice(0, -1).sort(), asked.at(-1)], [[GET_DEVICES, GET_SETUP], POST_CODE], "setup and the list are read just before");
  assert.equal(page.last(POST_CODE).type, "application/json");

  const box = () => one(device(page, "d1"), ".code-box");
  has(
    box(),
    "Add a device. On the new device, connected to the same network:",
    "Open https://ngom-pc.local:4443 in its browser. If the browser cannot find it, open https://192.168.1.20:4443.",
    "The browser warns about the certificate. Before you continue, compare the fingerprint the browser shows with this one:",
    "Type this code:",
    'On the sign-in page there, "Stop the browser\'s warning on this device" removes the warning for good.',
  );
  says(box(), ".fp", FINGERPRINT);
  says(box(), ".codebig", "K7QM-R2XD");
  says(box(), ".code-new", "New code");
  says(box(), ".code-close", "Close");
  const help = one(box(), "details");
  assert.ok(!help.open && help.getAttribute("open") === null, "the help is closed");
  says(help, "summary", "How to see the fingerprint in the browser");
  assert.deepEqual(shown(help, "li").map(say), FINGERPRINT_HELP);
  assert.equal(one(page, "#add-device-btn").disabled, true);
  lacks(one(page, "#devices-section"), DEVICES_LEAD, ONLY_THIS);

  await page.wait(19_000);
  says(box(), ".code-timer", "Works once. Valid for 9 min 41 s.");
  await page.poll();
  says(box(), ".codebig", "K7QM-R2XD");

  page.routes[POST_CODE] = () => ok({ code: "ABCD2345", expires_at: iso(page.now + 10 * MIN) });
  await press(box(), ".code-new");
  says(box(), ".codebig", "ABCD-2345");
  assert.equal(page.count(POST_CODE), 2);
  await press(box(), ".code-close");
  none(page, ".code-box");
  assert.equal(one(page, "#add-device-btn").disabled, false);
  has(one(page, "#devices-section"), DEVICES_LEAD, ONLY_THIS);
});

test("ax29: a code nobody used runs out after one more look at the list, and New code makes the next (10d)", async () => {
  const page = await openTeam();
  await press(page, "#add-device-btn");
  const reads = page.count(GET_DEVICES);
  await page.wait(10 * MIN);
  assert.ok(page.count(GET_DEVICES) > reads, "the list is read once more before the code is called dead");
  const box = one(device(page, "d1"), ".code-box");
  has(box, "Add a device.", "This code has run out. Nobody used it.");
  says(box, ".codebig", "K7QM-R2XD");
  assert.ok(one(box, ".codebig").classList.contains("dead"));
  lacks(box, "Valid for", "Type this code:");
  says(box, ".code-close", "Close");
  await press(box, ".code-new");
  assert.ok(!one(page, ".codebig").classList.contains("dead"));
  assert.equal(page.count(POST_CODE), 2);
});

test("ax29: a code that was used closes its box, at a poll and at the end of its time", async () => {
  for (const [moment, look] of [
    ["at a poll", (page) => page.poll()],
    ["at the end of its time", (page) => page.wait(10 * MIN)],
  ]) {
    const page = await openTeam();
    await press(page, "#add-device-btn");
    one(page, ".code-box");
    page.devices = [EDGE, phoneAdded(page.now)];
    await look(page);
    assert.equal(shown(page, ".code-box").length, 0, `the box closes ${moment}`);
    assert.equal(one(page, "#add-device-btn").disabled, false);
    says(page, "#devices-count", "· 2");
  }
});

test("ax29: a new device is asked about; Yes is kept over a reload, No asks before it removes (10e)", async () => {
  const page = await openTeam();
  none(page, "#device-notice");
  page.devices = [EDGE, phoneAdded(NOW - MIN)];
  await page.poll();
  has(one(page, "#device-notice"), "A new device signed in just now: iPhone · Safari, from 192.168.1.55. Was that you?");
  one(one(page, "#device-notice"), ".notice");
  says(page, ".notice-yes", "Yes");
  says(page, ".notice-no", "No, remove it");
  assert.ok(device(page, "d2").classList.contains("new"));
  says(device(page, "d2"), ".badge", "new");
  says(device(page, "d2"), ".sub", "signed in 1 minute ago from 192.168.1.55");
  await press(page, ".notice-no");
  one(device(page, "d2"), ".confirm-remove");
  assert.equal(page.count(DELETE_PHONE), 0, "nothing is sent before the confirmation");

  const storage = makeMemoryStorage();
  const known = await openTeam({ storage, devices: page.devices });
  await press(known, ".notice-yes");
  none(known, ".notice");
  await known.poll();
  none(known, ".notice");
  const reloaded = await openTeam({ storage, devices: page.devices });
  none(reloaded, ".notice");
  assert.equal(shown(reloaded, ".device-row").length, 2);
});

test("ax29: no question about a device that is 10 minutes old, or older than this browser's own sign-in", async () => {
  for (const devices of [
    [EDGE, phoneAdded(NOW - 11 * MIN)],
    [{ ...EDGE, added: iso(NOW - MIN) }, phoneAdded(NOW - 2 * MIN)],
  ]) {
    const page = await openTeam({ devices });
    none(page, ".notice");
    says(device(page, "d2"), ".badge", "signed in");
    assert.ok(!device(page, "d2").classList.contains("new"));
  }
});

test("ax29: Remove asks first and sends nothing before the yes; Cancel leaves the device (10f)", async () => {
  const page = await openTeam({ devices: [EDGE, PHONE] });
  await press(device(page, "d2"), ".remove-btn");
  const note = one(device(page, "d2"), ".row-note");
  assert.ok(note.classList.contains("err"));
  has(note, 'Remove "iPhone · Safari"? It is signed out at once and needs a new code to come back.');
  says(note, ".confirm-remove", "Remove");
  says(note, ".confirm-cancel", "Cancel");
  none(device(page, "d2"), ".remove-btn");
  await page.poll();
  await press(device(page, "d2"), ".confirm-cancel");
  none(page, ".row-note");
  one(device(page, "d2"), ".remove-btn");
  assert.equal(page.count(DELETE_PHONE), 0);
});

/** Press Remove on the phone and confirm it. */
const removePhone = async (page) => {
  await press(device(page, "d2"), ".remove-btn");
  await press(device(page, "d2"), ".confirm-remove");
};

test("ax29: a removed device leaves the list, also when the core does not know it any more (10g)", async () => {
  const gone = (page) => {
    assert.deepEqual(shown(page, ".device-row").map((r) => r.dataset.id), ["d1"]);
    says(page, "#devices-count", "· 1");
    feedback(page, "ok", '"iPhone · Safari" is removed and signed out.');
    lacks(one(page, "#devices-section"), ONLY_THIS);
  };
  const page = await openTeam({ devices: [EDGE, PHONE] });
  const release = hold(page, DELETE_PHONE);
  await removePhone(page);
  says(device(page, "d2"), ".badge", "Removing…");
  none(device(page, "d2"), "button");
  await release();
  assert.equal(page.count(DELETE_PHONE), 1);
  gone(page);

  const unknown = await openTeam({ devices: [EDGE, PHONE] });
  unknown.routes[DELETE_PHONE] = () => {
    unknown.devices = [EDGE];
    return fail(404)();
  };
  await removePhone(unknown);
  gone(unknown);
});

test("ax29: a device that could not be removed stays, with words that say so", async () => {
  const page = await openTeam({ devices: [EDGE, PHONE], routes: { [DELETE_PHONE]: fail(500) } });
  await removePhone(page);
  feedback(page, "err", 'Kheira could not remove "iPhone · Safari". Try again.');
  says(device(page, "d2"), ".badge", "signed in");
  one(device(page, "d2"), ".remove-btn");
});

test("ax29: a list of devices that cannot be read says so; Try now and the next poll bring it back (10h)", async () => {
  const page = await openTeam();
  const good = page.routes[GET_DEVICES];
  const breakIt = async () => {
    page.routes[GET_DEVICES] = fail(500);
    await page.poll();
    has(one(page, "#devices"), NO_LIST);
    says(page, ".devices-retry", "Try now");
    says(page, "#devices-title", "Your devices");
    none(page, ".device-row");
    assert.equal(one(page, "#add-device-btn").disabled, true);
    connectionIs(page, false, BY_NAME);
    page.routes[GET_DEVICES] = good;
  };
  const back = () => {
    says(page, "#devices-count", "· 1");
    one(device(page, "d1"), ".signout-btn");
    none(page, ".devices-retry");
    assert.equal(one(page, "#add-device-btn").disabled, false);
  };
  await breakIt();
  await press(page, ".devices-retry");
  back();
  await breakIt();
  await page.poll();
  back();
});

test("ax29: a code that could not be made says so and Add a device can be pressed again (10i)", async () => {
  for (const broken of [POST_CODE, GET_SETUP]) {
    const page = await openTeam();
    const good = page.routes[broken];
    page.routes[broken] = fail(500);
    await press(page, "#add-device-btn");
    feedback(page, "err", NO_CODE);
    none(page, ".code-box");
    lacks(one(page, "#devices-section"), ONLY_THIS);
    assert.equal(page.count(POST_CODE), broken === POST_CODE ? 1 : 0, "no code is made when the setup could not be read");
    page.routes[broken] = good;
    await press(page, "#add-device-btn");
    says(page, ".codebig", "K7QM-R2XD");
    lacks(one(page, "#devices-section"), NO_CODE);
  }
});

test("ax29: Sign out sends JSON and goes to the sign-in page; a failure stays and says so", async () => {
  const page = await openTeam({ routes: { [POST_SIGNOUT]: fail(500) } });
  await press(page, ".signout-btn");
  feedback(page, "err", "Kheira could not sign this device out. Try again.");
  assert.deepEqual(page.navigated, []);
  page.routes[POST_SIGNOUT] = () => ok({ ok: true });
  await press(page, ".signout-btn");
  assert.equal(page.last(POST_SIGNOUT).type, "application/json");
  assert.deepEqual(page.navigated, [`${SIGNIN}#out`]);
});

test("ax29: a browser that is signed out by the core goes to the sign-in page, whatever it asked", async () => {
  for (const [key, ask, target = SIGNIN] of [
    [GET_DEVICES, (page) => page.poll()],
    [POST_CODE, (page) => press(page, "#add-device-btn")],
    [DELETE_PHONE, removePhone],
    [POST_SIGNOUT, (page) => press(page, ".signout-btn"), `${SIGNIN}#out`],
  ]) {
    const page = await openTeam({ devices: [EDGE, PHONE] });
    page.routes[key] = fail(401);
    await ask(page);
    assert.deepEqual([...new Set(page.navigated)], [target], key);
  }
  const first = await openTeam({ routes: { [GET_SETUP]: fail(401), [GET_DEVICES]: fail(401) } });
  assert.deepEqual([...new Set(first.navigated)], [SIGNIN], "on the first read");
});

test("ax29: the badge of a local group is a button that says Owner and leads to Your devices", async () => {
  const page = await openTeam();
  const badge = one(page, "#owner-devices");
  assert.equal(badge.tagName, "BUTTON");
  assert.equal(say(badge), "Owner");
  assert.equal(badge.getAttribute("title"), "Signed in on this device");
  none(page, "#owner-login");
  await press(page, "#owner-devices");
  assert.equal(page.doc.activeElement?.id, "devices-title");
});

test("ax29: no text of a local group speaks of Tailscale, a tailnet, a tskey or the overlord", async () => {
  /** Hidden elements count too; only the tip of the hidden badge of a Tailscale group may stay. */
  const plain = (page, state) => {
    const tips = page.doc.body.all().flatMap((el) =>
      ["title", "aria-label", "placeholder", "alt", "value"]
        .filter((name) => !(name === "title" && el.id === "owner-login" && el.hidden))
        .flatMap((name) => [el.getAttribute(name), el[name]]),
    );
    for (const text of [page.doc.body.textContent, ...tips].filter(Boolean)) {
      assert.equal(String(text).match(/.{0,40}(tailscale|tailnet|tskey|overlord).{0,40}/i)?.[0], undefined, `${state}: a word of a Tailscale group`);
    }
    assert.doesNotMatch(say(page.doc.body), /undefined|NaN|Invalid Date|\[object/, state);
  };

  const page = await openTeam({ members: [JOINED, LAPTOP, OLD_BOX] });
  plain(page, "8a");
  await press(page, ".conn-toggle");
  await press(machine(page, "m1"), ".about-btn");
  one(page, ".conn-facts");
  one(page, ".row-note");
  plain(page, "8b and 11a");
  await press(page, "#add-machine-btn");
  one(page, ".row-install");
  plain(page, "9d, a line is shown");
  await press(page, "#add-device-btn");
  one(page, ".codebig");
  plain(page, "10c, a code is open");
  await page.wait(10 * MIN);
  one(page, ".dead");
  plain(page, "10d, the code ran out");
  page.devices = [EDGE, phoneAdded(page.now - MIN)];
  await page.poll();
  one(page, ".notice");
  plain(page, "10e, the question about a new device");
  await removePhone(page);
  plain(page, "10g, a device is removed");
  page.routes[GET_SETUP] = page.routes[GET_DEVICES] = fail(500);
  await page.poll();
  one(page, ".conn-retry");
  one(page, ".devices-retry");
  plain(page, "8d and 10h");

  for (const [state, setup] of [
    ["8c", {}],
    ["8c without a name", { local_name: undefined }],
  ]) {
    const moved = await openTeam({ setup: { ...setup, addr: "192.168.1.37", addr_changed_from: "192.168.1.20", addr_changed_at: iso(NOW - DAY) } });
    connectionIs(moved, true, "the address changed");
    plain(moved, state);
    await press(moved, "#add-device-btn");
    one(moved, ".codebig");
    plain(moved, `${state}, a code is open`);
  }
  plain(await openTeam({ routes: { [GET_SETUP]: fail(500) } }), "8d at the start");
});

/** Nothing of the new parts shows in a Tailscale group, and the core is never asked about owners. */
const untouched = (page) => {
  for (const id of ["connection", "devices-section", "device-notice", "owner-devices"]) {
    assert.equal(page.doc.getElementById(id)?.hidden ?? true, true, `#${id} stays hidden`);
  }
  assert.deepEqual(page.keys().filter((k) => k.includes("/ops/owner/")), []);
  assert.ok(!one(page, "#team-root").classList.contains("local-group"));
  says(page, "#owner-login", "alice@example.test");
  assert.equal(one(page, "#owner-login").getAttribute("title"), "Tailnet owner");
};

test("ax29: guard: a Tailscale group's page stays as it is: rows, badge, one call for each poll, the Linux line first", async () => {
  const page = await openTeam({ local: false, members: [JOINED] });
  untouched(page);
  none(page, "#authkey-section");
  says(page, ".overlord-name", "Overlord · this machine");
  assert.equal(one(one(page, ".overlord-wrap"), ".trellis-link").getAttribute("aria-label"), "Open Overlord's Kheira");
  says(machine(page, "m1"), ".badge", "Joined");
  assert.equal(one(machine(page, "m1"), ".badge").className, "badge");
  none(machine(page, "m1"), "button");
  assert.deepEqual([...page.timers.values()].map((t) => t.ms), [TEAM_POLL_INTERVAL_MS]);

  const from = page.calls.length;
  await page.poll();
  assert.deepEqual(page.keys(from), [GET_TEAM]);

  await press(page, "#add-machine-btn");
  assert.deepEqual(page.last(POST_LINE).body, { os: "linux", label: "m2" });
  says(machine(page, "m2"), ".install-lead", LEAD);
  says(machine(page, "m2"), ".install-expiry", `Expires: ${iso(at(25, 19, 40))}`);
  says(machine(page, "m2"), ".send-btn", "Send request");
  untouched(page);
});

test("ax29: guard: a Tailscale group with no key saved shows the key card and asks for the key first", async () => {
  const page = await openTeam({ local: false, setup: { authkey_present: false } });
  untouched(page);
  has(one(page, "#authkey-section"), "Tailscale auth key", "No Tailscale auth key is stored on the overlord yet.");
  says(one(page, "#pairs"), ".hint", EMPTY);
  await press(page, "#add-machine-btn");
  assert.equal(page.count(POST_LINE), 0);
  says(page, "#authkey-feedback", "Save a Tailscale auth key first before sending a request.");
  says(machine(page, "m1"), ".badge", "Not sent");
  untouched(page);
});
