// Spike M1 corpus: a deterministic Trellis-like history for recall@k.
// Spec: docs/spec/01-prd.md E03-S02; docs/spec/03-architecture.md line 624 "Embedding model";
// docs/spec/research/13-memory-context-selfmod.md sections 1.2-1.4 (item model, hybrid recall pipeline).
//
// 400 items: 65 hand-written targets (t###), 25 hand-written near misses (h###) and 310 generated
// distractors (g###) built from templates with a seeded PRNG. 60 queries: 45 paraphrases (few shared
// words with their targets, some cross-lingual) and 15 exact-identifier queries.

export type ItemKind = "memory" | "ledger";

export interface CorpusItem {
  id: string;
  kind: ItemKind;
  text: string;
}

export interface CorpusQuery {
  id: string;
  text: string;
  relevant: string[];
  exact: boolean;
}

export interface Corpus {
  items: CorpusItem[];
  queries: CorpusQuery[];
}

export const CORPUS_SIZE = 400;
export const QUERY_COUNT = 60;
export const EXACT_QUERY_COUNT = 15;

// [id, kind, text]
const TARGETS: Array<[string, ItemKind, string]> = [
  ["t001", "memory", "User prefers tabs in Go files but two-space indentation in YAML."],
  ["t002", "memory", "The owner wants commit messages written as '<area>: <what>' and agents never push."],
  ["t003", "ledger", "tool shell.exec 'sc.exe stop TrellisCore' on host ryzen returned exit 1060: the specified service does not exist as an installed service"],
  ["t004", "memory", "Host minion-03 is the Raspberry Pi 5 in the garage, arm64, reachable at 100.88.12.7 over Tailscale."],
  ["t005", "ledger", "E_POLICY_FORBID: net.request to api.openai.com denied by policy bundle v14 (rule deny-unlisted-egress)."],
  ["t006", "memory", "The nightly backup of node.db runs at 03:30 local time and keeps 14 copies."],
  ["t007", "memory", "User dislikes emoji in reports and wants plain sentences without marketing words."],
  ["t008", "memory", "Function verifyChain in core/ledger/chain.go recomputes SHA-256 over prev_hash and the JCS header."],
  ["t009", "ledger", "pnpm install failed with ERR_PNPM_OUTDATED_LOCKFILE because pnpm-lock.yaml did not match the overrides."],
  ["t010", "ledger", "Bitdefender quarantined vec0.dll on first load; an exclusion for C:\\ProgramData\\Trellis fixed it."],
  ["t011", "memory", "The owner's timezone is Asia/Phnom_Penh (UTC+7); schedule handovers for 18:00 local."],
  ["t012", "memory", "The Anthropic key is stored in the core vault under secret id sk-ref-anthropic-main; agents never see the value."],
  ["t013", "ledger", "Disk on minion-02 reached 94% full; /var/log/journal was 11 GB and was vacuumed to 1 GB."],
  ["t014", "memory", "User prefers Sonnet for routine coding and Opus only for design reviews."],
  ["t015", "memory", "Decided: hybrid recall merges FTS5 and vector ranks with reciprocal rank fusion, k = 60, then recency and importance weights."],
  ["t016", "memory", "Le propriétaire préfère recevoir le rapport hebdomadaire le lundi matin."],
  ["t017", "ledger", "Der Build auf dem Windows-Rechner schlägt fehl, weil der Pfad länger als 260 Zeichen ist."],
  ["t018", "memory", "ユーザーはダッシュボードのダークモードを好む。"],
  ["t019", "memory", "El agente debe pedir aprobación antes de borrar archivos fuera del espacio de trabajo."],
  ["t020", "memory", "Policy: writes outside the workspace return E_FORBIDDEN unless an approval grant exists."],
  ["t021", "ledger", "Ledger event 0193f2a1-7c4e-7a10-9b2d-5e8f6c1d2a3b recorded the policy publish for bundle v14."],
  ["t022", "memory", "Config key compaction.threshold_ratio is 0.72 in the default profile."],
  ["t023", "ledger", "Test TestSupervisorRestartsCrashedAgent flaked twice on Ryzen because of a 2 s timeout."],
  ["t024", "ledger", "E_UNAVAILABLE from core.v1 net.request: the upstream closed the TLS connection before the handshake finished."],
  ["t025", "memory", "Port 7443 serves the core API on the overlord; 7444 is reserved for JetStream."],
  ["t026", "memory", "The owner's cat is called Miso; mention it only if asked."],
  ["t027", "ledger", "trellis-agent crashed with 'RangeError: Maximum call stack size exceeded' inside transformContext after 400 turns."],
  ["t028", "memory", "Function buildStablePrefix in aux/packages/context/src/compiler.ts sorts tool schemas by name to keep bytes identical."],
  ["t029", "memory", "Ryzen has 64 GB RAM and an RTX 4070; it runs Windows 11 with Trend Micro."],
  ["t030", "memory", "The owner asked never to run migrations on Friday afternoons."],
  ["t031", "ledger", "go test ./core/proc failed: CreateProcessAsUser returned ERROR_PRIVILEGE_NOT_HELD (1314)."],
  ["t032", "memory", "Skill 'deploy-docs' lives in $HOME/skills/deploy-docs/SKILL.md and is pinned."],
  ["t033", "memory", "Sprint 3 delivered 67 points and passed eight acceptance scenarios on both operating systems."],
  ["t034", "ledger", "Upstream returned 429 Too Many Requests; retried after Retry-After of 20 seconds and succeeded."],
  ["t035", "memory", "The owner prefers British spelling in documentation: colour, licence, behaviour."],
  ["t036", "memory", "Environment variable TRELLIS_AUX_STATE points to the aux state directory that holds node.db."],
  ["t037", "ledger", "SQLite returned 'database is locked' (SQLITE_BUSY) when two writers opened node.db without busy_timeout."],
  ["t038", "memory", "Embedding vectors are stored as int8 with model id, dimension and quantiser recorded on every row."],
  ["t039", "memory", "The MagicDNS name of the overlord is overlord.tail4a2b.ts.net."],
  ["t040", "memory", "User wants a short summary at the end of each day with next actions, not a long log."],
  ["t041", "ledger", "tool web.fetch https://pkg.go.dev/golang.org/x/sys/windows took 3.4 s and returned 182 KB."],
  ["t042", "memory", "The emergency stop file is C:\\ProgramData\\Trellis\\STOP on Windows and /var/lib/trellis/STOP on Linux."],
  ["t043", "ledger", "kill -9 of trellis-aux during a remember call lost no item because the ledger append came first."],
  ["t044", "memory", "Struct LaunchSpec in core/proc/launch.go carries Env, Cwd, Account and TRELLIS_LAUNCH_ID."],
  ["t045", "memory", "The owner types on a Kinesis Advantage split keyboard."],
  ["t046", "memory", "Cedar forbid rule 'no-root-shell' blocks shell commands that call sudo."],
  ["t047", "memory", "Docker is not installed on minion-01; use LXD system containers for privileged test runs."],
  ["t048", "ledger", "Compaction capsule cap-0042 covers events 1180 to 1612 and quotes the user's constraints verbatim."],
  ["t049", "ledger", "npm ERR! code EINTEGRITY sha512 mismatch for the onnxruntime-node tarball; cleared the cache and reinstalled."],
  ["t050", "memory", "The owner's editor is Neovim with the LazyVim distribution."],
  ["t051", "memory", "The fake upstream records every request so tests can compare prefix bytes between turns."],
  ["t052", "memory", "The weekly handover capsule is written every Sunday at 20:00 from the last seven day capsules."],
  ["t053", "memory", "Git origin for the harness is github.com/example-org/trellis, a private repository."],
  ["t054", "ledger", "Error 'listen EACCES' on Windows came from aux-sdk tests binding a Unix socket path; use a named pipe."],
  ["t055", "memory", "pi-coding-agent stays pinned at 1.5.2 because 1.6 renamed the tool event names."],
  ["t056", "memory", "Function rrfMerge(ftsHits, vecHits, k) lives in aux/packages/memory/src/hybrid.ts."],
  ["t057", "memory", "No notifications to the owner before 10:00; mornings are for deep work."],
  ["t058", "memory", "这台服务器的硬盘每周日凌晨自动做一次快照。"],
  ["t059", "memory", "Header X-Trellis-Lane: compaction is attached to every compaction-lane model call."],
  ["t060", "ledger", "sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 identifies release bundle 0.4.0."],
  ["t061", "memory", "The --frozen-lockfile flag makes pnpm fail instead of rewriting pnpm-lock.yaml."],
  ["t062", "ledger", "Trend Micro on Ryzen also flagged vec0.dll as suspicious but left it in place."],
  ["t063", "memory", "Policy bundle v15 added api.anthropic.com to the egress allowlist."],
  ["t064", "ledger", "journald on minion-02 is now capped with SystemMaxUse=1G after the disk filled up."],
  ["t065", "memory", "Handover text must end with a 'next actions' list and the agent never resumes work on its own."],
];

