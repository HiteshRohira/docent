"""Azure Blob Storage clients (Azurite speaks the same API locally)."""

from azure.identity import DefaultAzureCredential
from azure.identity.aio import DefaultAzureCredential as AsyncDefaultAzureCredential
from azure.storage.blob import BlobServiceClient
from azure.storage.blob.aio import BlobServiceClient as AsyncBlobServiceClient

from .settings import Settings


def _check(settings: Settings) -> None:
    if not (settings.azure_storage_connection_string or settings.azure_storage_account_url):
        raise RuntimeError(
            "Set AZURE_STORAGE_CONNECTION_STRING or AZURE_STORAGE_ACCOUNT_URL for blob storage"
        )


def async_blob_service(settings: Settings) -> AsyncBlobServiceClient:
    _check(settings)
    if settings.azure_storage_connection_string:
        return AsyncBlobServiceClient.from_connection_string(
            settings.azure_storage_connection_string
        )
    return AsyncBlobServiceClient(
        account_url=settings.azure_storage_account_url, credential=AsyncDefaultAzureCredential()
    )


def blob_service(settings: Settings) -> BlobServiceClient:
    _check(settings)
    if settings.azure_storage_connection_string:
        return BlobServiceClient.from_connection_string(settings.azure_storage_connection_string)
    return BlobServiceClient(
        account_url=settings.azure_storage_account_url, credential=DefaultAzureCredential()
    )


def blob_name_for(owner_id: str, document_id: str) -> str:
    return f"{owner_id}/{document_id}.pdf"


def ocr_cache_name(blob_name: str) -> str:
    """Where the worker keeps a document's OCR text, so retries don't pay for OCR again."""
    return f"{blob_name}.ocr.json"
