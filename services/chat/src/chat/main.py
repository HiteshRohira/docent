"""Chat service API: conversations and streamed, cited answers."""

import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

import anyio
import httpx
from docent_common.db import create_engine, create_sessionmaker, ensure_schema
from docent_common.identity import INTERNAL_TOKEN_HEADER, User, current_user
from docent_common.logs import configure_logging
from docent_common.sse import SSE_HEADERS, sse_event
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import selectinload

from .answers import stream_answer, title_from, trim_history
from .models import DEFAULT_TITLE, Base, Conversation, Message, MessageStatus, UsageEvent
from .schemas import (
    ConversationCreate,
    ConversationDetail,
    ConversationOut,
    ConversationUpdate,
    MessageIn,
    MessageOut,
    Source,
)
from .settings import get_settings

settings = get_settings()
configure_logging(settings.log_level)
log = logging.getLogger("chat")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    engine = create_engine(settings.database_url, entra_auth=settings.database_entra_auth)
    await ensure_schema(engine, Base.metadata)
    app.state.sessions = create_sessionmaker(engine)
    app.state.ingestion = httpx.AsyncClient(
        base_url=settings.ingestion_url,
        headers={INTERNAL_TOKEN_HEADER: settings.internal_token},
        timeout=httpx.Timeout(30.0, connect=5.0),
    )
    log.info("Answers: %s", f"model {settings.llm_model}" if settings.llm_enabled else "automated")
    yield
    await app.state.ingestion.aclose()
    await engine.dispose()


app = FastAPI(title="Docent chat service", lifespan=lifespan)
UserDep = Annotated[User, Depends(current_user(settings.internal_token))]


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.app.state.sessions() as session:
        yield session


SessionDep = Annotated[AsyncSession, Depends(get_session)]


async def owned_conversation(
    session: AsyncSession, conversation_id: uuid.UUID, user: User, *, with_messages: bool = False
) -> Conversation:
    stmt = select(Conversation).where(Conversation.id == conversation_id)
    if with_messages:
        stmt = stmt.options(selectinload(Conversation.messages))
    conversation = await session.scalar(stmt)
    if conversation is None or conversation.owner_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found")
    return conversation


@app.get("/healthz")
async def healthz() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/conversations")
async def list_conversations(user: UserDep, session: SessionDep) -> list[ConversationOut]:
    result = await session.scalars(
        select(Conversation)
        .where(Conversation.owner_id == user.id)
        .order_by(Conversation.updated_at.desc())
        .limit(200)
    )
    return [ConversationOut.model_validate(c) for c in result]


@app.post("/conversations", status_code=status.HTTP_201_CREATED)
async def create_conversation(
    body: ConversationCreate, user: UserDep, session: SessionDep
) -> ConversationOut:
    conversation = Conversation(
        owner_id=user.id,
        title=(body.title or "").strip() or DEFAULT_TITLE,
        document_ids=list(dict.fromkeys(body.document_ids)),
    )
    session.add(conversation)
    await session.commit()
    await session.refresh(conversation)
    return ConversationOut.model_validate(conversation)


@app.get("/conversations/{conversation_id}")
async def get_conversation(
    conversation_id: uuid.UUID, user: UserDep, session: SessionDep
) -> ConversationDetail:
    conversation = await owned_conversation(session, conversation_id, user, with_messages=True)
    return ConversationDetail.model_validate(conversation)


@app.patch("/conversations/{conversation_id}")
async def update_conversation(
    conversation_id: uuid.UUID, body: ConversationUpdate, user: UserDep, session: SessionDep
) -> ConversationOut:
    conversation = await owned_conversation(session, conversation_id, user)
    if body.title is not None:
        conversation.title = body.title.strip() or DEFAULT_TITLE
    if body.document_ids is not None:
        conversation.document_ids = list(dict.fromkeys(body.document_ids))
    await session.commit()
    await session.refresh(conversation)
    return ConversationOut.model_validate(conversation)


@app.delete("/conversations/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_conversation(
    conversation_id: uuid.UUID, user: UserDep, session: SessionDep
) -> None:
    conversation = await owned_conversation(session, conversation_id, user)
    await session.delete(conversation)
    await session.commit()


async def retrieve(
    client: httpx.AsyncClient, user: User, question: str, document_ids: list[uuid.UUID]
) -> tuple[str, list[Source]]:
    """Ask the ingestion service for the passages that best match the question."""
    response = await client.post(
        "/internal/search",
        json={
            "owner_id": user.id,
            "query": question,
            "document_ids": [str(d) for d in document_ids],
            "top_k": settings.top_k,
        },
    )
    response.raise_for_status()
    body = response.json()
    sources = [
        Source(
            n=i,
            chunk_id=hit["chunk_id"],
            document_id=hit["document_id"],
            filename=hit["filename"],
            page=hit["page"],
            content=hit["content"],
        )
        for i, hit in enumerate(body["hits"], start=1)
    ]
    return body["mode"], sources


