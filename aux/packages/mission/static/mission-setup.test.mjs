// T203 mission-setup page tests (DOM-free, run through src/ui/mission-setup.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { MISSION_ID_STORAGE_KEY, SAMPLE_MISSION_FIXTURE, mountMissionSetup } from "./mission-setup.mjs";
import { makeFakeFetch, makeMemoryStorage as makeFakeStorage } from "./test-kit.mjs";

function makeMissionSetupDom({ planStyle = false } = {}) {
  const doc = new FakeDocument();
  const make = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    el.value = "";
    return el;
  };

  const flowSlot = make("div", "flow-slot");
  const sampleDataTag = make("span", "sample-data-tag");
  sampleDataTag.textContent = "Sample data";
  sampleDataTag.hidden = true;
  sampleDataTag.setAttribute("hidden", "");
  const fieldName = make("input", "field-name");
  const fieldObjective = make("textarea", "field-objective");
  const subObjectivesList = make("div", "sub-objectives-list");
  const rolesList = make("div", "roles-list");
  const systemsList = make("div", "systems-list");

  // R198-F: the lists live under More details and have no "+ Add" buttons (an empty trailing row, Enter adds).
  const moreDetails = make("details", "more-details");
  const moreCount = make("span", "more-details-count");
  const fieldAreaAsset = make("input", "field-area-asset");
  const fieldScope = make("input", "field-scope");
  const fieldWindowFrom = make("input", "field-window-from");
  const fieldWindowTo = make("input", "field-window-to");
  const fieldWindowTz = make("input", "field-window-tz");
  const criteriaInput = make("input", "criteria-input");
  const criteriaList = make("ul", "criteria-list");
  const constraintInput = make("input", "constraint-input");
  const constraintsList = make("ul", "constraints-list");
  const interestInput = make("input", "interest-input");
  const interestsList = make("ul", "interests-list");

  moreDetails.append(
    moreCount,
    subObjectivesList,
    rolesList,
    systemsList,
    fieldAreaAsset,
    fieldScope,
    fieldWindowFrom,
    fieldWindowTo,
    fieldWindowTz,
    criteriaInput,
    criteriaList,
    constraintInput,
    constraintsList,
    interestInput,
    interestsList,
  );

  const setupFeedback = make("span", "setup-feedback");
  const btnBackOperate = make("a", "btn-back-operate");
  btnBackOperate.href = "./operate.html";
  btnBackOperate.hidden = true;
  const btnNext = make("button", "btn-next");
  const btnDelete = make("button", "btn-delete-mission");
  btnDelete.hidden = true;
  const deleteRow = make("span", "delete-confirm-row");
  deleteRow.hidden = true;
  const deleteText = make("span", "delete-confirm-text");
  const btnDeleteConfirm = make("button", "btn-delete-confirm");
  const btnDeleteCancel = make("button", "btn-delete-cancel");
  deleteRow.append(deleteText, btnDeleteConfirm, btnDeleteCancel);
  const assistSlot = make("aside", "assist-slot");
  // v1.3.2 ui16: the 'Plan as steps / Plan as task cards' switch is two radios (steps is checked to start with).
  const planStyleSteps = make("input", "plan-style-steps");
  planStyleSteps.value = "steps";
  planStyleSteps.checked = true;
  const planStyleCards = make("input", "plan-style-cards");
  planStyleCards.value = "cards";
  planStyleCards.checked = false;

  doc.body.append(
    flowSlot,
    sampleDataTag,
    fieldName,
    fieldObjective,
    ...(planStyle ? [planStyleSteps, planStyleCards] : []),
    moreDetails,
    setupFeedback,
    btnBackOperate,
    btnDelete,
    deleteRow,
    btnNext,
    assistSlot,
  );
  return { doc };
}

/** R198-F: press Enter in an input (the way the owner adds the next row now that "+ Add" is gone). */
function pressEnter(input) {
  return input.dispatch("keydown", { key: "Enter" });
}

function lastRow(listId, doc) {
  const kids = doc.getElementById(listId).children;
  return kids[kids.length - 1];
}

