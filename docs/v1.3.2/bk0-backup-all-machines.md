# bk0: backup for the Overlord AND every minion: what, where, restore path (v1.3.2, design, OWNER DECIDES)

Author: ChiefEngineer (t_deb3d89c). Reviewer: Reach. No product code changed. Item 9. Code read on main `0aae6609`.

## 1. Question

Cheng, 17 Dec (verbatim): "the backup should not be just for overlord but for both overlord and minion".

So: on every machine, what must be saved because it cannot be rebuilt, where does the copy live, who can open it, and in
what order does a machine come back. Short answer of this design: every machine backs itself up to its own disk with the
same code (option A), the copy is sealed to ONE owner key that lives off every machine, and the Overlord lists each
machine's last backup from events it already receives. Three gaps in today's T174 code must be closed first, or a
restore loses data or stops the fleet syncing (Evidence 9 to 12).

Card body vs design section: the design section (`v132-design.md:135-139`) says the Overlord "starts restores". This
body says the same in option A. I do NOT recommend a remote restore (Verdict, point 3). The body wins on scope; I say why
it loses on the merits.

## Evidence

Every line says VERIFIED (I read the code, or a read-only listing on Ryzen returned it today) or GUESS.

### What the backup code does today (T174, merged)

1. VERIFIED. `backup.Run` copies `ledger.db` and `registry.db` with `VACUUM INTO` (`core/internal/backup/backup.go:216-231`),
   `realm/realm_id` + `realm/epoch` (`:232-237`), seals `realm/realm.key` to the owner public key (`:243-257`), and copies
   `<state>/blobs`, `<state>/policy` and the aux config dir (`:258-262`). Then it re-hashes every file and runs
   `PRAGMA integrity_check` (`Verify`, `:337-365`), keeps the newest 7 `trellis-backup-*` dirs (`prune`, `:367-380`) and
   appends `backup_run` (`:159-169`, `:173-193`).
2. VERIFIED. Only the realm key is encrypted. The databases, blobs, policy and aux config are plain copies
   (`backup.go:228`, `:259`). The ledger itself has no encryption call: `grep encrypt|Seal|aead core/internal/ledger/*.go`
   finds only the column comment `ledger.go:50`, and `restore.go:168-180` parses `payload_ct` as plain JSON.
3. VERIFIED. Target is the request, else `<state parent>/backup.json` "target", else `<state parent>/backup`
   (`backup.go:85-98`). Owner key: `trellisd backup init-key --out <file>` makes a NEW X25519 key pair and writes the
   public half to `<state>/backup/owner.pub` (`backup.go:100-123`). With no `owner.pub` every run fails with
   `NoKeyMsg` (`backup.go:128-134`). X25519 + HKDF-SHA256 + AES-256-GCM, stdlib only (`crypt.go:76-108`).
4. VERIFIED. `backup.run` runs on whatever node's core is asked; the RPC needs perm `pXA` (`core/internal/api/routes.go:97-98`,
   `api/tail.go:71-81`) and serve hands its ledger writer over on every role (`core/cmd/trellisd/main.go:514`).
5. VERIFIED. Only the Overlord's aux starts the daily schedule: `wireTailOverlord` calls `createBackupSchedule`
   (`aux/packages/aux-node/src/wire_tail_overlord.ts:100-106`), wired only from `startOverlord`
   (`aux-node/src/missions.ts:250`, `:879`). A minion never backs up on its own.
6. VERIFIED. The schedule call passes `schedule` but NOT `target` or `keep` (`wire_tail_overlord.ts:103`), although
   `createBackupSchedule` accepts both (`aux/packages/mission/src/backup/schedule.ts:41-47`) and `aux.toml [backup]`
   parses them (`aux-node/src/config.ts:643-656`). So `[backup] target` and `keep` in aux.toml are ignored today.
7. VERIFIED. `trellisd restore <dir> --owner-key <file> --bump-epoch` refuses without `--bump-epoch` (`restore.go:37-39`),
   takes the ledger lock so it fails while serve runs (`restore.go:40-46`, `cmd/trellisd/restore.go:41-46`), verifies,
   opens the realm key BEFORE writing anything (`restore.go:66-69`), wipes and writes back, bumps the epoch past every
   epoch it knows and appends `restore_done` (`restore.go:118-143`).

