---
title: "Learned app ops: one gate, validateAppOp, runs at propose and at load"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_8b678bcc
cost: { minutes: 15, tokens: 183627 }
id: l-9203b7aa
scope: repo
status: active
src: agent
touches:
  - aux/packages/skills/src/ops.test.ts
  - aux/packages/skills/src/ops.ts
  - docs/app-ops.md
  - aux/packages/skills/src/driver.ts
---

Decided: R75-1 stores a learned op as ops/<name>.json inside the app-driver skill; aux/packages/skills/src/ops.ts validateAppOp is the only gate (E_OP_FORMAT / WRITE / HOST / SECRET / INJECTION). It runs in proposeDriverChange (new input.ops, one refused op refuses the proposal with E_POLICY_FORBID) AND again in loadAppOps when parseDriverSkill reads a skill directory, so a hand-edited ops file gets no pass; bad files go to DriverSkill.op_problems, not read_ops. Writes: only GET/HEAD, plus POST when the body is a GraphQL query (mutation/subscription refused; persisted-query calls need a read-looking operationName). uia ops are read-only (Name/Value/Text), action patterns like Invoke/Toggle are refused as writes because R75 never saves changes; cli ops must say readOnly:true and cannot name a shell, args are argv never a shell line. Placeholders are {{name}} (double braces) so GraphQL and JSON braces never clash; they are removed before the secret scan. Secret scan reuses the fleet redaction formats (memory/src/redact.ts) but refuses instead of masking; 40+ hex is allowed after a key ending in hash (persisted-query sha256Hash is public), base64 needs mixed case+digits and excludes / so long url paths are not flagged. Cookie/Authorization/CSRF headers are stripped, not refused. Own host check is driver.ts matchOrigin through ownOriginCheck(app_origins), passed in as ctx.isOwnOrigin so ops.ts does not import driver.ts (no import cycle). Ruled out: importing redactForFleet (skills has no dependency on @trellis/memory and package.json is not owned); a uia Invoke op (cannot tell a Save from a Delete). Watch out: driver.test.ts forbids the substring 'http' anywhere in driver.ts (comments too), so http logic stays in ops.ts; API-Anything's value shapes for the borrowed keys are [UNVERIFIED] (package never fetched); SKILL_SUBDIRS in loader.ts does not include ops, so skill_manage write_file cannot write ops/ files yet (loader.ts and skills.ts not owned); replay must percent-encode slot values so '/{{x}}' cannot become '//host'. Two unrelated tests flaked under load average 30 (aux-node fleet_status D30 timer count, mission static-page create flow) and pass alone.
