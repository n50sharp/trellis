---
title: "Chat history is one small file per chat, and plain-words replies are taken as they are"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_4ecba422
cost: { minutes: 13, tokens: 195648 }
id: l-c9e21cbe
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/assist_store_r200.test.ts
  - aux/packages/mission/src/assist/assist_store_atomic.test.ts
  - aux/packages/mission/src/assist/assist.test.ts
---

Decided (R200 F8+F9, card t_4ecba422): (1) mission/src/assist/assist.ts keeps each chat session in <aux state>/assist-chats/chat-<id>.json = {session_id, messages}; AssistStore is now readChat(sid)/writeChat(sid, list), and createAssist's load(sid)/save(sid, list)/saveKeep(sid, list) touch only that chat. Before, one assist.json (409 KB on Ryzen) was read and rewritten whole twice per turn. Writes still go through aux-sdk atomicWriteJson with assistWriteOpts, so the R162 EPERM retry and in-place fallback are unchanged. (2) File names: chatFileName keeps [a-z0-9_-] and turns every other character, capitals included, into %hex of its UTF-8 bytes, because Windows names ignore case ('Chat-X' and 'chat-x' must not share a file) and ids come from the page. The 'chat-' prefix avoids reserved names like aux/con/nul; long ids end in a sha256 suffix. (3) moveLegacyAssistHistory(stateDir) moves an old assist.json once: it merges each chat by msg_id (mergeChat, old messages first), then renames the old file to assist.json.bak (assist.json.<ms>.bak if a .bak exists). It is idempotent, so a move cut short or an assist.json written again by an older version is merged without doubles. It runs at the start of every fileStore read/write and of postMissionChatLine, at the cost of one stat once the file is gone. The in-flight promise is registered before the first await, so concurrent readers share one move. (4) readAssistChatsSync(stateDir) is the one whole-history reader (sync because plan/parse.ts ownerNotes is sync); aux-node/src/missions.ts R171 ownerNotes uses it. It also reads an assist.json nobody has moved yet and never writes. (5) F8: plainWordsReply(screen, raw). On operate/browser, a first reply with no '{' and at least one letter becomes {say: words, patch: null} with no pane action and no retryPrompt call. A reply that contains '{' but breaks still gets the one retry, as do other screens (their form patch needs JSON) and the hand-off/pane follow-up loops. Ruled out: a JSONL append log per chat (Hermes session_rescue.py appends), because the chat is trimmed to KEEP=100 and shown whole, so a whole small JSON file replaced atomically is simpler and is what readers already expect. Also ruled out keeping the old whole-map store API with a lazy view, because every call site used data[sid] only. Watch out: anything new that reads chat history must use readAssistChatsSync or fileStore, never assist.json; tests look for temp files with readdirSync(dir, {recursive: true}) because the chat files are in a sub-folder.
