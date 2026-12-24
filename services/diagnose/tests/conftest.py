import json
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from diagnose.llm import Settings


@dataclass
class FakeModel:
    """An OpenAI-compatible server. Each request takes the next answer; the last one repeats."""

    settings: Settings
    answers: list[tuple[int, bytes]] = field(default_factory=list)
    requests: list[dict[str, Any]] = field(default_factory=list)
    headers: list[dict[str, str]] = field(default_factory=list)
    seconds_per_byte: float = 0
    location: str | None = None

    def says(self, content: str) -> None:
        reply = {"choices": [{"message": {"content": content}}]}
        self.answers.append((200, json.dumps(reply).encode()))

    def reads(self, category: str, finding: str = "It says so.") -> None:
        self.says(json.dumps({"category": category, "finding": finding}))


@pytest.fixture
def model() -> Iterator[FakeModel]:
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            fake.requests.append(json.loads(self.rfile.read(int(self.headers["content-length"]))))
            fake.headers.append({k.lower(): v for k, v in self.headers.items()})
            status, body = fake.answers[min(len(fake.requests), len(fake.answers)) - 1]
            self.send_response(status)
            self.send_header("content-length", str(len(body)))
            if fake.location:
                self.send_header("location", fake.location)
            self.end_headers()
            try:
                if not fake.seconds_per_byte:
                    self.wfile.write(body)
                    return
                for byte in body:
                    self.wfile.write(bytes([byte]))
                    time.sleep(fake.seconds_per_byte)
            except OSError:
                pass  # the client gave up, as the tests expect

        def log_message(self, *_: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    url = f"http://127.0.0.1:{server.server_port}/v1"
    fake = FakeModel(Settings(url, "fake-1", api_key="k-123", timeout_seconds=3))
    threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
    yield fake
    server.shutdown()
    server.server_close()
