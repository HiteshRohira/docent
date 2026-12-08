from functools import lru_cache

from docent_common.config import CommonSettings


class Settings(CommonSettings):
    # Azure Blob Storage. Use a connection string (Azurite locally, or a storage key),
    # or an account URL to sign in with the container app's managed identity.
    azure_storage_connection_string: str = ""
    azure_storage_account_url: str = ""
    blob_container: str = "documents"
    max_upload_mb: int = 50

    # Spending guards for the paid AI services. 0 turns a limit off.
    max_pdf_pages: int = 300  # longer PDFs are rejected before any OCR or embedding
    max_ocr_pages: int = 50  # scanned pages OCR'd per document; the rest stay unreadable
    daily_upload_limit: int = 50  # uploads per user per rolling 24 hours

    # Azure AI Document Intelligence, used only for pages without a text layer
    # (scanned pages). Leave empty to skip OCR.
    docintel_endpoint: str = ""
    docintel_key: str = ""

    # Embeddings from an Azure AI Foundry / Azure OpenAI deployment through its
    # OpenAI-compatible v1 endpoint, e.g. https://<resource>.openai.azure.com/openai/v1/
    # Leave empty to rely on full-text search only. Without EMBEDDINGS_API_KEY the service
    # signs in with its managed identity instead.
    embeddings_base_url: str = ""
    embeddings_api_key: str = ""
    embeddings_model: str = ""

    @property
    def ocr_enabled(self) -> bool:
        return bool(self.docintel_endpoint)

    @property
    def embeddings_enabled(self) -> bool:
        return bool(self.embeddings_base_url and self.embeddings_model)


@lru_cache
def get_settings() -> Settings:
    return Settings()
