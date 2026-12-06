import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFacts } from "./extract.ts";
import type { IntakeResult } from "./facts.ts";

function makeIntake(
  files: Array<{ relPath: string; content: string; kind?: "code" | "env_example" | "doc" }>,
  envKeys: string[] = [],
): IntakeResult {
  return {
    ok: true,
    root: "/tmp/fake-repo",
    files: files.map((f) => ({
      relPath: f.relPath,
      bytes: Buffer.byteLength(f.content, "utf8"),
      kind: f.kind ?? (f.relPath.endsWith(".md") ? "doc" : "code"),
      content: f.content,
    })),
    envKeys,
    stats: {
      totalFiles: files.length,
      totalBytes: files.reduce((acc, f) => acc + Buffer.byteLength(f.content, "utf8"), 0),
      skippedDeny: 0,
      skippedOther: 0,
      ms: 1,
    },
  };
}

test("E1: extracts defineTool, server.tool, registerTool, and tools array", () => {
  const intake = makeIntake([
    {
      relPath: "src/tools.ts",
      content: `
        defineTool({
          name: "get_forecast",
          title: "Get Forecast",
          description: "Fetch weather forecast",
          kind: "query",
          requires: ["weatherApi"],
          inputSchema: { type: "object", properties: { city: { type: "string" } } },
        });

        defineTool({
          name: "send_alert",
          description: "Send weather alert",
          kind: "action",
        });

        defineTool({
          name: "update_settings",
          description: "Update settings",
          readOnlyHint: false,
        });

        server.tool("lookup_user", "Lookup user by id", { id: z.string() }, async () => {});

        registerTool({
          name: "ping_host",
          description: "Ping a host",
          readOnlyHint: true,
        });

        export const manifest = {
          tools: [
            {
              name: "list_items",
              description: "List items",
              inputSchema: { type: "object", properties: {} },
            },
          ],
        };
      `,
    },
  ]);

  const facts = extractFacts(intake);
  const byName = new Map(facts.tools.map((t) => [t.name, t]));

  const forecast = byName.get("get_forecast");
  assert.ok(forecast);
  assert.equal(forecast.title, "Get Forecast");
  assert.equal(forecast.description, "Fetch weather forecast");
  assert.equal(forecast.kind, "read");
  assert.deepEqual(forecast.requires, ["weatherApi"]);
  assert.ok(forecast.inputSchema);
  assert.equal(forecast.sourceFile, "src/tools.ts");

  assert.equal(byName.get("send_alert")?.kind, "change");
  assert.equal(byName.get("update_settings")?.kind, "change");
  assert.ok(byName.get("lookup_user"));
  assert.equal(byName.get("ping_host")?.kind, "read");
  assert.ok(byName.get("list_items"));
  assert.ok(byName.get("list_items")?.inputSchema);
});

test("E2: compares source tools against liveTools and reports unavailableReasons", () => {
  const intake = makeIntake(
    [
      {
        relPath: "src/tools.ts",
        content: `
          defineTool({
            name: "get_forecast",
            kind: "query",
            requires: ["WEATHER_API_KEY"],
          });
          defineTool({
            name: "health_check",
            kind: "query",
          });
        `,
      },
    ],
    [],
  );

  const facts = extractFacts(intake, { liveTools: ["health_check", "extra_live_tool"] });
  assert.ok(facts.liveCheck);
  assert.deepEqual(facts.liveCheck.liveTools, ["health_check", "extra_live_tool"]);
  assert.ok(facts.liveCheck.matched.includes("health_check"));
  assert.ok(facts.liveCheck.sourceOnly.includes("get_forecast"));
  assert.ok(facts.liveCheck.liveOnly.includes("extra_live_tool"));
  assert.ok(Array.isArray(facts.liveCheck.unavailableReasons["get_forecast"]));
  assert.ok(facts.liveCheck.unavailableReasons["get_forecast"].length > 0);
});

