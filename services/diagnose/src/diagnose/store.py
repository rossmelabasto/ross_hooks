from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from boto3.dynamodb.conditions import Key

from diagnose.models import Attempt, Diagnosis

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.service_resource import Table

RETENTION_SECONDS = 30 * 24 * 60 * 60


@dataclass(frozen=True, slots=True)
class DeadDelivery:
    app_id: str
    event_id: str
    endpoint_id: str
    seq: int
    attempts: list[Attempt]


class Store:
    def __init__(self, table: Table) -> None:
        self._table = table

    def load_dead(self, app_id: str, event_id: str, endpoint_id: str) -> DeadDelivery | None:
        """None when the delivery is gone or is not dead any more."""
        pk = f"EV#{event_id}"
        # Consistent: an old copy could still say in_flight and the diagnosis would be lost.
        found = self._table.get_item(Key={"pk": pk, "sk": f"DL#{endpoint_id}"}, ConsistentRead=True)
        delivery: dict[str, Any] | None = found.get("Item")
        if not delivery or delivery["appId"] != app_id or delivery["status"] != "dead":
            return None
        # A replay restarts `attempts` but keeps numbering, so the newest N are the current cycle.
        # Failures from before a replay may have been fixed already.
        page = self._table.query(
            KeyConditionExpression=Key("pk").eq(pk) & Key("sk").begins_with(f"AT#{endpoint_id}#"),
            ScanIndexForward=False,
            Limit=max(1, int(delivery["attempts"])),
            ConsistentRead=True,
        )
        attempts = [Attempt.from_item(item) for item in reversed(page["Items"])]
        return DeadDelivery(app_id, event_id, endpoint_id, int(delivery["seq"]), attempts)

    def save(self, delivery: DeadDelivery, diagnosis: Diagnosis) -> bool:
        """False when the delivery was replayed meanwhile: this diagnosis is about the past."""
        pk = f"EV#{delivery.event_id}"
        item: dict[str, Any] = {
            "pk": pk,
            "sk": f"DX#{delivery.endpoint_id}",
            "kind": "diagnosis",
            "expiresAt": int(time.time()) + RETENTION_SECONDS,
            "eventId": delivery.event_id,
            "endpointId": delivery.endpoint_id,
            "category": diagnosis.category.value,
            "confidence": Decimal(str(diagnosis.confidence)),
            "summary": diagnosis.summary,
            "suggestedAction": diagnosis.suggested_action,
            "source": diagnosis.source,
            "createdAt": datetime.now(UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
        }
        if diagnosis.model:
            item["model"] = diagnosis.model
        client = self._table.meta.client
        try:
            client.transact_write_items(
                TransactItems=[
                    {
                        "ConditionCheck": {
                            "TableName": self._table.name,
                            "Key": {"pk": pk, "sk": f"DL#{delivery.endpoint_id}"},
                            "ConditionExpression": "#status = :dead AND seq = :seq",
                            "ExpressionAttributeNames": {"#status": "status"},
                            "ExpressionAttributeValues": {":dead": "dead", ":seq": delivery.seq},
                        }
                    },
                    {"Put": {"TableName": self._table.name, "Item": item}},
                ]
            )
        except client.exceptions.TransactionCanceledException as error:
            reasons = error.response.get("CancellationReasons", [])
            if reasons and reasons[0].get("Code") == "ConditionalCheckFailed":
                return False
            raise
        return True
