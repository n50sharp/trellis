#!/usr/bin/env python3
"""Unit tests for scripts/r200_chat_models.py (R200 F7 Nous chat model speed/JSON spike)."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
import unittest


SCRIPTS_DIR = Path(__file__).resolve().parent
SCRIPT_PATH = SCRIPTS_DIR / "r200_chat_models.py"
SECRET_SENTINEL = "sk-nous-secret-sentinel-9999"


def _load_module():
    if str(SCRIPTS_DIR) not in sys.path:
        sys.path.insert(0, str(SCRIPTS_DIR))
    import r200_chat_models  # noqa: PLC0415

    return r200_chat_models


class _StubState:
    def __init__(self, chunks=None, status_code=200, error_body="upstream error"):
        self.chunks = chunks if chunks is not None else [(0.0, '{"say": "OK", "patch": null}')]
        self.status_code = status_code
        self.error_body = error_body
        self.requests = []
        self.lock = threading.Lock()


def _make_handler(state: _StubState):
    class _Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format, *args):  # noqa: A002
            return

        def do_POST(self):  # noqa: N802
            length = int(self.headers.get("Content-Length", "0"))
            raw_body = self.rfile.read(length)
            parsed_body = json.loads(raw_body.decode("utf-8")) if raw_body else {}
            with state.lock:
                state.requests.append(
                    {
                        "path": self.path,
                        "authorization": self.headers.get("Authorization", ""),
                        "body": parsed_body,
                    }
                )

            if self.path not in ("/v1/chat/completions", "/chat/completions"):
                payload = b'{"error":"not found"}'
                self.send_response(404)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return

            if state.status_code != 200:
                payload = json.dumps({"error": {"message": state.error_body}}).encode("utf-8")
                self.send_response(state.status_code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return

            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "close")
            self.end_headers()

            for delay_s, text in state.chunks:
                if delay_s > 0:
                    time.sleep(delay_s)
                event = {"choices": [{"delta": {"content": text}}]}
                line = f"data: {json.dumps(event)}\n\n".encode("utf-8")
                self.wfile.write(line)
                self.wfile.flush()

            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()

    return _Handler


class _StubServer:
    def __init__(self, state: _StubState):
        self.state = state
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), _make_handler(state))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self):
        self.thread.start()
        host, port = self.server.server_address
        self.base_url = f"http://{host}:{port}/v1"
        return self

    def __exit__(self, exc_type, exc, tb):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)


class TestR200ChatModels(unittest.TestCase):
    def test_stub_streaming_timing(self):
        mod = _load_module()
        state = _StubState(
            chunks=[
                (0.08, '{"say": "Hello'),
                (0.08, ' world", "patch": null}'),
            ]
        )
        with _StubServer(state) as stub:
            result = mod.stream_completion(
                base_url=stub.base_url,
                api_key=SECRET_SENTINEL,
                model="m1",
                messages=[{"role": "user", "content": "Say hello."}],
            )

        self.assertIsInstance(result["first_word_s"], float)
        self.assertIsInstance(result["done_s"], float)
        self.assertGreaterEqual(result["first_word_s"], 0.05)
        self.assertLess(result["first_word_s"], result["done_s"])
        self.assertGreaterEqual(result["done_s"], 0.12)
        self.assertTrue(result["json_kept"])

    def test_json_kept_vs_json_lost(self):
        mod = _load_module()
        self.assertTrue(mod.check_json_kept('{"say": "OK", "patch": null}'))
        self.assertFalse(mod.check_json_kept("Sure, I can help with that."))
        self.assertFalse(mod.check_json_kept('{"patch": null}'))
        self.assertTrue(mod.check_json_kept('```json\n{"say": "Hello"}\n```'))

    def test_cli_marks_json_kept_and_json_lost(self):
        state_kept = _StubState(chunks=[(0.0, '{"say": "OK", "patch": null}')])
        with _StubServer(state_kept) as stub:
            env = {k: v for k, v in os.environ.items() if k != "NOUS_API_KEY"}
            env["NOUS_API_KEY"] = SECRET_SENTINEL
            proc_kept = subprocess.run(
                [sys.executable, "-I", str(SCRIPT_PATH), "--base-url", stub.base_url, "--models", "m1", "--runs", "1"],
                env=env,
                capture_output=True,
                text=True,
                timeout=10,
            )
        self.assertEqual(proc_kept.returncode, 0, proc_kept.stderr)
        self.assertIn("JSON kept", proc_kept.stdout)

        state_lost = _StubState(chunks=[(0.0, "Sure, I can help with that.")])
        with _StubServer(state_lost) as stub:
            env = {k: v for k, v in os.environ.items() if k != "NOUS_API_KEY"}
            env["NOUS_API_KEY"] = SECRET_SENTINEL
            proc_lost = subprocess.run(
                [sys.executable, "-I", str(SCRIPT_PATH), "--base-url", stub.base_url, "--models", "m1", "--runs", "1"],
                env=env,
                capture_output=True,
                text=True,
                timeout=10,
            )
        self.assertEqual(proc_lost.returncode, 0, proc_lost.stderr)
        self.assertIn("JSON lost", proc_lost.stdout)

    def test_secret_redaction_on_success_and_http_500(self):
        for status_code in (200, 500):
            with self.subTest(status_code=status_code):
                state = _StubState(
                    chunks=[(0.0, '{"say": "OK"}')],
                    status_code=status_code,
                    error_body=f"bad request with {SECRET_SENTINEL}",
                )
                with _StubServer(state) as stub:
                    env = {k: v for k, v in os.environ.items() if k != "NOUS_API_KEY"}
                    env["NOUS_API_KEY"] = SECRET_SENTINEL
                    proc = subprocess.run(
                        [
                            sys.executable,
                            "-I",
                            str(SCRIPT_PATH),
                            "--base-url",
                            stub.base_url,
                            "--models",
                            "m1",
                            "--runs",
                            "1",
                        ],
                        env=env,
                        capture_output=True,
                        text=True,
                        timeout=10,
                    )

                self.assertNotIn(SECRET_SENTINEL, proc.stdout)
                self.assertNotIn(SECRET_SENTINEL, proc.stderr)
                self.assertGreaterEqual(len(state.requests), 1)
                self.assertEqual(state.requests[0]["authorization"], f"Bearer {SECRET_SENTINEL}")

    def test_missing_nous_api_key_exits_nonzero_without_traceback(self):
        state = _StubState()
        with _StubServer(state) as stub:
            env = {k: v for k, v in os.environ.items() if k != "NOUS_API_KEY"}
            proc = subprocess.run(
                [sys.executable, "-I", str(SCRIPT_PATH), "--base-url", stub.base_url, "--models", "m1", "--runs", "1"],
                env=env,
                capture_output=True,
                text=True,
                timeout=10,
            )

        self.assertNotEqual(proc.returncode, 0)
        self.assertNotIn("Traceback (most recent call last)", proc.stdout)
        self.assertNotIn("Traceback (most recent call last)", proc.stderr)
        self.assertEqual(len(state.requests), 0)

    def test_prompt_shapes_and_three_runs(self):
        mod = _load_module()
        self.assertEqual(len(mod.DEFAULT_MODELS), 5)
        self.assertIn("~deepseek/deepseek-flash-latest", mod.DEFAULT_MODELS)

        assist_prompt = mod.build_assist_prompt()
        self.assertGreaterEqual(len(assist_prompt), 20000)
        self.assertLessEqual(len(assist_prompt), 32000)
        self.assertIn("Plain-reply rule", assist_prompt)

        state = _StubState(chunks=[(0.0, '{"say": "OK"}')])
        with _StubServer(state) as stub:
            env = {k: v for k, v in os.environ.items() if k != "NOUS_API_KEY"}
            env["NOUS_API_KEY"] = SECRET_SENTINEL
            proc = subprocess.run(
                [sys.executable, "-I", str(SCRIPT_PATH), "--base-url", stub.base_url, "--runs", "3", "--models", "m1"],
                env=env,
                capture_output=True,
                text=True,
                timeout=10,
            )

        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(len(state.requests), 6)

        assist_count = 0
        short_count = 0
        for req in state.requests:
            self.assertEqual(req["body"].get("model"), "m1")
            self.assertTrue(req["body"].get("stream"))
            msgs = req["body"].get("messages", [])
            joined = "\n".join(str(m.get("content", "")) for m in msgs)
            if "Plain-reply rule" in joined and len(joined) >= 20000:
                assist_count += 1
            elif len(joined) < 500:
                short_count += 1

        self.assertEqual(assist_count, 3)
        self.assertEqual(short_count, 3)


if __name__ == "__main__":
    unittest.main()
