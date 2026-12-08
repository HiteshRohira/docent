import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class DocumentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    filename: str
    size_bytes: int
    status: str
    stage: str | None
    progress: float
    page_count: int | None
    chunk_count: int
    ocr_page_count: int
    unreadable_page_count: int
    error: str | None
    retryable: bool
    created_at: datetime
    updated_at: datetime


class SearchRequest(BaseModel):
    owner_id: str
    query: str = Field(max_length=4000)
    # Empty means "all of the user's documents".
    document_ids: list[uuid.UUID] = Field(default_factory=list)
    top_k: int = Field(default=6, ge=1, le=20)


class SearchHit(BaseModel):
    chunk_id: uuid.UUID
    document_id: uuid.UUID
    filename: str
    page: int
    content: str
    score: float


class SearchResponse(BaseModel):
    # "relevant": hits matched the query. "overview": a "summarize this" request, answered
    # with passages spread across the documents. "fallback": nothing matched, so these are
    # the same spread of passages, to show what the documents cover instead.
    mode: str
    hits: list[SearchHit]
