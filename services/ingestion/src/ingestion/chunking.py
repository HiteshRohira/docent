"""Split page text into overlapping passages for retrieval.

Chunks never cross a page boundary, so every answer can cite an exact page.
"""

import re

TARGET_CHARS = 900
OVERLAP_CHARS = 150

_SENTENCE_END = re.compile(r"(?<=[.!?:;])\s+|\n+")


def _units(text: str, limit: int) -> list[str]:
    """Sentences (or lines), with any unit longer than `limit` split on word boundaries."""
    units: list[str] = []
    for piece in _SENTENCE_END.split(text):
        piece = piece.strip()
        if not piece:
            continue
        while len(piece) > limit:
            cut = piece.rfind(" ", 0, limit)
            if cut <= 0:
                cut = limit
            units.append(piece[:cut].strip())
            piece = piece[cut:].strip()
        if piece:
            units.append(piece)
    return units


def chunk_text(text: str, target: int = TARGET_CHARS, overlap: int = OVERLAP_CHARS) -> list[str]:
    units = _units(text, target)
    chunks: list[str] = []
    current: list[str] = []
    size = 0
    for unit in units:
        if current and size + len(unit) + 1 > target:
            chunks.append(" ".join(current))
            # Carry the last sentences forward so an idea split across chunks stays findable.
            carried: list[str] = []
            carried_size = 0
            for previous in reversed(current):
                if carried_size + len(previous) > overlap:
                    break
                carried.insert(0, previous)
                carried_size += len(previous) + 1
            current, size = carried, carried_size
        current.append(unit)
        size += len(unit) + 1
    if current:
        chunks.append(" ".join(current))
    return chunks
