"""Gateway: the only public entry point.

* Authenticates every request (Microsoft Entra ID, or one local user in local mode).
* Routes /api/documents/* to the ingestion service and /api/conversations/* to the chat
  service, adding the caller's identity and the internal token.
* Streams live document events to the browser over Server-Sent Events.
"""

import asyncio
import logging
import re
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Any

import httpx
from docent_common.identity import User
from docent_common.logs import configure_logging
from docent_common.sse import SSE_HEADERS, sse_comment, sse_event
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.responses import Response, StreamingResponse

from .auth import Authenticator
from .events import EventHub
from .proxy import forward
from .settings import get_settings

settings = get_settings()
configure_logging(settings.log_level)
log = logging.getLogger("gateway")
authenticator = Authenticator(settings)
HEARTBEAT_S = 15.0
# Event streams end after this long (or when the sign-in token expires, if sooner) and the
# browser reconnects, so a revoked user doesn't keep receiving events on an old connection.
MAX_STREAM_S = 15 * 60
MAX_STREAMS_PER_USER = 10
# Chat requests are small JSON bodies; only uploads need the large limit.
MAX_CHAT_REQUEST_BYTES = 64 * 1024
PROXY_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"]
# Only plain path segments may be forwarded: no "..", so a request can't climb out of
# /documents or /conversations into an internal-only route on the service.
SAFE_SUBPATH = re.compile(r"(/[A-Za-z0-9_-]+)*/?")


def upstream_url(base: str, prefix: str, path: str) -> str:
    if not SAFE_SUBPATH.fullmatch(path):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return f"{base}{prefix}{path}"


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.http = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=5.0, read=300.0, write=120.0, pool=10.0),
        limits=httpx.Limits(max_connections=200, max_keepalive_connections=50),
    )
    app.state.events = EventHub(settings.rabbitmq_url)
    await app.state.events.start()
    if authenticator.enabled:
        log.info("Auth mode: Microsoft Entra ID")
    else:
        log.warning("Auth mode: LOCAL. No sign-in; every request acts as one local user.")
    yield
    await app.state.events.stop()
    await app.state.http.aclose()


app = FastAPI(
    title="Docent gateway", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None
)


async def authenticated(request: Request) -> User:
    return await authenticator.authenticate(request)


UserDep = Annotated[User, Depends(authenticated)]


@app.get("/healthz")
async def healthz() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/config")
async def client_config() -> dict[str, Any]:
    """Public settings the web app needs before sign-in."""
    limits = {"max_upload_mb": settings.max_upload_mb}
    if not authenticator.enabled:
        return {"auth": "local", **limits}
    return {
        **limits,
        "auth": "entra",
        "tenant_id": settings.entra_tenant_id,
        "client_id": settings.entra_spa_client_id,
        "api_scope": f"api://{settings.entra_api_client_id}/{settings.entra_required_scope}",
    }


@app.get("/api/me")
async def me(user: UserDep) -> dict[str, str]:
    return {"id": user.id, "name": user.name}


def check_body_size(
    request: Request, max_bytes: int, message: str = "That request is too large"
) -> None:
    length = request.headers.get("content-length", "")
    if length.isdigit() and int(length) > max_bytes:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, message)


@app.api_route("/api/documents{path:path}", methods=PROXY_METHODS)
async def documents(path: str, request: Request, user: UserDep) -> Response:
    check_body_size(
        request,
        settings.max_request_mb * 1024 * 1024,
        f"PDFs can be up to {settings.max_upload_mb} MB",
    )
    url = upstream_url(settings.ingestion_url, "/documents", path)
    return await forward(request.app.state.http, request, url, user, settings.internal_token)


@app.api_route("/api/conversations{path:path}", methods=PROXY_METHODS)
async def conversations(path: str, request: Request, user: UserDep) -> Response:
    check_body_size(request, MAX_CHAT_REQUEST_BYTES)
    url = upstream_url(settings.chat_url, "/conversations", path)
    return await forward(request.app.state.http, request, url, user, settings.internal_token)


@app.get("/api/events")
async def events(request: Request, user: UserDep) -> StreamingResponse:
    hub: EventHub = request.app.state.events
    if hub.subscriber_count(user.id) >= MAX_STREAMS_PER_USER:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many open connections")
    deadline = time.time() + MAX_STREAM_S
    expires_at = getattr(request.state, "token_expires_at", None)
    if expires_at is not None:
        deadline = min(deadline, expires_at)

    async def stream() -> AsyncIterator[bytes]:
        async with hub.subscribe(user.id) as queue:
            yield sse_event("ready", {})
            while (remaining := deadline - time.time()) > 0:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=min(HEARTBEAT_S, remaining))
                except TimeoutError:
                    yield sse_comment()  # keeps proxies from closing an idle stream
                    continue
                yield sse_event(event["type"], event)

    return StreamingResponse(stream(), media_type="text/event-stream", headers=SSE_HEADERS)
