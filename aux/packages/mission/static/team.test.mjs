// T204 Team page tests (DOM-free, run through src/ui/team.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import {
  SAMPLE_TEAM_FIXTURE,
  TEAM_POLL_INTERVAL_MS,
  badgeLabelForState,
  canDecrementSize,
  mountTeam,
} from "./team.mjs";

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

  const sizeDec = make("button", "size-dec");
  const sizeInput = make("input", "team-size");
  const sizeInc = make("button", "size-inc");
  const sizeReason = make("p", "size-reason");
  sizeReason.hidden = true;
  const summary = make("div", "team-summary");
  const pairs = make("div", "pairs");
  const status = make("span", "status");
  const nextBtn = make("button", "next-btn");
  const fastSection = make("section", "fast-section");
  const assistSlot = make("div", "assist-slot");

  root.append(
    sampleTag,
    ownerBadge,
    authkeySection,
    sizeDec,
    sizeInput,
    sizeInc,
    sizeReason,
    summary,
    pairs,
    fastSection,
    status,
    nextBtn,
    assistSlot,
  );
  doc.body.append(root);
  return { doc, root };
}

function makeFakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const handler = routes[`${method} ${url}`];
    if (!handler) {
      return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "not found" } }) };
    }
    const res = await handler(body, calls);
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      json: async () => res.body,
    };
  };
  return { fetch, calls };
}

