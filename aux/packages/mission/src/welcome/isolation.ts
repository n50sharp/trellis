// R33 card 5 (docs/spec/notes/r33-user-level-services.md): node isolation state & config persistence.
// Reads the resolved state from core.hello, writes the owner's choice to the user Trellis config file
// (<UserConfigDir>/trellis/isolation, read by trellisd serve --isolation default), and records it in the ledger.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CoreError } from "@trellis/aux-sdk";

export type IsolationState = "on" | "off" | "unavailable";
export type IsolationChoice = "auto" | "on" | "off";

export interface IsolationStatus {
  state: IsolationState;
  configured: IsolationChoice;
}

export interface IsolationSaveResult extends IsolationStatus {
  restart_required: boolean;
}

export interface IsolationController {
  get(): Promise<IsolationStatus>;
  set(mode: string, by: string): Promise<IsolationSaveResult>;
}

export interface IsolationControllerDeps {
  coreCall: <T = unknown>(method: string, params?: unknown) => Promise<T>;
  filePath?: string;
}

function userConfigDir(): string {
  if (process.platform === "win32") {
    return process.env.APPDATA?.trim() || path.join(os.homedir(), "AppData", "Roaming");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support");
  }
  return process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config");
}

export function defaultIsolationFile(): string {
  return path.join(userConfigDir(), "trellis", "isolation");
}

function readConfigured(filePath: string): IsolationChoice {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (raw === "on" || raw === "off" || raw === "auto") return raw;
  } catch {
    /* missing or unreadable -> auto */
  }
  return "auto";
}

function atomicWrite(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function createIsolationController(deps: IsolationControllerDeps): IsolationController {
  const filePath = deps.filePath ?? defaultIsolationFile();

  const get = async (): Promise<IsolationStatus> => {
    let rawState = "";
    try {
      const hello = (await deps.coreCall<{ isolation?: unknown }>("core.hello", {})) ?? {};
      if (typeof hello.isolation === "string") rawState = hello.isolation;
    } catch {
      /* core unavailable -> treat as unavailable */
    }
    const state: IsolationState = rawState === "on" ? "on" : rawState === "off" ? "off" : "unavailable";
    return { state, configured: readConfigured(filePath) };
  };

  const set = async (mode: string, by: string): Promise<IsolationSaveResult> => {
    const choice = typeof mode === "string" ? mode.trim().toLowerCase() : "";
    if (choice !== "on" && choice !== "off" && choice !== "auto") {
      throw new CoreError({ code: "E_BAD_REQUEST", message: `isolation ${JSON.stringify(mode)}: want auto, on or off` });
    }
    const cur = await get();
    if (choice === "on" && cur.state === "unavailable") {
      throw new CoreError({
        code: "E_CONFLICT",
        message: "the admin helper is not installed (install it once with admin to turn this on)",
      });
    }
    atomicWrite(filePath, `${choice}\n`);
    const reason =
      choice === "off"
        ? "isolation switched off by the owner"
        : choice === "on"
          ? "isolation switched on by the owner"
          : "isolation set to auto by the owner";
    await deps.coreCall("ledger.append", {
      events: [{ kind: "isolation.mode", sensitivity: "internal", payload: { mode: choice, reason, by } }],
    });
    return { state: cur.state, configured: choice, restart_required: true };
  };

  return { get, set };
}
