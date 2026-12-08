"""OCR for scanned pages with Azure AI Document Intelligence (prebuilt-read model)."""

import io

from azure.ai.documentintelligence import DocumentIntelligenceClient
from azure.core.credentials import AzureKeyCredential
from azure.identity import DefaultAzureCredential

from .pdf_text import normalize_text
from .settings import Settings


def page_ranges(pages: list[int]) -> str:
    """[1, 2, 3, 7, 9, 10] -> "1-3,7,9-10", keeping the request short for long scans."""
    parts: list[str] = []
    numbers = sorted(set(pages))
    start = prev = numbers[0] if numbers else 0
    for number in [*numbers[1:], None]:
        if number is not None and number == prev + 1:
            prev = number
            continue
        parts.append(str(start) if start == prev else f"{start}-{prev}")
        if number is not None:
            start = prev = number
    return ",".join(parts) if numbers else ""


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
            pages=page_ranges(pages),
            content_type="application/octet-stream",
        )
        result = poller.result()
    texts: dict[int, str] = {}
    for page in result.pages or []:
        lines = [line.content for line in page.lines or []]
        texts[page.page_number] = normalize_text("\n".join(lines))
    return texts
