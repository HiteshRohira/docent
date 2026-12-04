import uuid

from chat.answers import automated_answer, build_messages, title_from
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
