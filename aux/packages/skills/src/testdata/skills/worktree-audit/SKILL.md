---
name: worktree-audit
description: "Use when worktrees pile up. Read-only prune audit."
version: 0.1.0
license: MIT
metadata:
  hermes:
    tags: [git, worktree, cleanup, factory]
    related_skills: [superpowers:using-git-worktrees, local-service-management]
---

# Worktree audit

Adapted for Hermes from pstack `worktree-audit.sh` (cursor/plugins, MIT, audited commit 93b916d). Cursor transcript and Origin CLI parts removed, `git fetch` removed, recency now uses the last commit date. The script never deletes, fetches or writes.

```bash
bash ~/.hermes/skills/software-development/worktree-audit/scripts/worktree-audit.sh -b <base-ref> <repo-path>
```

Pass `-b` with the branch work actually merges into (for mission-control: `converge/vaos-core`), because origin/HEAD is often not it. Columns: SIZE, AGE, MERGED (is HEAD an ancestor of base), DIRTY (`wip:N` tracked edits, `scratch:N` untracked only), REMOTE, PR (needs `gh` and `jq`), BUCKET, WORKTREE.

Buckets: `hold-wip` (tracked edits), `hold-open-pr`, `verify-recent` (last commit within 4 days, may be an active build), `safe` (merged or has a PR), `review` (unmerged, no PR).

Rules:
- The bucket is a suggestion. Deletion is a separate step: show the list to Cheng, remove only the ones he approves with `git worktree remove <path>`, never `rm -rf`.
- Detached `rel-*` worktrees with `wip` are release checkouts: read before touching.
- A worktree with no remote and `MERGED=no` holds the only copy of its commits: never prune it.
- Squash-merged branches show `MERGED=no`; trust PR state there.
