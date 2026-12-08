"""Hybrid retrieval: Postgres full-text search plus pgvector similarity when embeddings exist.

The two ranked lists are merged with Reciprocal Rank Fusion (RRF): each passage scores
1 / (60 + rank) in every list it appears in, so passages that both methods like win.
"""

import logging
import re
import uuid
from typing import Any

from sqlalchemy import case, func, literal, or_, select, text
from sqlalchemy.exc import SQLAlchemyError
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


# Scripts written without spaces between words (Chinese, Japanese, Thai). Postgres full-text
# search can't split them into words, so they're matched by overlapping character pairs.
UNSPACED = re.compile(r"[\u0e00-\u0e7f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+")
MAX_BIGRAMS = 24


def unspaced_bigrams(query: str) -> list[str]:
    """Overlapping two-character pieces of the unspaced runs in a query, without repeats:
    "営業時間" -> ["営業", "業時", "時間"]. Only those characters, so nothing to escape."""
    pieces: list[str] = []
    for run in UNSPACED.findall(query):
        pieces += [run] if len(run) < 2 else [run[i : i + 2] for i in range(len(run) - 1)]
    return list(dict.fromkeys(pieces))[:MAX_BIGRAMS]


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
    rows = list((await session.execute(stmt)).all())
    if rows:
        return rows
    return await _unspaced(session, req, limit)


async def _unspaced(session: AsyncSession, req: SearchRequest, limit: int) -> list[Any]:
    """Substring match for Chinese, Japanese and Thai questions, ranked by how many of the
    question's character pairs a passage contains."""
    bigrams = unspaced_bigrams(req.query)
    if not bigrams:
        return []
    found = [Chunk.content.contains(bigram) for bigram in bigrams]
    matched = sum((case((cond, 1), else_=0) for cond in found), start=literal(0))
    stmt = (
        select(*_columns(), matched.label("score"))
        .join(Document, Document.id == Chunk.document_id)
        .where(*_scope(req), or_(*found))
        .order_by(matched.desc())
        .limit(limit)
    )
    return list((await session.execute(stmt)).all())


async def _query_vector(settings: Settings, query: str) -> list[float] | None:
    try:
        return await embed_query(settings, query)
    except Exception:
        log.warning("Query embedding failed; using full-text search only", exc_info=True)
        return None


async def _vector(
    session: AsyncSession, vector: list[float], req: SearchRequest, limit: int
) -> list[Any]:
    try:
        # A savepoint, so a failure here (e.g. an older pgvector without iterative scans)
        # leaves the transaction usable and the full-text results stand.
        async with session.begin_nested():
            return await _nearest(session, vector, req, limit)
    except SQLAlchemyError:
        log.warning("Vector search failed; using full-text search only", exc_info=True)
        return []


async def _nearest(
    session: AsyncSession, vector: list[float], req: SearchRequest, limit: int
) -> list[Any]:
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
    return spread_across_documents(list((await session.execute(stmt)).all()), req.top_k)


def spread_across_documents(rows: list[Any], limit: int) -> list[Any]:
    """Pick up to `limit` rows: an even spread of each document's pages, taken in turn from
    each document so the first few already cover every document in scope."""
    by_doc: dict[Any, list[Any]] = {}
    for row in rows:
        by_doc.setdefault(row.document_id, []).append(row)
    docs = list(by_doc.values())
    quota = [limit // len(docs) + (i < limit % len(docs)) for i in range(len(docs))] if docs else []
    picks = []
    for doc_rows, n in zip(docs, quota, strict=True):
        n = min(n, len(doc_rows))
        step = len(doc_rows) / n if n else 0
        picks.append([doc_rows[int(i * step)] for i in range(n)])
    # Give pages that small documents couldn't use to the larger ones.
    spare = limit - sum(map(len, picks))
    for doc_rows, picked in zip(docs, picks, strict=True):
        extra = [row for row in doc_rows if row not in picked][:spare]
        picked.extend(extra)
        spare -= len(extra)
        picked.sort(key=doc_rows.index)
    out = []
    for i in range(max(map(len, picks), default=0)):
        out.extend(picked[i] for picked in picks if i < len(picked))
    return out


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

    # Embed the question first: the call can take a while, and the database connection
    # shouldn't sit idle in a transaction meanwhile.
    vector = await _query_vector(settings, req.query) if settings.embeddings_enabled else None
    candidates = req.top_k * 3
    ranked_lists = [await _full_text(session, req, candidates)]
    if vector is not None:
        ranked_lists.append(await _vector(session, vector, req, candidates))

    scores: dict[uuid.UUID, float] = {}
    rows: dict[uuid.UUID, Any] = {}
    for ranked in ranked_lists:
        for rank, row in enumerate(ranked):
            rows[row.id] = row
            scores[row.id] = scores.get(row.id, 0.0) + 1.0 / (RRF_K + rank + 1)

    if scores:
        best = sorted(scores, key=scores.__getitem__, reverse=True)[: req.top_k]
        return SearchResponse(mode="relevant", hits=[_hit(rows[i], scores[i]) for i in best])

    # Nothing matched: say so, but show what the documents do cover.
    overview = await _overview(session, req)
    return SearchResponse(mode="fallback", hits=[_hit(row, 0.0) for row in overview])
