"""v0.11.2 add-on card R90 (Cheng 1 Dec: "yes drop" - drop the unused Kokoro speaking model from the voice pack;
spoken replies already use the browser's own voice).

Usage: python3 scripts/v0112_r90_card.py            (dry run: checks the body parses)
       python3 scripts/v0112_r90_card.py --create   (creates the card ready, subscribes topic 27249)
"""
import importlib.util, json, os, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATE = "--create" in sys.argv
spec = importlib.util.spec_from_file_location("v0112", os.path.join(REPO, "scripts/v0112_cards.py"))
argv = sys.argv; sys.argv = ["x"]; v = importlib.util.module_from_spec(spec); spec.loader.exec_module(v); sys.argv = argv
P = "aux/packages"
VO = f"{P}/mission/src/voice"

CARD = dict(key="nokokoro", who="t3-claude", after=[],
 title="R90 (v0.11.2): the voice pack drops the unused Kokoro speaking model; voice runs listen-only on the node (183 MB smaller)",
 owns=[f"{VO}/assets.ts", f"{VO}/engine.ts", f"{VO}/engine_worker.ts", f"{VO}/server.ts", f"{VO}/server.test.ts",
       f"{VO}/notices.test.ts", f"{VO}/engine.test.ts", f"{VO}/fake_engine.ts", f"{VO}/protocol.ts", f"{VO}/assets.test.ts", f"{VO}/r90.test.ts", "scripts/fetch-voice.sh",
       "scripts/voice-pack.sh", "scripts/voice-bench.mjs", "THIRD_PARTY_NOTICES.md", "docs/voice.md", ".trail/learnings/**"],
 accept=v.MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
 steps=["Owner's words (CHANGELOG R90): 'yes drop' - after choosing the browser voice for spoken replies (R77 decision), drop the unused "
        "Kokoro text-to-speech model from the voice pack. Measured: the pack is ~440 MB unpacked, of which tts/ (Kokoro) is 183 MB.",
        "assets.ts VOICE_FILES: remove the Kokoro entry (tts/kokoro-int8-multi-lang-v1_0). scripts/fetch-voice.sh and scripts/voice-pack.sh then no "
        "longer fetch or pack it. Keep every other pinned file and its size + SHA-256 unchanged.",
        "engine.ts / engine_worker.ts: the engine is ready with SenseVoice (speech-to-text) alone. The 'all pack files present' check no longer needs "
        "Kokoro; the worker no longer builds an OfflineTts. engine.tts is gone or answers a plain 'not available' error. server.ts status() and the "
        "'ready' frame report tts:false and stt:true when the pack is present; a 'say' frame answers a plain error (E_UNAVAILABLE 'spoken replies use "
        "the browser voice') and never crashes the socket. The browser side is unchanged (it already uses speechSynthesis).",
        "scripts/voice-bench.mjs: skip the text-to-speech part (report stt only).",
        "THIRD_PARTY_NOTICES.md: remove the Kokoro-82M section (it is no longer shipped); notices.test.ts keeps VOICE_FILES and notices in sync. "
        "docs/voice.md: drop the line saying the pack includes the unused Kokoro model.",
        "Leave the research docs and CHANGELOG history as they are."],
 test="VOICE_FILES has no tts/ entry; a pack folder with only the remaining files makes the engine ready with stt:true, tts:false; "
      "GET /mission/api/voice/status says available:true, tts:false; a 'say' frame gets E_UNAVAILABLE and the socket stays open; "
      "notices.test.ts passes without a Kokoro section.",
 out="browser voice code (static/voice.mjs, assist-panel.mjs); the release install scripts; STT models.")


def main():
    rc = v.m.run_card_mod()
    b = v.body(CARD); o, a = rc.parse_card_fields(b)
    assert o and a.endswith("accept-ok")
    if not CREATE:
        print(CARD["key"], CARD["who"], len(o), "owns"); return
    cmd = ["hermes", "kanban", "--board", "trellis-harness", "create", CARD["title"][:118], "--assignee", CARD["who"],
           "--workspace", "dir:" + REPO, "--body", b, "--json"]
    p = subprocess.run(cmd, capture_output=True, text=True)
    tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]
    s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram", "--chat-id=" + os.environ["KHEIRA_TG_CHAT"],
                        "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group", "--delivery-mode", "notify+wake", tid],
                       capture_output=True).returncode
    print(CARD["key"], tid, CARD["who"], "ready", "sub", s)


if __name__ == "__main__":
    main()
