"""How internal services learn who the caller is.

The gateway is the only service exposed to the internet. It authenticates the user
(Microsoft Entra ID), then forwards the request with these headers:

* ``X-Internal-Token``: shared secret proving the request came from the gateway
* ``X-User-Id``: stable user id (the Entra ``oid`` claim)
* ``X-User-Name``: display name, percent-encoded so non-ASCII names survive HTTP headers
"""

import hmac
from collections.abc import Callable, Coroutine
from dataclasses import dataclass
from typing import Annotated, Any
from urllib.parse import unquote

from fastapi import Header, HTTPException, status

USER_ID_HEADER = "x-user-id"
USER_NAME_HEADER = "x-user-name"
INTERNAL_TOKEN_HEADER = "x-internal-token"  # noqa: S105 (a header name, not a secret)


@dataclass(frozen=True, slots=True)
class User:
    id: str
    name: str


def _check_token(expected: str, received: str | None) -> None:
    # An empty expected token never matches: a misconfigured service rejects everything.
    if not expected or received is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing or invalid internal token")
    if not hmac.compare_digest(expected.encode(), received.encode()):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing or invalid internal token")


def internal_only(expected_token: str) -> Callable[..., Coroutine[Any, Any, None]]:
    """Dependency for service-to-service endpoints that act on no particular user."""

    async def dependency(
        x_internal_token: Annotated[str | None, Header()] = None,
    ) -> None:
        _check_token(expected_token, x_internal_token)

    return dependency


def current_user(expected_token: str) -> Callable[..., Coroutine[Any, Any, User]]:
    """Dependency that returns the user the gateway authenticated."""

    async def dependency(
        x_internal_token: Annotated[str | None, Header()] = None,
        x_user_id: Annotated[str | None, Header()] = None,
        x_user_name: Annotated[str | None, Header()] = None,
    ) -> User:
        _check_token(expected_token, x_internal_token)
        if not x_user_id:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing user identity")
        return User(id=x_user_id, name=unquote(x_user_name or "") or "User")

    return dependency
