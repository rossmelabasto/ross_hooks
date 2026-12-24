"""Lambda entry point: SQS batch in, the ids of the failed messages out."""

from __future__ import annotations

import json
import os
from collections.abc import Callable
from functools import cache
from typing import Protocol, TypedDict

import boto3
from botocore.config import Config

from diagnose import llm
from diagnose.log import log
from diagnose.service import diagnose
from diagnose.store import Store

# Time to keep for the database after the model answered.
_SPARE_SECONDS = 5


class SqsRecord(TypedDict):
    messageId: str
    body: str


class SqsEvent(TypedDict):
    Records: list[SqsRecord]


class ItemFailure(TypedDict):
    itemIdentifier: str


class BatchResponse(TypedDict):
    batchItemFailures: list[ItemFailure]


class Context(Protocol):
    def get_remaining_time_in_millis(self) -> int: ...


def handler(event: SqsEvent, context: Context) -> BatchResponse:
    return process(event, _store(), _model_settings, context.get_remaining_time_in_millis)


def process(
    event: SqsEvent,
    store: Store,
    model_settings: Callable[[], llm.Settings | None],
    remaining_ms: Callable[[], int],
) -> BatchResponse:
    failures: list[ItemFailure] = []
    for record in event["Records"]:
        try:
            _handle(record["body"], store, model_settings, remaining_ms)
        except Exception as error:  # noqa: BLE001  one bad message must not fail the others
            log(
                "error",
                "message returned to the queue",
                messageId=record["messageId"],
                error=f"{type(error).__name__}: {error}",
            )
            failures.append({"itemIdentifier": record["messageId"]})
    return {"batchItemFailures": failures}


def _handle(
    body: str,
    store: Store,
    model_settings: Callable[[], llm.Settings | None],
    remaining_ms: Callable[[], int],
) -> None:
    message = json.loads(body)
    event_id, endpoint_id = message["eventId"], message["endpointId"]
    delivery = store.load_dead(message["appId"], event_id, endpoint_id)
    if delivery is None:
        log("info", "skipped, not dead", eventId=event_id, endpointId=endpoint_id)
        return
    settings = model_settings()
    if settings and remaining_ms() < (settings.timeout_seconds + _SPARE_SECONDS) * 1000:
        settings = None
    result = diagnose(delivery.attempts, settings)
    saved = store.save(delivery, result)
    log(
        "info",
        "diagnosed" if saved else "skipped, replayed meanwhile",
        eventId=event_id,
        endpointId=endpoint_id,
        category=result.category,
        confidence=result.confidence,
        source=result.source,
    )


# Created on first use and kept for the life of the container.
@cache
def _store() -> Store:
    db = boto3.resource("dynamodb", endpoint_url=os.environ.get("DYNAMODB_ENDPOINT"))
    return Store(db.Table(os.environ["TABLE_NAME"]))


@cache
def _model_settings() -> llm.Settings | None:
    try:
        return llm.settings_from_env(_read_parameter)
    except Exception as error:  # noqa: BLE001  the rules work without a model
        log("error", "model disabled", error=f"{type(error).__name__}: {error}")
        return None


def _read_parameter(name: str) -> str:
    quick = Config(connect_timeout=2, read_timeout=3, retries={"total_max_attempts": 2})
    ssm = boto3.client("ssm", config=quick)
    return ssm.get_parameter(Name=name, WithDecryption=True)["Parameter"]["Value"]
