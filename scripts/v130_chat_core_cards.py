"""Kheira v1.3.0 one chat core: factory cards cc1-cc7 (the Overlord chat runs on the minion page chat's turn code).
Cheng 16 Dec (verbatim): "Can the overlord use the same set of code, it not maintainable with this approach. Can make the overlord
code similar to minion first."
Evidence and design: harness docs/v1.3.0/k62-overlord-vs-minion.md (K62, card t_ba7641cb), sections 3 (causes) and 5 (design).
Written by ChiefEngineer. DRY RUN by default; nothing is created unless --create is given.
This file loads scripts/v130_mc_cards.py (which loads scripts/v120_cards.py, the v1.3.0 list, and adds mc1-mc9), appends cc1-cc7 and
runs v120's check() over ALL cards, so a file shared with a v13 or mc card is chained by `after` and never owned twice in one wave.
Usage: python3 scripts/v130_chat_core_cards.py [--wave=N] [--only=key,key] [--md]   dry run (default: only the cc cards are listed)
       python3 scripts/v130_chat_core_cards.py --create --wave=N                     create ONE wave (orchestrator)
Order (at most 2 builders at a time): 67 cc1, cc2 | 68 cc3, cc4 | 69 cc5 | 70 cc6 | 71 cc7.
The Ryzen live re-measure (K62 harness, docs/v1.3.0/k62/odriver.py) after the install is the orchestrator's, not a factory card.
"""
import builtins, importlib.util, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
_argv = list(sys.argv)
_spec = importlib.util.spec_from_file_location("v130mc", os.path.join(HERE, "v130_mc_cards.py"))
mc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mc)
v = mc.v
# v130_mc_cards.py lists only its own cards when no --only/--wave is given; this file lists the cc cards instead.
v.sys_argv0[:] = _argv
v.range = lambda a, b=None, *r: builtins.range(a, max(b, 80)) if b is not None and not r else builtins.range(a, b, *r) if b is not None else builtins.range(a)

P, MI, AN, LEARN, TNC, ACC, TR, TESTS1ST = v.P, v.MI, v.AN, v.LEARN, v.TNC, v.ACC, v.TR, v.TESTS1ST
TO = f"{P}/tools/src/"
DOC = ("docs/v1.3.0/k62-overlord-vs-minion.md in the harness repo "
       "(~/fleet-workspaces/trellis-harness/docs/v1.3.0/k62-overlord-vs-minion.md)")
CCB = ("Kheira v1.3.0 one chat core (Cheng 16 Dec: the Overlord chat must run on the same code as the minion page chat). Find code "
       "with Trail first (trail ask / callers / skeleton, as shell commands). Tests first. Add a Trail learning. No deploy.")
CCRULE = ("\n\nCHAT-CORE RULES (every cc card): the design is " + DOC + " section 5; the step 1 item is the contract. THE MINION PAGE "
          "CHAT NEVER CHANGES: every wire_ui_minion / minion_pages / minionui test and the cc1 pin tests stay green with unchanged "
          "titles after your card. The overlord keeps only what is its own: its system prompt text, its tools (pane + the fleet "
          "hand-off), the choice of machine (Talk to), the mission words answered in code, its chat files. Move code, never copy it: "
          "when a body moves, the old one is deleted in the same commit. Quote `wc -l` of the owned product files before/after. Test "
          "globs: aux-node and tools run flat src/*.test.ts; mission runs src/**/*.test.ts. Plain words in every text the owner sees.")
COMMON_CC = v.COMMON_TN[:-len(v.TNRULE)] + CCRULE
Q = "Cheng 16 Dec verbatim: 'Can make the overlord code similar to minion first.'"
PIN_AN = AN + "chat_core_pin.test.ts"
PIN_MI = MI + "assist/chat_core_pin.test.ts"
CT = MI + "chat/chat_turn.ts"


def CC(**c):
    c.setdefault("brief", CCB)
    c.setdefault("common", COMMON_CC)
    return TNC(**c)