test("mission-setup.html links ember.css first, has #flow-slot, #assist-slot, closed details and existing More details ids", () => {
  const html = readFileSync(new URL("./mission-setup.html", import.meta.url), "utf8");
  const emberIdx = html.indexOf("./theme/ember.css");
  const cssIdx = html.indexOf("./mission-setup.css");
  assert.notEqual(emberIdx, -1);
  assert.notEqual(cssIdx, -1);
  assert.ok(emberIdx < cssIdx, "ember.css must be linked before mission-setup.css");
  assert.match(html, /id="flow-slot"/);
  assert.match(html, /id="assist-slot"/);
  assert.match(html, /<details\s+id="more-details"[^>]*>/);
  assert.doesNotMatch(html, /<details\s+id="more-details"[^>]*\bopen\b/);
  for (const id of [
    "field-objective",
    "field-area-asset",
    "field-scope",
    "field-window-from",
    "field-window-to",
    "field-window-tz",
    "criteria-input",
    "constraint-input",
    "interest-input",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `missing id ${id}`);
  }
  const js = readFileSync(new URL("./mission-setup.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML/);
});

test("R198-F: Enter in the trailing row adds the next row; an empty row adds nothing; removing keeps one empty trailing row", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { missions: [] } }),
  });

  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage() });
  await api.ready;

  for (const id of ["sub-objectives-list", "roles-list", "systems-list"]) {
    assert.equal(doc.getElementById(id).children.length, 1, `${id} starts with one empty row`);
  }

  // Enter on an empty row adds nothing (and still keeps the form from submitting)
  const emptyEv = pressEnter(lastRow("sub-objectives-list", doc).querySelector(".sub-objective-input"));
  assert.equal(emptyEv.defaultPrevented, true);
  assert.equal(doc.getElementById("sub-objectives-list").children.length, 1);

  lastRow("sub-objectives-list", doc).querySelector(".sub-objective-input").value = "Check logs";
  const ev = pressEnter(lastRow("sub-objectives-list", doc).querySelector(".sub-objective-input"));
  assert.equal(ev.defaultPrevented, true, "Enter never submits the page");
  assert.equal(doc.getElementById("sub-objectives-list").children.length, 2);
  assert.equal(lastRow("sub-objectives-list", doc).querySelector(".sub-objective-input").value, "", "the new row is the empty trailing row");

  lastRow("roles-list", doc).querySelector(".role-name-input").value = "Operator";
  pressEnter(lastRow("roles-list", doc).querySelector(".role-does-input"));
  assert.equal(doc.getElementById("roles-list").children.length, 2);

  lastRow("systems-list", doc).querySelector(".system-input").value = "backup-cli";
  pressEnter(lastRow("systems-list", doc).querySelector(".system-input"));
  assert.equal(doc.getElementById("systems-list").children.length, 2);

  // Enter on a filled row that is not the last adds no second empty row
  pressEnter(doc.getElementById("systems-list").children[0].querySelector(".system-input"));
  assert.equal(doc.getElementById("systems-list").children.length, 2);

  doc.getElementById("sub-objectives-list").children[0].querySelector(".del-btn").click();
  doc.getElementById("roles-list").children[0].querySelector(".del-btn").click();
  doc.getElementById("systems-list").children[0].querySelector(".del-btn").click();
  for (const id of ["sub-objectives-list", "roles-list", "systems-list"]) {
    assert.equal(doc.getElementById(id).children.length, 1, `${id} keeps its empty trailing row`);
  }

  // Removing the only row leaves an empty trailing row, never an empty list
  doc.getElementById("systems-list").children[0].querySelector(".del-btn").click();
  assert.equal(doc.getElementById("systems-list").children.length, 1);
  assert.equal(api.getForm().systems.length, 0);
});

test("R198-F: success criteria, constraints and interests are added with Enter, no Add buttons", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { missions: [] } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage() });
  await api.ready;

  const crit = doc.getElementById("criteria-input");
  crit.value = "  Zero missed backups  ";
  const ev = pressEnter(crit);
  assert.equal(ev.defaultPrevented, true);
  assert.equal(crit.value, "");
  assert.equal(doc.getElementById("criteria-list").children.length, 1);
  pressEnter(crit);
  assert.equal(doc.getElementById("criteria-list").children.length, 1, "Enter on an empty input adds nothing");

  doc.getElementById("constraint-input").value = "Read-only";
  pressEnter(doc.getElementById("constraint-input"));
  doc.getElementById("interest-input").value = "Timeout";
  pressEnter(doc.getElementById("interest-input"));
  assert.equal(doc.getElementById("constraints-list").children.length, 1);
  assert.equal(doc.getElementById("interests-list").children.length, 1);

  // Other keys do nothing
  doc.getElementById("interest-input").value = "Checksum";
  doc.getElementById("interest-input").dispatch("keydown", { key: "a" });
  assert.equal(doc.getElementById("interests-list").children.length, 1);
});

test("R198-F: mission-setup.html has no + Add buttons and folds every list under More details", () => {
  const html = readFileSync(new URL("./mission-setup.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /btn-add-/);
  assert.doesNotMatch(html, />\s*\+\s*Add/);
  assert.doesNotMatch(html, />\s*Add\s*</, "no plain Add buttons either");
  const open = html.indexOf('<details id="more-details"');
  const close = html.indexOf("</details>", open);
  assert.ok(open > 0 && close > open);
  for (const id of ["sub-objectives-list", "roles-list", "systems-list", "criteria-list", "constraints-list", "interests-list"]) {
    const at = html.indexOf(`id="${id}"`);
    assert.ok(at > open && at < close, `${id} sits inside More details`);
  }
  assert.ok(html.indexOf('id="field-objective"') < open, "name and objective stay open above More details");
  assert.match(html, /id="more-details-count"/);
  const js = readFileSync(new URL("./mission-setup.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /btn-add-/);
});

test("R198-F: the More details line counts what is inside, and a prefilled list still ends in an empty row", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 500, body: { error: { message: "unavailable" } } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage() });
  await api.ready;

  // SAMPLE_MISSION_FIXTURE: 2 sub goals, 2 roles, 3 systems, window 00:00-06:00 UTC, 1 criterion, 1 constraint, 2 interests
  assert.equal(doc.getElementById("sub-objectives-list").children.length, 3);
  assert.equal(doc.getElementById("roles-list").children.length, 3);
  assert.equal(doc.getElementById("systems-list").children.length, 4);
  assert.equal(
    doc.getElementById("more-details-count").textContent,
    "· 2 sub goals · 2 roles · 3 systems · window 00:00–06:00 UTC · 1 criterion · 1 constraint · 2 interests",
  );

  lastRow("systems-list", doc).querySelector(".system-input").value = "pager";
  pressEnter(lastRow("systems-list", doc).querySelector(".system-input"));
  assert.match(doc.getElementById("more-details-count").textContent, /· 4 systems ·/);
  assert.deepEqual(api.getForm().systems, [...SAMPLE_MISSION_FIXTURE.systems, "pager"]);
});

test("Next with empty main objective is blocked with inline message", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { missions: [] } }),
  });
  let navigated = "";
  const api = mountMissionSetup({
    doc,
    fetchFn,
    storage: makeFakeStorage(),
    navigate: (u) => { navigated = u; },
  });
  await api.ready;

  doc.getElementById("field-objective").value = "   ";
  await api.handleNext();

  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  assert.equal(navigated, "");
  assert.ok(doc.getElementById("setup-feedback").textContent.length > 0);
  assert.ok(doc.getElementById("field-objective").classList.contains("bad"));
});

