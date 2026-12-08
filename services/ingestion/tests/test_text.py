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


def test_ocr_page_ranges_are_compact() -> None:
    from ingestion.ocr import page_ranges

    assert page_ranges([1, 2, 3, 7, 9, 10]) == "1-3,7,9-10"
    assert page_ranges([10, 2, 3]) == "2-3,10"
    assert page_ranges([5]) == "5"


def test_unspaced_bigrams():
    from ingestion.search import unspaced_bigrams

    assert unspaced_bigrams("東京オフィスの営業時間は?")[:3] == ["東京", "京オ", "オフ"]
    assert unspaced_bigrams("What are the hours?") == []
    assert unspaced_bigrams("営業 営業") == ["営業"]


def test_numbers_alone_dont_make_a_header():
    from ingestion.pdf_text import strip_repeated_lines

    pages = [f"Order 10{i} shipped on day {i}\nBody text {i}\nmore\nPage {i}" for i in range(1, 6)]
    cleaned = strip_repeated_lines(pages)
    assert all(page.startswith("Order") for page in cleaned)  # kept: two numbers differ
    assert not any("Page" in page for page in cleaned)  # dropped: a page-number footer


def test_overview_takes_turns_between_documents():
    from types import SimpleNamespace

    from ingestion.search import spread_across_documents

    rows = [SimpleNamespace(document_id="a", page=p) for p in range(1, 21)]
    rows += [SimpleNamespace(document_id="b", page=p) for p in range(1, 3)]
    picked = spread_across_documents(rows, 8)
    assert len(picked) == 8
    assert [r.document_id for r in picked[:2]] == ["a", "b"]
    assert sum(r.document_id == "b" for r in picked) == 2
    a_pages = [r.page for r in picked if r.document_id == "a"]
    assert a_pages == sorted(a_pages) and a_pages[0] == 1 and a_pages[-1] > 10


def test_numbered_content_lines_survive_header_stripping():
    from ingestion.pdf_text import strip_repeated_lines

    pages = [
        f"Qa Manual\nStep {i}: check the valve\nBody {i}\nRoom 10{i} is reserved\n- {i} -"
        for i in range(1, 7)
    ]
    cleaned = strip_repeated_lines(pages)
    for i, page in enumerate(cleaned, start=1):
        assert page == f"Step {i}: check the valve\nBody {i}\nRoom 10{i} is reserved"


def test_clean_filename():
    from ingestion.main import clean_filename

    assert clean_filename(".pdf") == "Untitled.pdf"
    assert clean_filename("a/b/report.pdf") == "report.pdf"
    assert clean_filename(None) == "Untitled"
    long = clean_filename("x" * 300 + ".pdf")
    assert len(long) == 200 and long.endswith("….pdf")
