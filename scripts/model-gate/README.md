# model-gate: the model chosen in Welcome is the only one used (v1.4.0 cu17a)

The owner (21 Dec 2026): "Once a model is selected, it will global throughout the app." This gate checks that on the installed app. It runs on Ryzen only, after every install and before a release is called done.

```bash
MODEL_GATE_BASE=http://trellis-overlord-ryzen:4443 bash scripts/model-gate/run.sh                              # the model Welcome shows now
MODEL_GATE_BASE=http://trellis-overlord-ryzen:4443 bash scripts/model-gate/run.sh --select <provider> <model>  # another one; the found model is put back
bash scripts/model-gate/selftest.sh                                                                          # offline, no node needed
```

Tell the orchestrator before and after a live run. It writes two lines in the owner's Overlord chat and spends two short model calls.

| Step | What happens |
|---|---|
| Stops first | effibit01 in any setting, another machine online, a mission running, the chat busy, another harness running, no saved model: exit 2, nothing changed |
| Select | `PUT /mission/api/welcome`, the same call as the Save button. The gate writes no file itself |
| Files | read-only over ssh: every `agents/*.toml` but `background` must hold the selected model, and `models.toml` must have it |
| Ask | one chat line and one picture question in the Overlord chat |
| Ledger | read-only: every `usage` row since the start (all agents but `background`) must name the selected model, there must be one for the chat (lane `main`) and one for the picture (lane `vision`), and no `fallback` or `model_change` row |
| Put back | with `--select`: the found model is saved again through Welcome, also when the run breaks |

Exit 0 is PASS. Exit 1 is FAIL, with one line per reason. An app older than cu17a always fails: it writes no `vision` row.

After `--select`, `models.toml` keeps a section for the tried model, as it does when the owner tries one.
