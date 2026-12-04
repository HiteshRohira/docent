"""Server-Sent Events helpers shared by the chat stream and the gateway event feed."""

import json
from typing import Any

SSE_HEADERS = {
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",  # tell nginx (and Azure front ends) not to buffer the stream
}


def sse_event(event: str, data: Any) -> bytes:
    payload = json.dumps(data, default=str, separators=(",", ":"))
    return f"event: {event}\ndata: {payload}\n\n".encode()


def sse_comment(comment: str = "keep-alive") -> bytes:
    return f": {comment}\n\n".encode()