### What a minion holds (code) and how big it is (Ryzen, read-only listing today)

Ryzen's install is the Overlord `n-local` (`core\realm\role` = `overlord`, epoch `1`, core 1.3.1 in `core\boot.status`).
A minion has the same layout minus the realm key; sizes below are Ryzen's, so a minion's will be smaller or equal (GUESS).

| What | Path on Ryzen | Size | Rebuildable? | In today's backup? |
|---|---|---|---|---|
| ledger (history) | `core\ledger.db` (+wal) | 299 MB + 4 MB wal | Non-secret part: a copy sits on the Overlord (8). Secret payloads: no | yes |
| ledger search index | `core\ledger.db.index.db` | 18 MB | yes (index) | no, fine |
| registry | `core\registry.db` | 49 KB | no | yes |
| blobs | `core\blobs` | 81 MB, 1,172 files | no | yes |
| vault (secrets) | `core\vault.json` + `core\vault.key` | 8.6 KB + 262 B | no, owner re-enters every key | **no** (9) |
| realm: Overlord | `core\realm\{realm_id,epoch,realm.key,role}` | 104 B | no | yes (key sealed) |
| realm: minion | `realm\pin.json`, `realm\highest_epoch` (`realm/pin.go:23-26`) | under 1 KB | yes, re-pin from the Overlord | **no** (10) |
| node keys | `core\approval.key`, `core\tailnet`, `core\nats` | 64 B, 8 KB, 1.7 MB | rejoin + owner approves again | no |
| core config | `config\core.toml`, `egress.toml`, `owner-keys.json` | 491 + 476 + 83 B (+ 85 `.bak` files) | no (hand-set) | **no** |
| policy | `policy` | 51 KB | Overlord: no. Minion: re-sent by the Overlord (GUESS) | yes |
| aux config: agents, models | `auxconf\agents\*.toml`, `auxconf\models.toml` | 37 KB with `.bak` files | no (hand-set) | only if core sees `TRELLIS_AUX_CONFIG` (11) |
| learned skills | `auxstate\skills`, `realm-skills`, `learned-skills-backup` | 3.3 MB + 0.8 MB + 0.3 MB | no | **no** |
| agent homes: skills, notes, checkpoints | `agents\<name>\{skills,notes,checkpoints}` | about 150 KB total | no | **no** |
| aux state files | `auxstate\{owner,planner,assist-chats,team.json,rules.md,...}` | about 2 MB | no | **no** |
| aux databases | `auxstate\node.db`, `mission.db`, `fleet.db` | 646 MB, 1.6 MB, 1.6 MB | yes, replayed from the ledger (`aux-node/src/memory.ts:5` ADR-004; `mission/src/store/store.ts:3`) | no, fine; restore deletes them (`restore.go:86-91`) |
| browser profiles | `agents\overlord\panes`, `agents\overlord-assist\panes` | 671 MB + 17 MB | sign-ins only; cookies are tied to this Windows user (GUESS) | no; OWNER DECIDES |
| installer copies | `backup\pre-*` (80 dirs) | 14.9 GB | n/a | not ours (12) |

8. VERIFIED. A minion pushes its ledger to the Overlord; a `secret` event goes as header + payload hash only
   (`core/internal/fleetd/replicate.go:3-6`, `replicate_server.go:111` `Withhold`). So the Overlord's backup already holds
   every minion's non-secret history, and `backup_run` (sensitivity `internal`, `backup.go:178`) from a minion would reach
   the Overlord with its payload. The Overlord can list every machine's last backup with no new network path.
9. VERIFIED. The vault is not in the backup (`backup.go:216-262` names no vault file). After a disk loss every API key
   and sign-in must be typed again. On Windows `vault.key` is wrapped with DPAPI machine or user scope
   (`core/internal/vault/vault.go:5-9`), so copying the file to another machine would not open it (GUESS for the
   other-machine case; the wrapping is VERIFIED). The backup must store the plain data key sealed to the owner key, the
   same way it seals `realm.key`.