CC_CARDS = [
 CC(key="cc1", who="t3-claude", pts=3, wave=67, after=[],
  title="v1.3.0 chat core: pin today's behaviour of BOTH chats (minion page chat and Overlord chat) in tests, no code change",
  owns=[PIN_AN, PIN_MI, LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["Why: item CC1, design 5.3 (tests first, then move, then delete). " + Q + " K62 sections 1-3 name every behaviour.",
         "aux-node chat_core_pin.test.ts on createMinionChat with a fake AuxTurns: a turn whose events carry 2 pane tool calls gives "
         "live step lines (GET history steps) and a reply with the name prefix and the 'What I did:' list from the owner-turn "
         "reports; a turn that ends stop_reason error or throws gives the one closing line 'The model stopped answering (...)' (K31/K35) "
         "and releases the chat's tab holds; the evidence note comes from the reports; two messages queue in order. "
         + TR("trail callers createMinionChat", "trail callers reportLines"),
         "mission assist/chat_core_pin.test.ts on createAssist (screen operate and browser) with a fake runTurn: today's JSON reply "
         "{say, pane_act} runs paneAct and appends 'Done: <kind> on <node>.' lines; an unreadable reply is asked once more "
         "(retryPrompt); a take_work answer hands off and waits; a runTurn that rejects surfaces as an error; native tool events give "
         "step lines through the overlord wiring only (note it: createAssist alone has none). Mark each test PIN-MINION or "
         "PIN-OVERLORD in its title so cc6/cc7 know which ones they may change.",
         "Only new test files; no product file changes. " + TESTS1ST.replace("each failing before the change", "each PASSING on today's code")],
  test="the two pin files pass on main as it is; no product file in the diff",
  out="any fix; the overlord's speed (cc2); the page."),
 CC(key="cc2", who="t3-agy", pts=2, wave=67, after=[],
  title="v1.3.0 chat core: the overlord names its chat agent like the minion does, no full agent.list read on every turn",
  owns=[AN + "wire_turns.ts", AN + "wire_turns.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item CC2 (K62 difference D1, VERIFIED: every Overlord chat turn spends 6-27 s in agent_list_ms; agent.list reads and "
         "decrypts every user/assistant message of the ledger, 6,155 events / 48.8 MB on Ryzen, sessions.ts countSessionsByAgent). "
         "The minion turn names its agent once (wire_ui_minion.ts agent(): [fleet] agent).",
         "overlordRunTurn (wire_turns.ts ~L295-404): keep the agent names it learned until a turn fails with 'does not exist' "
         "(listAgents.forget() already exists), instead of the 10 s cache (AGENT_LIST_CACHE_MS); same for the warm hook. No other "
         "caller of agent.list changes. " + TR("trail callers overlordRunTurn", "trail skeleton aux/packages/aux-node/src/wire_turns.ts"),
         "Measure: the 'assist timing' log line's agent_list_ms is 0 on the 2nd and later turns (fake turns count listAgents calls).",
         TESTS1ST],
  test="wire_turns.test.ts: 3 assist turns 30 s apart (fake clock) call listAgents once; a 'does not exist' turn lists again once and "
       "still answers ASSIST_NOT_READY as today",
  out="countSessionsByAgent itself (the agents page still needs counts); the minion."),
 CC(key="cc3", who="t3-claude", pts=4, wave=68, after=["cc1"],
  title="v1.3.0 chat core: move the minion page chat's turn into mission chat/chat_turn.ts; the minion uses it, same behaviour",
  owns=[CT, MI + "chat/chat_turn.test.ts", AN + "wire_ui_minion.ts", AN + "wire_ui_minion.test.ts", AN + "agent_control.ts",
        AN + "agent_control.test.ts", AN + "minion_pages.ts", AN + "minion_pages.test.ts", LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["Why: item CC3, design 5.2 (the shared core is the minion's turn, moved, not a third copy). " + Q,
         "Move from wire_ui_minion.ts createMinionChat into chat_turn.ts createChatTurn(ports): the owner turn (ownerTurns.begin, "
         "turns.turn with the step observer, the closing line on error with its reason and the hold release, cleanReply, name prefix, "
         "'What I did' from reportLines, evidenceNote over the reports, the add-on update notice) as askInner L855-888 and ownerTurn "
         "L741-763 do it now. Ports are plain interfaces (turn, cancel, ownerTurns, releaseHolds, agentName, taskContext); reportLines "
         "moves from agent_control.ts into chat_turn.ts and agent_control.ts imports it (one body).",
         "createMinionChat keeps its queue, session file (K45), explore/source/canvas words and commands, and calls createChatTurn. "
         + TR("trail skeleton aux/packages/aux-node/src/wire_ui_minion.ts", "trail callers withTaskContext"), TESTS1ST],
  test="chat_turn.test.ts covers the moved turn with fakes; cc1 PIN-MINION tests and every wire_ui_minion test pass unchanged; "
       "wire_ui_minion.ts is shorter by the moved lines",
  out="the overlord (cc5, cc6); the reply's look (v13l)."),
 CC(key="cc4", who="t3-claude", pts=4, wave=68, after=["cc1"],
  title="v1.3.0 chat core: hand-off to a machine (take_work) as a real tool of the overlord chat agent; JSON way still works",
  owns=[TO + "fleet_work.ts", TO + "fleet_work.test.ts", TO + "index.ts", AN + "agent_profiles.ts", AN + "agent_profiles.test.ts",
        AN + "wire_services.ts", AN + "wire_ui_overlord.ts", AN + "wire_ui_overlord.test.ts", LEARN],
  accept=ACC("tools", "aux-node"),
  steps=["Why: item CC4, design 5.4: the overlord's own tool. Today take_work exists only as a JSON field the assist loop reads "
         "(agent_profiles.ts HANDOFF_HELP, assist.ts handOff), so the overlord cannot use a native tool turn like the minion's.",
         "tools/src/fleet_work.ts: toolset 'fleet', tool take_work {machine, instruction, steps[]} that calls a node bus method "
         "(same wire as execApprovalBusHandlers in agent_control.ts: agent -> node) and returns the machine agent's full answer, or "
         "the plain refusal. The node side calls the SAME hand-off code the assist uses today (move it out of assist.ts only if cc6 "
         "needs it; here call it through the deps wire_ui_overlord.ts already has). " + TR("trail callers execApprovalBusHandlers",
         "trail callers handOff", "trail ask 'take_work hand off machine wait answer'"),
         "agent_profiles.ts: overlord-assist gets the 'fleet' toolset (ensureOverlordAgentProfiles rewrites the toml; worker and "
         "minion profiles never get it). The JSON take_work still works until cc7.", TESTS1ST],
  test="fleet_work.test.ts: the tool calls the bus with the args and returns the answer; an unknown machine is a plain refusal; "
       "agent_profiles.test.ts: overlord-assist.toml has fleet, worker.toml does not; cc1 pins pass",
  out="removing the JSON hand-off (cc7); missions' own fan-out (mc5)."),
 CC(key="cc5", who="t3-claude", pts=3, wave=69, after=["cc3", "cc4"],
  title="v1.3.0 chat core: the overlord chat's turn passes stop_reason and owner-turn reports through, like the minion's",
  owns=[AN + "wire_ui_overlord.ts", AN + "wire_ui_overlord.test.ts", MI + "assist/assist.ts", MI + "assist/assist.test.ts", LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["Why: item CC5 (K62 D4/D5, VERIFIED in code: wire_ui_overlord.ts L841 keeps only `.text`, so an error turn's stop_reason is "
         "lost; the overlord never calls ownerTurns.begin, so its native pane actions are not the owner's and give no report lines).",
         "AssistRunTurn returns {text, stop_reason} (assist.ts L73 type; every caller updated); wire_ui_overlord.ts wraps each helper "
         "turn in the node's ownerTurns.begin(agent) (main.ts passes agentControl to the overlord wiring as it does for minion "
         "pages) and hands the reports back with the answer. assist.ts still answers as today; the reports are only carried. "
         + TR("trail callers createAssist", "trail callers observeChatEvents"), TESTS1ST],
  test="wire_ui_overlord.test.ts: a fake turn with stop_reason error reaches assist as error; a native pane act during a helper turn "
       "is counted as the owner's (no approval card in trust mode) and its report is returned; cc1 pins pass",
  out="changing the reply (cc6)."),
 CC(key="cc6", who="t3-claude", pts=5, wave=70, after=["cc5"],
  title="v1.3.0 chat core: the Overlord chat's operate and browser screens run on chat_turn (native tools, steps, closing line)",
  owns=[MI + "assist/assist.ts", MI + "assist/assist.test.ts", MI + "assist/prompts.ts", MI + "assist/prompts.test.ts",
        MI + "assist/assist_stream_r200.test.ts", PIN_MI, CT, MI + "chat/chat_turn.test.ts", AN + "agent_profiles.ts",
        AN + "agent_profiles.test.ts", LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["Why: item CC6, design 5.2/5.5 (K62 D2/D3/D6: the JSON pane loop is one model call per step with the whole prompt sent "
         "again, 8.7-37 KB, and shows no step lines; the owner's 'go to singapore' took 141 s in 7 calls). " + Q,
         "answer() for screen operate and browser calls createChatTurn: the prompt (assistPrompt) becomes the turn's context note "
         "WITHOUT the JSON answer shape; pane steps are the agent's pane tools; hand-off is the take_work tool (cc4); the reply gets "
         "steps, 'What I did', the closing line on error and evidenceNote over the reports. Keep: codedAnswer, in-code machine/explore/"
         "source paths, Talk to, chat files, /stop /steer /btw, partial streaming of plain text. Screens mission and team keep the "
         "JSON form patch. agent_profiles.ts: PANE_HELP for overlord-assist says use the pane tools (it says 'never call a tool').",
         "PIN-OVERLORD tests of the JSON pane loop are rewritten to the new lines; PIN-MINION untouched. Measure: the orchestrator "
         "reruns k62/odriver.py on Ryzen after install (same request, steps > 0, one agent turn per request). " + TESTS1ST],
  test="assist tests: a pane request on operate makes ONE runTurn with native tool events, the reply carries steps and 'What I did', "
       "an error turn gives the closing line, a take_work tool call waits for the machine answer; mission/team screens unchanged",
  out="deleting the dead JSON code (cc7); the page look (v13l)."),
 CC(key="cc7", who="t3-agy", pts=3, wave=71, after=["cc6"],
  title="v1.3.0 chat core: delete the overlord's JSON pane loop, its prompts and the JSON hand-off; same behaviour, less code",
  owns=[MI + "assist/assist.ts", MI + "assist/assist.test.ts", MI + "assist/prompts.ts", MI + "assist/prompts.test.ts",
        MI + "assist/partial_json.ts", MI + "assist/partial_json.test.ts", AN + "agent_profiles.ts", AN + "agent_profiles.test.ts",
        LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["Why: item CC7, design 5.3 (delete the duplicate once nothing calls it).",
         "Delete what cc6 left without a caller: the pane_act loop and MAX_PANE_STEPS, followUpPrompt, handoffPrompt, the pane part of "
         "retryPrompt, the fresh-snapshot 'Checked:' step, readPartialReply's pane/acts parts, the JSON take_work parse and "
         "HANDOFF_HELP's JSON shape (the tool's description says it now). " + TR("trail callers followUpPrompt", "trail dead aux/packages/mission/src/assist"),
         "Keep everything mission/team screens use. Quote wc -l of assist.ts, prompts.ts, partial_json.ts, agent_profiles.ts "
         "before/after. " + TESTS1ST.replace("each failing before the change", "the same test titles pass before and after except "
                                             "the deleted JSON-loop ones (list them)")],
  test="same sorted test-title list before/after minus the listed JSON-loop tests; cc1 PIN-MINION and the rewritten PIN-OVERLORD pass",
  out="the chat files store and the minion's ledger store (two stores stay; see design 5.6)."),
]

v.CARDS += CC_CARDS
if not any(a.startswith(("--only=", "--wave=")) for a in v.sys_argv0):
    v.sys_argv0.append("--only=" + ",".join(c["key"] for c in CC_CARDS))

if __name__ == "__main__":
    v.main()