test("create body includes More details and trimmed non-empty arrays, and navigates to team.html", async () => {
  const { doc } = makeMissionSetupDom();
  const storage = makeFakeStorage();
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { missions: [] } }),
    "POST /mission/api/missions": () => ({
      status: 201,
      body: { mission: { mission_id: "mis_123", state: "draft" } },
    }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "team" } }),
  });
  let navigated = "";
  const api = mountMissionSetup({
    doc,
    fetchFn,
    storage,
    navigate: (u) => { navigated = u; },
  });
  await api.ready;

  doc.getElementById("field-objective").value = "  Watch nightly backups  ";

  doc.getElementById("sub-objectives-list").children[0].querySelector(".sub-objective-input").value = "  Check logs  ";
  pressEnter(doc.getElementById("sub-objectives-list").children[0].querySelector(".sub-objective-input"));
  doc.getElementById("sub-objectives-list").children[1].querySelector(".sub-objective-input").value = "   ";

  const roleRow = doc.getElementById("roles-list").children[0];
  roleRow.querySelector(".role-name-input").value = "Operator";
  roleRow.querySelector(".role-does-input").value = "Reviews alerts";

  doc.getElementById("systems-list").children[0].querySelector(".system-input").value = "  https://app.example.test  ";
  pressEnter(doc.getElementById("systems-list").children[0].querySelector(".system-input"));
  lastRow("systems-list", doc).querySelector(".system-input").value = "  backup-cli  ";

  doc.getElementById("field-area-asset").value = "Backups";
  doc.getElementById("field-scope").value = "Production only";
  doc.getElementById("field-window-from").value = "01:00";
  doc.getElementById("field-window-to").value = "03:00";
  doc.getElementById("field-window-tz").value = "UTC";

  doc.getElementById("criteria-input").value = "Zero missed backups";
  pressEnter(doc.getElementById("criteria-input"));
  doc.getElementById("constraint-input").value = "Read-only";
  pressEnter(doc.getElementById("constraint-input"));
  // typed but not yet added with Enter: still saved (the page flushes the half-typed entry)
  doc.getElementById("interest-input").value = "Timeout";

  await api.handleNext();

  const post = calls.find((c) => c.method === "POST" && c.url === "/mission/api/missions");
  assert.ok(post, "POST /mission/api/missions must be called");
  assert.deepEqual(post.body, {
    text: "Watch nightly backups",
    fields: {
      objective: "Watch nightly backups",
      sub_objectives: ["Check logs"],
      roles: [{ name: "Operator", does: "Reviews alerts" }],
      systems: ["https://app.example.test", "backup-cli"],
      area_asset: "Backups",
      scope: "Production only",
      time_window: { from: "01:00", to: "03:00", tz: "UTC" },
      success_criteria: ["Zero missed backups"],
      constraints: ["Read-only"],
      interests: ["Timeout"],
    },
  });
  assert.equal(storage.getItem(MISSION_ID_STORAGE_KEY), "mis_123");
  assert.equal(navigated, "./team.html");
});

test("applyPatch fills only the keys given and mounts assist with screen mission", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { missions: [] } }),
  });
  let assistMountArgs = null;
  const api = mountMissionSetup({
    doc,
    fetchFn,
    storage: makeFakeStorage(),
    mountAssist: (el, opts) => { assistMountArgs = { el, opts }; },
  });
  await api.ready;

  assert.equal(assistMountArgs.el.id, "assist-slot");
  assert.equal(assistMountArgs.opts.screen, "mission");

  doc.getElementById("field-objective").value = "Initial objective";
  doc.getElementById("systems-list").children[0].querySelector(".system-input").value = "https://keep.example.test";

  api.applyPatch({
    sub_objectives: ["Step A", "Step B"],
    roles: [{ name: "Lead", does: "Approves" }],
  });

  const form = api.getForm();
  assert.equal(form.objective, "Initial objective");
  assert.deepEqual(form.sub_objectives, ["Step A", "Step B"]);
  assert.deepEqual(form.roles, [{ name: "Lead", does: "Approves" }]);
  assert.deepEqual(form.systems, ["https://keep.example.test"]);
});