// Near misses: same vocabulary or topic area as a target, but not the answer.
const NEAR_MISSES: Array<[string, ItemKind, string]> = [
  ["h001", "memory", "TypeScript files in aux use two-space indentation enforced by the formatter."],
  ["h002", "memory", "Release notes are written in the changelog with one line per merged card."],
  ["h003", "ledger", "tool shell.exec 'sc.exe query TrellisCore' on host ryzen returned STATE: 4 RUNNING."],
  ["h004", "memory", "Host minion-05 is an Intel NUC in the office rack, x64, with 32 GB RAM."],
  ["h005", "ledger", "net.request to api.anthropic.com allowed by policy bundle v15 (rule allow-model-hosts)."],
  ["h006", "memory", "Ledger blobs larger than 8k tokens are stored content-addressed under core/blobs/sha256."],
  ["h007", "memory", "Reports for the fleet dashboard are rendered as HTML tables every hour."],
  ["h008", "memory", "Function appendEvent in core/ledger/append.go assigns the next seq and writes the outbox row."],
  ["h009", "ledger", "pnpm install completed in 14.2 s with 312 packages from the vendored tarballs."],
  ["h010", "ledger", "vec0.so loaded on minion-01 in 3 ms; vec_version() returned v0.1.9."],
  ["h011", "memory", "Cron jobs in sprint 5 will use the node's local clock, not UTC."],
  ["h012", "memory", "The vault rotates wrapped data keys every 30 days and logs each rotation."],
  ["h013", "ledger", "Disk on minion-04 is 41% used after the docker images were pruned."],
  ["h014", "memory", "The compaction lane uses a small fast model with a fallback to a deterministic summary."],
  ["h015", "memory", "BM25 scores from FTS5 are negative; lower means a better match."],
  ["h016", "ledger", "Der Test auf dem Linux-Rechner lief in 4 Sekunden durch."],
  ["h017", "memory", "The dashboard shows cost per lane and per session in the last 24 hours."],
  ["h018", "memory", "Reads inside the workspace are allowed without approval and run in parallel."],
  ["h019", "ledger", "Test TestLedgerVerifyDetectsReorder passed on Ryzen in 0.8 s."],
  ["h020", "memory", "Port 8080 on minion-02 serves the Grafana instance for system metrics."],
  ["h021", "ledger", "trellis-agent exited cleanly with code 0 after the session was closed by the user."],
  ["h022", "memory", "Capsules record the first and last event id they cover so history_expand can return raw events."],
  ["h023", "ledger", "Upstream returned 200 OK in 1.8 s with 2,310 output tokens on the main lane."],
  ["h024", "memory", "Skills that are not pinned can be archived; archiving keeps all files."],
  ["h025", "ledger", "SQLite WAL checkpoint on node.db took 12 ms after 5,000 inserts."],
];

