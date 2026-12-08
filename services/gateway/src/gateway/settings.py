from functools import lru_cache
from typing import Literal, Self

from docent_common.config import CommonSettings
from pydantic import model_validator


class Settings(CommonSettings):
    ingestion_url: str = "http://localhost:8001"
    chat_url: str = "http://localhost:8002"

    # "entra": every /api call needs a Microsoft Entra ID access token for the Docent API
    # app registration. "local": no sign-in; every request is one local user. The mode is
    # explicit so a missing Entra setting can't silently turn sign-in off.
    auth_mode: Literal["local", "entra"] = "local"
    entra_tenant_id: str = ""
    entra_api_client_id: str = ""
    entra_required_scope: str = "access_as_user"

    # Values the web app needs to start its sign-in flow (served by /api/config).
    entra_spa_client_id: str = ""
    # Largest request body the gateway forwards (uploads), checked before streaming it.
    max_request_mb: int = 55
    # The ingestion service's PDF size limit, shown by the web app before it uploads.
    max_upload_mb: int = 50

    @model_validator(mode="after")
    def _check_auth(self) -> Self:
        entra = (self.entra_tenant_id, self.entra_api_client_id, self.entra_spa_client_id)
        if self.auth_mode == "entra" and not all(entra):
            raise ValueError(
                "AUTH_MODE=entra needs ENTRA_TENANT_ID, ENTRA_API_CLIENT_ID and ENTRA_SPA_CLIENT_ID"
            )
        if self.auth_mode == "local" and any(entra):
            raise ValueError("ENTRA_* settings are set but AUTH_MODE is local; set AUTH_MODE=entra")
        return self

    @property
    def entra_enabled(self) -> bool:
        return self.auth_mode == "entra"


@lru_cache
def get_settings() -> Settings:
    return Settings()
