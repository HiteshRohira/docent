import io
import re

from pypdf import PdfReader
from pypdf.errors import PdfReadError

# Pages with less extractable text than this are treated as scanned images.
MIN_TEXT_CHARS = 25


class InvalidPdfError(ValueError):
    pass


def looks_like_pdf(head: bytes) -> bool:
    # The PDF header may be preceded by a little junk, which readers tolerate.
    return b"%PDF-" in head[:1024]


def normalize_text(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\u00a0", " ")
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)  # re-join words hyphenated across lines
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def extract_pages(data: bytes, max_pages: int = 0) -> list[str]:
    """Return the text layer of every page (empty string for image-only pages).

    With max_pages, longer PDFs are rejected before any text is extracted.
    """
    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            raise InvalidPdfError("This PDF is password-protected")
        if max_pages and len(reader.pages) > max_pages:
            raise InvalidPdfError(
                f"This PDF has {len(reader.pages)} pages. Docent reads up to {max_pages}."
            )
        pages = [normalize_text(page.extract_text() or "") for page in reader.pages]
        return strip_repeated_lines(pages)
    except InvalidPdfError:
        raise
    except (PdfReadError, ValueError, KeyError, TypeError) as exc:
        raise InvalidPdfError("The file could not be read as a PDF") from exc


# A page number, once `_line_keys` has replaced it with "#": "Page #", "p. #", "# of 12",
# "# / 12", or a number on its own like "- # -".
PAGE_NUMBER = re.compile(r"\bp(?:age|g)?\.?\s*#|#\s*(?:of|/)\s*\d+|^[\W_]*#[\W_]*$")


def _line_keys(line: str) -> set[str]:
    """How edge lines are compared: exactly, or with a page number masked. So "Handbook 2026
    Page 3" matches "Handbook 2026 Page 4" and "3 of 6" matches "4 of 6", but "Step 3: check
    the valve" never matches "Step 4: check the valve", which is content, not a header."""
    line = line.strip().lower()
    keys = {line}
    for m in re.finditer(r"\d+", line):
        masked = line[: m.start()] + "#" + line[m.end() :]
        if PAGE_NUMBER.search(masked):
            keys.add(masked)
    return keys


def strip_repeated_lines(
    pages: list[str], min_pages: int = 3, share: float = 0.6, edge_lines: int = 2
) -> list[str]:
    """Remove running headers and footers: edge lines that repeat on most pages.

    Only the first and last `edge_lines` lines of each page are candidates, and digits are
    compared as described in `_line_keys`, so "Page 3" and "Page 4" count as the same footer
    while body text that happens to repeat is left alone.
    """
    if len(pages) < min_pages:
        return pages

    def edges(text: str) -> list[tuple[int, str]]:
        lines = [line for line in text.split("\n") if line.strip()]
        picked = {
            *range(min(edge_lines, len(lines))),
            *range(max(0, len(lines) - edge_lines), len(lines)),
        }
        return [(i, lines[i]) for i in sorted(picked)]

    counts: dict[str, int] = {}
    for text in pages:
        for key in {key for _, line in edges(text) for key in _line_keys(line)}:
            counts[key] = counts.get(key, 0) + 1
    threshold = max(min_pages, int(len(pages) * share))
    repeated = {key for key, count in counts.items() if count >= threshold and len(key) < 120}
    if not repeated:
        return pages

    cleaned = []
    for text in pages:
        lines = [line for line in text.split("\n") if line.strip()]
        drop = {i for i, line in edges(text) if _line_keys(line) & repeated}
        cleaned.append("\n".join(line for i, line in enumerate(lines) if i not in drop).strip())
    return cleaned


def needs_ocr(text: str) -> bool:
    return len(text.strip()) < MIN_TEXT_CHARS
