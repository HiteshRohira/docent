import zlib
from typing import Any

from sqlalchemy import Engine, MetaData, event, text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

# Token audience for Azure Database for PostgreSQL with Microsoft Entra authentication.
ENTRA_DB_SCOPE = "https://ossrdbms-aad.database.windows.net/.default"


def use_entra_auth(engine: Engine) -> None:
    """Use a fresh Entra ID token (managed identity) as the password for new connections.

    Tokens last about an hour, but they're only checked when a connection opens, so pooled
    connections keep working; each new connection gets a current token.
    """
    from azure.identity import DefaultAzureCredential

    credential = DefaultAzureCredential()

    @event.listens_for(engine, "do_connect")
    def _provide_token(dialect: Any, conn_rec: Any, cargs: Any, cparams: dict[str, Any]) -> None:
        cparams["password"] = credential.get_token(ENTRA_DB_SCOPE).token


def create_engine(database_url: str, *, entra_auth: bool = False) -> AsyncEngine:
    engine = create_async_engine(database_url, pool_pre_ping=True, pool_size=5, max_overflow=10)
    if entra_auth:
        use_entra_auth(engine.sync_engine)
    return engine


def create_sessionmaker(engine: AsyncEngine) -> async_sessionmaker:
    return async_sessionmaker(engine, expire_on_commit=False)


async def ensure_schema(
    engine: AsyncEngine,
    metadata: MetaData,
    *,
    extensions: tuple[str, ...] = (),
    upgrades: tuple[str, ...] = (),
) -> None:
    """Create this service's schema and tables if they don't exist.

    Every service owns one Postgres schema in the shared database and never touches
    another service's tables. An advisory lock keeps two replicas starting at the same
    time from racing each other. `upgrades` are idempotent statements (like ADD COLUMN IF
    NOT EXISTS) for columns added after a table was first created.
    """
    schema = metadata.schema
    assert schema, "service metadata must declare its own schema"
    lock_id = zlib.crc32(schema.encode())
    async with engine.begin() as conn:
        await conn.execute(text("SELECT pg_advisory_xact_lock(:id)"), {"id": lock_id})
        for extension in extensions:
            await conn.execute(text(f'CREATE EXTENSION IF NOT EXISTS "{extension}"'))
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        await conn.run_sync(metadata.create_all)
        for statement in upgrades:
            await conn.execute(text(statement))
