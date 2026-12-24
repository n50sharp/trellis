#!/usr/bin/env python3
"""R200 F7 spike: measure Nous chat models (first word, done, JSON kept).

Ported JSON extraction from auxiliary/packages/mission/src/assist/assist.ts (extractJson / balancedEnd)
and prompt shape from auxiliary/packages/mission/src/assist/assist.ts (assistPrompt) and
auxiliary/packages/mission/src/chat/plain_reply.ts (PLAIN_REPLY).
"""

import argparse
import json
import os
from pathlib import Path
import re
import statistics
import sys
import time
import urllib.error
import urllib.request

DEFAULT_BASE_URL = "https://inference-api.nousresearch.com/v1"
DEFAULT_MODELS = [
    "~deepseek/deepseek-flash-latest",
    "google/gemini-3.8-flash",
    "anthropic/claude-haiku-5.5",
    "~z-ai/glm-flash-latest",
    "qwen/qwen3.8-flash",
]

SHORT_PROMPT = 'Reply with JSON only, no prose: {"say": "OK", "patch": null}'

_PLAIN_REPLY = (
    "Plain-reply rule: start with the outcome in one short plain line. Use everyday words and keep it short. "
    "Leave out ids, file paths and error codes unless the owner asks for them."
)

_PANE_HELP = (
    "You can read and drive the apps open on screen on any machine. Do it with the pane_act field of your JSON answer "
    "(it is part of the answer, not a tool call: never call a tool for it). "
    "For the pane named in the app on screen or listed under Canvas panes, put in your JSON answer "
    '"pane_act": {"node": "<node>", "pane_id": "<pane>", "kind": "snapshot|screenshot|click|type|key|scroll|navigate", '
    '"ref"?: "e12", "text"?: "...", "submit"?: true, "key"?: "...", "direction"?: "down", "url"?: "...", "intent"?: "why"} '
    "(one action per answer; the result of each comes back to you and you answer again, up to 6 times for one request). "
    "You can do this; never say you cannot. Rules: "
    "(1) To tell the owner what is on screen, first answer with kind snapshot, then name the app and quote the visible text from what came back. "
    "(2) A click or typing needs a ref from a snapshot: snapshot first, then act with that ref. "
    "(3) After you click or type, read the page again if the result does not show it, and tell the owner what the page now shows. "
    "(4) Never answer with only a promise such as I will search: put the pane_act in that same answer. "
    "(5) When the request is done, answer with no pane_act and say in plain words what you did and saw. Never type passwords. "
    "(6) Never say an action is done unless a step in this turn ran and the fresh screen shows the result. If a step failed or none ran, say so plainly. "
    "(7) Answer with ONE JSON object and stop right after its closing brace: never repeat these instructions or add text after it. "
    "(8) To put an app on the owner's screen, say the real path: the Open app button in the header of Main canvas or of Canvas 2."
)

_HANDOFF_HELP = (
    'A step or objective that names a machine\'s agent ("ask node-2 agent to ...", "@node-2 ...") belongs to THAT machine\'s agent. '
    'Hand it over: reply with ONLY {"say": "<one short plain line>", "take_work": {"machine": "<machine name>", '
    '"instruction": "<one plain line: what the steps are for>", "steps": ["<step 1>", "<step 2>", "..."]}} '
    "(one hand-off per answer). Make ONE take_work per machine: put every step of that machine in \"steps\", in the owner's order."
)

_OPERATE_SYSTEM = (
    "You answer the owner's questions about the selected mission from the mission below (its objective, steps and progress). "
    "When the owner asks you to run or start it, work through its steps in order. patch is always null."
)

