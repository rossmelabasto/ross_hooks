from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any, Literal


class Category(StrEnum):
    AUTHENTICATION = "authentication"
    NOT_FOUND = "not_found"
    RATE_LIMITED = "rate_limited"
    PAYLOAD_REJECTED = "payload_rejected"
    REDIRECT = "redirect"
    GONE = "gone"
    RECEIVER_ERROR = "receiver_error"
    TIMEOUT = "timeout"
    CONNECTION = "connection"
    DNS = "dns"
    TLS = "tls"
    BLOCKED_ADDRESS = "blocked_address"
    ENDPOINT_INACTIVE = "endpoint_inactive"
    UNKNOWN = "unknown"


@dataclass(frozen=True, slots=True)
class Attempt:
    """The fields of the TypeScript `Attempt` that a diagnosis needs."""

    started_at: datetime
    duration_ms: int
    permanent: bool = False
    status_code: int | None = None
    error_kind: str | None = None
    error_message: str | None = None
    response_snippet: str | None = None

    @classmethod
    def from_item(cls, item: Mapping[str, Any]) -> Attempt:
        status = item.get("statusCode")
        return cls(
            started_at=datetime.fromisoformat(item["startedAt"]),
            duration_ms=int(item["durationMs"]),
            permanent=item["outcome"] == "permanent",
            status_code=None if status is None else int(status),
            error_kind=item.get("errorKind"),
            error_message=item.get("errorMessage"),
            response_snippet=item.get("responseSnippet"),
        )


@dataclass(frozen=True, slots=True)
class Diagnosis:
    category: Category
    confidence: float
    summary: str
    suggested_action: str
    source: Literal["rules", "llm"] = "rules"
    model: str | None = None