test("pre-fills existing draft mission and Next moves on without saving a new mission", async () => {
  const { doc } = makeMissionSetupDom();
  const storage = makeFakeStorage();
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: {
        missions: [
          {
            mission_id: "mis_draft_1",
            state: "draft",
            objective: "Existing draft goal",
            sub_objectives: ["Verify disk"],
            roles: [{ name: "SRE", does: "Monitors" }],
            apps: [{ app_id: "dash", source: "web", origin: "https://dash.example.test" }],
            area_asset: "Storage",
          },
        ],
      },
    }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "team" } }),
    "PATCH /mission/api/missions/mis_draft_1": () => ({ status: 200, body: { mission: { mission_id: "mis_draft_1", state: "draft" } } }),
  });
  let navigated = "";
  const api = mountMissionSetup({
    doc,
    fetchFn,
    storage,
    navigate: (u) => { navigated = u; },
  });
  await api.ready;

  assert.equal(doc.getElementById("field-objective").value, "Existing draft goal");
  assert.equal(doc.getElementById("field-area-asset").value, "Storage");
  assert.deepEqual(api.getForm().systems, ["https://dash.example.test"]);

  doc.getElementById("field-objective").value = "Existing draft goal, edited";
  await api.handleNext();

  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  assert.equal(calls.filter((c) => c.method === "PATCH")[0].body.fields.objective, "Existing draft goal, edited", "edits are saved, not thrown away");
  assert.equal(storage.getItem(MISSION_ID_STORAGE_KEY), "mis_draft_1");
  assert.equal(navigated, "./team.html");
});

test("R113m: saving the setup of a mission pinned to a machine sends the pin back, so editing never drops the machine", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: { missions: [{ mission_id: "mis_pin_1", state: "draft", objective: "Track aircraft", machines: ["effibit01"], apps: ["https://map.example.test"] }] },
    }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "team" } }),
    "PATCH /mission/api/missions/mis_pin_1": () => ({ status: 200, body: { mission: { mission_id: "mis_pin_1", state: "draft" } } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), navigate: () => {} });
  await api.ready;
  doc.getElementById("field-objective").value = "Track aircraft, edited";
  await api.handleNext();
  assert.deepEqual(calls.filter((c) => c.method === "PATCH")[0].body.fields.machines, ["effibit01"]);
});

test("readSubObjectives/readRoles/readSystems handle NodeList-like querySelectorAll without .map", async () => {
  const { doc } = makeMissionSetupDom();
  const toNodeList = (arr) => ({
    length: arr.length,
    item: (i) => arr[i] ?? null,
    forEach: (fn) => arr.forEach(fn),
    [Symbol.iterator]: () => arr[Symbol.iterator](),
  });
  for (const id of ["sub-objectives-list", "roles-list", "systems-list"]) {
    const container = doc.getElementById(id);
    const orig = container.querySelectorAll.bind(container);
    container.querySelectorAll = (sel) => toNodeList(orig(sel));
  }

  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { missions: [] } }),
    "POST /mission/api/missions": () => ({
      status: 201,
      body: { mission: { mission_id: "mis_nl_1", state: "draft" } },
    }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "team" } }),
  });

  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage() });
  await api.ready;

  doc.getElementById("field-objective").value = "Verify NodeList handling";
  doc.getElementById("sub-objectives-list").children[0].querySelector(".sub-objective-input").value = "Sub 1";
  doc.getElementById("roles-list").children[0].querySelector(".role-name-input").value = "Admin";
  doc.getElementById("roles-list").children[0].querySelector(".role-does-input").value = "Owns setup";
  doc.getElementById("systems-list").children[0].querySelector(".system-input").value = "https://nl.example.test";

  const form = api.getForm();
  assert.deepEqual(form, {
    objective: "Verify NodeList handling",
    sub_objectives: ["Sub 1"],
    roles: [{ name: "Admin", does: "Owns setup" }],
    systems: ["https://nl.example.test"],
  });

  await api.handleNext();
  const post = calls.find((c) => c.method === "POST" && c.url === "/mission/api/missions");
  assert.ok(post, "POST /mission/api/missions must succeed with NodeList");
  assert.deepEqual(post.body.fields.sub_objectives, ["Sub 1"]);
});

test("falls back to built-in sample fixture and shows Sample data tag when GET /mission/api/missions fails", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 500, body: { error: { message: "unavailable" } } }),
  });

  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage() });
  await api.ready;

  assert.equal(doc.getElementById("field-objective").value, SAMPLE_MISSION_FIXTURE.objective);
  assert.deepEqual(api.getForm(), {
    objective: SAMPLE_MISSION_FIXTURE.objective,
    sub_objectives: SAMPLE_MISSION_FIXTURE.sub_objectives,
    roles: SAMPLE_MISSION_FIXTURE.roles,
    systems: SAMPLE_MISSION_FIXTURE.systems,
  });
  assert.equal(doc.getElementById("field-area-asset").value, SAMPLE_MISSION_FIXTURE.area_asset);

  const tag = doc.getElementById("sample-data-tag");
  assert.equal(tag.hidden, false);
  assert.equal(tag.textContent, "Sample data");

  const assist = doc.getElementById("assist-slot");
  assert.ok(assist.children.length > 0, "assist-slot renders fallback content when mountAssist is absent");
});

