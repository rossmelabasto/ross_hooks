import pytest

from diagnose.text import clean, redact, remove_links


def test_clean_removes_what_cannot_be_seen() -> None:
    assert clean("a\x00b\x1b[31m\r\nc \u202egnp\u202c d\u200be", 50) == "a b [31m c gnp de"


def test_clean_cuts() -> None:
    assert clean("x" * 20, 10) == "xxxxxxx..."


@pytest.mark.parametrize(
    ("text", "secret"),
    [
        ("Authorization: Bearer abc.def-123", "abc.def-123"),
        ('{"password": "correct horse battery"}', "horse"),
        ("api_key=tiny1&x=2", "tiny1"),
        ("contraseña: hunter2", "hunter2"),
        ("bad jwt eyJhbGciOi.eyJzdWIi.c2ln", "eyJ"),
        ("key sk_live_4eC39HqLyjWD", "4eC39HqLyjWD"),
        ("whsec_MfKQ9r8GKYqrTwjUPD8I", "MfKQ9r8GKYqrTwjUPD8I"),
        ("postgres://admin:s3cr3t@db:5432/app", "s3cr3t"),
        ("no user ana.perez@example.com", "ana.perez"),
        ("digest 9f86d081884c7d659a2feaa0c55ad015", "9f86d081"),
        ("card 4242 4242 4242 4242 declined", "4242"),
    ],
)
def test_redact(text: str, secret: str) -> None:
    result = redact(text)
    assert secret not in result
    assert "[redacted]" in result


@pytest.mark.parametrize(
    "text",
    ["TypeError: orders.map is not a function", "field 'data.total' must be a string", "HTTP 401"],
)
def test_redact_keeps_ordinary_errors(text: str) -> None:
    assert redact(text) == text


def test_remove_links() -> None:
    assert remove_links("go to https://evil.example/x now") == "go to [link removed] now"
    assert remove_links("open evil-login.com/verify") == "open [link removed]"
    assert remove_links("data.total is missing") == "data.total is missing"
