---
name: fix-a-failing-command
description: Diagnose and fix a command that fails: read the error, find the cause, change one thing, re-run.
version: 1
---
# Fix a failing command

1. Re-run the command and keep the full error. Do not guess from memory of an earlier run.
2. Read the first error, not the last; later errors are often caused by it.
3. Find the cause: search the code or config named in the message (`search_files`, `read_file`). Check the working directory, the environment and missing files first.
4. Change one thing at a time. Back up a file before editing it.
5. Re-run the same command. If it passes, run the wider test or check once.
6. If two attempts fail, stop and explain what you tried; ask the owner with `clarify` rather than looping.
7. If the fix needed real discovery, save it as a skill with `skill_manage`.