const QUERIES: Array<[string, string, string[], boolean]> = [
  // paraphrases
  ["q01", "what indentation style does the owner want in configuration markup files?", ["t001"], false],
  ["q02", "how should I format version control message subjects for this project?", ["t002"], false],
  ["q03", "Windows complained the background daemon wasn't registered when we tried to halt it", ["t003"], false],
  ["q04", "which machine is the ARM board out in the garage?", ["t004"], false],
  ["q05", "an outbound call to the LLM vendor got blocked by the rules", ["t005"], false],
  ["q06", "how many database snapshots do we retain?", ["t006"], false],
  ["q07", "what tone should written summaries have for the boss?", ["t007"], false],
  ["q08", "where is the tamper-evidence check for the event log implemented?", ["t008"], false],
  ["q09", "the package manager refused because the lock file was stale", ["t009"], false],
  ["q10", "antivirus interfered with the vector search extension library on the PC", ["t010", "t062"], false],
  ["q11", "what part of the world is the user living in, clock-wise?", ["t011"], false],
  ["q12", "where is the credential for the Claude provider kept?", ["t012"], false],
  ["q13", "storage nearly ran out on one of the nodes because of logs", ["t013", "t064"], false],
  ["q14", "which model should be used for everyday programming work?", ["t014"], false],
  ["q15", "how are keyword and semantic search results combined?", ["t015"], false],
  ["q16", "on which day does the owner want the weekly report?", ["t016"], false],
  ["q17", "the build on the Windows box broke because a filename was too long", ["t017"], false],
  ["q18", "does the user like a light or a dark look for the dashboard?", ["t018"], false],
  ["q19", "do I need permission before removing things outside the project folder?", ["t019", "t020"], false],
  ["q20", "the model provider hung up during the encrypted session setup", ["t024"], false],
  ["q21", "which port number does the overlord's main API listen on?", ["t025"], false],
  ["q22", "what is the name of the owner's pet?", ["t026"], false],
  ["q23", "the agent blew its stack during context transformation in a very long session", ["t027"], false],
  ["q24", "how much memory does the Windows desktop have?", ["t029"], false],
  ["q25", "are there times when schema changes should not be deployed?", ["t030"], false],
  ["q26", "which skill is protected from deletion?", ["t032"], false],
  ["q27", "how much work got done in the previous iteration?", ["t033"], false],
  ["q28", "we were throttled by the API and waited before trying again", ["t034"], false],
  ["q29", "should the docs use American or UK English?", ["t035"], false],
  ["q30", "concurrent writers hit lock contention on the local store", ["t037"], false],
  ["q31", "what metadata is kept alongside each stored vector?", ["t038"], false],
  ["q32", "what should the end-of-day handoff contain?", ["t040", "t065"], false],
  ["q33", "looked up the Go Windows syscall package docs online", ["t041"], false],
  ["q34", "where do I put the file that halts all agents at once?", ["t042"], false],
  ["q35", "did a hard crash of the aux process lose any saved memories?", ["t043"], false],
  ["q36", "what keyboard does the user type on?", ["t045"], false],
  ["q37", "running commands with elevated privileges is denied by which rule?", ["t046"], false],
  ["q38", "what container tool should the root test suite use on that Linux node?", ["t047"], false],
  ["q39", "which text editor does the owner use?", ["t050"], false],
  ["q40", "how do tests check that the cached prompt part didn't change?", ["t051"], false],
  ["q41", "when is the summary of the whole week produced?", ["t052"], false],
  ["q42", "where is the source code hosted?", ["t053"], false],
  ["q43", "why can't we upgrade the coding agent library?", ["t055"], false],
  ["q44", "is it okay to ping the owner early in the morning?", ["t057"], false],
  ["q45", "when does the server take an automatic weekly disk snapshot?", ["t058"], false],
  // exact identifiers
  ["q46", "0193f2a1-7c4e-7a10-9b2d-5e8f6c1d2a3b", ["t021"], true],
  ["q47", "compaction.threshold_ratio", ["t022"], true],
  ["q48", "TestSupervisorRestartsCrashedAgent", ["t023"], true],
  ["q49", "buildStablePrefix", ["t028"], true],
  ["q50", "ERROR_PRIVILEGE_NOT_HELD", ["t031"], true],
  ["q51", "TRELLIS_AUX_STATE", ["t036"], true],
  ["q52", "overlord.tail4a2b.ts.net", ["t039"], true],
  ["q53", "LaunchSpec", ["t044"], true],
  ["q54", "cap-0042", ["t048"], true],
  ["q55", "EINTEGRITY", ["t049"], true],
  ["q56", "listen EACCES", ["t054"], true],
  ["q57", "rrfMerge", ["t056"], true],
  ["q58", "X-Trellis-Lane", ["t059"], true],
  ["q59", "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", ["t060"], true],
  ["q60", "frozen-lockfile", ["t061"], true],
];

