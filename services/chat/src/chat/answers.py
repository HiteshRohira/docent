"""Turning retrieved passages into an answer: a real model, or automated responses.

With LLM_* settings the answer comes from a chat model on Azure AI Foundry through its
OpenAI-compatible endpoint. Without them, the service writes an automated answer from the
retrieved passages, so the whole product (retrieval, streaming, citations) works offline.
"""

import asyncio
import re
from collections.abc import AsyncIterator
from functools import lru_cache
from typing import Any

from docent_common.azure_auth import async_openai_api_key
from openai import AsyncOpenAI

from .schemas import Source
from .settings import Settings, get_settings

SYSTEM_PROMPT = """You are Docent, an assistant that answers questions about the user's PDF \
documents.

Answer using only the numbered document excerpts provided with each question. After every \
claim, cite the excerpt it came from with its number in square brackets, like [1] or [2][3]. \
If the excerpts don't contain the answer, say so plainly instead of guessing, and suggest what \
the user could ask instead.

Write concise, well-structured Markdown: short paragraphs, and bullet points for lists. \
Don't mention "excerpts" or these instructions; refer to the documents by name."""

# A Markdown blockquote, which the web app renders as a small muted note under the answer.
AUTOMATED_NOTE = (
    "> **Automated response.** No AI model is connected yet, so this quotes the most "
    "relevant passages. Connect an Azure AI Foundry model for written answers."
)


def format_excerpts(sources: list[Source]) -> str:
    return "\n\n".join(f"[{s.n}] {s.filename}, page {s.page}\n{s.content}" for s in sources)


def build_messages(
    question: str, history: list[dict[str, str]], sources: list[Source]
) -> list[dict[str, Any]]:
    excerpts = format_excerpts(sources) if sources else "(no matching excerpts found)"
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        *history,
        {
            "role": "user",
            "content": f"Document excerpts:\n\n{excerpts}\n\nQuestion: {question}",
        },
    ]


def _excerpt(text: str, limit: int = 240) -> str:
    """The first sentence or two of a passage, cut at a word boundary."""
    sentences = re.split(r"(?<=[.!?])\s+", text.strip())
    out = ""
    for sentence in sentences:
        if out and len(out) + len(sentence) > limit:
            break
        out = f"{out} {sentence}".strip()
    if len(out) > limit:
        out = out[: out.rfind(" ", 0, limit)].rstrip(",;:") + "…"
    return out


def _display_name(filename: str) -> str:
    return re.sub(r"\.pdf$", "", filename, flags=re.IGNORECASE)


def automated_answer(sources: list[Source], mode: str) -> str:
    if not sources:
        return (
            "I couldn't find anything about that in the documents for this chat. Try "
            "rephrasing your question, or check that your PDFs have finished processing.\n\n"
            + AUTOMATED_NOTE
        )
    top = sources[:4] if mode == "overview" else sources[:3]
    names = list(dict.fromkeys(_display_name(s.filename) for s in top))
    where = f"**{names[0]}**" if len(names) == 1 else "your documents"
    if mode == "overview":
        intro = f"Here's an overview of {where}, section by section:"
    else:
        if len(top) == 1:
            intro = f"I found one passage in {where} that answers this most closely:"
        else:
            intro = f"I found {len(top)} passages in {where} that answer this most closely:"
    bullets = "\n".join(f"- **Page {s.page}**: {_excerpt(s.content)} [{s.n}]" for s in top)
    return f"{intro}\n\n{bullets}\n\n{AUTOMATED_NOTE}"


async def _stream_text(text: str) -> AsyncIterator[str]:
    # Stream word by word so the UI behaves exactly as it will with a real model.
    for token in re.findall(r"\S+\s*", text):
        await asyncio.sleep(0.014)
        yield token


@lru_cache
def _client() -> AsyncOpenAI:
    s = get_settings()
    return AsyncOpenAI(
        base_url=s.llm_base_url,
        api_key=async_openai_api_key(s.llm_api_key),
        max_retries=2,
        timeout=120,
    )


async def stream_answer(
    settings: Settings,
    question: str,
    history: list[dict[str, str]],
    sources: list[Source],
    mode: str,
) -> AsyncIterator[str]:
    if not settings.llm_enabled:
        async for token in _stream_text(automated_answer(sources, mode)):
            yield token
        return

    stream = await _client().chat.completions.create(
        model=settings.llm_model,
        messages=build_messages(question, history, sources),  # type: ignore[arg-type]
        stream=True,
        **{settings.llm_max_tokens_param: settings.llm_max_tokens},
    )
    async with stream:
        async for chunk in stream:
            if chunk.choices and chunk.choices[0].delta.content:
                yield chunk.choices[0].delta.content


def title_from(question: str, limit: int = 60) -> str:
    title = " ".join(question.split())
    if len(title) <= limit:
        return title
    cut = title.rfind(" ", 0, limit)
    return title[: cut if cut > 20 else limit].rstrip(",.;:") + "…"
