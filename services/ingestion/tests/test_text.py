from pathlib import Path

from ingestion.chunking import chunk_text
from ingestion.pdf_text import extract_pages, looks_like_pdf, needs_ocr, strip_repeated_lines
from ingestion.search import query_terms, wants_overview

SAMPLE = Path(__file__).parents[3] / "samples" / "contoso-employee-handbook.pdf"


def test_sample_pdf_extracts_every_page_without_running_footer():
    pages = extract_pages(SAMPLE.read_bytes())
    assert len(pages) == 6
    assert not any("Employee Handbook 2026 Page" in page for page in pages[1:])
    assert "26 weeks of fully paid parental leave" in " ".join(" ".join(pages).split())


def test_chunks_stay_within_target_and_overlap():
    text = " ".join(f"Sentence number {i} talks about leave policy." for i in range(80))
    chunks = chunk_text(text, target=300, overlap=80)
    assert len(chunks) > 5
    assert all(len(c) <= 300 for c in chunks)
    # The last sentence of one chunk is carried into the next.
    assert chunks[0].split(". ")[-1].rstrip(".") in chunks[1]


def test_overlong_sentence_is_split_on_words():
    chunks = chunk_text("word " * 500, target=200, overlap=0)
    assert all(len(c) <= 200 for c in chunks)


def test_running_headers_are_removed_but_body_lines_stay():
    topics = ["Leave policy", "Travel rules", "Security basics", "Benefits", "Payroll"]
    pages = [
        f"Acme Report Page {n}\n{topic}\nTotal {n} units\nSee section {topic}\nConfidential"
        for n, topic in enumerate(topics, start=1)
    ]
    cleaned = strip_repeated_lines(pages)
    # Header and footer go; "Total n units" repeats too, but it isn't at a page edge, so it stays.
    assert cleaned == [
        f"{topic}\nTotal {n} units\nSee section {topic}" for n, topic in enumerate(topics, start=1)
    ]


def test_pdf_detection_and_ocr_threshold():
    assert looks_like_pdf(b"%PDF-1.7\n...")
    assert not looks_like_pdf(b"PK\x03\x04 zip file")
    assert needs_ocr("   ")
    assert not needs_ocr("This page has plenty of extractable text on it.")


def test_query_terms_cannot_inject_tsquery_operators():
    assert query_terms("leave & !policy | (days):*") == ["leave", "policy", "days"]
    assert query_terms("Überstunden_Regelung 2026") == ["überstunden", "regelung", "2026"]


def test_overview_requests_are_detected():
    assert wants_overview("Summarize the key points")
    assert wants_overview("what is this document about?")
    assert wants_overview("Give me an overview of the handbook")
    assert not wants_overview("How many days of parental leave?")
    # Names a topic: answered from the passages about it, not a page-by-page overview.
    assert not wants_overview("Summarize the vacation policy")