test("E3: extracts address keys from location.hash, URLSearchParams, params.get, and enum maps", () => {
  const intake = makeIntake([
    {
      relPath: "src/url.ts",
      content: `
        const hashVal = location.hash.slice(1);
        const params = new URLSearchParams(window.location.search);
        const lat = params.get("lat") ?? "37.77";
        const URL_TO_STYLE = {
          dark: "dark-v10",
          light: "light-v10",
          satellite: "satellite-v9",
        };
      `,
    },
  ]);

  const facts = extractFacts(intake);
  assert.ok(facts.addressKeys.some((k) => k.source === "hash"));
  const latKey = facts.addressKeys.find((k) => k.key === "lat" && k.source === "search");
  assert.ok(latKey);
  const enumKey = facts.addressKeys.find((k) => k.enumValues && k.enumValues.includes("dark"));
  assert.ok(enumKey);
  assert.ok(enumKey.enumValues?.includes("light"));
  assert.ok(enumKey.enumValues?.includes("satellite"));
});

test("E4: extracts GET routes and ignores POST routes", () => {
  const intake = makeIntake([
    {
      relPath: "src/server.ts",
      content: `
        app.get("/api/items", handler);
        router.get("/api/users", handler);
        fastify.get("/api/health", handler);
        if (path === "/api/status" && method === "GET") {
          return ok();
        }
        app.post("/api/submit", handler);
      `,
    },
  ]);

  const facts = extractFacts(intake);
  const paths = facts.routes.map((r) => r.path);
  assert.ok(paths.includes("/api/items"));
  assert.ok(paths.includes("/api/users"));
  assert.ok(paths.includes("/api/health"));
  assert.ok(paths.includes("/api/status"));
  assert.equal(paths.includes("/api/submit"), false);
  for (const r of facts.routes) {
    assert.equal(r.method, "GET");
    assert.equal(r.sourceFile, "src/server.ts");
  }
});

test("E5: extracts client GET fetches and ignores POST fetches", () => {
  const intake = makeIntake([
    {
      relPath: "src/client.ts",
      content: `
        async function load() {
          const a = await fetch("/api/feed");
          const b = await fetch("/api/submit", { method: "POST", body: "{}" });
        }
      `,
    },
  ]);

  const facts = extractFacts(intake);
  const paths = facts.fetches.map((f) => f.path);
  assert.ok(paths.includes("/api/feed"));
  assert.equal(paths.includes("/api/submit"), false);
  assert.equal(facts.fetches[0]?.method, "GET");
  assert.equal(facts.fetches[0]?.sourceFile, "src/client.ts");
});

test("E6: extracts UI action registry entries", () => {
  const intake = makeIntake([
    {
      relPath: "src/actions.ts",
      content: `
        registerAction({ name: "zoom_in", description: "Zoom in on the map" });
        export const actions = [
          { name: "reset_view", description: "Reset camera to default" },
        ];
      `,
    },
  ]);

  const facts = extractFacts(intake);
  const byName = new Map(facts.uiActions.map((a) => [a.name, a]));
  assert.equal(byName.get("zoom_in")?.description, "Zoom in on the map");
  assert.equal(byName.get("zoom_in")?.sourceFile, "src/actions.ts");
  assert.equal(byName.get("reset_view")?.description, "Reset camera to default");
  assert.equal(byName.get("reset_view")?.sourceFile, "src/actions.ts");
});

test("E7: extracts README.md headings and feature list items", () => {
  const intake = makeIntake([
    {
      relPath: "README.md",
      kind: "doc",
      content: `# Weather App

## Features
- Live radar overlay
- 7-day forecast
* Severe weather alerts
`,
    },
  ]);

  const facts = extractFacts(intake);
  const featuresDoc = facts.docs.find((d) => d.heading === "Features");
  assert.ok(featuresDoc);
  assert.equal(featuresDoc.sourceFile, "README.md");
  assert.ok(featuresDoc.items.includes("Live radar overlay"));
  assert.ok(featuresDoc.items.includes("7-day forecast"));
  assert.ok(featuresDoc.items.includes("Severe weather alerts"));
});
