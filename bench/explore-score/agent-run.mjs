// D108f (Kheira v1.0.7): the real explore session WITH the agent's own exploring turn, for the bench's --agent option.
// It runs the way the owner's "explore <app> for N minutes" runs on a Kheira node, with the node's own parts, not copies:
//   createLearnWiring (aux-node wire_learn.ts: the approval, the guard on every act, the recording, the sweep, the test runs)
//   + createExploreChat (mission assist/explore_chat.ts: the agent's turns, then Kheira's pass, then one test run per skill)
//   + the agent's own tools (pane_*, app_learn) over the same host classes the agent runtime uses (CorePaneHost / CoreAppLearnHost),
//   + a real model turn from pi-agent-core and pi-ai, the provider and model from the node's provider presets.
// Only two things are the bench's: the one pane (the browser tab it opened) and the owner's "approve" on the one approval card.
// The model key is used for the model calls only. It is never written to a result, a log or the agent's prompt, and every line
// this file logs goes through scrub().
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TokenMeter, pickModel, scrub } from "./agent-lib.mjs";
import { scorerSkill, wrapSweep } from "./explore-lib.mjs";
import { testCommands } from "./command-skill.mjs";

export const AGENT_ID = "kheira-bench";

const fileImport = (p) => import(pathToFileURL(p).href);

/** pi-agent-core and pi-ai are ESM packages that only name an "import" entry: load them by file, from where aux installed them. */
async function loadPi(auxRoot) {
  const nm = join(auxRoot, "agent-runtime", "node_modules", "@earendil-works");
  const core = join(nm, "pi-agent-core", "dist", "index.js");
  if (!existsSync(core)) throw new Error(`the agent's packages are not installed (${core} is missing): run pnpm install in auxiliary/ first`);
  const [{ Agent }, openai, anthropic] = await Promise.all([
    fileImport(core),
    fileImport(join(nm, "pi-ai", "dist", "api", "openai-completions.js")),
    fileImport(join(nm, "pi-ai", "dist", "api", "anthropic-messages.js")),
  ]);
  return { Agent, openaiStream: openai.stream, anthropicStream: anthropic.stream };
}

const textOf = (m) => (Array.isArray(m?.content) ? m.content.filter((c) => c?.type === "text").map((c) => c.text).join("") : typeof m?.content === "string" ? m.content : "");

/** the one pane of this run as the node's pane controller would answer the agent's pane.* calls (the part the node's panes.ts does) */
function fakeCore({ ctl, paneId, getPaneView, agentLearn, noteStep }) {
  const bad = (code, message) => Object.assign(new Error(message), { code });
  return {
    async call(method, p) {
      switch (method) {
        case "pane.list":
          return { panes: [getPaneView()] };
        case "pane.snapshot": {
          const pane = ctl.get(String(p.pane_id));
          if (!pane) throw bad("E_NOT_FOUND", `no open pane ${p.pane_id}`);
          const v = await pane.actor.driver.snapshot({ full: p.full === true });
          return { text: v.text, url: v.url };
        }
        case "pane.act": {
          const req = p.request ?? {};
          if (req.kind === "app_learn") {
            return agentLearn({ action: req.action, agent_id: String(p.agent_id), pane_id: String(p.pane_id), ...(typeof req.app_name === "string" && req.app_name ? { app_name: req.app_name } : {}) });
          }
          const pane = ctl.get(String(p.pane_id));
          if (!pane) throw bad("E_NOT_FOUND", `no open pane ${p.pane_id}`);
          const r = await pane.actor.act(req, { intent: typeof p.intent === "string" ? p.intent : "explore the app" });
          const step = noteStep();
          const ok = r?.ok === true;
          return {
            ok,
            step,
            kind: String(req.kind ?? ""),
            summary: r?.summary ?? (ok ? "done" : (r?.error?.message ?? "did not work")),
            ...(r?.result ? { result: String(r.result) } : {}),
            ...(r?.snapshot?.text ? { snapshot: { text: r.snapshot.text } } : {}),
            ...(r?.error ? { error: { code: String(r.error.code ?? "E_ACT"), message: String(r.error.message ?? "did not work") } } : {}),
          };
        }
        case "pane.lease":
          return { state: "agent", holder: String(p.agent_id) };
        case "pane.canvas_show":
          return { pane_id: String(p.pane_id), canvas: p.canvas ?? "main" };
        case "pane.open":
          // exploring stays in the app that is open (the node refuses the same for an explore session's agent)
          throw bad("E_FORBIDDEN", "the app to explore is already open: use pane_snapshot and pane_act on it");
        default:
          throw bad("E_NOT_FOUND", `unknown method ${method}`);
      }
    },
  };
}

