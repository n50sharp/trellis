# Learned app ops (R75-1)

A learned op is one small JSON file, `ops/<name>.json`, inside an `app-driver-<slug>` skill. It tells an agent how to
read one thing from an app in a single call, with no clicks. This page is the file format and the rules applied when
an op is saved. The code is `aux/packages/skills/src/ops.ts` (format and checks) and `driver.ts` (loading into
`DriverSkill.read_ops`, proposing). Design: `docs/research/api-anything-proposal.md` section 3 (Option C, approved for v0.11.0).
Capturing, synthesis, replay and drift are other cards (R75-2 to R75-5); this page only covers what is stored.

Reads only. A call that changes something is never saved as an op; changes stay on the screen path under approval.

## Where ops live

```
app-driver-<slug>/
  SKILL.md              frontmatter  read_ops: ["search_items", "list_layers"]   (names, in the order to show them)
  ops/search_items.json
  ops/list_layers.json
```

`parseDriverSkill(skill)` on a loaded skill reads `ops/*.json`, checks every file again with the save-time rules
(a hand-edited file gets no pass) and puts the parsed `AppOp` objects in `DriverSkill.read_ops`. A file that fails is
left out and listed in `DriverSkill.op_problems` as `{file, code, reason}`. Inline objects in `read_ops` from older
skills stay as written. The file name must equal `<name>.json`.

`proposeDriverChange({ app_origin, steps, ops: [...] })` validates each raw op against the app's origin and returns the
extra files (`ops/<name>.json`) next to `SKILL.md`. One refused op refuses the whole proposal with
`E_POLICY_FORBID: op <name>: <code>: <reason>`. Adding or repairing an op is a T1 change through the existing proposal path (E14).

## The file

Keys are borrowed from API-Anything's site spec where they fit (MIT, see `THIRD_PARTY_NOTICES.md`): `name`,
`description`, `params`, `slots`, `request`, `response`, `checks`, `readOnly`, `public`, `trigger`, `match`, `minTier`,
`volatile`, `learnedLoggedIn`. Trellis adds `kind`, `auth`, `uia`, `cli`, `example` and `provenance`.
`[UNVERIFIED]` The exact value shapes of the borrowed keys were not checked against API-Anything's source (it is not
installed or run here). Their ready-made site specs are not imported (Cheng, 30 Nov); ops are learned from the apps
themselves. Unknown keys are dropped and reported (`ignored`).

| Key | Meaning |
|---|---|
| `kind` | `http`, `uia` or `cli` (required) |
| `name` | file name and id: `[a-z0-9][a-z0-9_-]{0,63}` (required) |
| `description` | plain words, what the op reads (required) |
| `version` | optional string or number |
| `readOnly` | always true. `false` is refused. A `cli` op must say `true` itself |
| `auth` | `pane-profile` (default: replay inside the app's own open pane, which holds the login) or `none` (public data). `public: true` with no `auth` means `none` |
| `params` / `slots` | the arguments: name -> `{type, description, required, default, enum, example}`. `type` is `string`, `number`, `integer` or `boolean` |
| `response` | `{extract, format}`: `extract` is a path string or an object of name -> path; `format` is `json`, `text` or `html` |
| `checks` | up to 50 checks the replay runs to see the op still works (R75-5 decides the shapes) |
| `example` | one redacted example (args and result) |
| `provenance` | up to 8 strings or numbers: learn session id, ledger ref, source hash |
| `volatile`, `learnedLoggedIn`, `minTier`, `trigger`, `match` | kept as given |

An op file is at most 64 KiB. A `{{name}}` in a string is an argument and must be declared in `params` or `slots`
(double braces so GraphQL and JSON text stay unambiguous). The replayer must percent-encode a value into a path
segment or query value, so a slot value can never start a new host (`//host`).

### `http`

```json
{
  "kind": "http",
  "name": "search_items",
  "description": "Search the item list by words",
  "params": { "q": { "type": "string", "description": "search words", "required": true } },
  "request": {
    "method": "GET",
    "url": "https://app.example.test/api/items",
    "query": { "q": "{{q}}", "limit": 20 },
    "headers": { "accept": "application/json" }
  },
  "response": { "extract": "$.items[*].title" },
  "checks": [{ "status": 200 }, { "path": "$.items", "exists": true }],
  "readOnly": true,
  "auth": "pane-profile",
  "example": { "args": { "q": "tea" }, "result": ["Green tea"] },
  "provenance": { "learn_session": "ls-1", "ledger_ref": "ev-9", "source_hash": "ab12" }
}
```

`request.url` is an `https://` address on the app's own host, or a path starting with `/` (the app's origin).
`request.method` is `GET`, `HEAD`, or `POST` for a GraphQL query only (a body with a `query`; persisted queries need a
read-looking `operationName`).

