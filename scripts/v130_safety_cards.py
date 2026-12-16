"""Kheira v1.3.0 safety fixes from K64: factory cards sf1 (pane: the gate never removes a sensitive ask; Save and Upload; batch)
and sf2 (the owner's-browser add-on path asks too).
Cheng 16 Dec (mission cards, owner rule): every sensitive action always asks.
Evidence: harness docs/v1.3.0/k64-card-safety-holes.md (K64, card t_8356e143), section 5 fixes 1-4. VERIFIED live on Ryzen and in a
code run: Delete / Buy / Send / Save / Upload ran unasked in Apprentice, Operator and Supervisor, on cards and on 1.2.10 steps.
Written by ChiefEngineer (card t_78ba027d). DRY RUN by default; nothing is created unless --create is given.
This file loads scripts/v130_chat_core_cards.py (-> v130_mc_cards.py -> v120_cards.py), appends sf1-sf2 and runs v120's check() over
ALL cards, so a file shared with an earlier card is chained by `after` (autolink) and never owned twice in one wave.
Probes behind the owns lists (scratch branches, never merged; tests on Ryzen only):
  3ccf7155 sf1 fixes as plain OR + the hole tests unskipped with Supervisor: pane, mission, aux-node, tools, browser-ext, fleet 0 fail.
  a1a48b54 sf2 spike, the add-on act classified and refused with no approve hook: browserext.test.ts 2, browser_ext.test.ts 1,
           panes.test.ts 2, wire_learn_repair_ext.test.ts 3 fail (plus one ENOTEMPTY temp-dir flake in missions_abilities).
Usage: python3 scripts/v130_safety_cards.py [--wave=N] [--only=key,key] [--md]   dry run (default: only the sf cards are listed)
       python3 scripts/v130_safety_cards.py --create --wave=N                     create ONE wave (orchestrator)
Order (one builder at a time; sf2 needs sf1's isSensitiveAct): 72 sf1 | 73 sf2.
"""
import builtins, importlib.util, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
_argv = list(sys.argv)
_spec = importlib.util.spec_from_file_location("v130cc", os.path.join(HERE, "v130_chat_core_cards.py"))
cc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cc)
v = cc.v
# v130_chat_core_cards.py lists only its own cards when no --only/--wave is given; this file lists the sf cards instead.
v.sys_argv0[:] = _argv
v.range = lambda a, b=None, *r: builtins.range(a, max(b, 90)) if b is not None and not r else builtins.range(a, b, *r) if b is not None else builtins.range(a)

P, MI, AN, LEARN, TNC, ACC, TR, TESTS1ST = v.P, v.MI, v.AN, v.LEARN, v.TNC, v.ACC, v.TR, v.TESTS1ST
PA = f"{P}/pane/src/"
TO = f"{P}/tools/src/"
DOC = ("docs/v1.3.0/k64-card-safety-holes.md in the harness repo "
       "(~/fleet-workspaces/trellis-harness/docs/v1.3.0/k64-card-safety-holes.md)")
SFB = ("Kheira v1.3.0 safety fix (Cheng 16 Dec: every sensitive action always asks). Find code with Trail first (trail ask / "
       "callers / skeleton, as shell commands). Tests first. Add a Trail learning. No deploy.")
SFRULE = ("\n\nSAFETY RULES (every sf card): the evidence is " + DOC + " section 5; the step 1 item is the contract. 'Sensitive' "
          "means what pane/src/driver/safety.ts isSensitiveAct says (sf1), nothing else: a Delete, Buy, Pay, Send, Accept-terms, Save, "
          "Upload or form submit by its target's words, and Enter that submits a non-search field. R73 STAYS: no new per-act ask for "
          "a plain click, a raw x/y click with no named target, a scroll or a read, in any mode. A deny never runs the act. Test "
          "globs: pane and mission run src/**/*.test.ts; aux-node and tools run flat src/*.test.ts. Plain words in every text the "
          "owner sees.")
COMMON_SF = v.COMMON_TN[:-len(v.TNRULE)] + SFRULE
RULE = "Cheng 16 Dec (owner rule, mission cards): every sensitive action always asks"


def SF(**c):
    c.setdefault("brief", SFB)
    c.setdefault("common", COMMON_SF)
    return TNC(**c)


