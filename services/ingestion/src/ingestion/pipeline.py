"""The Celery job that turns an uploaded PDF into searchable passages.

Steps: download from Blob Storage -> extract the text layer -> OCR scanned pages
(Document Intelligence) -> split into passages -> embed (optional) -> store in Postgres.
Progress is written to the database and published as events as the job goes.
"""

import json
import logging
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from functools import lru_cache

import openai
from azure.core.exceptions import ResourceNotFoundError, ServiceRequestError, ServiceResponseError
from azure.storage.blob import BlobServiceClient
from celery.exceptions import SoftTimeLimitExceeded
from docent_common.db import use_entra_auth
from sqlalchemy import Engine, create_engine, delete, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, sessionmaker

from .broker import PROCESS_DOCUMENT_TASK, celery_app, document_event, publish_event
from .chunking import chunk_text
from .embeddings import BATCH_SIZE, embed_texts
from .models import Chunk, Document, DocumentStatus
from .ocr import ocr_pages
from .pdf_text import InvalidPdfError, extract_pages, needs_ocr
from .schemas import DocumentOut
from .settings import Settings, get_settings
from .storage import blob_service, ocr_cache_name

log = logging.getLogger(__name__)

# Failures worth retrying: the database, storage or model endpoint was briefly unreachable.
# Rate limits aren't here: the OpenAI client already backs off and retries them, and
# rerunning the whole job would pay for OCR again.
TRANSIENT_ERRORS = (
    OperationalError,
    ServiceRequestError,
    ServiceResponseError,
    openai.APIConnectionError,
    openai.InternalServerError,
)
PUBLISH_INTERVAL_S = 0.25
# Runs per upload or retry, counting Celery retries and redeliveries after a worker crash.
MAX_ATTEMPTS = 5

_engine: Engine | None = None
_sessions: sessionmaker[Session] | None = None


def _get_engine() -> Engine:
    global _engine, _sessions
    if _engine is None:
        settings = get_settings()
        _engine = create_engine(
            settings.database_url,
            pool_pre_ping=True,
            pool_size=3,
            # The lock connection sits idle through OCR and embedding; keepalives stop
            # cloud load balancers from dropping it.
            connect_args={
                "keepalives": 1,
                "keepalives_idle": 30,
                "keepalives_interval": 10,
                "keepalives_count": 5,
            },
        )
        if settings.database_entra_auth:
            use_entra_auth(_engine)
        # expire_on_commit=False: reading the document after a commit must not open a new
        # transaction that then sits idle through minutes of OCR and embedding.
        _sessions = sessionmaker(_engine, expire_on_commit=False)
    return _engine


def _session() -> Session:
    _get_engine()
    assert _sessions is not None
    return _sessions()


@lru_cache
def _blobs() -> BlobServiceClient:
    """One Blob Storage client (and credential) per worker process, reused across jobs."""
    return blob_service(get_settings())


class AlreadyRunning(Exception):
    """Another worker is processing this document right now."""


@contextmanager
def document_lock(document_id: str) -> Iterator[None]:
    """Hold a Postgres advisory lock for the document so two jobs never index it at once.

    Uses its own autocommit connection, so no transaction stays open during the job.
    """
    # A signed 64-bit key from the document's UUID (advisory lock keys are bigint).
    key = int.from_bytes(uuid.UUID(document_id).bytes[:8], "big", signed=True)
    with _get_engine().connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        if not conn.execute(text("SELECT pg_try_advisory_lock(:k)"), {"k": key}).scalar():
            raise AlreadyRunning(document_id)
        try:
            yield
        finally:
            try:
                conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": key})
            except OperationalError:
                # The connection dropped, which already released the lock. Don't let that
                # replace the job's own result or error.
                log.warning("Lock connection for %s was lost", document_id)
                conn.invalidate()


def _publish(doc: Document) -> None:
    payload = DocumentOut.model_validate(doc).model_dump(mode="json")
    try:
        publish_event("document.updated", document_event(doc.owner_id, payload))
    except Exception:
        # Events only drive live UI updates; the database stays the source of truth.
        log.warning("Could not publish event for document %s", doc.id, exc_info=True)


class ProgressReporter:
    def __init__(self, session: Session, doc: Document) -> None:
        self.session = session
        self.doc = doc
        self._last_publish = 0.0

    def update(self, *, force: bool = False, **fields: object) -> None:
        for name, value in fields.items():
            setattr(self.doc, name, value)
        self.session.commit()
        now = time.monotonic()
        if force or now - self._last_publish >= PUBLISH_INTERVAL_S:
            self._last_publish = now
            _publish(self.doc)


def ocr_with_cache(
    settings: Settings, blob_name: str, data: bytes, pages: list[int]
) -> dict[int, str]:
    """OCR the pages once per document, even when the job is retried or redelivered.

    OCR is billed per page, so the result is kept next to the PDF in Blob Storage and
    reused by later attempts (e.g. after the embedding step failed).
    """
    cache = _blobs().get_blob_client(settings.blob_container, ocr_cache_name(blob_name))
    try:
        cached = json.loads(cache.download_blob().readall())
        return {int(number): text for number, text in cached.items()}
    except ResourceNotFoundError:
        pass
    texts = ocr_pages(settings, data, pages)
    try:
        cache.upload_blob(json.dumps(texts), overwrite=True)
    except Exception:
        log.warning("Couldn't cache OCR text for %s", blob_name, exc_info=True)
    return texts


