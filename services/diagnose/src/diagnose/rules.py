"""Works out the cause from status codes and error kinds.

The rules never look at the receiver's text, so nothing a receiver writes can change their result.
"""

from collections import Counter, defaultdict
from collections.abc import Sequence
from datetime import timedelta

from diagnose.models import Attempt, Category, Diagnosis
from diagnose.text import clean

# The number says how much the code alone proves. A 401 has one meaning; a 500 can hide any bug.
_STATUS: dict[int, tuple[Category, float]] = {
    400: (Category.PAYLOAD_REJECTED, 0.6),
    401: (Category.AUTHENTICATION, 0.95),
    403: (Category.AUTHENTICATION, 0.7),
    404: (Category.NOT_FOUND, 0.75),
    405: (Category.NOT_FOUND, 0.9),
    407: (Category.AUTHENTICATION, 0.8),
    408: (Category.TIMEOUT, 0.8),
    410: (Category.GONE, 0.99),
    413: (Category.PAYLOAD_REJECTED, 0.95),
    415: (Category.PAYLOAD_REJECTED, 0.95),
    422: (Category.PAYLOAD_REJECTED, 0.75),
    429: (Category.RATE_LIMITED, 0.95),
    500: (Category.RECEIVER_ERROR, 0.6),
    502: (Category.RECEIVER_ERROR, 0.8),
    503: (Category.RECEIVER_ERROR, 0.8),
    504: (Category.TIMEOUT, 0.8),
    # Cloudflare's own codes, common in front of small servers.
    521: (Category.CONNECTION, 0.9),
    522: (Category.CONNECTION, 0.9),
    523: (Category.CONNECTION, 0.9),
    524: (Category.TIMEOUT, 0.9),
    525: (Category.TLS, 0.9),
    526: (Category.TLS, 0.9),
    530: (Category.CONNECTION, 0.7),
}
_STATUS_CLASS: dict[int, tuple[Category, float]] = {
    3: (Category.REDIRECT, 0.95),
    4: (Category.PAYLOAD_REJECTED, 0.5),
    5: (Category.RECEIVER_ERROR, 0.6),
}
_ERROR_KIND: dict[str, tuple[Category, float]] = {
    "timeout": (Category.TIMEOUT, 0.9),
    "dns": (Category.DNS, 0.95),
    "connection": (Category.CONNECTION, 0.9),
    "tls": (Category.TLS, 0.95),
    "blocked_address": (Category.BLOCKED_ADDRESS, 0.99),
    "endpoint_inactive": (Category.ENDPOINT_INACTIVE, 0.99),
}
_NO_IDEA = (Category.UNKNOWN, 0.3)

_CAUSE: dict[Category, str] = {
    Category.AUTHENTICATION: "The receiver refused the request as not authorized.",
    Category.NOT_FOUND: "The receiver has nothing that accepts webhooks at this URL.",
    Category.RATE_LIMITED: "The receiver is limiting how many requests it accepts.",
    Category.PAYLOAD_REJECTED: "The receiver understood the request but rejected its content.",
    Category.REDIRECT: "The receiver answered with a redirect, and redirects are not followed.",
    Category.GONE: "The receiver says it no longer wants these webhooks.",
    Category.RECEIVER_ERROR: "The receiver failed while handling the request.",
    Category.TIMEOUT: "The receiver did not answer in time.",
    Category.CONNECTION: "The connection to the receiver could not be made or was cut.",
    Category.DNS: "The host name of the endpoint could not be resolved.",
    Category.TLS: "A secure connection to the receiver could not be made.",
    Category.BLOCKED_ADDRESS: "The endpoint points to a private or reserved address.",
    Category.ENDPOINT_INACTIVE: "The delivery stopped because it had no active endpoint.",
    Category.UNKNOWN: "The attempts do not show a clear cause.",
}
ACTION: dict[Category, str] = {
    Category.AUTHENTICATION: (
        "Check that the receiver verifies with the current signing secret of this endpoint and "
        "that no login, token or firewall rule blocks the request. Then replay."
    ),
    Category.NOT_FOUND: (
        "Check the path in the endpoint URL and that the receiver is deployed with a POST route "
        "there. Then replay."
    ),
    Category.RATE_LIMITED: (
        "Raise the receiver's limit for webhooks or queue them on arrival, then replay in small "
        "groups."
    ),
    Category.PAYLOAD_REJECTED: (
        "Compare the event's payload with what the receiver validates and fix the receiver. "
        "Replaying before that will fail again."
    ),
    Category.REDIRECT: "Set the endpoint URL to the final address, including https, then replay.",
    Category.GONE: (
        "If the receiver was retired on purpose, delete the endpoint. If not, fix the receiver "
        "and activate the endpoint again."
    ),
    Category.RECEIVER_ERROR: (
        "Look at the receiver's logs at the time of the attempts. Replay once it is fixed."
    ),
    Category.TIMEOUT: (
        "Make the receiver answer 2xx as soon as it has stored the event and do the slow work "
        "afterwards. Then replay."
    ),
    Category.CONNECTION: (
        "Check that the receiver is running and that its port and firewall accept connections "
        "from the internet. Then replay."
    ),
    Category.DNS: "Check the host name for typos and that its DNS record exists. Then replay.",
    Category.TLS: (
        "Check that the receiver's certificate is valid, not expired, complete and issued for "
        "this host name. Then replay."
    ),
    Category.BLOCKED_ADDRESS: "Use a public address for the endpoint. Private ones are refused.",
    Category.ENDPOINT_INACTIVE: (
        "If the endpoint is paused or disabled, activate it and replay. If it was deleted, "
        "nothing needs to be done."
    ),
    Category.UNKNOWN: "Look at the recorded attempts and the receiver's logs before replaying.",
}


