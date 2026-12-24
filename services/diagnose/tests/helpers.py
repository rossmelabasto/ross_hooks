from datetime import UTC, datetime, timedelta

from diagnose.models import Attempt

START = datetime(2026, 12, 24, 12, tzinfo=UTC)


def attempt(
    status: int | None = None,
    text: str | None = None,
    *,
    error: str | None = None,
    message: str | None = None,
    permanent: bool = False,
    after: int = 0,
) -> Attempt:
    return Attempt(
        started_at=START + timedelta(seconds=after),
        duration_ms=1000,
        permanent=permanent,
        status_code=status,
        error_kind=error or "http_status",
        error_message=message,
        response_snippet=text,
    )