test("?new=1 starts empty, labels button Create mission, creates a mission and opens operate.html?mission=<id>", async () => {
  const { doc } = makeMissionSetupDom();
  const storage = makeFakeStorage();
  storage.setItem(MISSION_ID_STORAGE_KEY, "mis_old_1");
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/flow": () => ({
      status: 200,
      body: { step: "operate", setup_complete: true },
    }),
    "POST /mission/api/missions": () => ({
      status: 201,
      body: { mission: { mission_id: "mis_new_99", state: "draft" } },
    }),
  });

  let navigated = "";
  const api = mountMissionSetup({
    doc,
    fetchFn,
    storage,
    location: { search: "?new=1" },
    navigate: (u) => {
      navigated = u;
    },
  });
  await api.ready;

  // Starts empty and does not query existing missions or show sample data
  assert.equal(doc.getElementById("field-objective").value, "");
  assert.equal(doc.getElementById("sample-data-tag").hidden, true);
  assert.equal(calls.some((c) => c.method === "GET" && c.url === "/mission/api/missions"), false);

  const btnNext = doc.getElementById("btn-next");
  assert.equal(btnNext.hidden, false);
  assert.equal(btnNext.textContent, "Create mission");

  const backBtn = doc.getElementById("btn-back-operate");
  assert.equal(backBtn.hidden, false);

  doc.getElementById("field-objective").value = "Brand new mission";
  await api.handleNext();

  const post = calls.find((c) => c.method === "POST" && c.url === "/mission/api/missions");
  assert.ok(post);
  assert.equal(post.body.text, "Brand new mission");
  assert.equal(navigated, "./operate.html?mission=mis_new_99");
});

test("when setup_complete is true without ?new=1, shows Done instead of Next and hides the setup steps", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: {
        missions: [{ mission_id: "mis_1", state: "draft", objective: "Current mission" }],
      },
    }),
    "GET /mission/api/flow": () => ({
      status: 200,
      body: { step: "operate", setup_complete: true },
    }),
  });

  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage() });
  await api.ready;

  assert.equal(doc.getElementById("field-objective").value, "Current mission");
  assert.equal(doc.getElementById("btn-next").hidden, true);
  const backBtn = doc.getElementById("btn-back-operate");
  assert.equal(backBtn.hidden, false);
  assert.equal(backBtn.textContent, "Done");
  assert.equal(backBtn.href, "./operate.html");
  assert.equal(doc.getElementById("flow-slot").hidden, true, "R198-F: no wizard step nav once setup is complete");
});

test("R198-F: the wizard step nav shows while setup is not complete", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { missions: [] } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "mission", setup_complete: false } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage() });
  await api.ready;
  assert.equal(doc.getElementById("flow-slot").hidden, false);
});

test("mission-setup.html has Kheira beta branding and #field-name above #field-objective", () => {
  const html = readFileSync(new URL("./mission-setup.html", import.meta.url), "utf8");
  assert.match(html, /<title>Kheira beta · Mission Setup<\/title>/);
  assert.match(html, /<h1>Kheira beta<\/h1>/);
  const nameIdx = html.indexOf('id="field-name"');
  const objIdx = html.indexOf('id="field-objective"');
  assert.ok(nameIdx > 0 && objIdx > nameIdx, "#field-name must appear before #field-objective");
});

test("typing a name puts trimmed name in POST body; empty name omits it", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "mission", setup_complete: false } }),
    "POST /mission/api/missions": () => ({
      status: 201,
      body: { mission: { mission_id: "mis_named_1", state: "draft" } },
    }),
  });

  const api = mountMissionSetup({
    doc,
    fetchFn,
    storage: makeFakeStorage(),
    location: { search: "?new=1" },
    navigate: () => {},
  });
  await api.ready;

  doc.getElementById("field-name").value = "  Weekly price check  ";
  doc.getElementById("field-objective").value = "Check prices weekly";
  await api.handleNext();

  const postWithName = calls.filter((c) => c.method === "POST" && c.url === "/mission/api/missions").at(-1);
  assert.equal(postWithName.body.name, "Weekly price check");
  assert.equal(postWithName.body.text, "Check prices weekly");

  // Now clear name (whitespace only) -> omitted from POST body
  doc.getElementById("field-name").value = "   ";
  await api.handleNext();
  const postWithoutName = calls.filter((c) => c.method === "POST" && c.url === "/mission/api/missions").at(-1);
  assert.equal("name" in postWithoutName.body, false);
});

test("loading an existing draft pre-fills #field-name", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: {
        missions: [{ mission_id: "mis_1", name: "Nightly backup", state: "draft", objective: "Watch backups" }],
      },
    }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "mission", setup_complete: false } }),
  });

  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage() });
  await api.ready;

  assert.equal(doc.getElementById("field-name").value, "Nightly backup");
});

// ---- D29: ?mission=<id> reopens that mission's setup and Save changes PATCHes it ----