/** mulberry32: small seeded PRNG so the generated distractors are identical on every OS and run. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HOSTS = ["minion-01", "minion-02", "minion-04", "minion-05", "lxd-ci-7", "lxd-ci-9", "build-arm-2"];
const FILES = [
  "core/ledger/outbox.go", "core/policy/eval.go", "core/net/proxy.go", "core/vault/wrap.go", "core/boot/shim.go",
  "aux/packages/aux-node/src/bus.ts", "aux/packages/agent-runtime/src/loop.ts", "aux/packages/aux-sdk/src/client.ts",
  "aux/packages/skills/src/loader.ts", "aux/packages/cli/src/chat.ts", "schema/v1/events.json", "scripts/ci.sh",
];
const TOOLS = ["read_file", "grep", "list_dir", "write_file", "edit_file"];
const FUNCS = [
  "parseBundle", "openStore", "dialCore", "readCursor", "encodeFrame", "decodeFrame", "scheduleLane", "spawnAgent",
  "rotateKey", "flushOutbox", "matchGlob", "renderTable", "loadProfile", "countTokens", "splitChunks", "hashPayload",
];
const VERBS = [
  "validates the input and returns E_BAD_REQUEST on unknown fields", "retries twice with jitter",
  "holds a mutex for the whole call", "streams results line by line", "caches the parsed value for 60 s",
  "logs one structured JSON line per call", "returns E_NOT_FOUND when the id is unknown",
];
const ERRORS = [
  ["E_BAD_REQUEST", "missing field 'session_id'"], ["E_NOT_FOUND", "no session with that id"],
  ["E_UNAVAILABLE", "core socket not ready yet"], ["E_FORBIDDEN", "path escapes the workspace"],
  ["TypeError", "Cannot read properties of undefined (reading 'kind')"], ["ENOENT", "no such file or directory"],
  ["ECONNREFUSED", "connect to the core pipe refused"], ["SyntaxError", "Unexpected token '}' in JSON at position 211"],
];
const PROJECTS = ["shop-api", "photo-sorter", "invoice-bot", "garden-sensors", "blog-site", "notes-sync", "chess-trainer"];
const TECH = ["Postgres 17", "Redis streams", "a Svelte front end", "Python 3.13 with FastAPI", "Rust and axum", "Deno", "an ESP32 firmware"];
const KINDS = ["tool_call", "tool_result", "model_request", "model_response", "session_start", "session_end", "usage"];
const NONEN = [
  "La réunion d'équipe est déplacée au jeudi après-midi.", "Bitte die Logdateien nach dem Test löschen.",
  "El servidor de pruebas se reinicia cada noche a las dos.", "テストは全部で十二件、すべて成功した。",
  "这个项目的文档还没有翻译成英文。", "Il faut renouveler le certificat TLS avant la fin du mois.",
];
const PREFS = [
  "likes short pull request descriptions", "reads reports on a phone, so tables must stay narrow",
  "wants file paths shown in full", "wants cost reported in US dollars with two decimals",
  "prefers bullet lists over long paragraphs in chat", "wants test output quoted when a check fails",
];

function pick<T>(rand: () => number, xs: readonly T[]): T {
  return xs[Math.floor(rand() * xs.length)];
}

function hex(rand: () => number, n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += Math.floor(rand() * 16).toString(16);
  return s;
}

function generated(count: number): CorpusItem[] {
  const rand = prng(20261121);
  const out: CorpusItem[] = [];
  const makers: Array<() => [ItemKind, string]> = [
    () => ["ledger", `tool ${pick(rand, TOOLS)} ${pick(rand, FILES)} on host ${pick(rand, HOSTS)} returned ${10 + Math.floor(rand() * 900)} lines in ${1 + Math.floor(rand() * 80)} ms`],
    () => { const [c, m] = pick(rand, ERRORS); return ["ledger", `${c}: ${m} at ${pick(rand, FILES)}:${1 + Math.floor(rand() * 400)}`]; },
    () => ["memory", `Function ${pick(rand, FUNCS)} in ${pick(rand, FILES)} ${pick(rand, VERBS)}.`],
    () => ["memory", `Project ${pick(rand, PROJECTS)} uses ${pick(rand, TECH)} and is built on ${pick(rand, HOSTS)}.`],
    () => ["ledger", `event ${hex(rand, 8)}-${hex(rand, 4)} kind ${pick(rand, KINDS)} session s-${hex(rand, 6)} seq ${1 + Math.floor(rand() * 9000)}`],
    () => ["memory", `The user ${pick(rand, PREFS)} when working on ${pick(rand, PROJECTS)}.`],
    () => ["ledger", `go test ./${pick(rand, ["core/policy", "core/net", "core/vault", "core/boot", "core/ledger"])} ok in ${(rand() * 9 + 0.2).toFixed(1)} s on ${pick(rand, HOSTS)}`],
    () => ["ledger", `usage lane ${pick(rand, ["main", "compaction", "curation", "search"])} input ${100 + Math.floor(rand() * 9000)} output ${10 + Math.floor(rand() * 900)} tokens cost $${(rand() * 0.2).toFixed(4)}`],
  ];
  const seen = new Set<string>();
  let n = 0;
  while (out.length < count) {
    const [kind, text] = n % 41 === 7 ? ["memory" as ItemKind, `${pick(rand, NONEN)} (${pick(rand, PROJECTS)})`] : makers[n % makers.length]();
    n++;
    if (seen.has(text)) continue;
    seen.add(text);
    out.push({ id: `g${String(out.length + 1).padStart(3, "0")}`, kind, text });
  }
  return out;
}

/** Interleaves targets, near misses and distractors deterministically so ids do not follow position. */
export function buildCorpus(): Corpus {
  const fixed: CorpusItem[] = [...TARGETS, ...NEAR_MISSES].map(([id, kind, text]) => ({ id, kind, text }));
  const gen = generated(CORPUS_SIZE - fixed.length);
  const all = [...fixed, ...gen];
  const rand = prng(42);
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  const queries = QUERIES.map(([id, text, relevant, exact]) => ({ id, text, relevant: [...relevant], exact }));
  return { items: all, queries };
}

/**
 * A slice for quick tests: the first `queryCount` paraphrase queries and the first `exactCount` exact-identifier
 * queries, every item relevant to them, then distractors in corpus order up to `size` items.
 */
export function sliceCorpus(corpus: Corpus, size: number, queryCount: number, exactCount = 3): Corpus {
  const para = corpus.queries.filter((q) => !q.exact).slice(0, queryCount);
  const exact = corpus.queries.filter((q) => q.exact).slice(0, exactCount);
  const queries = [...para, ...exact];
  const need = new Set(queries.flatMap((q) => q.relevant));
  const items = corpus.items.filter((it) => need.has(it.id));
  for (const it of corpus.items) {
    if (items.length >= size) break;
    if (!need.has(it.id)) items.push(it);
  }
  return { items, queries };
}
