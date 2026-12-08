from functools import lru_cache
from typing import Literal

from docent_common.config import CommonSettings


class Settings(CommonSettings):
    ingestion_url: str = "http://localhost:8001"

    # Chat model on Azure AI Foundry (DeepSeek, GPT, Llama, ...) through its
    # OpenAI-compatible v1 endpoint, e.g. https://<resource>.openai.azure.com/openai/v1/
    # LLM_MODEL is the deployment name. Leave empty to use automated responses. Without
    # LLM_API_KEY the service signs in with its managed identity instead.
    llm_base_url: str = ""
    llm_api_key: str = ""
    llm_model: str = ""
    llm_max_tokens: int = 1500
    # OpenAI reasoning models (o-series, gpt-5) take "max_completion_tokens" instead.
    llm_max_tokens_param: Literal["max_tokens", "max_completion_tokens"] = "max_tokens"

    # How many earlier messages to send to the model as conversation context, and at most
    # how many characters of them (older messages are dropped first).
    history_messages: int = 8
    max_history_chars: int = 8000
    top_k: int = 6

    # Spending guard for the paid model: questions per user per rolling 24 hours. 0 = off.
    daily_question_limit: int = 200

    @property
    def llm_enabled(self) -> bool:
        return bool(self.llm_base_url and self.llm_model)


@lru_cache
def get_settings() -> Settings:
    return Settings()
