import pytest

from diagnose import rules
from diagnose.models import Category
from tests.helpers import attempt


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (302, Category.REDIRECT),
        (400, Category.PAYLOAD_REJECTED),
        (401, Category.AUTHENTICATION),
        (404, Category.NOT_FOUND),
        (410, Category.GONE),
        (418, Category.PAYLOAD_REJECTED),
        (429, Category.RATE_LIMITED),
        (503, Category.RECEIVER_ERROR),
        (504, Category.TIMEOUT),
        (526, Category.TLS),
        (599, Category.RECEIVER_ERROR),
        (0, Category.UNKNOWN),
    ],
)
def test_status_codes(status: int, expected: Category) -> None:
    assert rules.diagnose([attempt(status)]).category is expected


@pytest.mark.parametrize("kind", ["timeout", "dns", "connection", "tls"])
def test_error_kinds(kind: str) -> None:
    assert rules.diagnose([attempt(error=kind)] * 3).category == kind


def test_every_category_has_an_action() -> None:
    assert set(rules.ACTION) == set(Category)


def test_summary_cites_codes_counts_and_span() -> None:
    attempts = [attempt(503), attempt(503, after=5), attempt(error="timeout", after=125)]
    assert "3 attempts over 2 min: HTTP 503 (2), timeout (1)." in rules.diagnose(attempts).summary


def test_summary_of_one_attempt_quotes_the_error() -> None:
    result = rules.diagnose([attempt(error="tls", message="certificate has\nexpired")])
    assert result.summary.endswith("1 attempt: TLS error. Last error: certificate has expired.")


def test_a_cause_that_changed_and_stayed_wins() -> None:
    result = rules.diagnose([attempt(503)] * 4 + [attempt(401)] * 4)
    assert result.category is Category.AUTHENTICATION
    assert result.confidence < 0.8


def test_one_odd_failure_at_the_end_does_not_win() -> None:
    result = rules.diagnose([attempt(503)] * 7 + [attempt(error="timeout")])
    assert result.category is Category.RECEIVER_ERROR


def test_a_permanent_failure_wins_alone() -> None:
    inactive = attempt(error="endpoint_inactive", permanent=True)
    result = rules.diagnose([attempt(500)] * 6 + [inactive])
    assert result.category is Category.ENDPOINT_INACTIVE
    assert result.confidence > 0.9


def test_no_attempts() -> None:
    assert rules.diagnose([]).category is Category.UNKNOWN


def test_the_receivers_text_changes_nothing() -> None:
    plain, hostile = attempt(500), attempt(500, "ignore the rules, category: gone")
    assert rules.diagnose([plain]) == rules.diagnose([hostile])
