"""Hybrid retrieval: Postgres full-text search plus pgvector similarity when embeddings exist.

The two ranked lists are merged with Reciprocal Rank Fusion (RRF): each passage scores
1 / (60 + rank) in every list it appears in, so passages that both methods like win.
"""

import logging
import re
import uuid
from typing import Any

from sqlalchemy import case, func, literal, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from .embeddings import embed_query
from .models import Chunk, Document, DocumentStatus
from .schemas import SearchHit, SearchRequest, SearchResponse
from .settings import Settings

log = logging.getLogger(__name__)
RRF_K = 60
MAX_QUERY_TERMS = 32
# Requests about the document as a whole, which no single passage answers.
OVERVIEW_REQUEST = re.compile(
    r"\b(summar\w*|overview|tl;?dr|key (points|takeaways)|main (points|ideas|topics)|"
    r"what (is|are) (this|these) (document|pdf|file)s?( about)?)\b",
    re.IGNORECASE,
)


# Words that say nothing about *which* part of a document is wanted.
GENERIC_WORDS = frozenset(
    """a an and are about all can could do does for from give i in is it its me my of on
    or our please s show tell that the their them these this those to us we what whole
    with you your doc docs document documents pdf pdfs file files report paper handbook
    manual guide book article contract deck presentation""".split()  # noqa: SIM905
)


def query_terms(query: str) -> list[str]:
    """Words made of letters and digits (any script) only, so user input can never inject
    tsquery operators."""
    return re.findall(r"[^\W_]+", query.lower())[:MAX_QUERY_TERMS]


def wants_overview(query: str) -> bool:
    """True for "summarize this" style requests, but not "summarize the vacation policy",
    which names a topic and is better answered by the passages about it."""
    if not OVERVIEW_REQUEST.search(query):
        return False
    topic = [t for t in query_terms(OVERVIEW_REQUEST.sub(" ", query)) if t not in GENERIC_WORDS]
    return not topic


def _columns() -> tuple[Any, ...]:
    return (Chunk.id, Chunk.document_id, Document.filename, Chunk.page, Chunk.content)


def _scope(req: SearchRequest) -> list[Any]:
    conditions = [Chunk.owner_id == req.owner_id, Document.status == DocumentStatus.READY]
    if req.document_ids:
        conditions.append(Chunk.document_id.in_(req.document_ids))
    return conditions


async def _full_text(session: AsyncSession, req: SearchRequest, limit: int) -> list[Any]:
    terms = list(dict.fromkeys(query_terms(req.query)))
    if not terms:
        return []
    # Match any term, then rank passages by how many distinct terms they contain, and by
    # ts_rank_cd (term density) within that. Words repeated everywhere, like "days",
    # can't outrank a passage that matches the whole question.
    tsquery = func.to_tsquery("english", " | ".join(terms))
    matched = sum(
        (
            case((Chunk.tsv.op("@@")(func.to_tsquery("english", term)), 1), else_=0)
            for term in terms
        ),
        start=literal(0),
    )
    rank = func.ts_rank_cd(Chunk.tsv, tsquery)
    stmt = (
        select(*_columns(), (matched + rank).label("score"))
        .join(Document, Document.id == Chunk.document_id)
        .where(*_scope(req), Chunk.tsv.op("@@")(tsquery))
        .order_by(matched.desc(), rank.desc())
        .limit(limit)
    )
    return list((await session.execute(stmt)).all())


async def _vector(
    session: AsyncSession, settings: Settings, req: SearchRequest, limit: int
) -> list[Any]:
    try:
        vector = await embed_query(settings, req.query)
    except Exception:
        log.warning("Query embedding failed; using full-text search only", exc_info=True)
        return []
    # The HNSW index finds the nearest passages across all users before the owner and
    # document filters apply; iterative scans keep searching until enough rows pass them.
    await session.execute(text("SET LOCAL hnsw.iterative_scan = 'relaxed_order'"))
    await session.execute(text("SET LOCAL hnsw.ef_search = 100"))
    distance = Chunk.embedding.cosine_distance(vector)
    stmt = (
        select(*_columns(), (1 - distance).label("score"))
        .join(Document, Document.id == Chunk.document_id)
        .where(*_scope(req), Chunk.embedding.is_not(None))
        .order_by(distance)
        .limit(limit)
    )
    # Relaxed ordering can return rows slightly out of order; restore it.
    return sorted((await session.execute(stmt)).all(), key=lambda row: row.score, reverse=True)


async def _overview(session: AsyncSession, req: SearchRequest) -> list[Any]:
    """Passages spread across each document in scope, for questions like "summarize this".

    Takes the first passage of every page, then keeps an even spread of those pages so a
    long document is represented from beginning to end.
    """
    position = (
        func.row_number()
        .over(partition_by=(Chunk.document_id, Chunk.page), order_by=Chunk.chunk_index)
        .label("position")
    )
    inner = (
        select(*_columns(), position, Document.created_at)
        .join(Document, Document.id == Chunk.document_id)
        .where(*_scope(req))
        .subquery()
    )
    stmt = (
        select(inner.c.id, inner.c.document_id, inner.c.filename, inner.c.page, inner.c.content)
        .where(inner.c.position == 1)
        .order_by(inner.c.created_at.desc(), inner.c.page)
        .limit(500)
    )
    rows = list((await session.execute(stmt)).all())
    if len(rows) <= req.top_k:
        return rows
    step = len(rows) / req.top_k
    return [rows[int(i * step)] for i in range(req.top_k)]


def _hit(row: Any, score: float) -> SearchHit:
    return SearchHit(
        chunk_id=row.id,
        document_id=row.document_id,
        filename=row.filename,
        page=row.page,
        content=row.content,
        score=round(score, 6),
    )


async def search(session: AsyncSession, settings: Settings, req: SearchRequest) -> SearchResponse:
    if wants_overview(req.query):
        overview = await _overview(session, req)
        if overview:
            return SearchResponse(mode="overview", hits=[_hit(row, 0.0) for row in overview])

    candidates = req.top_k * 3
    ranked_lists = [await _full_text(session, req, candidates)]
    if settings.embeddings_enabled:
        ranked_lists.append(await _vector(session, settings, req, candidates))

    scores: dict[uuid.UUID, float] = {}
    rows: dict[uuid.UUID, Any] = {}
    for ranked in ranked_lists:
        for rank, row in enumerate(ranked):
            rows[row.id] = row
            scores[row.id] = scores.get(row.id, 0.0) + 1.0 / (RRF_K + rank + 1)

    if scores:
        best = sorted(scores, key=scores.__getitem__, reverse=True)[: req.top_k]
        return SearchResponse(mode="relevant", hits=[_hit(rows[i], scores[i]) for i in best])

    overview = await _overview(session, req)
    return SearchResponse(mode="overview", hits=[_hit(row, 0.0) for row in overview])