def run(document_id: str) -> None:
    settings = get_settings()
    with _session() as session:
        doc = session.get(Document, uuid.UUID(document_id))
        if doc is None:
            log.info("Document %s was deleted before processing started", document_id)
            return
        if doc.status == DocumentStatus.READY:
            log.info("Document %s is already indexed; skipping duplicate job", document_id)
            return
        if doc.attempts >= MAX_ATTEMPTS:
            raise InvalidPdfError("This PDF couldn't be processed after several attempts.")
        progress = ProgressReporter(session, doc)
        progress.update(
            attempts=doc.attempts + 1,
            status=DocumentStatus.PROCESSING,
            stage="extracting",
            progress=0.05,
            error=None,
            force=True,
        )

        blob = _blobs().get_blob_client(settings.blob_container, doc.blob_name)
        data = blob.download_blob().readall()
        pages = extract_pages(data, settings.max_pdf_pages)
        progress.update(page_count=len(pages), progress=0.25, force=True)

        scanned = [number for number, text in enumerate(pages, start=1) if needs_ocr(text)]
        if settings.max_ocr_pages:
            scanned = scanned[: settings.max_ocr_pages]
        ocr_count = 0
        if scanned and settings.ocr_enabled:
            progress.update(stage="ocr", progress=0.3, force=True)
            for number, text in ocr_with_cache(settings, doc.blob_name, data, scanned).items():
                if text and 0 < number <= len(pages):
                    pages[number - 1] = text
                    ocr_count += 1
        unreadable = sum(1 for text in pages if needs_ocr(text))

        passages = [
            (number, index, passage)
            for number, text in enumerate(pages, start=1)
            for index, passage in enumerate(chunk_text(text))
        ]
        if not passages:
            hint = "" if settings.ocr_enabled else " It looks scanned, and OCR isn't configured."
            raise InvalidPdfError(f"No readable text was found in this PDF.{hint}")

        vectors: list[list[float]] | None = None
        if settings.embeddings_enabled:
            progress.update(stage="embedding", progress=0.5, force=True)
            vectors = []
            texts = [text for _, _, text in passages]
            for start in range(0, len(texts), BATCH_SIZE):
                vectors.extend(embed_texts(settings, texts[start : start + BATCH_SIZE]))
                progress.update(progress=0.5 + 0.4 * len(vectors) / len(texts))

        progress.update(stage="indexing", progress=0.92, force=True)
        # Delete first so a retried job never leaves duplicate passages behind.
        session.execute(delete(Chunk).where(Chunk.document_id == doc.id))
        session.add_all(
            Chunk(
                document_id=doc.id,
                owner_id=doc.owner_id,
                page=page,
                chunk_index=index,
                content=text,
                embedding=vectors[i] if vectors else None,
            )
            for i, (page, index, text) in enumerate(passages)
        )
        progress.update(
            status=DocumentStatus.READY,
            stage=None,
            progress=1.0,
            chunk_count=len(passages),
            ocr_page_count=ocr_count,
            unreadable_page_count=unreadable,
            force=True,
        )
        log.info("Indexed %s: %d pages, %d passages", doc.filename, len(pages), len(passages))


def mark_failed(document_id: str, message: str, *, retryable: bool = True) -> None:
    try:
        _mark_failed(document_id, message, retryable)
    except Exception:
        # The database itself is down. The document stays "processing"; the retry endpoint
        # accepts documents stuck like that once they've been idle for a while.
        log.exception("Could not mark document %s as failed", document_id)


def _mark_failed(document_id: str, message: str, retryable: bool) -> None:
    with _session() as session:
        doc = session.get(Document, uuid.UUID(document_id))
        if doc is None:
            return
        doc.status = DocumentStatus.FAILED
        doc.stage = None
        doc.error = message
        doc.retryable = retryable
        session.commit()
        _publish(doc)


@celery_app.task(name=PROCESS_DOCUMENT_TASK, bind=True, max_retries=3)
def process_document(self, document_id: str) -> None:  # type: ignore[no-untyped-def]
    try:
        with document_lock(document_id):
            run(document_id)
    except AlreadyRunning:
        if self.request.retries < self.max_retries:
            # Possibly a manual retry while the old job is still winding down.
            raise self.retry(countdown=60) from None
        log.info("Document %s is already being processed; dropping duplicate job", document_id)
    except SoftTimeLimitExceeded:
        mark_failed(document_id, "Processing took too long. Try again, or split the PDF.")
    except TRANSIENT_ERRORS as exc:
        if self.request.retries < self.max_retries:
            log.warning("Transient error on %s, retrying: %s", document_id, exc)
            raise self.retry(exc=exc, countdown=5 * 2**self.request.retries) from exc
        mark_failed(document_id, "Processing failed after several attempts. Try again later.")
    except ResourceNotFoundError:
        mark_failed(
            document_id,
            "The uploaded file is missing from storage. Upload it again.",
            retryable=False,
        )
    except InvalidPdfError as exc:
        mark_failed(document_id, str(exc), retryable=False)
    except Exception:
        log.exception("Processing %s failed", document_id)
        mark_failed(document_id, "Something went wrong while processing this PDF.")