const PLANNED = {
  mission_id: "m-planned",
  name: "Harbour",
  state: "planned",
  text: "Watch the harbour",
  objective: "Watch the harbour",
  sub_objectives: ["Count ships"],
  roles: [{ name: "Owner", does: "decides" }],
  apps: ["https://harbour.example.test"],
  scope: "north pier",
  time_window: { from: "08:00", to: "17:00", tz: "UTC" },
  success_criteria: ["no missed ship"],
  constraints: ["read only"],
  interests: ["storm"],
};

test("D29: ?mission=<id> loads THAT mission (not the last used draft), says Save changes, and PATCHes every field", async () => {
  const { doc } = makeMissionSetupDom();
  const storage = makeFakeStorage();
  storage.setItem(MISSION_ID_STORAGE_KEY, "m-other-draft");
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", setup_complete: true } }),
    "GET /mission/api/missions/m-planned": () => ({ status: 200, body: { mission: PLANNED } }),
    "PATCH /mission/api/missions/m-planned": () => ({ status: 200, body: { mission: { ...PLANNED, state: "draft" } } }),
  });
  let navigated = "";
  const api = mountMissionSetup({ doc, fetchFn, storage, location: { search: "?mission=m-planned" }, navigate: (u) => { navigated = u; } });
  await api.ready;

  assert.equal(calls.some((c) => c.url === "/mission/api/missions"), false, "no list lookup of the last used draft");
  assert.equal(doc.getElementById("field-name").value, "Harbour");
  assert.equal(doc.getElementById("field-objective").value, "Watch the harbour");
  assert.equal(doc.getElementById("field-scope").value, "north pier");
  assert.deepEqual(api.getForm().systems, ["https://harbour.example.test"]);
  assert.equal(doc.getElementById("btn-next").textContent, "Save changes");
  assert.equal(doc.getElementById("btn-next").hidden, false);
  assert.match(doc.getElementById("setup-feedback").textContent, /sends this mission back to planning/);

  doc.getElementById("field-objective").value = "Watch the harbour at night";
  doc.getElementById("field-scope").value = "";
  await api.handleNext();

  const patch = calls.find((c) => c.method === "PATCH");
  assert.ok(patch, "a PATCH was sent");
  assert.equal(calls.some((c) => c.method === "POST"), false, "never creates a second mission");
  assert.equal(patch.body.name, "Harbour");
  assert.equal(patch.body.text, "Watch the harbour at night");
  assert.deepEqual(patch.body.fields, {
    objective: "Watch the harbour at night",
    sub_objectives: ["Count ships"],
    roles: [{ name: "Owner", does: "decides" }],
    systems: ["https://harbour.example.test"],
    scope: "",
    time_window: { from: "08:00", to: "17:00", tz: "UTC" },
    success_criteria: ["no missed ship"],
    constraints: ["read only"],
    interests: ["storm"],
  });
  assert.equal(navigated, "./operate.html?mission=m-planned", "returns to Operation on that mission");
  assert.equal(storage.getItem(MISSION_ID_STORAGE_KEY), "m-planned");
});

test("D29: an edit that the server refuses stays on the page with the message", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { setup_complete: true } }),
    "GET /mission/api/missions/m-planned": () => ({ status: 200, body: { mission: PLANNED } }),
    "PATCH /mission/api/missions/m-planned": () => ({ status: 409, body: { error: { message: "cannot edit a running mission" } } }),
  });
  let navigated = "";
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?mission=m-planned" }, navigate: (u) => { navigated = u; } });
  await api.ready;
  await api.handleNext();
  assert.equal(navigated, "");
  assert.equal(doc.getElementById("setup-feedback").textContent, "cannot edit a running mission");
});

test("D29: a mission that already started cannot be edited here", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { setup_complete: true } }),
    "GET /mission/api/missions/m-run": () => ({ status: 200, body: { mission: { ...PLANNED, mission_id: "m-run", state: "running" } } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?mission=m-run" }, navigate: () => {} });
  await api.ready;
  assert.equal(doc.getElementById("btn-next").hidden, true);
  assert.match(doc.getElementById("setup-feedback").textContent, /already started/);
  await api.handleNext();
  assert.equal(calls.some((c) => c.method === "PATCH"), false);
});

test("D29: a failed plan shows its reason on the setup page", async () => {
  const { doc } = makeMissionSetupDom();
  const why = "I could not plan this mission: step 1 uses https://x.test which is not in the mission's apps. Add it under Systems / Applications, or ask me to add it.";
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: {} }),
    "GET /mission/api/missions/m-d": () => ({ status: 200, body: { mission: { ...PLANNED, mission_id: "m-d", state: "draft", plan_error: why } } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?mission=m-d" }, navigate: () => {} });
  await api.ready;
  assert.equal(doc.getElementById("setup-feedback").textContent, why);
});

