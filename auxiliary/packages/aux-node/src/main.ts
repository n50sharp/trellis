// CLI entrypoint for trellis-aux (`trellis-svc`): runs the core.v1 heartbeat service and aux.v1 local API.
// Specification references:
// - docs/spec/03-architecture.md section 3.1 (line 85, process table row: trellis-aux as trellis-svc)
// - docs/spec/03-architecture.md section 5.1 A1 (Local API and event stream)
// - specs/002-m1-one-node/spec.md scenarios 2 and 5 (launch as trellis-svc, READY, heartbeat resilience)
// - docs/spec/05-design.md section 2.1 & 2.2 (Transport, core.hello, health.ping)
// - schema/v1/aux-api.json (aux.v1 socket and agent bus)

import { Socket } from "node:net";
import { parseArgs } from "node:util";

import { CoreClient } from "@trellis/aux-sdk";

import { startAuxApiServer } from "./api.ts";
import type { AuxApiServerHandle } from "./api.ts";
import { nodeBackground } from "./background.ts";
import { loadAuxToml, resolveAuxConfigDir, type AuxToml } from "./config.ts";
import { DEFAULT_INTERVAL_MS, startNode, writeLogLine } from "./node.ts";
import { quietWhileStopping, socketFleetCore } from "./fleet.ts";
import { announceMinionPageUrl, wrapMissionsCoreWithPageUrls } from "./fleet_status.ts";
import { socketMissionsCore } from "./missions.ts";
import { startServices } from "./wire_services.ts";
import { connectAuxRpc, createAuxTurns, type AuxTurns } from "./wire_turns.ts";
import { joinFromFleetStatus, wireMinionPages } from "./wire_ui_minion.ts";
import { createAgentControl } from "./agent_control.ts";
import { startPanes } from "./panes.ts";
import { setNodeBrowserExt } from "./browser_ext.ts";
import { startMemMeter, type MemMeterHandle } from "./mem_meter.ts";
import { publishMinionPage } from "./tailnet.ts";

interface CliConfig {
  socket: string;
  intervalMs: number;
  auxSocket?: string;
  auxConfig?: string;
  auxState?: string;
}

// Pipes are asynchronous on Windows: exit only after BOTH stdout (READY) and
// stderr (last log lines) have flushed, so a fast fatal exit cannot drop READY.
function exitAfterStderrFlush(code: number): void {
  process.exitCode = code;
  let pending = 2;
  const done = (): void => {
    if (--pending === 0) process.exit(code);
  };
  process.stdout.write("", done);
  process.stderr.write("", done);
  // Fallback if a flush callback is delayed past the shutdown budget.
  setTimeout(() => process.exit(code), 250).unref();
}

function parseCliArgs(argv: string[]): CliConfig {
  const { values } = parseArgs({
    args: argv,
    options: {
      socket: { type: "string" },
      "interval-ms": { type: "string" },
      "aux-socket": { type: "string" },
      "aux-config": { type: "string" },
      "aux-state": { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });

  const rawSocket = values.socket ?? process.env.TRELLIS_CORE_SOCKET ?? "";
  const socket = rawSocket.trim();
  if (!socket) {
    throw new Error("missing core socket: pass --socket <path> or set TRELLIS_CORE_SOCKET");
  }

  let intervalMs = DEFAULT_INTERVAL_MS;
  if (values["interval-ms"] !== undefined) {
    const parsed = Number(values["interval-ms"]);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`invalid --interval-ms value: ${values["interval-ms"]}`);
    }
    intervalMs = parsed;
  }

  const auxSocket = values["aux-socket"]?.trim() || undefined;
  const auxConfig = values["aux-config"]?.trim() || undefined;
  const auxState = values["aux-state"]?.trim() || undefined;

  return { socket, intervalMs, auxSocket, auxConfig, auxState };
}