def categorize(attempt: Attempt) -> tuple[Category, float]:
    """One attempt on its own: its category and how much the evidence proves it."""
    status = attempt.status_code
    if status is not None:
        return _STATUS.get(status) or _STATUS_CLASS.get(status // 100, _NO_IDEA)
    return _ERROR_KIND.get(attempt.error_kind or "", _NO_IDEA)


def diagnose(attempts: Sequence[Attempt]) -> Diagnosis:
    """`attempts` in the order they happened."""
    category, confidence = _choose(attempts)
    return Diagnosis(
        category=category,
        confidence=confidence,
        summary=" ".join(filter(None, [_CAUSE[category], count(attempts), _last_error(attempts)])),
        suggested_action=ACTION[category],
    )


def _choose(attempts: Sequence[Attempt]) -> tuple[Category, float]:
    if not attempts:
        return _NO_IDEA
    # A permanent failure ended the delivery by itself, whatever happened before.
    if attempts[-1].permanent:
        return categorize(attempts[-1])

    # Later attempts weigh more: an outage that turned into a 401 has to be fixed as a 401,
    # but one odd failure at the end does not outvote seven equal ones.
    weights: defaultdict[Category, float] = defaultdict(float)
    proof: defaultdict[Category, float] = defaultdict(float)
    for weight, attempt in enumerate(attempts, start=1):
        category, strength = categorize(attempt)
        weights[category] += weight
        proof[category] += weight * strength
    winner = max(weights, key=lambda category: weights[category])
    return winner, round(proof[winner] / sum(weights.values()), 2)


def count(attempts: Sequence[Attempt]) -> str:
    """The evidence in one line: `4 attempts over 17 s: HTTP 503 (3), timeout (1).`"""
    if not attempts:
        return ""
    labels = Counter(_label(attempt) for attempt in attempts)
    if len(attempts) == 1:
        return f"1 attempt: {next(iter(labels))}."
    end = attempts[-1].started_at + timedelta(milliseconds=attempts[-1].duration_ms)
    seen = ", ".join(f"{label} ({times})" for label, times in labels.most_common())
    return f"{len(attempts)} attempts over {_span(end - attempts[0].started_at)}: {seen}."


def _last_error(attempts: Sequence[Attempt]) -> str:
    """Our own sender's message. An HTTP status already says it all."""
    if not attempts or attempts[-1].status_code is not None or not attempts[-1].error_message:
        return ""
    return f"Last error: {clean(attempts[-1].error_message, 160).rstrip('.')}."


def _label(attempt: Attempt) -> str:
    if attempt.status_code is not None:
        return f"HTTP {attempt.status_code}"
    return {
        "timeout": "timeout",
        "dns": "DNS error",
        "connection": "connection error",
        "tls": "TLS error",
        "blocked_address": "blocked address",
        "endpoint_inactive": "endpoint not active",
    }.get(attempt.error_kind or "", "unknown error")


def _span(elapsed: timedelta) -> str:
    seconds = max(0, round(elapsed.total_seconds()))
    if seconds < 60:
        return f"{seconds} s"
    minutes = seconds // 60
    if minutes < 60:
        return f"{minutes} min"
    hours, rest = divmod(minutes, 60)
    return f"{hours} h {rest} min" if rest else f"{hours} h"
