"""Streaming reverse proxy from the public API to internal services."""

import uuid
from collections.abc import AsyncIterator
from urllib.parse import quote

import httpx
from docent_common.identity import (
    INTERNAL_TOKEN_HEADER,
    USER_ID_HEADER,
    USER_NAME_HEADER,
    User,
)
from fastapi import Request
from fastapi.responses import Response, StreamingResponse

# Headers that describe one network hop and must not be forwarded.
HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "host",
}
# Never forward credentials or identity headers a client could forge.
STRIPPED_REQUEST = HOP_BY_HOP | {
    "authorization",
    "cookie",
    INTERNAL_TOKEN_HEADER,
    USER_ID_HEADER,
    USER_NAME_HEADER,
}


async def forward(
    client: httpx.AsyncClient, request: Request, url: str, user: User, internal_token: str
) -> Response:
    headers = {k: v for k, v in request.headers.items() if k.lower() not in STRIPPED_REQUEST}
    headers[USER_ID_HEADER] = user.id
    headers[USER_NAME_HEADER] = quote(user.name)
    headers[INTERNAL_TOKEN_HEADER] = internal_token
    headers.setdefault("x-request-id", str(uuid.uuid4()))

    upstream = client.build_request(
        request.method,
        url,
        params=request.query_params,
        headers=headers,
        content=request.stream(),
    )
    try:
        response = await client.send(upstream, stream=True)
    except httpx.TimeoutException:
        return Response(
            '{"detail":"The service took too long to respond"}',
            status_code=504,
            media_type="application/json",
        )
    except httpx.TransportError:
        return Response(
            '{"detail":"The service is unavailable. Try again in a moment."}',
            status_code=503,
            media_type="application/json",
        )
    response_headers = {k: v for k, v in response.headers.items() if k.lower() not in HOP_BY_HOP}

    async def body() -> AsyncIterator[bytes]:
        # Closing here rather than in a background task: Starlette skips background tasks
        # when the stream fails partway, which would leak the pooled connection.
        try:
            async for chunk in response.aiter_raw():
                yield chunk
        finally:
            await response.aclose()

    return StreamingResponse(body(), status_code=response.status_code, headers=response_headers)
