---
name: run-the-tests-and-report
description: Run the project's checks, read failures properly and report real output.
version: 1
---
# Run the tests and report

1. Find the command (README, package.json, Makefile, CI file). Do not invent one.
2. Run it to completion. If output is long, send it to a file and read the tail and the failures.
3. For each failure: the test name, the first error line and the likely cause.
4. Report pass and fail counts and quote the real final lines.
5. Never say "tests pass" without having run them in this session.