SF_CARDS = [
 SF(key="sf1", who="t3-claude", pts=3, wave=72, after=[],
  title="v1.3.0 safety sf1: a Delete, Buy, Send, Save or Upload in a pane asks in every mode; the gate never drops that ask",
  owns=[PA + "driver/safety.ts", PA + "driver/safety.test.ts", PA + "driver/actions.ts", PA + "driver/mode_gate.test.ts",
        PA + "controller/act.ts", PA + "controller/act.test.ts", PA + "controller/owner_chat.test.ts",
        MI + "runner/card_sensitive.test.ts", LEARN],
  accept=ACC("pane", "mission", "aux-node"),
  steps=["Why: item K64 fixes 1, 2 and 3 (section 5). " + RULE + ". VERIFIED: the minion gate answers allow for every act "
         "(aux-node wire_trust_minion.ts ~L89, R73) and actions.ts ~L943 lets that allow replace the classifier's ask, so nothing "
         "asks; a plain Save and an Upload are not classed at all; one Operator batch Approve covers a Delete.",
         "safety.ts: export isSensitiveAct(c): risk APPROVAL and (reason starts with 'irreversible-' or reason is 'submission-key'). "
         "The other APPROVAL reasons (coordinate-click, coordinate-type-unknown-target, unknown-focus, activation-key, framed-focus, "
         "clipboard-paste, cross-origin-unsaved-content) are doubt asks R73 removed; they stay gate-only. Add a plain save to "
         "SUBMIT_FORM_RE (word save: 'Save' and 'Save changes' ask, 'Saved items' does not) and an upload rule (upload, attach a file, "
         "import, or a target whose input type is file), both class send (no schema change). "
         + TR("trail callers classifyAction", "trail skeleton aux/packages/pane/src/driver/safety.ts"),
         "actions.ts ~L943: needsApproval = (classifier APPROVAL and isSensitiveAct) or the gate says confirm: the gate adds asks, "
         "never removes a sensitive one; the draft branch is unchanged. act.ts ~L494: operator_batch_confirmed never turns an "
         "irreversible act's confirm into allow. The owner-chat allow (OWNER_CHAT_RULE) stays for the gate, so in the page chat a "
         "sensitive act asks too (visible change, by the owner rule). " + TR("trail callers setModeGate", "trail callers confirmBatch"),
         "card_sensitive.test.ts: delete GATE_HOLE, CLASSIFIER_HOLE, BATCH_HOLE and their skips; MODES gets supervisor (Supervisor). "
         "ChiefEngineer's probe (plain OR instead of isSensitiveAct, scratch 3ccf7155) passed every package on Ryzen with these "
         "tests unskipped: 30 cases asked once and deny pressed nothing. " + TESTS1ST],
  test="safety.test.ts: Save, Save changes, Upload, Attach a file, Import, a file input ask; Saved items is safe; isSensitiveAct "
       "true for irreversible-* and submission-key, false for coordinate-click and unknown-focus; mode_gate.test.ts: under a gate allow "
       "a Delete still asks, a plain click and a raw x/y click with no target run unasked; act.test.ts: an approved Operator batch "
       "asks again at each Delete; owner_chat.test.ts: a Delete in an owner chat turn asks, a plain click does not; card_sensitive "
       "unskipped with Supervisor",
  out="the add-on path (sf2); trust.ts mode table; wire_trust_minion.ts (stays allow, R73); any ask for plain clicks or reads."),
 SF(key="sf2", who="t3-claude", pts=5, wave=73, after=["sf1"],
  title="v1.3.0 safety sf2: on a tab of the owner's own browser (add-on) a Delete, Buy, Send, Save or Upload asks first",
  owns=[MI + "browserext/service.ts", MI + "browserext/service.test.ts", MI + "browserext/browserext.test.ts",
        AN + "browser_ext.ts", AN + "browser_ext.test.ts", AN + "panes.ts", AN + "panes.test.ts",
        AN + "wire_learn_repair_ext.test.ts", TO + "owner_ask.ts", TO + "owner_ask.test.ts", LEARN],
  accept=ACC("mission", "aux-node", "tools"),
  steps=["Why: item K64 fix 4 (section 5). " + RULE + ". VERIFIED live on Ryzen: with the add-on paired a mission page opens in "
         "the owner's Chrome (k12); a Supervisor step pressed Delete and Upload there unasked (service.ts act ~L1135 has no check).",
         "service.ts: per tab keep role and name per ref from the last snapshot (text lines as browser-ext formatElementLine writes "
         "them, [e7] button \"Delete\", plus refs[].role/name), set where sensitiveRefs is set, cleared on a page change. If the "
         "text lacks a ref's name, stop and say so (browser-ext is not owned). " + TR("trail callers sensitiveRefs"),
         "act(), before toExtAction, for click, type, select, key: classifyAction (import pane/src/driver/safety.ts as "
         "learn/ops_wire.ts imports pane; no copy) with the ref's role and name, text and submit, and for a bare key the tab's last "
         "typed or clicked ref; isSensitiveAct (sf1) decides. Sensitive -> await a new option approve(req: pane_id, agent_id, kind, "
         "label, class, origin, summary, signal) before the add-on gets it; deny or timeout -> approval_denied, result denied, "
         "nothing sent; no approve option -> refused (fail closed). A batch asks per sensitive step, stops at the first deny.",
         "Wire it like productionDesktop's approve (aux-node panes.ts ~L676): panes.ts passes approve into createBrowserExt (~L1190), "
         "built on askOwnerToRun (tools/src/owner_ask.ts) with call = coreApi.call, notice -> agentControl.onApprovalNotice with the "
         "ext pane id, watch -> agentControl.localDecisions.watch. owner_ask.ts: optional target fields on the request (pane_id, kind, "
         "class, origin, summary) used in the escalate args and the notice; the defaults stay terminal, so terminal and desktop asks "
         "are byte-identical. " + TR("trail callers askOwnerToRun", "trail callers createBrowserExt"),
         "ChiefEngineer's spike (scratch a1a48b54) failed exactly browserext.test.ts 2, browser_ext.test.ts K27, panes.test.ts 2, "
         "wire_learn_repair_ext.test.ts 3: give those rigs an approve that approves; titles unchanged. " + TESTS1ST],
  test="service.test.ts: button \"Delete\" asks, deny -> nothing sent, approve -> sent once; Save, Buy now, Upload ask; a link and "
       "\"Search\" do not; Enter after typing in a searchbox does not, in a \"Message\" box does; 2 Deletes in a batch ask twice; no "
       "approve -> refused; browser_ext.test.ts: the notice carries the ext pane id, a local decision ends it; owner_ask: terminal same",
  out="whether a mission page should open in the owner's browser at all (owner question); x/y clicks with no named target (R73)."),
]

v.CARDS += SF_CARDS
if not any(a.startswith(("--only=", "--wave=")) for a in v.sys_argv0):
    v.sys_argv0.append("--only=" + ",".join(c["key"] for c in SF_CARDS))

if __name__ == "__main__":
    v.main()