test("D29: Menu > Missions (no ?mission=) opens the mission picked on Operation once setup is done", async () => {
  const { doc } = makeMissionSetupDom();
  const storage = makeFakeStorage();
  storage.setItem(MISSION_ID_STORAGE_KEY, "m-old");
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { setup_complete: true } }),
    "GET /mission/api/missions": () => ({ status: 200, body: { missions: [{ mission_id: "m-old", state: "draft", objective: "old" }, PLANNED] } }),
    "GET /mission/api/selected": () => ({ status: 200, body: { mission: "m-planned" } }),
    "GET /mission/api/missions/m-planned": () => ({ status: 200, body: { mission: PLANNED } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage, navigate: () => {} });
  await api.ready;
  assert.equal(doc.getElementById("field-objective").value, "Watch the harbour");
  assert.equal(doc.getElementById("btn-next").textContent, "Save changes");
});

// R71 (v0.10.15): delete the mission whose setup is open
test("R71: an existing mission's setup has a Delete button with a confirm step; confirming sends DELETE and goes back to Operation", async () => {
  const { doc } = makeMissionSetupDom();
  const storage = makeFakeStorage();
  storage.setItem(MISSION_ID_STORAGE_KEY, "m-planned");
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", setup_complete: true } }),
    "GET /mission/api/missions/m-planned": () => ({ status: 200, body: { mission: PLANNED } }),
    "DELETE /mission/api/missions/m-planned": () => ({ status: 200, body: { mission_id: "m-planned" } }),
  });
  let navigated = "";
  const api = mountMissionSetup({ doc, fetchFn, storage, location: { search: "?mission=m-planned" }, navigate: (u) => { navigated = u; } });
  await api.ready;
  assert.equal(doc.getElementById("btn-delete-mission").hidden, false);
  doc.getElementById("btn-delete-mission").click();
  assert.equal(doc.getElementById("delete-confirm-row").hidden, false, "asks first");
  assert.equal(doc.getElementById("btn-delete-mission").hidden, true);
  doc.getElementById("btn-delete-cancel").click();
  assert.equal(doc.getElementById("delete-confirm-row").hidden, true);
  assert.equal(calls.some((c) => c.method === "DELETE"), false, "Cancel deletes nothing");
  doc.getElementById("btn-delete-mission").click();
  doc.getElementById("btn-delete-confirm").click();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url === "/mission/api/missions/m-planned"));
  assert.equal(navigated, "./operate.html");
  assert.equal(storage.getItem(MISSION_ID_STORAGE_KEY), null);
});

test("R71: a new mission's setup page has no Delete button", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn } = makeFakeFetch({ "GET /mission/api/flow": () => ({ status: 200, body: { step: "mission", setup_complete: false } }) });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?new=1" } });
  await api.ready;
  assert.equal(doc.getElementById("btn-delete-mission").hidden, true);
  const html = readFileSync(new URL("./mission-setup.html", import.meta.url), "utf8");
  for (const id of ["btn-delete-mission", "delete-confirm-row", "btn-delete-confirm", "btn-delete-cancel"]) assert.match(html, new RegExp(`id="${id}"`), id);
});

test("R71: a delete the server refuses stays on the page with the message", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", setup_complete: true } }),
    "GET /mission/api/missions/m-planned": () => ({ status: 200, body: { mission: PLANNED } }),
    "DELETE /mission/api/missions/m-planned": () => ({ status: 409, body: { error: { message: "cannot delete a running mission" } } }),
  });
  let navigated = "";
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?mission=m-planned" }, navigate: (u) => { navigated = u; } });
  await api.ready;
  doc.getElementById("btn-delete-mission").click();
  doc.getElementById("btn-delete-confirm").click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(navigated, "");
  assert.equal(doc.getElementById("setup-feedback").textContent, "cannot delete a running mission");
});

// ---- R122: a finished or stopped mission can be set up again from its Setting-up page ----

test("R122: a done mission opens for setup, says it will be set up again, and Save changes PATCHes it (never a second mission)", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { setup_complete: true } }),
    "GET /mission/api/missions/m-done": () => ({ status: 200, body: { mission: { ...PLANNED, mission_id: "m-done", state: "done" } } }),
    "PATCH /mission/api/missions/m-done": () => ({ status: 200, body: { mission: { ...PLANNED, mission_id: "m-done", state: "draft" } } }),
  });
  let navigated = "";
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?mission=m-done" }, navigate: (u) => { navigated = u; } });
  await api.ready;
  assert.equal(doc.getElementById("btn-next").hidden, false, "the owner can save: the mission is not locked");
  assert.equal(doc.getElementById("field-objective").value, "Watch the harbour", "it keeps its objective");
  assert.deepEqual(api.getForm().systems, ["https://harbour.example.test"], "and its apps");
  assert.match(doc.getElementById("setup-feedback").textContent, /has finished\. Saving sets it up again for a new run/);
  assert.match(doc.getElementById("setup-feedback").textContent, /earlier reports/);
  await api.handleNext();
  assert.ok(calls.some((c) => c.method === "PATCH" && c.url === "/mission/api/missions/m-done"));
  assert.equal(calls.some((c) => c.method === "POST"), false);
  assert.equal(navigated, "./operate.html?mission=m-done");
});

