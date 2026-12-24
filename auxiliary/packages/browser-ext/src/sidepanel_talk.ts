// Talk in the side panel's composer strip: the pages' own Talk controller (mission/static/talk-control.mjs, handed in as
// `createTalk`) drawn with the panel's elements. docs/v1.3.0/sidepanel-talk-design.md sections 2, 4, 5 (V13S).
import { MIC_DENIED, MIC_WAITING, ensureMicrophone, openTab } from "./mic_permission.ts";

interface TalkUi {
  state: string;
  text: string;
  error: boolean;
  talking: boolean;
  muted: boolean;
}

interface TalkController {
  readonly talking: boolean;
  toggle(): unknown;
  stop(): void;
  mute(): void;
  close(): void;
  speakReply(text: string): void;
  onReply(text: string): void;
  onAgentBusy(busy: boolean): void;
  loadStatus(): Promise<{ available: boolean; reason: string }>;
}

type TalkWindow = Pick<typeof globalThis, "fetch" | "navigator" | "speechSynthesis" | "SpeechSynthesisUtterance" | "addEventListener" | "open">;

interface TalkExtension {
  runtime: { getURL(path: string): string };
  tabs: { create(o: { url: string; active: boolean }): Promise<unknown> };
}

export function createPanelTalk(deps: {
  doc: Document;
  win: TalkWindow;
  extension: TalkExtension;
  createTalk(opts: {
    voiceOpts: { doc: Document; win: TalkWindow; wsUrl: string; assetsBase: string };
    fetchStatus(): Promise<Response>;
    submit(text: string): void;
    onUi(ui: TalkUi): void;
    beforeStart(): Promise<boolean>;
    synth: SpeechSynthesis;
    Utterance: typeof SpeechSynthesisUtterance;
  }): TalkController;
  submit(text: string): void;
}) {
  const { doc, win, extension } = deps;
  const $ = (id: string) => doc.getElementById(id)!;
  const btn = $("talk-btn");
  const muteBtn = $("talk-mute");
  const stateWord = $("talk-state");
  const hint = $("chat-hint");
  const note = $("talk-note");

  let origin: string | null = null;
  let ctrl: TalkController | null = null;
  let busy = false;
  /** Set while Talk waits for the microphone grant; aborting it ends the wait. */
  let micWait: AbortController | null = null;

  function setLabel(label: string): void {
    btn.title = label;
    btn.setAttribute("aria-label", label);
  }

  function showNote(tone: "amber" | "red" | null, text = ""): void {
    note.hidden = !tone;
    note.textContent = text;
    note.dataset.tone = tone ?? "";
  }

  function render(ui: TalkUi): void {
    const on = ui.talking || micWait !== null;
    btn.setAttribute("aria-pressed", String(on));
    btn.dataset.state = ui.state;
    setLabel(on ? "Stop talking" : "Talk");
    muteBtn.hidden = !ui.talking;
    muteBtn.setAttribute("aria-pressed", String(ui.muted));
    muteBtn.title = ui.muted ? "Unmute mic" : "Mute mic";
    muteBtn.setAttribute("aria-label", muteBtn.title);
    const word = ui.error ? "" : ui.text;
    stateWord.hidden = !word;
    stateWord.textContent = word;
    stateWord.title = word;
    stateWord.dataset.state = ui.state;
    hint.hidden = Boolean(word);
    if (ui.error) showNote("red", ui.text);
    else showNote(null);
  }

  const idle: TalkUi = { state: "off", text: "", error: false, talking: false, muted: false };

  async function beforeStart(): Promise<boolean> {
    const wait = (micWait = new AbortController());
    const result = await ensureMicrophone({
      nav: win.navigator,
      signal: wait.signal,
      open: () => openTab(extension.runtime.getURL("mic-permission.html"), extension, win),
      onWaiting: () => {
        render(idle);
        showNote("amber", MIC_WAITING);
      },
    });
    if (micWait === wait) micWait = null;
    if (result === "stopped") return false;
    render(result === "denied" ? { ...idle, state: "error", text: MIC_DENIED, error: true } : idle);
    return result === "granted";
  }

  function stop(): void {
    micWait?.abort();
    micWait = null;
    ctrl?.stop();
  }

  function hide(reason: string): void {
    btn.hidden = true;
    setLabel(reason);
  }

  async function hasVoiceFiles(): Promise<boolean> {
    try {
      return (await win.fetch(extension.runtime.getURL("voice/bundle.min.js"))).ok;
    } catch {
      return false;
    }
  }

  async function sync(nodeOrigin: string): Promise<void> {
    if (nodeOrigin === origin) return;
    stop();
    ctrl?.close();
    ctrl = null;
    busy = false;
    origin = nodeOrigin;
    render(idle);
    if (!origin) return hide("Connect to a node first.");
    hide("Voice is not available");
    const files = await hasVoiceFiles();
    if (origin !== nodeOrigin || ctrl) return; // the connection changed while we looked
    if (!files) return hide("This add-on build has no voice files.");
    const mine = (ctrl = deps.createTalk({
      voiceOpts: {
        doc,
        win,
        wsUrl: `${origin.replace(/^http/, "ws")}/mission/api/voice`,
        assetsBase: extension.runtime.getURL("voice"),
      },
      fetchStatus: () => win.fetch(`${nodeOrigin}/mission/api/voice/status`, { headers: { Accept: "application/json" } }),
      submit: deps.submit,
      onUi: render,
      beforeStart,
      synth: win.speechSynthesis,
      Utterance: win.SpeechSynthesisUtterance,
    }));
    const status = await mine.loadStatus();
    if (ctrl !== mine) return;
    if (!status.available) return hide(status.reason);
    btn.hidden = false;
    setLabel("Talk");
  }

  btn.addEventListener("click", () => {
    if (micWait) stop();
    else void ctrl?.toggle();
  });
  muteBtn.addEventListener("click", () => ctrl?.mute());
  doc.addEventListener?.("visibilitychange", () => {
    if (doc.visibilityState === "hidden") stop();
  });
  win.addEventListener?.("pagehide", stop);

  return {
    sync,
    stop,
    /** The chat waits for an answer (or stopped waiting): voice holds what is said meanwhile and shows Thinking. */
    setBusy(next: boolean): void {
      if (!ctrl || next === busy) return;
      busy = next;
      ctrl.onAgentBusy(next);
    },
    /** An answer landed ("" when the send failed). Only the answer to a spoken prompt is read aloud. */
    reply(text: string, spoken: boolean): void {
      if (!ctrl) return;
      if (text) ctrl.onReply(text);
      if (ctrl.talking) ctrl.speakReply(spoken ? text : "");
    },
  };
}