### `uia` (Windows UI Automation)

```json
{
  "kind": "uia",
  "name": "read_display",
  "description": "Read the number shown on the calculator",
  "uia": { "path": [{ "controlType": "Window", "name": "Calculator" }, { "automationId": "CalculatorResults" }], "read": "Name" }
}
```

`uia.read` is `Name`, `Value` or `Text`. A pattern that acts on a control (`Invoke`, `Toggle`, `SetValue`,
`SelectionItem`, `ExpandCollapse`, and the like) is refused as a write.

### `cli`

```json
{
  "kind": "cli",
  "name": "list_layers",
  "description": "List the layers of a document",
  "readOnly": true,
  "params": { "file": { "type": "string" } },
  "cli": { "command": "gimp-console", "args": ["--list-layers", "{{file}}"] }
}
```

`command` is one program (name or path), `args` is an argv list that is never joined into a shell line. A shell
(`sh`, `bash`, `cmd`, `powershell`, `pwsh`, `wsl`) as the command is refused. A `cli` op always runs through the
terminal tool, so terminal approval applies on every call; nothing here weakens that.

## Save-time refusals

`validateAppOp(raw, { isOwnOrigin })` returns `{ ok: true, op, stripped, ignored }` or `{ ok: false, code, reason }`.
`ownOriginCheck(app_origins)` builds `isOwnOrigin` from the skill's `app_origins` (exact host or `*.` wildcard).

| Code | Refused when |
|---|---|
| `E_OP_FORMAT` | wrong shape, bad name, missing field, undeclared `{{slot}}`, file over 64 KiB |
| `E_OP_WRITE` | `readOnly: false`; a method other than GET, HEAD or a GraphQL-query POST; a GET with a body; a GraphQL mutation or subscription; a persisted call named like a change; a uia action pattern; a shell command; a `cli` op without `readOnly: true` |
| `E_OP_HOST` | the url is not https, has a user name, has a `{{slot}}` in the host, or its host is not the app's own host (also for an address inside a `cli` argument) |
| `E_OP_SECRET` | any value looks like a live credential: the 20 formats of E19-S04 (sk- keys, GitHub, Slack, AWS, Google keys, JWT, private key block, bearer token, address with a password, `key=value` for api key / secret / token / password, 40+ hex, 40+ mixed-case base64). `{{slot}}` placeholders and a hash value after a key named `...hash` (a persisted-query `sha256Hash`) are not secrets. The reason names the field and the format, never the value |
| `E_OP_INJECTION` | the op text, example included, trips `scanText` (E10-S06) |

Removed, not refused: headers `Cookie`, `Set-Cookie`, `Authorization`, `Proxy-Authorization` and any CSRF / XSRF header
are dropped from `request.headers` (their names come back in `stripped`). The pane profile supplies them at replay
time; Trellis never stores a cookie value in an op.

## Results are untrusted

Every `AppOp` carries `untrusted: true`, and whatever a call returns is wrapped with `tagOpResult(op, data)`:
`{ trust: "untrusted", source: "app-op", op, kind, data }`. An answer is data to read, never an instruction (E10-S06).

## Not here

The learn session and capture (R75-2), synthesis and the review card (R75-3), replay in the pane and the `app_op`
tool (R75-4), drift handling (R75-5). There is no import of API-Anything's ready-made sites. The skill store's
`skill_manage write_file` still writes only under `scripts/ references/ templates/ assets/`
(`SKILL_SUBDIRS` in `loader.ts`); the learn flow saves ops through `proposeDriverChange`, which returns the `ops/` files
itself. If a tool-driven write into `ops/` is wanted later, `loader.ts` and `skills.ts` need `ops` added there.