test("R122: a stopped (failed) mission can be set up again too; a running one still cannot", async () => {
  for (const [state, locked] of [["failed", false], ["running", true], ["blocked", true]]) {
    const { doc } = makeMissionSetupDom();
    const { fetch: fetchFn } = makeFakeFetch({
      "GET /mission/api/flow": () => ({ status: 200, body: { setup_complete: true } }),
      "GET /mission/api/missions/m-x": () => ({ status: 200, body: { mission: { ...PLANNED, mission_id: "m-x", state } } }),
    });
    const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?mission=m-x" }, navigate: () => {} });
    await api.ready;
    assert.equal(doc.getElementById("btn-next").hidden, locked, state);
  }
});

// ---- v1.3.2 ui16: the setup page switch "Plan as steps / Plan as task cards" is sent as fields.plan_style ----

const planStyleOf = (call) => call.body.fields.plan_style;
/** Pick one choice the way a click on its radio does. */
function pickPlanStyle(doc, which) {
  doc.getElementById("plan-style-steps").checked = which === "steps";
  doc.getElementById("plan-style-cards").checked = which === "cards";
}

test("ui16: mission-setup.html has the switch: two radios, Plan as steps (checked) and Plan as task cards", () => {
  const html = readFileSync(new URL("./mission-setup.html", import.meta.url), "utf8");
  assert.match(html, /<input[^>]*id="plan-style-steps"[^>]*value="steps"[^>]*checked/);
  assert.match(html, /<input[^>]*id="plan-style-cards"[^>]*value="cards"/);
  assert.doesNotMatch(html, /<input[^>]*id="plan-style-cards"[^>]*checked/);
  assert.match(html, /Plan as steps/);
  assert.match(html, /Plan as task cards/);
});

test("ui16: a new mission posts plan_style 'steps' by default", async () => {
  const { doc } = makeMissionSetupDom({ planStyle: true });
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { setup_complete: true } }),
    "POST /mission/api/missions": () => ({ status: 201, body: { mission: { mission_id: "mis_ps_1", state: "draft" } } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?new=1" }, navigate: () => {} });
  await api.ready;
  doc.getElementById("field-objective").value = "Plan style default";
  await api.handleNext();
  const post = calls.find((c) => c.method === "POST");
  assert.equal(planStyleOf(post), "steps");
});

test("ui16: picking Plan as task cards posts plan_style 'cards' on create", async () => {
  const { doc } = makeMissionSetupDom({ planStyle: true });
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { setup_complete: true } }),
    "POST /mission/api/missions": () => ({ status: 201, body: { mission: { mission_id: "mis_ps_2", state: "draft" } } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?new=1" }, navigate: () => {} });
  await api.ready;
  doc.getElementById("field-objective").value = "Plan style cards";
  pickPlanStyle(doc, "cards");
  await api.handleNext();
  assert.equal(planStyleOf(calls.find((c) => c.method === "POST")), "cards");
});

test("ui16: a mission with no stored plan_style shows Plan as steps and saves 'steps'; picking cards saves 'cards' on update", async () => {
  const { doc } = makeMissionSetupDom({ planStyle: true });
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", setup_complete: true } }),
    "GET /mission/api/missions/m-planned": () => ({ status: 200, body: { mission: PLANNED } }),
    "PATCH /mission/api/missions/m-planned": () => ({ status: 200, body: { mission: { ...PLANNED, state: "draft" } } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?mission=m-planned" }, navigate: () => {} });
  await api.ready;
  assert.equal(doc.getElementById("plan-style-steps").checked, true, "Plan as steps is the shown choice");
  assert.equal(doc.getElementById("plan-style-cards").checked, false);
  await api.handleNext();
  assert.equal(planStyleOf(calls.filter((c) => c.method === "PATCH")[0]), "steps");

  pickPlanStyle(doc, "cards");
  await api.handleNext();
  assert.equal(planStyleOf(calls.filter((c) => c.method === "PATCH")[1]), "cards");
});

test("ui16: a stored 'cards' mission shows Plan as task cards and keeps 'cards' when saved untouched", async () => {
  const { doc } = makeMissionSetupDom({ planStyle: true });
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", setup_complete: true } }),
    "GET /mission/api/missions/m-planned": () => ({ status: 200, body: { mission: { ...PLANNED, plan_style: "cards" } } }),
    "PATCH /mission/api/missions/m-planned": () => ({ status: 200, body: { mission: { ...PLANNED, state: "draft" } } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?mission=m-planned" }, navigate: () => {} });
  await api.ready;
  assert.equal(doc.getElementById("plan-style-cards").checked, true, "Plan as task cards is the shown choice");
  assert.equal(doc.getElementById("plan-style-steps").checked, false);
  await api.handleNext();
  assert.equal(planStyleOf(calls.find((c) => c.method === "PATCH")), "cards");
});

test("ui16: a page without the switch sends no plan_style (the mission keeps what it has)", async () => {
  const { doc } = makeMissionSetupDom();
  const { fetch: fetchFn, calls } = makeFakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: { setup_complete: true } }),
    "POST /mission/api/missions": () => ({ status: 201, body: { mission: { mission_id: "mis_ps_3", state: "draft" } } }),
  });
  const api = mountMissionSetup({ doc, fetchFn, storage: makeFakeStorage(), location: { search: "?new=1" }, navigate: () => {} });
  await api.ready;
  doc.getElementById("field-objective").value = "No switch";
  await api.handleNext();
  assert.equal("plan_style" in calls.find((c) => c.method === "POST").body.fields, false);
});
