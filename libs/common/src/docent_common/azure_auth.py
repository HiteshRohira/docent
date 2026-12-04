"""Keyless sign-in to Azure AI services with the app's managed identity."""

from collections.abc import Awaitable, Callable

COGNITIVE_SCOPE = "https://cognitiveservices.azure.com/.default"


def openai_api_key(api_key: str) -> str | Callable[[], str]:
    """The API key if one is set, otherwise an Entra ID token provider.

    The OpenAI client accepts either. Keyless works when the container app's identity has
    the "Cognitive Services OpenAI User" role on the Azure AI Foundry resource, and keeps
    working on resources with local (key) auth disabled.
    """
    if api_key:
        return api_key
    from azure.identity import DefaultAzureCredential, get_bearer_token_provider

    return get_bearer_token_provider(DefaultAzureCredential(), COGNITIVE_SCOPE)


def async_openai_api_key(api_key: str) -> str | Callable[[], Awaitable[str]]:
    """Async version of `openai_api_key`, for AsyncOpenAI."""
    if api_key:
        return api_key
    from azure.identity.aio import DefaultAzureCredential, get_bearer_token_provider

    return get_bearer_token_provider(DefaultAzureCredential(), COGNITIVE_SCOPE)