test("team.html links ember.css first, includes #flow-slot, and team.mjs avoids innerHTML and demo hosts", () => {
  const html = readFileSync(new URL("./team.html", import.meta.url), "utf8");
  const emberIdx = html.indexOf("./theme/ember.css");
  const teamCssIdx = html.indexOf("./team.css");
  assert.notEqual(emberIdx, -1, "must link ./theme/ember.css");
  assert.notEqual(teamCssIdx, -1, "must link ./team.css");
  assert.ok(emberIdx < teamCssIdx, "theme/ember.css must come before team.css");
  assert.match(html, /id="flow-slot"/);
  assert.match(html, /members \+ agents/);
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

test("size counter adds/removes rows, name blur saves via PUT /mission/api/team, and joined/pending removal is blocked", async () => {
  const { doc, root } = makeTeamDom();
  let members = [{ member_id: "m1", name: "Alpha", agent_no: 1, state: "joined", node_id: "n1" }];
  const { fetch, calls } = makeFakeFetch({
    "GET /ops/setup": () => ({
      status: 200,
      body: { owner_login: "alice@example.test", authkey_present: true },
    }),
    "GET /mission/api/team": () => ({
      status: 200,
      body: { size: members.length, members },
    }),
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
  });

  const ctrl = mountTeam(root, { doc, fetch, setInterval: () => 1, clearInterval: () => {} });
  await ctrl.ready;

  // Last member is joined -> '-' button is disabled with a one-line reason
  assert.equal(doc.getElementById("size-dec").disabled, true);
  assert.equal(doc.getElementById("size-reason").hidden, false);
  assert.match(doc.getElementById("size-reason").textContent, /joined or pending/i);
  assert.equal(canDecrementSize(members).allowed, false);

  // Increase size to 2 -> adds row and saves via PUT
  await ctrl.setSize(2);
  assert.equal(root.querySelectorAll(".pair-wrap").length, 2);
  assert.equal(doc.getElementById("team-size").value, "2");
  assert.equal(doc.getElementById("size-dec").disabled, false);

  // Edit second member name and blur -> PUT /mission/api/team
  const inputs = root.querySelectorAll(".member-name");
  inputs[1].value = "Beta";
  inputs[1].dispatch("input");
  inputs[1].dispatch("blur");
  await new Promise((r) => setTimeout(r, 10));

  const putCalls = calls.filter((c) => c.method === "PUT" && c.url === "/mission/api/team");
  assert.ok(putCalls.length >= 2);
  assert.equal(putCalls[putCalls.length - 1].body.members[1].name, "Beta");

  // Trying to shrink below joined member clamps to 1 and keeps joined member
  await ctrl.setSize(0);
  assert.equal(ctrl.state().members.length, 1);
  assert.equal(doc.getElementById("size-dec").disabled, true);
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
  assert.equal(doc.getElementById("team-size").value, String(SAMPLE_TEAM_FIXTURE.members.length));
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

test("R53: renders Open <name>'s Trellis link in new tab when page_url is known and for overlord; nothing when unknown", async () => {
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
        overlord: { name: "Main Box", node_id: "ov-1", page_url: "https://main.taile6e66b.ts.net/mission/" },
        members: [
          {
            member_id: "m1",
            name: "Linux Minion",
            agent_no: 1,
            state: "joined",
            node_id: "n-1",
            page_url: "https://minion-1.taile6e66b.ts.net:4480/mission/",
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

  const links = root.querySelectorAll(".trellis-link");
  assert.equal(links.length, 2);
  assert.equal(links[0].textContent, "Open Main Box's Trellis");
  assert.equal(links[0].href, "https://main.taile6e66b.ts.net/mission/");
  assert.equal(links[0].target, "_blank");
  assert.equal(links[0].rel, "noopener noreferrer");

  assert.equal(links[1].textContent, "Open Linux Minion's Trellis");
  assert.equal(links[1].href, "https://minion-1.taile6e66b.ts.net:4480/mission/");
  assert.equal(links[1].target, "_blank");

  const m2Wrap = root.querySelectorAll(".pair-wrap").find((w) => w.dataset?.memberId === "m2");
  assert.ok(m2Wrap);
  assert.equal(m2Wrap.querySelectorAll(".trellis-link").length, 0);
  ctrl.close();
});

test("R76 Fast decisions (JEV) card renders settings and numbers, disables On below 95%/50 with reason, and POSTs on change", async () => {
  const { doc, root } = makeTeamDom();
  let current = {
    mode: "shadow",
    readings: "reduced",
    daily_cap_usd: 2,
    agreement: { cases: 50, agrees: 47, model: "jev-latest" },
    today: { decisions: 12, avg_ms: 300, cost_usd: 0.00024, fell_back: 1 },
  };
  const { fetch, calls } = makeFakeFetch({
    "GET /ops/setup": () => ({
      status: 200,
      body: { owner_login: "alice@example.test", authkey_present: true },
    }),
    "GET /mission/api/team": () => ({
      status: 200,
      body: { size: 0, members: [] },
    }),
    "GET /mission/api/fast/settings": () => ({
      status: 200,
      body: current,
    }),
    "POST /mission/api/fast/settings": (body) => {
      current = { ...current, ...body };
      return { status: 200, body: current };
    },
  });

  const ctrl = mountTeam(root, { doc, fetch, setInterval: () => 1, clearInterval: () => {} });
  await ctrl.ready;

  const fastCard = root.querySelector("#fast-section");
  assert.ok(fastCard, "Fast decisions card exists");
  assert.match(fastCard.textContent, /Fast decisions \(JEV\)/);
  assert.match(fastCard.textContent, /Today: 12 decisions, average 0\.3 s, US\$0\.00024, fell back 1 times/);
  assert.match(fastCard.textContent, /Agreement: 47 of 50 \(94%\), needs 95%/);

  const modeBtns = fastCard.querySelectorAll(".fast-mode-btn");
  const onBtn = modeBtns.find((b) => b.dataset.fastMode === "on");
  const offBtn = modeBtns.find((b) => b.dataset.fastMode === "off");
  const shadowBtn = modeBtns.find((b) => b.dataset.fastMode === "shadow");
  assert.ok(offBtn && shadowBtn && onBtn);
  assert.equal(shadowBtn.getAttribute("aria-pressed"), "true");
  assert.equal(onBtn.disabled, true, "On is disabled at 94%");
  const reasonEl = fastCard.querySelector("#fast-reason");
  assert.ok(reasonEl && reasonEl.textContent.length > 0, "plain reason is shown when On is disabled");
  assert.match(reasonEl.textContent, /95%/);

  // Toggle "Send reduced readings" -> POST { readings: "off" }
  const readingsToggle = fastCard.querySelector("#fast-readings");
  assert.ok(readingsToggle);
  assert.equal(readingsToggle.checked, true);
  readingsToggle.checked = false;
  readingsToggle.dispatch("change");
  await new Promise((r) => setTimeout(r, 10));

  // Change daily cap -> POST { daily_cap_usd: 5 }
  const capInput = fastCard.querySelector("#fast-cap");
  assert.ok(capInput);
  assert.equal(capInput.value, "2");
  capInput.value = "5";
  capInput.dispatch("change");
  await new Promise((r) => setTimeout(r, 10));

  // Click Off -> POST { mode: "off" }
  offBtn.click();
  await new Promise((r) => setTimeout(r, 10));

  const posts = calls.filter((c) => c.method === "POST" && c.url === "/mission/api/fast/settings");
  assert.equal(posts.length, 3);
  assert.deepEqual(posts[0].body, { readings: "off" });
  assert.deepEqual(posts[1].body, { daily_cap_usd: 5 });
  assert.deepEqual(posts[2].body, { mode: "off" });
  ctrl.close();
});

test("R76 Fast decisions (JEV) enables On when agreement is >= 95% over >= 50 cases", async () => {
  const { doc, root } = makeTeamDom();
  let current = {
    mode: "shadow",
    readings: "off",
    daily_cap_usd: 1,
    agreement: { cases: 50, agrees: 48, model: "jev-latest" },
    today: { decisions: 0, avg_ms: 0, cost_usd: 0, fell_back: 0 },
  };
  const { fetch, calls } = makeFakeFetch({
    "GET /ops/setup": () => ({ status: 200, body: { owner_login: "alice@example.test", authkey_present: true } }),
    "GET /mission/api/team": () => ({ status: 200, body: { size: 0, members: [] } }),
    "GET /mission/api/fast/settings": () => ({ status: 200, body: current }),
    "POST /mission/api/fast/settings": (body) => {
      current = { ...current, ...body };
      return { status: 200, body: current };
    },
  });

  const ctrl = mountTeam(root, { doc, fetch, setInterval: () => 1, clearInterval: () => {} });
  await ctrl.ready;

  const fastCard = root.querySelector("#fast-section");
  const onBtn = fastCard.querySelectorAll(".fast-mode-btn").find((b) => b.dataset.fastMode === "on");
  assert.equal(onBtn.disabled, false, "On is enabled at 96% (48/50)");
  assert.match(fastCard.textContent, /Agreement: 48 of 50 \(96%\), needs 95%/);

  onBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  const posts = calls.filter((c) => c.method === "POST" && c.url === "/mission/api/fast/settings");
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, { mode: "on" });
  const updatedOnBtn = fastCard.querySelectorAll(".fast-mode-btn").find((b) => b.dataset.fastMode === "on");
  assert.equal(updatedOnBtn.getAttribute("aria-pressed"), "true");
  ctrl.close();
});

test("R76 Fast decisions (JEV) keeps #fast-cap identity, focus, and half-typed value across team polls", async () => {
  const { doc, root } = makeTeamDom();
  const { fetch } = makeFakeFetch({
    "GET /ops/setup": () => ({ status: 200, body: { owner_login: "alice@example.test", authkey_present: true } }),
    "GET /mission/api/team": () => ({ status: 200, body: { size: 0, members: [] } }),
    "GET /mission/api/fast/settings": () => ({
      status: 200,
      body: {
        mode: "shadow",
        readings: "reduced",
        daily_cap_usd: 2,
        agreement: { cases: 50, agrees: 47, model: "jev-latest" },
        today: { decisions: 12, avg_ms: 300, cost_usd: 0.00024, fell_back: 1 },
      },
    }),
  });

  let pollFn = null;
  const ctrl = mountTeam(root, {
    doc,
    fetch,
    setInterval: (fn) => {
      pollFn = fn;
      return 1;
    },
    clearInterval: () => {},
  });
  await ctrl.ready;
  assert.equal(typeof pollFn, "function");

  const fastCard = root.querySelector("#fast-section");
  const capInput = fastCard.querySelector("#fast-cap");
  const readingsToggle = fastCard.querySelector("#fast-readings");
  assert.ok(capInput && readingsToggle);

  // Simulate user typing "5" into #fast-cap while focused, then a 3s team poll firing.
  doc.activeElement = capInput;
  capInput.value = "5";
  await pollFn();

  assert.equal(fastCard.querySelector("#fast-cap"), capInput, "#fast-cap element identity preserved across poll");
  assert.equal(fastCard.querySelector("#fast-readings"), readingsToggle, "#fast-readings element identity preserved");
  assert.equal(doc.activeElement, capInput, "focus on #fast-cap preserved across poll");
  assert.equal(capInput.value, "5", "half-typed #fast-cap value preserved across poll");

  // Even without focus, team poll must not rebuild the Fast decisions card.
  doc.activeElement = null;
  await pollFn();
  assert.equal(fastCard.querySelector("#fast-cap"), capInput);
  assert.equal(capInput.value, "5");
  ctrl.close();
});
