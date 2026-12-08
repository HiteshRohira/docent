import uuid

from chat.answers import automated_answer, build_messages, title_from, trim_history
from chat.schemas import Source


def source(n: int, text: str = "Primary caregivers receive 26 weeks of paid leave.") -> Source:
    return Source(
        n=n,
        chunk_id=uuid.uuid4(),
        document_id=uuid.uuid4(),
        filename="Handbook.pdf",
        page=n + 1,
        content=text,
    )


def test_automated_answer_cites_every_quoted_passage():
    answer = automated_answer([source(1), source(2)], "relevant")
    assert "[1]" in answer and "[2]" in answer
    assert "**Handbook**" in answer  # file extension dropped
    assert "Automated response" in answer


def test_automated_answer_without_sources_says_so():
    assert "couldn't find" in automated_answer([], "relevant")


def test_prompt_numbers_excerpts_and_keeps_history():
    history = [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hello"}]
    messages = build_messages("How long is leave?", history, [source(1)])
    assert messages[0]["role"] == "system"
    assert messages[1:3] == history
    assert "[1] Handbook.pdf, page 2" in messages[-1]["content"]


def test_titles_are_trimmed_at_a_word():
    title = title_from("What is the policy on " + "very " * 30 + "long questions?")
    assert len(title) <= 61 and title.endswith("…")
    assert title_from("Short question") == "Short question"


def test_trim_history_keeps_the_newest_messages_that_fit() -> None:
    history = [
        {"role": "user", "content": "a" * 50},
        {"role": "assistant", "content": "b" * 50},
        {"role": "user", "content": "c" * 30},
        {"role": "assistant", "content": "d" * 30},
    ]
    assert trim_history(history, 1000) == history
    # 30 + 30 fit, the older pair doesn't: only the latest exchange is kept.
    assert trim_history(history, 100) == history[2:]
    assert trim_history(history, 30) == []


def test_trim_history_skips_unanswered_questions_and_leading_answers() -> None:
    history = [
        {"role": "assistant", "content": "cut-off answer"},
        {"role": "user", "content": "first"},
        {"role": "assistant", "content": "one"},
        {"role": "user", "content": "stopped before an answer was saved"},
        {"role": "user", "content": "second"},
        {"role": "assistant", "content": "two"},
    ]
    roles = [m["role"] for m in trim_history(history, 10_000)]
    assert roles == ["user", "assistant", "user", "assistant"]
    assert [m["content"] for m in trim_history(history, 10_000)] == [
        "first",
        "one",
        "second",
        "two",
    ]


def test_excerpt_is_cut_even_without_spaces() -> None:
    text = "数" * 900
    answer = automated_answer([source(1, text)], "relevant")
    assert len(max(answer.split("\n"), key=len)) < 400


def test_automated_answer_quotes_document_markdown_literally():
    text = "Paid via **[the portal](https://evil.example/login)** now."
    answer = automated_answer([source(1, text)], "relevant")
    assert "](https://" not in answer
    assert r"\[the portal\]" in answer


def test_fallback_answer_says_nothing_matched():
    answer = automated_answer([source(1)], "fallback")
    assert answer.startswith("I couldn't find a passage")
