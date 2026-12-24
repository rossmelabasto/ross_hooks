from __future__ import annotations

import json
import time
import uuid
from collections.abc import Iterator
from decimal import Decimal
from typing import TYPE_CHECKING, Any

import boto3
import pytest

from diagnose import rules
from diagnose.handler import SqsEvent, process
from diagnose.store import Store

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.service_resource import Table

pytestmark = pytest.mark.integration

DELIVERY = {"pk": "EV#ev", "sk": "DL#ep"}


@pytest.fixture
def table() -> Iterator[Table]:
    db = boto3.resource(
        "dynamodb",
        endpoint_url="http://127.0.0.1:18000",
        region_name="us-east-1",
        aws_access_key_id="local",
        aws_secret_access_key="local",
    )
    table = db.create_table(
        TableName=f"diagnose-test-{uuid.uuid4().hex[:8]}",
        BillingMode="PAY_PER_REQUEST",
        KeySchema=[
            {"AttributeName": "pk", "KeyType": "HASH"},
            {"AttributeName": "sk", "KeyType": "RANGE"},
        ],
        AttributeDefinitions=[
            {"AttributeName": "pk", "AttributeType": "S"},
            {"AttributeName": "sk", "AttributeType": "S"},
        ],
    )
    table.wait_until_exists()
    yield table
    table.delete()


def put_delivery(table: Table, status: str, seq: int, attempts: int) -> None:
    ids = {"appId": "app", "eventId": "ev", "endpointId": "ep"}
    table.put_item(Item={**DELIVERY, **ids, "status": status, "seq": seq, "attempts": attempts})


def put_attempt(table: Table, n: int, status: int, endpoint: str = "ep") -> None:
    table.put_item(
        Item={
            "pk": "EV#ev",
            "sk": f"AT#{endpoint}#{n:04}",
            "kind": "attempt",
            "startedAt": f"2026-12-24T12:00:{n:02}.000Z",
            "durationMs": 12,
            "outcome": "retryable",
            "statusCode": status,
            "errorKind": "http_status",
        }
    )


def diagnosis(table: Table) -> dict[str, Any] | None:
    return table.get_item(Key={"pk": "EV#ev", "sk": "DX#ep"}).get("Item")


def run(table: Table) -> None:
    body = json.dumps({"appId": "app", "eventId": "ev", "endpointId": "ep"})
    event: SqsEvent = {"Records": [{"messageId": "m", "body": body}]}
    assert process(event, Store(table), lambda: None, lambda: 60_000) == {"batchItemFailures": []}


def test_from_dead_to_replayed_to_dead_again(table: Table) -> None:
    put_delivery(table, "dead", seq=2, attempts=2)
    put_attempt(table, 1, 401)
    put_attempt(table, 2, 401)
    put_attempt(table, 3, 404, endpoint="ep2")
    run(table)
    run(table)
    first = diagnosis(table)
    assert first is not None
    assert first["kind"] == "diagnosis"
    assert first["category"] == "authentication"
    assert first["confidence"] == Decimal("0.95")
    assert first["source"] == "rules"
    assert first["createdAt"].endswith("Z")
    assert abs(int(first["expiresAt"]) - time.time() - 30 * 86400) < 60
    assert "model" not in first

    put_delivery(table, "scheduled", seq=3, attempts=0)
    run(table)
    assert diagnosis(table) == first

    # Only the new cycle counts: the two 401 were fixed before the replay.
    put_attempt(table, 3, 503)
    put_delivery(table, "dead", seq=3, attempts=1)
    run(table)
    second = diagnosis(table)
    assert second is not None
    assert second["category"] == "receiver_error"
    assert "1 attempt: HTTP 503" in second["summary"]


def test_a_late_diagnosis_does_not_overwrite_a_newer_one(table: Table) -> None:
    put_delivery(table, "dead", seq=2, attempts=1)
    put_attempt(table, 1, 401)
    store = Store(table)
    old = store.load_dead("app", "ev", "ep")
    assert old is not None
    put_delivery(table, "dead", seq=5, attempts=1)
    assert store.save(old, rules.diagnose(old.attempts)) is False
    assert diagnosis(table) is None


def test_another_app_cannot_read_it(table: Table) -> None:
    put_delivery(table, "dead", seq=2, attempts=1)
    assert Store(table).load_dead("other", "ev", "ep") is None
