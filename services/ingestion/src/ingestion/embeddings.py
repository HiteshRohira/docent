"""Embeddings through an Azure AI Foundry / Azure OpenAI OpenAI-compatible endpoint."""

from functools import lru_cache

from docent_common.azure_auth import async_openai_api_key, openai_api_key
from openai import AsyncOpenAI, OpenAI

from .models import EMBEDDING_DIM
from .settings import Settings, get_settings

BATCH_SIZE = 64


@lru_cache
def _client() -> OpenAI:
    s = get_settings()
    return OpenAI(
        base_url=s.embeddings_base_url, api_key=openai_api_key(s.embeddings_api_key), max_retries=4
    )


@lru_cache
def _async_client() -> AsyncOpenAI:
    s = get_settings()
    return AsyncOpenAI(
        base_url=s.embeddings_base_url,
        api_key=async_openai_api_key(s.embeddings_api_key),
        max_retries=2,
    )


def embed_texts(settings: Settings, texts: list[str]) -> list[list[float]]:
    vectors: list[list[float]] = []
    for start in range(0, len(texts), BATCH_SIZE):
        response = _client().embeddings.create(
            model=settings.embeddings_model,
            input=texts[start : start + BATCH_SIZE],
            dimensions=EMBEDDING_DIM,
        )
        vectors.extend(item.embedding for item in sorted(response.data, key=lambda d: d.index))
    return vectors


async def embed_query(settings: Settings, text: str) -> list[float]:
    response = await _async_client().embeddings.create(
        model=settings.embeddings_model, input=[text], dimensions=EMBEDDING_DIM
    )
    return response.data[0].embedding