/**
 * Runs one explore session with the agent. Returns { skills, closing, agent } (skills as the scorer reads them).
 * `pane` is { page, driver } of the browser tab the bench opened; `view()` reads the app's title/url the pane list shows.
 */
export async function runAgentExplore({ imp, auxRoot, pane, paneId, origin, url, minutes, outDir, key, tokenCap, provider, model, baseUrl, log: rawLog, title }) {
  const log = (m) => rawLog(scrub(String(m), key));
  const presets = (await imp("mission/src/welcome/providers.ts")).PROVIDER_PRESETS;
  const cfg = pickModel(presets, { provider, model });
  if (baseUrl) cfg.base_url = baseUrl; // a test can point the model calls at its own server
  const { Agent, openaiStream, anthropicStream } = await loadPi(auxRoot);
  const { createLearnWiring, nodeExploreSession, exploreSkillText, agentLearn } = await imp("aux-node/src/wire_learn.ts");
  const { createExploreChat } = await imp("mission/src/assist/explore_chat.ts");
  const { createRunApprovals } = await imp("mission/src/trust/run_approvals.ts");
  const { ASSIST_PERSONA } = await imp("aux-node/src/agent_profiles.ts");
  const { Registry } = await imp("tools/src/registry.ts");
  const { paneTools } = await imp("tools/src/pane.ts");
  const { appLearnTools } = await imp("tools/src/app_learn.ts");
  const { makeCtx } = await imp("tools/src/testutil.ts");
  const { CorePaneHost } = await imp("agent-runtime/src/pane-host.ts");
  const { toPiModel } = await imp("agent-runtime/src/types.ts");

  log(`the agent: ${cfg.provider} / ${cfg.model}, at most ${tokenCap} tokens`);
  const stateDir = join(outDir, "state");
  mkdirSync(stateDir, { recursive: true });
  delete process.env.TRELLIS_SHARED_SKILLS_DIR;

  // ---- the one pane, as the node's pane controller lists and drives it
  let steps = 0;
  const actor = {
    driver: pane.driver,
    act: async (request, opts) => pane.driver.act(request, { intent: opts?.intent ?? "explore the app" }),
  };
  const paneRow = () => ({ pane_id: paneId, title: title(), app: origin, url, agent_id: AGENT_ID, source: "owner_open_app", in_canvas: "main" });
  const ctl = {
    list: (agent) => (agent && agent !== AGENT_ID ? [] : [paneRow()]),
    get: (id) => (id === paneId ? { app: origin, actor, page: pane.page } : undefined),
  };

  const approvals = createRunApprovals();
  // the owner's "approve" on the one approval card (the bench is the owner here); anything else would wait for a person
  const approver = setInterval(() => {
    for (const card of approvals.pending()) {
      if (approvals.decide(card.id, "approve", "bench-owner")) log(`approved the one card: ${String(card.what).slice(0, 160)}`);
    }
  }, 200);
  const wiring = createLearnWiring({ controller: ctl, stateDir, append: async () => {}, settleMs: 400, approvals, mode: () => "advisor", machine: () => "bench", closePollMs: 2000, log: (l) => log(`learn: ${String(l).slice(0, 300)}`) });
  const rawPort = nodeExploreSession();
  // D110a: the exact number of features pressed (tried) and still waiting (untried), summed from what each sweep returns
  const { port, totals } = wrapSweep(rawPort);
  if (!wiring || !port) {
    clearInterval(approver);
    throw new Error("the node's learn wiring did not start");
  }

  // ---- the agent: the node's own pane host classes over a core that answers pane.* for the one pane
  const host = new CorePaneHost(fakeCore({ ctl, paneId, getPaneView: () => ({ ...paneRow(), lease: { state: "agent", holder: AGENT_ID } }), agentLearn, noteStep: () => ++steps }));
  const reg = new Registry();
  for (const t of paneTools(() => host)) reg.register(t);
  for (const t of appLearnTools(() => host.appLearn)) reg.register(t);
  const workspace = join(outDir, "agent-workspace");
  mkdirSync(workspace, { recursive: true });
  const toolCtx = makeCtx(workspace, { agentId: AGENT_ID, sessionId: "bench-chat" });
  const tools = await reg.toAgentTools(toolCtx, ["pane"]);
  log(`the agent's tools: ${tools.map((t) => t.name).join(", ")}`);

  const meter = new TokenMeter(tokenCap);
  const piModel = toPiModel({ id: cfg.model, provider: cfg.provider, api: cfg.api, egress_profile: cfg.provider, context_window: cfg.context_window, max_output: cfg.max_output, cost: cfg.cost, base_url: cfg.base_url, capabilities: ["text", "tools"] });
  const stream = cfg.api === "anthropic-messages" ? anthropicStream : openaiStream;
  const agent = new Agent({
    initialState: { systemPrompt: `${ASSIST_PERSONA}\nYou are an agent of Kheira running an exploring session: only the pane tools and app_learn are yours.`, model: piModel, tools, messages: [] },
    getApiKey: () => key,
    toolExecution: "sequential",
    streamFn: (m, context, options) => stream(piModel, context, { ...(options ?? {}), apiKey: key, maxRetries: 2 }),
  });
  const stats = { turns: 0, modelCalls: 0, toolCalls: 0, byTool: {}, errors: 0, firstError: "", okTurns: 0, capHit: false };
  agent.subscribe((ev) => {
    if (ev.type === "message_end" && ev.message?.role === "assistant") {
      stats.modelCalls++;
      meter.add(ev.message.usage);
      if (ev.message.stopReason === "error") {
        stats.errors++;
        if (!stats.firstError) stats.firstError = scrub(String(ev.message.errorMessage ?? "the model call failed"), key);
      }
      if (meter.exceeded && !stats.capHit) {
        stats.capHit = true;
        log(`FINDING: the agent used its token cap (${meter.total} of ${tokenCap}); it stops here and Kheira's own pass goes on without it`);
        agent.abort();
      }
    } else if (ev.type === "tool_execution_start") {
      stats.toolCalls++;
      stats.byTool[ev.toolName] = (stats.byTool[ev.toolName] ?? 0) + 1;
      const a = ev.args ?? {};
      log(`agent ${ev.toolName}${a.kind ? ` ${a.kind}` : a.action ? ` ${a.action}` : ""}${a.text ? ` "${String(a.text).slice(0, 40)}"` : a.skill_name ? ` "${String(a.skill_name).slice(0, 40)}"` : ""} (${meter.total} tokens so far)`);
    }
  });

  const capLine = `I stopped looking around myself: the run's token limit (${tokenCap}) is used.`;
  const turn = async ({ prompt }) => {
    if (meter.exceeded) return { text: capLine };
    await agent.waitForIdle();
    stats.turns++;
    const before = stats.errors;
    await agent.prompt(prompt);
    await agent.waitForIdle();
    const last = [...agent.state.messages].reverse().find((m) => m.role === "assistant");
    if (stats.errors > before && !stats.capHit) {
      // a failed model call (a wrong key, the provider down): the chat ends the agent's part plainly
      throw new Error(`the model call failed: ${stats.firstError || "no answer"}`);
    }
    stats.okTurns++;
    return { text: textOf(last).trim() };
  };

  const chat = createExploreChat({
    session: port,
    turn,
    // the hard stop of a round: wait until the run has really ended, else the next round's turn would find the agent still busy
    cancel: async () => {
      agent.abort();
      await agent.waitForIdle();
    },
    skillText: () => exploreSkillText(stateDir),
  });
  let closing = "";
  try {
    closing = (await chat({ text: `explore the app for ${minutes} minutes`, session_id: "bench-chat", canvasPane: paneId, agent: AGENT_ID })) ?? "";
  } finally {
    clearInterval(approver);
  }
  const all = await wiring.service.listWithData();
  // D108k: command skills are filed by what the app says about the command, and tested by calling it once (read-only only)
  const { toolClient, runToolWay } = await imp("mission/src/learn/tool_way.ts");
  const { cdpSeedProbe, cdpToolFetch } = await imp("pane/src/driver/seed_probe.ts");
  const { collectSeed } = await imp("mission/src/learn/seed.ts");
  const seed = await collectSeed(cdpSeedProbe(pane.page, origin), { now: Date.now }).catch((e) => {
    log(`could not read the app's command list (${String(e?.message ?? e).split("\n")[0]})`);
    return undefined;
  });
  const skills = await testCommands(all.map((s) => ({ skill: scorerSkill(s), data: s.data })), { seed, client: toolClient(origin, cdpToolFetch(pane.page, origin), { timeoutMs: 30_000 }), runTool: runToolWay, log });
  wiring.close();
  await reg.endSession(toolCtx.sessionId).catch(() => undefined);
  rmrf(workspace);
  if (stats.okTurns === 0) throw new Error(`the agent could not run: ${stats.firstError || scrub(closing, key).split("\n").slice(0, 3).join(" ") || "no turn finished"}`);
  return {
    skills,
    tried: totals.tried,
    untried: totals.untried,
    closing: scrub(closing, key),
    agent: { provider: cfg.provider, model: cfg.model, api: cfg.api, tokens: meter.summary(), turns: stats.turns, modelCalls: stats.modelCalls, toolCalls: stats.toolCalls, byTool: stats.byTool, modelErrors: stats.errors, steps },
  };
}

function rmrf(p) {
  try {
    rmSync(p, { recursive: true, force: true });
  } catch {
    // best effort
  }
}
