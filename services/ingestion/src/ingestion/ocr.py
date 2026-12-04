"""OCR for scanned pages with Azure AI Document Intelligence (prebuilt-read model)."""

import io

from azure.ai.documentintelligence import DocumentIntelligenceClient
from azure.core.credentials import AzureKeyCredential
from azure.identity import DefaultAzureCredential

from .pdf_text import normalize_text
from .settings import Settings


def ocr_pages(settings: Settings, data: bytes, pages: list[int]) -> dict[int, str]:
    """OCR only the given 1-based page numbers and return {page_number: text}."""
    if not pages:
        return {}
    credential = (
        AzureKeyCredential(settings.docintel_key)
        if settings.docintel_key
        else DefaultAzureCredential()
    )
    client = DocumentIntelligenceClient(settings.docintel_endpoint, credential)
    with client:
        poller = client.begin_analyze_document(
            "prebuilt-read",
            io.BytesIO(data),
            pages=",".join(str(p) for p in pages),
            content_type="application/octet-stream",
        )
        result = poller.result()
    texts: dict[int, str] = {}
    for page in result.pages or []:
        lines = [line.content for line in page.lines or []]
        texts[page.page_number] = normalize_text("\n".join(lines))
    return texts