10. VERIFIED. A minion cannot back up today: `write` copies `realm\realm_id` and calls `realm.LoadIdentity`
    (`backup.go:233-242`), which a minion does not have (`realm/identity.go:93-103`: E_NOT_FOUND), so `Run` returns an
    error. And `Restore` always writes role `overlord` (`restore.go:108-112`), so restoring a minion's backup with
    today's code would turn the minion into a second Overlord.
11. VERIFIED. `Restore` deletes `auxConfigDir()` and every `.db` in the aux state dir (`restore.go:72-91`). Both come from
    process env or a fixed default (`backup.go:71-83`, `restore.go:147-159`), NOT from `--state-dir`. On Ryzen the
    default `C:\ProgramData\Trellis\config\aux` does not exist and the real dir is `auxconf`, so (GUESS) the core service
    backs up an empty aux config unless `TRELLIS_AUX_CONFIG` is set for it. A test restore into a scratch dir with the
    env pointing at the live `auxconf` would delete the live aux config. The restore test plan below pins both.
12. VERIFIED. Ryzen has never written a T174 backup: `Test-Path C:\ProgramData\Trellis\core\backup` = `False` (no
    `owner.pub`) and `trellis-backup-*` count in `C:\ProgramData\Trellis\backup` = `0`. That same dir holds 14.9 GB of
    installer `pre-*` copies; `prune` only touches `trellis-backup-*` (`backup.go:371`), so it will not delete them.
    `C:\ProgramData\Trellis\auxconf\aux.toml` does not exist, so the schedule default `daily 03:00` applies (GUESS that
    the stub path is gone; `wire_tail_overlord.ts:105` swallows `E_UNAVAILABLE`).

### Restore and the fleet sync (the hidden part)

13. VERIFIED (code read, not run). The Overlord accepts a minion's events only in order: a batch that starts after its
    head is `ErrLedgerGap` and gets no ack (`fleetd/replicate_server.go:99-101`, `:154-156`); an event at or below the
    head is dropped as a duplicate (`:104-105`); the first event whose `prev_hash` does not match stops the batch
    (`:107-110`, `verifyNext :173`). The minion keeps its acked seq in `repl_cursor` inside `ledger.db`
    (`fleetd/replicate.go:63`, `:80-88`) and has no rewind code (`grep ErrLedgerGap|rewind` finds only the server).
    - Minion restored from an older backup: its new events reuse seq numbers the Overlord already has. They are dropped
      as duplicates, then the chain breaks: that minion's history stops reaching the Overlord for good. GUESS of the
      runtime effect; the rule is VERIFIED.
    - Overlord restored from an older backup: its stored head for each minion is older than the minion's cursor, so
      every batch is a gap, no ack, retried forever. This hole is in T174 TODAY, before any minion work. GUESS of the
      runtime effect; the rule is VERIFIED.

## Options

Shared by all three: one fleet owner key. Today `init-key` makes a new key per machine (`backup.go:103-123`), so N
machines means N private keys. Every option below assumes the Overlord's `owner.pub` is copied to each minion (a new
`trellisd backup set-key <owner.pub>`), and only the owner's private key file (off every machine) opens any backup.

### A. Each machine backs up itself to its own disk; the Overlord shows every machine's last backup

- What: the same `backup.Run` on both roles (role-aware: Overlord saves realm key, minion saves pin), plus vault (data key
  sealed), core config, aux config, learned skills, agent skills/notes, aux state files. Minion aux starts the same
  schedule. The Overlord lists `backup_run` per machine from the events it already imports (8). Restore is a local
  command on that machine.
- Cost: core about 150 lines + tests (role switch, vault seal/unseal, extra file list, restore role-aware); aux about
  40 lines (minion schedule, pass target/keep, per-machine list); fleetd gap rewind about 40 lines. About 8 points over
  3 cards (Cards).
- Size: about 390 MB per backup on Ryzen (ledger 299 MB + blobs 81 MB + about 10 MB new files; VACUUM may shrink the
  ledger, GUESS), x7 kept = about 2.7 GB per machine. Takes seconds to a minute (GUESS; bk1 measures it).
