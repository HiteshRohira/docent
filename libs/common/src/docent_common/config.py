from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class CommonSettings(BaseSettings):
    """Settings every service reads from its environment.

    Locally these come from docker-compose; on Azure Container Apps they come from
    app settings and Key Vault-backed secrets.
    """

    model_config = SettingsConfigDict(extra="ignore")

    # Azure Database for PostgreSQL in production. Add `?sslmode=require` there.
    database_url: str = "postgresql+psycopg://docent:docent@localhost:5432/docent"
    # Sign in to Azure Database for PostgreSQL with the app's managed identity instead of a
    # password: leave the password out of DATABASE_URL and use the identity's name as user.
    database_entra_auth: bool = False
    # Message broker for Celery jobs and service events.
    rabbitmq_url: str = "amqp://guest:guest@localhost:5672//"
    # Shared secret the gateway attaches to every internal call. Services reject
    # requests without it, so only the gateway can act on behalf of a user. Required: a
    # service refuses to start without one rather than silently trusting every caller.
    internal_token: str = Field(min_length=16)
    log_level: str = "INFO"