async function main(): Promise<void> {
  let config: CliConfig;
  try {
    config = parseCliArgs(process.argv.slice(2));
  } catch (err: unknown) {
    writeLogLine({
      level: "error",
      msg: "invalid arguments",
      error: err instanceof Error ? err.message : String(err),
      exit_code: 2,
    });
    exitAfterStderrFlush(2);
    return;
  }

  let shuttingDown = false;
  let fatalExited = false;

  // On Windows the core signals shutdown by closing our stdin pipe. Watch it only
  // when stdin really is a pipe: with stdin ignored (NUL) or a file it reads EOF at
  // once, which would stop the service before its first beat.
  const stdinLifeline =
    process.platform === "win32" && process.stdin instanceof Socket && !process.stdin.isTTY;

  let auxCoreClient: CoreClient | null = new CoreClient({ endpoint: config.socket });
  let auxApiServer: AuxApiServerHandle | null = null;
  let memMeter: MemMeterHandle | null = null;
  // Filled once startServices returns; the aux API reads it per client connection (fleet.tasks.*, mission.*).
  const serviceHandlers: { handlers: Record<string, (params: unknown) => Promise<unknown>> } = { handlers: {} };
  // Agent bus methods the services add (change.propose on a minion), filled once startServices returns.
  const busExtensions: { handlers: Record<string, (agent: string, params: unknown) => Promise<unknown>> } = { handlers: {} };
  const explicitAuxSocket = Boolean(config.auxSocket || process.env.TRELLIS_AUX_SOCKET?.trim());
  const explicitAuxState = Boolean(config.auxState || process.env.TRELLIS_AUX_STATE?.trim());

  let auxToml: AuxToml | undefined;
  try {
    auxToml = loadAuxToml(resolveAuxConfigDir(config.auxConfig));
    nodeBackground(auxToml);
    auxApiServer = await startAuxApiServer({
      extraHandlers: serviceHandlers,
      busExtensions,
      core: auxCoreClient,
      socketPath: config.auxSocket,
      configDir: config.auxConfig,
      stateDir: config.auxState,
    });
    writeLogLine({
      level: "info",
      msg: "aux.v1 server listening",
      socket: auxApiServer.socketPath,
      config_dir: auxApiServer.configDir,
      state_dir: auxApiServer.stateDir,
    });
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // When running unprivileged without an explicit TRELLIS_AUX_SOCKET (e.g. heartbeat-only tests),
    // do not abort startup if the default system socket/state directory is not writable.
    if (!explicitAuxSocket && !explicitAuxState && (code === "EACCES" || code === "EPERM" || code === "EROFS")) {
      writeLogLine({
        level: "warn",
        msg: "aux.v1 server skipped on default socket (permission denied)",
        error: err instanceof Error ? err.message : String(err),
      });
      await auxCoreClient.close();
      auxCoreClient = null;
    } else {
      writeLogLine({
        level: "error",
        msg: "failed to start aux.v1 server",
        error: err instanceof Error ? err.message : String(err),
        exit_code: 1,
      });
      await auxCoreClient.close();
      exitAfterStderrFlush(1);
      return;
    }
  }

  // Pane controller, live loop and canvas: errors go to the aux log (never dropped silently).
  // Agent control from Agent Chat: owner turns the pane gate consults, approvals the chat shows (agent_control.ts).
  const agentControl = createAgentControl();
  const panes = await startPanes({
    core: auxCoreClient,
    agentControl,
    // The add-on pairing file goes in the folder given with --aux-state (the aux API server resolved it)
    ...(auxApiServer?.stateDir ? { stateDir: auxApiServer.stateDir } : {}),
    // The pane and canvas sockets go beside the aux socket (skipped server: the default folder either way)
    ...(auxApiServer ? { auxSocketPath: auxApiServer.socketPath } : {}),
    onError: (err: unknown) =>
      writeLogLine({ level: "warn", msg: "panes", error: err instanceof Error ? err.message : String(err) }),
  });
  // The extension's attached tabs reach the overlord's pane_op list/screenshot even with no CDP controller
  setNodeBrowserExt(panes ? panes.browserExt : null);
  // Fleet + mission services with every handle used: runTurn and the minion agents port go through the local aux
  // socket (wire_turns.ts); the /mission/ routes live on the overlord canvas server (the front door proxies
  // /mission/ and /canvas/ to it). Handles: see wire_services.ts.
  const auxSocketForTurns = auxApiServer?.socketPath;
  // calls failing while aux itself shuts down (a restart stopped core first) are not worth a log line.
  const onServiceErr = quietWhileStopping(
    () => shuttingDown || fatalExited,
    (err: unknown): void =>
      writeLogLine({ level: "warn", msg: "fleet/missions", error: err instanceof Error ? err.message : String(err) }),
  );
  const onServiceErrFor = (msg: string) =>
    quietWhileStopping(
      () => shuttingDown || fatalExited,
      (err: unknown): void => writeLogLine({ level: "warn", msg, error: err instanceof Error ? err.message : String(err) }),
    );
  const wrappedMissionsCore = auxCoreClient
    ? wrapMissionsCoreWithPageUrls(socketMissionsCore(auxCoreClient, onServiceErr), {
        stateDir: auxApiServer?.stateDir,
      })
    : undefined;
  const services = await startServices({
    core: auxCoreClient,
    ...(wrappedMissionsCore ? { missionsCore: wrappedMissionsCore } : {}),
    configDir: auxApiServer?.configDir,
    auxToml,
    stateDir: auxApiServer?.stateDir,
    canvas: panes ? panes.canvas : null,
    paneController: panes ? panes.controller : null,
    browserExt: panes ? panes.browserExt : null,
    chatApprovals: agentControl.approvals,
    ownerTurns: agentControl.ownerTurns,
    onError: onServiceErr,
    connectTurns: async () => {
      if (!auxSocketForTurns) throw new Error("aux.v1 server is not running on this node");
      return createAuxTurns(await connectAuxRpc(auxSocketForTurns));
    },
  });

  serviceHandlers.handlers = services.handlers;
  busExtensions.handlers = services.busHandlers;

  memMeter = startMemMeter({ client: auxCoreClient });

  // Minion only: the owner's page at the machine itself, on 127.0.0.1 (default port 4480, aux.toml [minion_pages]).
  // In a Tailscale group, when Tailscale is present and not disabled, publish it on the tailnet and report page_url to
  // the overlord. In a group on a local network the page stays on this machine (docs/v1.5.0/ax20-tailscale-optional.md D7).
  let minionPages: { handle: { url: string; port: number }; close(): Promise<void> } | null = null;
  let pageAnnouncer: { close(): void } | null = null;
  const fleetHandle = services.fleet || null;
  if (fleetHandle && fleetHandle.role === "minion" && auxCoreClient && auxSocketForTurns) {
    let pageTurns: Promise<AuxTurns> | null = null;
    const pagePort = socketFleetCore(auxCoreClient, onServiceErrFor("minion pages"));
    minionPages = await wireMinionPages({
      port: pagePort,
      runner: fleetHandle.runner ?? null,
      control: agentControl,
      ...(panes ? { browserExt: panes.browserExt.http } : {}),
      ...(panes?.controller ? { panes: panes.controller as unknown as import("./wire_ui_minion.ts").LocalPaneController, coreEndpoint: auxCoreClient.endpoint } : {}),
      turns: () => (pageTurns ??= connectAuxRpc(auxSocketForTurns).then(createAuxTurns)),
      stateDir: auxApiServer?.stateDir,
      configDir: auxApiServer?.configDir,
      auxToml,
      onError: (err: unknown) =>
        writeLogLine({ level: "warn", msg: "minion pages", error: err instanceof Error ? err.message : String(err) }),
    });
    if (minionPages) {
      writeLogLine({ level: "info", msg: "minion pages listening", url: minionPages.handle.url });
      // publishMinionPage is what starts tailscale, so a local group never calls it. The page has no sign-in: while the
      // kind of the group is not known it is not published either.
      const kind = await joinFromFleetStatus(pagePort)().catch((err: unknown) => {
        writeLogLine({ level: "warn", msg: "minion page not published: fleet.status failed", error: err instanceof Error ? err.message : String(err) });
        return null;
      });
      const served =
        kind && kind.network !== "local"
          ? await publishMinionPage({
              port: minionPages.handle.port,
              configDir: auxApiServer?.configDir,
              auxToml,
              onWarn: (msg) => writeLogLine({ level: "warn", msg }),
            })
          : null;
      if (served?.url) {
        writeLogLine({ level: "info", msg: served.configured ? "minion pages on tailnet (configured)" : "minion pages on tailnet", url: served.url });
        const fleetPort = socketFleetCore(auxCoreClient, onServiceErrFor("minion page announce"));
        pageAnnouncer = await announceMinionPageUrl({
          url: served.url,
          call: (m, p) => fleetPort.call(m, p),
          onError: (err) =>
            writeLogLine({ level: "warn", msg: "minion page announce", error: err instanceof Error ? err.message : String(err) }),
        });
      }
    }
  }

  const cleanupListeners = (): void => {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    if (stdinLifeline) {
      process.stdin.removeListener("end", onStdinClose);
      process.stdin.removeListener("close", onStdinClose);
      process.stdin.pause();
    }
  };

  const closeAuxApi = async (): Promise<void> => {
    memMeter?.stop();
    memMeter = null;
    pageAnnouncer?.close();
    await minionPages?.close().catch(() => {});
    wrappedMissionsCore?.close();
    await services.close().catch(() => {});
    const srv = auxApiServer;
    auxApiServer = null;
    if (srv) {
      await srv.close().catch(() => {});
    }
    const cli = auxCoreClient;
    auxCoreClient = null;
    if (cli) {
      await cli.close().catch(() => {});
    }
  };

  const node = startNode({
    socket: config.socket,
    intervalMs: config.intervalMs,
    onReady: () => {
      process.stdout.write("READY\n");
    },
    onFatal: (info) => {
      if (shuttingDown || fatalExited) {
        return;
      }
      fatalExited = true;
      cleanupListeners();
      // The core pipe is gone, so closing our own servers can stall on it: exit anyway after a short
      // grace so the launcher restarts us instead of leaving a hung process.
      const forceExit = setTimeout(() => exitAfterStderrFlush(info.exitCode), 1500);
      forceExit.unref();
      void closeAuxApi().finally(() => {
        clearTimeout(forceExit);
        exitAfterStderrFlush(info.exitCode);
      });
    },
  });

  const shutdown = (reason: string): void => {
    if (shuttingDown || fatalExited) {
      return;
    }
    shuttingDown = true;
    cleanupListeners();
    writeLogLine({ level: "info", msg: "shutdown requested", reason });

    // Guarantee exit 0 within 2s even if an underlying handle stalls.
    const forceTimer = setTimeout(() => {
      process.exit(0);
    }, 1500);
    forceTimer.unref();

    void Promise.allSettled([node.stop(), closeAuxApi()]).finally(() => {
      clearTimeout(forceTimer);
      exitAfterStderrFlush(0);
    });
  };

  const onSigint = (): void => shutdown("SIGINT");
  const onSigterm = (): void => shutdown("SIGTERM");
  const onStdinClose = (): void => shutdown("stdin_closed");

  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);

  if (stdinLifeline) {
    process.stdin.resume();
    process.stdin.once("end", onStdinClose);
    process.stdin.once("close", onStdinClose);
  }

  process.on("uncaughtException", (err: Error) => {
    writeLogLine({
      level: "error",
      msg: "uncaught exception",
      error: err.message,
      exit_code: 1,
    });
    cleanupListeners();
    void closeAuxApi().finally(() => exitAfterStderrFlush(1));
  });

  process.on("unhandledRejection", (reason: unknown) => {
    writeLogLine({
      level: "error",
      msg: "unhandled rejection",
      error: reason instanceof Error ? reason.message : String(reason),
      exit_code: 1,
    });
    cleanupListeners();
    void closeAuxApi().finally(() => exitAfterStderrFlush(1));
  });
}

void main();