- Risk: a dead disk takes the machine AND its backups. Covered by the off-machine copy (OWNER DECIDES) and, for history,
  by the Overlord's ledger copy (8). Secrets on a minion are only in that minion's backup.
- Migration: none for data. New files in the manifest; manifest `v` stays 1 with a new `role` field; old backups still
  restore on an Overlord (missing role = overlord).
- Rollback: turn the schedule off. Not possible today: an empty `[backup] schedule` becomes `daily 03:00`
  (`aux-node/src/config.ts:656`), so bk1b adds `off`. Old binaries ignore the new files.

### B. Minions send encrypted backups to the Overlord

- What: A's minion backup, then the whole dir encrypted (not just the key: it holds the vault) and sent over the fleet
  link (`fleet.send_object`, `api.go:87`) to the Overlord's disk.
- Cost: A plus full-archive encryption, a chunked transfer with resume for 300+ MB, storage quota and pruning per sender
  on the Overlord, a restore that pulls it back. About 13 to 15 points (GUESS).
- Risk: the Overlord's disk becomes the single place for everything; one disk loss on the Overlord loses its own and
  every minion's backups. Bandwidth: 300 MB per minion per day over the tailnet. Most of it duplicates (8).
- Migration: new fleet message kind, quota config. Rollback: stop sending; delete the copies by hand.

### C. Both (A, plus B as the off-machine copy)

- Cost: A + B. Risk: B's risks, with A covering the Overlord-disk loss for minions. Only worth it if the owner has no
  other off-machine place (a USB disk or a synced folder).

## Verdict

Recommend **A**, built in the order of the Cards, with the three gaps (9, 10, 13) closed in the same release.

1. A wins: same code on both roles, no new network path, the Overlord already receives each minion's history and its
   `backup_run` (8), so "the Overlord shows every machine's last backup" is a read of data it has.
2. B loses: double the cost, a new transfer path for 300 MB per day, the Overlord becomes the single point of loss, and
   most of what it carries (the ledger) the Overlord already has. C loses for now: B's cost for an off-machine copy that
   a USB disk or a synced folder gives with one `target` line (and `target` must first actually work, 6).
3. Remote restore from the Overlord loses (the card body's wording): a restore needs Kheira stopped on that machine
   (7) and the owner's private key ON that machine for the length of the restore. Sending the private key over the
   fleet link breaks the one rule the key exists for ("keep that file off this machine", `backup.go:68`). The Overlord
   shows the backup and the exact command to run on that machine instead.
4. Keys: one owner key pair for the whole fleet. Neither the Overlord nor any minion can open a backup; only the
   owner's key file can. Lose that file and the vault and realm key in every backup are lost (history and files are
   still plain copies on that disk, 2).

OWNER DECIDES (before bk1a is unheld):

- O1. Option: A (recommended), B or C.
- O2. Where the off-machine copy goes: a USB disk, a synced folder, or none for now. It is one `[backup] target` line
  per machine once bk1b lands.
- O3. Where the owner key file lives (USB stick, password manager) and whether one key for all machines is fine
  (recommended) or one per machine.
- O4. Browser profiles (`agents\*\panes`, 688 MB on Ryzen): leave out (recommended; logins are typed again) or include.
- O5. Whole archive encrypted, or only the keys (today). On the machine's own disk the plain copies are no more exposed
  than the live files; an off-machine copy (O2) is. Recommend: encrypt the whole archive only if O2 is a shared or
  cloud place.

### Restore order on one machine (the build must follow it)

1. Stop Kheira on that machine (TrellisBoot service). Restore refuses while serve holds the ledger lock (7).
2. `trellisd backup verify <dir>`: hashes and database integrity.
3. Owner key file plugged in. The key is opened first; a wrong key stops before anything is written (`restore.go:66-69`).
4. Core: ledger, registry, blobs, policy, core config, vault (data key unsealed, then wrapped again with this machine's
   DPAPI or 0600 file), realm: Overlord = realm id, epoch, realm key, role overlord; minion = pin + highest epoch, role
   minion, no realm key.