_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```")


def _redact(text: str, secret: str) -> str:
    if not secret:
        return text
    return text.replace(secret, "[REDACTED]")


def _balanced_end(s: str, start: int) -> int:
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(s)):
        c = s[i]
        if in_str:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
            continue
        if c == '"':
            in_str = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i
    return -1


def check_json_kept(text: str) -> bool:
    """Return True if text contains a balanced JSON object with a string 'say' field."""
    m = _FENCE_RE.search(text)
    body = m.group(1) if m else text
    idx = body.find("{")
    while idx >= 0:
        end = _balanced_end(body, idx)
        if end >= 0:
            try:
                obj = json.loads(body[idx : end + 1])
                if isinstance(obj, dict) and isinstance(obj.get("say"), str):
                    return True
            except json.JSONDecodeError:
                pass
        idx = body.find("{", idx + 1)
    return False


def build_assist_prompt(prompt_file: str | None = None) -> str:
    """Return a redacted assistPrompt-shaped prompt (~6.6k tokens / ~26k chars)."""
    if prompt_file:
        return Path(prompt_file).read_text(encoding="utf-8")

    # Redacted mission brief (~12k chars, matching extras.brief.slice(0, 12000) in assist.ts)
    brief_steps = "\n".join(
        f"  {i:02d}. [done] Check service health and verify worker queue state on node-{(i % 2) + 1} "
        f"(redacted task summary for step {i}; confirm dashboard tile renders updated metrics without errors)."
        for i in range(1, 78)
    )
    brief = (
        "Mission: Redacted Daily Ops Check\n"
        "Objective: Verify the local and remote worker status, inspect the open browser dashboard, and summarize findings.\n"
        f"Steps:\n{brief_steps}"
    )[:12000]

    # Redacted main canvas snapshot (~6k chars, matching PAGE_CHARS = 6000 in assist.ts)
    page_rows = "\n".join(
        f"[e{100 + i}] row 'worker-{i:02d}' status='online' queue='0' last_seen='2m ago' region='local'"
        for i in range(1, 65)
    )
    page_text = page_rows[:6000]

    # Redacted conversation history (6 turns, matching HISTORY_TURNS = 6)
    history = "\n".join(
        [
            "Owner: Show me the current mission status.",
            "You: The redacted ops check mission is in progress with all worker nodes online.",
            "Owner: Are any queues backed up?",
            "You: All worker queues are at zero right now.",
            "Owner: Check the dashboard tab again and confirm.",
            "You: The dashboard tab shows all workers online and healthy.",
        ]
    )

    lines = [
        "Machines in this fleet: node-1 (overlord, online), node-2 (minion, online).",
        "",
        "You are the overlord assistant.",
        _PLAIN_REPLY,
        _PANE_HELP,
        _OPERATE_SYSTEM,
        "",
        "Current form values: {}",
        "",
        _HANDOFF_HELP,
        "Machines of this fleet: node-1 (online), node-2 (online).",
        "",
        "The selected mission (from the Operation page):",
        brief,
        "",
        'Mission snapshot: {"mission": "Redacted Daily Ops Check", "status": "running", "completed": 70, "total": 77}',
        "Canvas context: Main canvas is showing the Ops Dashboard; Canvas 2 is empty.",
        "The main canvas pane, read just now (snapshot; the refs work for a click or typing now):",
        page_text,
        "Attached browser tabs (the owner's own browser; to act on one use its node and pane_id in pane_act):",
        '  node node-1 pane tab-1 title "Ops Dashboard" https://example.invalid/dashboard',
        "Canvas panes (what the owner sees now):",
        "  node node-1 pane pane-1 app ops-dashboard https://example.invalid/dashboard",
        "",
        "Conversation so far, oldest first (each turn starts a new session, this is all you remember):",
        history,
        "",
        "Owner: Give a one-line status update on the mission.",
        "",
        'Answer with JSON only, no prose: {"say": "<your reply to the owner>", "patch": null | <partial form>}',
        "patch shape for this screen: null",
    ]
    return "\n".join(lines)


def stream_completion(
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    max_tokens: int = 200,
    timeout: float = 60.0,
) -> dict[str, object]:
    """Send a streaming chat completion request and measure first-word and done latency."""
    url = f"{base_url.rstrip('/')}/chat/completions"
    payload = json.dumps(
        {
            "model": model,
            "messages": messages,
            "stream": True,
            "max_tokens": max_tokens,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "User-Agent": "trellis-r200-spike/1.0",
        },
    )

    t0 = time.monotonic()
    first_word_s: float | None = None
    chunks: list[str] = []

    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            for raw_line in resp:
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line or not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    event = json.loads(data_str)
                except json.JSONDecodeError:
                    continue
                choices = event.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}
                content = delta.get("content")
                if isinstance(content, str) and content:
                    if first_word_s is None and content.strip():
                        first_word_s = time.monotonic() - t0
                    chunks.append(content)
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")[:300]
        except Exception:
            pass
        raise RuntimeError(_redact(f"HTTP {exc.code}: {body}", api_key)) from None
    except urllib.error.URLError as exc:
        raise RuntimeError(_redact(f"URL error: {exc.reason}", api_key)) from None
    except Exception as exc:
        raise RuntimeError(_redact(f"Request failed: {exc}", api_key)) from None

    done_s = time.monotonic() - t0
    full_text = "".join(chunks)
    if first_word_s is None and full_text:
        first_word_s = done_s
    json_kept = check_json_kept(full_text)
    return {
        "model": model,
        "first_word_s": first_word_s,
        "done_s": done_s,
        "json_kept": json_kept,
        "status": "JSON kept" if json_kept else "JSON lost",
        "chars": len(full_text),
    }


def _parse_models(raw: str | None) -> list[str]:
    if not raw:
        return list(DEFAULT_MODELS)
    models = [m.strip() for m in raw.split(",") if m.strip()]
    return models or list(DEFAULT_MODELS)


def run_benchmark(
    base_url: str,
    api_key: str,
    models: list[str],
    runs: int,
    assist_prompt: str,
    short_prompt: str = SHORT_PROMPT,
    max_tokens: int = 200,
    timeout: float = 60.0,
) -> list[dict[str, object]]:
    """Run assist and short prompts across models and return structured results."""
    results: list[dict[str, object]] = []
    prompts = [("assist", assist_prompt), ("short", short_prompt)]
    for model in models:
        for prompt_kind, prompt_text in prompts:
            for run_idx in range(1, runs + 1):
                try:
                    res = stream_completion(
                        base_url=base_url,
                        api_key=api_key,
                        model=model,
                        messages=[{"role": "user", "content": prompt_text}],
                        max_tokens=max_tokens,
                        timeout=timeout,
                    )
                    res["prompt_kind"] = prompt_kind
                    res["run"] = run_idx
                    res["error"] = None
                    fw = f"{res['first_word_s']:.3f}s" if res["first_word_s"] is not None else "n/a"
                    print(
                        f"{model} | {prompt_kind} | run {run_idx}/{runs} | "
                        f"first_word={fw} | done={res['done_s']:.3f}s | {res['status']}"
                    )
                except RuntimeError as exc:
                    msg = _redact(str(exc), api_key)
                    res = {
                        "model": model,
                        "prompt_kind": prompt_kind,
                        "run": run_idx,
                        "first_word_s": None,
                        "done_s": None,
                        "json_kept": False,
                        "status": "error",
                        "chars": 0,
                        "error": msg,
                    }
                    print(f"{model} | {prompt_kind} | run {run_idx}/{runs} | error: {msg}", file=sys.stderr)
                results.append(res)
    return results


def summarize_results(results: list[dict[str, object]]) -> list[dict[str, object]]:
    """Compute per-(model, prompt_kind) median timings and JSON kept count."""
    grouped: dict[tuple[str, str], list[dict[str, object]]] = {}
    for row in results:
        key = (str(row["model"]), str(row["prompt_kind"]))
        grouped.setdefault(key, []).append(row)

    summary: list[dict[str, object]] = []
    for (model, prompt_kind), rows in grouped.items():
        fw_vals = [float(r["first_word_s"]) for r in rows if isinstance(r.get("first_word_s"), (int, float))]
        done_vals = [float(r["done_s"]) for r in rows if isinstance(r.get("done_s"), (int, float))]
        kept_count = sum(1 for r in rows if r.get("json_kept"))
        err_count = sum(1 for r in rows if r.get("error"))
        summary.append(
            {
                "model": model,
                "prompt_kind": prompt_kind,
                "runs": len(rows),
                "errors": err_count,
                "median_first_word_s": round(statistics.median(fw_vals), 3) if fw_vals else None,
                "median_done_s": round(statistics.median(done_vals), 3) if done_vals else None,
                "json_kept": kept_count,
            }
        )
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="R200 F7: measure Nous chat models (first word, done, JSON kept)")
    parser.add_argument("--base-url", default=os.environ.get("NOUS_BASE_URL", DEFAULT_BASE_URL))
    parser.add_argument("--models", default="", help="Comma-separated model IDs (default: 5 Nous models)")
    parser.add_argument("--runs", type=int, default=3, help="Runs per prompt per model (default: 3)")
    parser.add_argument("--prompt-file", default=None, help="Optional saved redacted assist prompt file")
    parser.add_argument("--max-tokens", type=int, default=200)
    parser.add_argument("--timeout", type=float, default=60.0)
    parser.add_argument("--json-out", default=None, help="Optional path to write JSON summary/results")
    args = parser.parse_args(argv)

    api_key = os.environ.get("NOUS_API_KEY", "").strip()
    if not api_key:
        print("error: NOUS_API_KEY environment variable is required", file=sys.stderr)
        return 1

    models = _parse_models(args.models)
    assist_prompt = build_assist_prompt(args.prompt_file)
    results = run_benchmark(
        base_url=args.base_url,
        api_key=api_key,
        models=models,
        runs=args.runs,
        assist_prompt=assist_prompt,
        max_tokens=args.max_tokens,
        timeout=args.timeout,
    )
    summary = summarize_results(results)

    print("\nSummary:")
    for row in summary:
        fw = f"{row['median_first_word_s']:.3f}s" if row["median_first_word_s"] is not None else "n/a"
        dn = f"{row['median_done_s']:.3f}s" if row["median_done_s"] is not None else "n/a"
        print(
            f"{row['model']} | {row['prompt_kind']} | median_first_word={fw} | "
            f"median_done={dn} | json_kept={row['json_kept']}/{row['runs']} | errors={row['errors']}"
        )

    if args.json_out:
        Path(args.json_out).write_text(
            json.dumps({"summary": summary, "runs": results}, indent=2) + "\n",
            encoding="utf-8",
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