async def save_assistant_message(
    sessions: async_sessionmaker,
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    content: str,
    sources: list[Source],
    message_status: str,
) -> dict[str, Any]:
    async with sessions() as session:
        message = Message(
            id=message_id,
            conversation_id=conversation_id,
            role="assistant",
            content=content,
            citations=[s.model_dump(mode="json") for s in sources],
            status=message_status,
        )
        session.add(message)
        conversation = await session.get(Conversation, conversation_id)
        if conversation is not None:
            conversation.updated_at = func.now()
        await session.commit()
        await session.refresh(message)
        return MessageOut.model_validate(message).model_dump(mode="json")


@app.post("/conversations/{conversation_id}/messages")
async def send_message(
    conversation_id: uuid.UUID, body: MessageIn, user: UserDep, request: Request
) -> StreamingResponse:
    """Store the question, then stream the answer as Server-Sent Events.

    Events: `start` (stored question), `sources` (passages the answer may cite),
    `delta` (answer text), then `done` (stored answer) or `error`.
    """
    sessions: async_sessionmaker = request.app.state.sessions
    question = body.content.strip()
    if not question:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Message is empty")

    async with sessions() as session:
        conversation = await owned_conversation(session, conversation_id, user)
        if settings.daily_question_limit:
            asked = await session.scalar(
                select(func.count())
                .select_from(UsageEvent)
                .where(
                    UsageEvent.owner_id == user.id,
                    UsageEvent.created_at >= datetime.now(UTC) - timedelta(days=1),
                )
            )
            if (asked or 0) >= settings.daily_question_limit:
                raise HTTPException(
                    status.HTTP_429_TOO_MANY_REQUESTS,
                    f"You've asked {settings.daily_question_limit} questions in the last "
                    "24 hours. Try again later.",
                )
        earlier = (
            await session.scalars(
                select(Message)
                .where(
                    Message.conversation_id == conversation_id,
                    Message.status == MessageStatus.COMPLETE,
                )
                .order_by(Message.created_at.desc())
                .limit(settings.history_messages)
            )
        ).all()
        history = trim_history(
            [{"role": m.role, "content": m.content} for m in reversed(earlier)],
            settings.max_history_chars,
        )
        user_message = Message(conversation_id=conversation_id, role="user", content=question)
        session.add(user_message)
        session.add(UsageEvent(owner_id=user.id))
        if conversation.title == DEFAULT_TITLE:
            conversation.title = title_from(question)
        conversation.updated_at = func.now()
        await session.commit()
        await session.refresh(user_message)
        await session.refresh(conversation)
        start_payload = {
            "user_message": MessageOut.model_validate(user_message).model_dump(mode="json"),
            "conversation": ConversationOut.model_validate(conversation).model_dump(mode="json"),
        }
        document_ids = list(conversation.document_ids)

    assistant_id = uuid.uuid4()
    start_payload["assistant_message_id"] = str(assistant_id)

    async def events() -> AsyncIterator[bytes]:
        yield sse_event("start", start_payload)
        parts: list[str] = []
        sources: list[Source] = []
        # "Stopped" unless the answer finishes or fails: when the client goes away, the
        # generator may be cancelled or just closed (GeneratorExit), and both mean stopped.
        outcome = MessageStatus.STOPPED
        saved: dict[str, Any] | None = None
        try:
            try:
                mode, sources = await retrieve(
                    request.app.state.ingestion, user, question, document_ids
                )
            except httpx.HTTPError:
                log.exception("Retrieval failed")
                outcome = MessageStatus.ERROR
                yield sse_event("error", {"message": "Couldn't search your documents right now."})
            else:
                yield sse_event(
                    "sources",
                    {"mode": mode, "sources": [s.model_dump(mode="json") for s in sources]},
                )
                async for delta in stream_answer(settings, question, history, sources, mode):
                    parts.append(delta)
                    yield sse_event("delta", {"text": delta})
                outcome = MessageStatus.COMPLETE
        except Exception:
            log.exception("Answer generation failed")
            outcome = MessageStatus.ERROR
            yield sse_event("error", {"message": "The model couldn't finish this answer."})
        finally:
            # Shielded so the partial answer is saved even when the stream was cancelled.
            with anyio.CancelScope(shield=True):
                try:
                    saved = await save_assistant_message(
                        sessions, conversation_id, assistant_id, "".join(parts), sources, outcome
                    )
                except IntegrityError:
                    log.info("Conversation %s was deleted mid-answer", conversation_id)
        if saved is not None:
            yield sse_event("done", {"message": saved})

    return StreamingResponse(events(), media_type="text/event-stream", headers=SSE_HEADERS)
