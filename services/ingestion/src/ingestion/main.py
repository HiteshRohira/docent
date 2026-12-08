"""Document service API: uploads, document lifecycle and retrieval for the chat service."""

import logging
import re
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Annotated
from urllib.parse import quote

from azure.core.exceptions import HttpResponseError, ResourceExistsError, ResourceNotFoundError
from azure.storage.blob import ContentSettings
from docent_common.db import create_engine, create_sessionmaker, ensure_schema
from docent_common.identity import User, current_user, internal_only
from docent_common.logs import configure_logging
from fastapi import Depends, FastAPI, HTTPException, Request, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from .broker import PROCESS_DOCUMENT_TASK, celery_app, document_event, publish_event
from .models import Base, Document, DocumentStatus, UsageEvent
from .pdf_text import looks_like_pdf
from .schemas import DocumentOut, SearchRequest, SearchResponse
from .search import search
from .settings import get_settings
from .storage import async_blob_service, blob_name_for, ocr_cache_name

settings = get_settings()
configure_logging(settings.log_level)
log = logging.getLogger("ingestion")
# A queued or processing document with no progress for this long is treated as stuck
# (lost job, crashed worker) and can be retried. Longer than the worker's 16-minute hard
# time limit, so a retry never races a job that is still running.
STUCK_AFTER = timedelta(minutes=20)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    engine = create_engine(settings.database_url, entra_auth=settings.database_entra_auth)
    await ensure_schema(
        engine,
        Base.metadata,
        extensions=("vector",),
        upgrades=(
            "ALTER TABLE ingestion.documents "
            "ADD COLUMN IF NOT EXISTS retryable boolean NOT NULL DEFAULT true",
        ),
    )
    blobs = async_blob_service(settings)
    container = blobs.get_container_client(settings.blob_container)
    try:
        await container.create_container()
    except ResourceExistsError:
        pass
    except HttpResponseError as exc:
        # E.g. a managed identity that may read and write blobs but not create containers.
        log.warning("Couldn't create blob container %r (%s)", settings.blob_container, exc.reason)
    app.state.sessions = create_sessionmaker(engine)
    app.state.container = container
    yield
    await blobs.close()
    await engine.dispose()


app = FastAPI(title="Docent ingestion service", lifespan=lifespan)
UserDep = Annotated[User, Depends(current_user(settings.internal_token))]


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.app.state.sessions() as session:
        yield session


SessionDep = Annotated[AsyncSession, Depends(get_session)]


def clean_filename(name: str | None, limit: int = 200) -> str:
    """A safe display name: no control characters or path separators, a readable stem, and
    the .pdf extension kept when the name is shortened."""
    name = re.sub(r"[\x00-\x1f\x7f]", "", (name or "").replace("\\", "/")).strip()
    # Some API clients send a path; keep its last part, unless that would leave nothing.
    name = next((part.strip() for part in reversed(name.split("/")) if part.strip()), "")
    stem, dot, ext = name.rpartition(".")
    if not dot:
        stem, ext = name, ""
    if not stem.strip(" ."):
        stem = "Untitled"
    ext = ext.lower() if ext.lower() == "pdf" else ext
    suffix = f".{ext}" if ext else ""
    if len(stem) + len(suffix) > limit:
        stem = stem[: limit - len(suffix) - 1].rstrip() + "…"
    return stem + suffix


async def owned_document(session: AsyncSession, document_id: uuid.UUID, user: User) -> Document:
    doc = await session.get(Document, document_id)
    if doc is None or doc.owner_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found")
    return doc


async def delete_blob_quietly(blob_name: str) -> None:
    """Best effort: the document row is the source of truth, a leftover blob is harmless."""
    try:
        await app.state.container.delete_blob(blob_name)
    except ResourceNotFoundError:
        pass
    except Exception:
        log.warning("Couldn't delete blob %s; it's orphaned now", blob_name, exc_info=True)


async def announce(owner_id: str, payload: dict) -> None:
    try:
        await run_in_threadpool(publish_event, payload["type"], payload)
    except Exception:
        log.warning("Could not publish %s for %s", payload["type"], owner_id, exc_info=True)


async def enqueue(session: AsyncSession, doc: Document) -> DocumentOut:
    try:
        await run_in_threadpool(celery_app.send_task, PROCESS_DOCUMENT_TASK, args=[str(doc.id)])
    except Exception:
        log.exception("Could not queue document %s", doc.id)
        doc.status = DocumentStatus.FAILED
        doc.error = "Couldn't start processing. Try again in a moment."
        await session.commit()
        await session.refresh(doc)
    out = DocumentOut.model_validate(doc)
    await announce(doc.owner_id, document_event(doc.owner_id, out.model_dump(mode="json")))
    return out