5. Aux: aux config (agents/*.toml, models.toml), learned skills, agent skills/notes, aux state files. Delete the aux
   databases; they are replayed from the ledger on start.
6. Overlord only: bump the epoch, append `restore_done` (today's code).
7. Start Kheira. Overlord: announces the new epoch; minions follow it. Sync: the Overlord answers a gap with its real
   head and the minion rewinds its cursor (bk1c). Minion: asks the Overlord for its own events after the backup's last
   seq and re-applies them before writing new ones (bk1c), so its chain continues where the Overlord has it.
8. Remove the key file. Check the Overlord lists `restore_done` from that machine.

### Restore test plan on Ryzen's n-local (bk1 runs it; nothing in it touches the live install)

- T1 (core, through `ryzen-test.sh <worktree> go`): temp state dirs only. Overlord round trip; minion round trip (pin
  kept, role stays minion, no realm key written); vault round trip (secret readable after restore); wrong owner key
  writes nothing; `TRELLIS_AUX_CONFIG` and `--aux-state` pointed at temp dirs in every test (11).
- T2 (fleetd, same runner): Overlord restored to an older head + minion with a newer cursor: sync resumes (fails on main);
  minion restored to an older seq: its next event reaches the Overlord with an unbroken chain (fails on main).
- T3 (live read-only on n-local, after the orchestrator has the owner's yes for O1-O3): copy `C:\ProgramData\Trellis\core`,
  `auxconf`, `auxstate` (minus `node.db`) into a scratch dir on Ryzen, run the NEW `trellisd backup run --state-dir
  <scratch>\core` with `TRELLIS_AUX_CONFIG` / `TRELLIS_AUX_STATE` set to the scratch copies, then `trellisd restore`
  into a second scratch dir, and diff the file lists and `secret.list` names. No service stop, no installer, no
  `POST /ops/restart`. A minion-role run on Ryzen uses a scratch copy with role set to minion; no second machine is
  needed (effibit01 is offline and is not used).

## Cards

The held card `bk1` in `scripts/v132_cards.py:479-487` is one 5-point card owning 4 core files. The design needs more
files than that (restore, vault seal, fleetd sync, aux wiring). Change it to three cards; all stay HELD until O1-O3.
I do not edit `scripts/v132_cards.py` (not in my owns); Dev3 applies this.

- **bk1a (core, 5 pts, wave 7, after bk0, t3-claude, complex)**: role-aware backup and restore + vault + extra files +
  `backup set-key`. Owns: `core/internal/backup/{backup.go,backup_test.go,restore.go,restore_test.go,format.go}`,
  `core/cmd/trellisd/{backup.go,backup_test.go,restore.go}`, LEARN. May read, not change, `core/internal/vault` (if it
  needs a new exported unwrap, stop and say so). Tests first: minion backup + restore round trip keeps role minion and
  the pin (fails on main: `backup.go:233` errors on a minion); vault secret survives restore (fails on main: vault not
  saved); restore uses the given aux dirs only. Steps cite Evidence 9, 10, 11.
- **bk1b (aux, 2 pts, wave 7, after bk1a, t3-claude, normal)**: minion schedule, pass `target`/`keep`, `schedule = "off"`,
  per-machine last backup in `GET /mission/api/backup` from imported `backup_run`. Owns:
  `aux/packages/aux-node/src/{wire_tail_overlord.ts,missions.ts}` and their tests, `aux/packages/mission/src/backup/*`,
  LEARN. Tests first: aux.toml `target` reaches `backup.run` (fails on main, Evidence 6); a minion role starts the
  schedule (fails on main, Evidence 5). The page itself stays out (a later UI card, as bk1 says).
- **bk1c (core fleetd, 3 pts, wave 7, after bk1a, t3-claude, complex)**: sync after a restore. Owns:
  `core/internal/fleetd/{replicate.go,replicate_server.go,replicate_wire.go}` and their tests, LEARN. Tests first: the two
  T2 cases (fail on main, Evidence 13). Note: the Overlord-restore half fixes a T174 hole that exists today whatever O1 is.

Points: 5 + 2 + 3 = 10, replacing bk1's 5. If the owner picks B or C, add one transfer card (about 5 pts) after bk1a;
bk1a to bk1c stay as they are.
