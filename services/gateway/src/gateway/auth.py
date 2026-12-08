"""Authentication with Microsoft Entra ID access tokens (or one local user)."""

import logging

import jwt
from docent_common.identity import User
from fastapi import HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool

from .settings import Settings

log = logging.getLogger(__name__)

LOCAL_USER = User(id="local-user", name="Local Developer")


class Authenticator:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.enabled = settings.entra_enabled
        if self.enabled:
            tenant = settings.entra_tenant_id
            self.issuer = f"https://login.microsoftonline.com/{tenant}/v2.0"
            # The key set is cached for an hour and refetched when a token names an unknown
            # key. No per-key cache: it never expires, so a key Microsoft retires would
            # keep validating tokens until the gateway restarts.
            self.jwks = jwt.PyJWKClient(
                f"https://login.microsoftonline.com/{tenant}/discovery/v2.0/keys",
                lifespan=3600,
            )
            self.audiences = [
                settings.entra_api_client_id,
                f"api://{settings.entra_api_client_id}",
            ]

    async def authenticate(self, request: Request) -> User:
        if not self.enabled:
            return LOCAL_USER
        header = request.headers.get("authorization", "")
        scheme, _, token = header.partition(" ")
        if scheme.lower() != "bearer" or not token:
            raise self._unauthorized("Sign in to continue")
        try:
            signing_key = await run_in_threadpool(self.jwks.get_signing_key_from_jwt, token)
            claims = jwt.decode(
                token,
                signing_key.key,
                algorithms=["RS256"],
                audience=self.audiences,
                issuer=self.issuer,
                options={"require": ["exp", "iat", "oid"]},
            )
        except jwt.PyJWKClientConnectionError as exc:
            # Entra's signing keys are unreachable: not the user's fault, so don't sign them out.
            log.warning("Couldn't fetch Entra signing keys: %s", exc)
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, "Sign-in is unavailable. Try again shortly."
            ) from exc
        except jwt.ExpiredSignatureError as exc:
            raise self._unauthorized("Your session has expired. Sign in again.") from exc
        except jwt.PyJWTError as exc:
            log.info("Rejected token: %s", exc)
            raise self._unauthorized("Sign in to continue") from exc

        scopes = str(claims.get("scp", "")).split()
        if self.settings.entra_required_scope not in scopes:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Token is missing the required scope")
        request.state.token_expires_at = float(claims["exp"])
        name = claims.get("name") or claims.get("preferred_username") or "User"
        return User(id=str(claims["oid"]), name=str(name))

    @staticmethod
    def _unauthorized(detail: str) -> HTTPException:
        return HTTPException(
            status.HTTP_401_UNAUTHORIZED, detail, headers={"WWW-Authenticate": "Bearer"}
        )