@app.get("/healthz")
async def healthz() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/documents", status_code=status.HTTP_201_CREATED)
async def upload_document(file: UploadFile, user: UserDep, session: SessionDep) -> DocumentOut:
    if settings.daily_upload_limit:
        recent = await session.scalar(
            select(func.count())
            .select_from(UsageEvent)
            .where(
                UsageEvent.owner_id == user.id,
                UsageEvent.created_at >= datetime.now(UTC) - timedelta(days=1),
            )
        )
        if (recent or 0) >= settings.daily_upload_limit:
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                f"You've uploaded {settings.daily_upload_limit} PDFs in the last 24 hours. "
                "Try again later.",
            )
    max_bytes = settings.max_upload_mb * 1024 * 1024
    data = await file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE, f"PDFs can be up to {settings.max_upload_mb} MB"
        )
    if not looks_like_pdf(data[:1024]):
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "Only PDF files are supported")

    document_id = uuid.uuid4()
    blob_name = blob_name_for(user.id, str(document_id))
    await app.state.container.upload_blob(
        blob_name,
        data,
        overwrite=True,
        content_settings=ContentSettings(content_type="application/pdf"),
    )
    doc = Document(
        id=document_id,
        owner_id=user.id,
        filename=clean_filename(file.filename),
        blob_name=blob_name,
        size_bytes=len(data),
        status=DocumentStatus.QUEUED,
    )
    session.add(doc)
    session.add(UsageEvent(owner_id=user.id))
    try:
        await session.commit()
    except Exception:
        await delete_blob_quietly(blob_name)
        raise
    await session.refresh(doc)
    return await enqueue(session, doc)


@app.get("/documents")
async def list_documents(user: UserDep, session: SessionDep) -> list[DocumentOut]:
    result = await session.scalars(
        select(Document).where(Document.owner_id == user.id).order_by(Document.created_at.desc())
    )
    return [DocumentOut.model_validate(doc) for doc in result]


@app.get("/documents/{document_id}")
async def get_document(document_id: uuid.UUID, user: UserDep, session: SessionDep) -> DocumentOut:
    return DocumentOut.model_validate(await owned_document(session, document_id, user))


@app.get("/documents/{document_id}/file")
async def download_document(
    document_id: uuid.UUID, user: UserDep, session: SessionDep
) -> StreamingResponse:
    doc = await owned_document(session, document_id, user)
    try:
        downloader = await app.state.container.download_blob(doc.blob_name)
    except ResourceNotFoundError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File not found") from exc
    return StreamingResponse(
        downloader.chunks(),
        media_type="application/pdf",
        headers={
            "Content-Length": str(downloader.size),
            # The web app reads the bytes itself; as a direct link it's a download, and the
            # headers keep a crafted upload from ever running in the app's origin.
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(doc.filename)}",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=3600",
        },
    )


@app.post("/documents/{document_id}/retry")
async def retry_document(document_id: uuid.UUID, user: UserDep, session: SessionDep) -> DocumentOut:
    await owned_document(session, document_id, user)
    stuck_before = datetime.now(UTC) - STUCK_AFTER
    # One atomic UPDATE, so a double-click can't queue two jobs for the same document.
    claimed = await session.scalar(
        update(Document)
        .where(
            Document.id == document_id,
            Document.owner_id == user.id,
            or_(
                (Document.status == DocumentStatus.FAILED) & Document.retryable,
                Document.status.in_([DocumentStatus.QUEUED, DocumentStatus.PROCESSING])
                & (Document.updated_at < stuck_before),
            ),
        )
        .values(status=DocumentStatus.QUEUED, stage=None, progress=0.0, error=None, attempts=0)
        .returning(Document)
        .execution_options(synchronize_session=False)
    )
    if claimed is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Only stalled documents, or ones that failed for a reason that may pass, can be "
            "retried",
        )
    await session.commit()
    return await enqueue(session, claimed)


@app.delete("/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(document_id: uuid.UUID, user: UserDep, session: SessionDep) -> None:
    doc = await owned_document(session, document_id, user)
    blob_name = doc.blob_name
    await session.delete(doc)  # passages go with it (ON DELETE CASCADE)
    await session.commit()
    await delete_blob_quietly(blob_name)
    await delete_blob_quietly(ocr_cache_name(blob_name))
    await announce(
        user.id,
        {"type": "document.deleted", "owner_id": user.id, "document_id": str(document_id)},
    )


@app.post(
    "/internal/search",
    dependencies=[Depends(internal_only(settings.internal_token))],
)
async def search_passages(req: SearchRequest, session: SessionDep) -> SearchResponse:
    return await search(session, settings, req)
