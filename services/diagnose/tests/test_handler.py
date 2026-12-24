import json
from typing import cast

import pytest

from diagnose import handler
from diagnose.models import Category, Diagnosis
from diagnose.store import DeadDelivery, Store
from tests.conftest import FakeModel
from tests.helpers import attempt


class FakeStore:
    def __init__(self) -> None:
        self.dead = {
            "ev_1": DeadDelivery("app", "ev_1", "ep", 4, [attempt(401)] * 4),
            "ev_unsure": DeadDelivery("app", "ev_unsure", "ep", 4, [attempt(500, "bad token")]),
        }
        self.saved: dict[str, Diagnosis] = {}
        self.replayed = False

    def load_dead(self, app_id: str, event_id: str, endpoint_id: str) -> DeadDelivery | None:
        if event_id == "ev_broken":
            raise RuntimeError("table unavailable")
        return self.dead.get(event_id)

    def save(self, delivery: DeadDelivery, diagnosis: Diagnosis) -> bool:
        if not self.replayed:
            self.saved[delivery.event_id] = diagnosis
        return not self.replayed


def record(message_id: str, body: object) -> handler.SqsRecord:
    text = body if isinstance(body, str) else json.dumps(body)
    return {"messageId": message_id, "body": text}


def message(event_id: str) -> dict[str, str]:
    return {"appId": "app", "eventId": event_id, "endpointId": "ep"}


def run(
    store: FakeStore,
    *records: handler.SqsRecord,
    model: FakeModel | None = None,
    remaining_ms: int = 60_000,
) -> list[str]:
    response = handler.process(
        {"Records": list(records)},
        cast(Store, store),
        lambda: model.settings if model else None,
        lambda: remaining_ms,
    )
    return [failure["itemIdentifier"] for failure in response["batchItemFailures"]]


def test_only_the_failed_messages_are_returned(capsys: pytest.CaptureFixture[str]) -> None:
    store = FakeStore()
    failed = run(
        store,
        record("m1", message("ev_1")),
        record("m2", "not json"),
        record("m3", message("ev_broken")),
        record("m4", message("ev_replayed")),
        record("m5", {"eventId": "ev_1"}),
    )
    assert failed == ["m2", "m3", "m5"]
    assert store.saved["ev_1"].category is Category.AUTHENTICATION
    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert len(lines) == 5
    assert lines[0]["message"] == "diagnosed"
    assert lines[3]["message"] == "skipped, not dead"


def test_a_replay_during_the_work_is_not_a_failure() -> None:
    store = FakeStore()
    store.replayed = True
    assert run(store, record("m1", message("ev_1"))) == []


def test_a_failing_model_does_not_fail_the_message(model: FakeModel) -> None:
    model.answers.append((500, b""))
    store = FakeStore()
    assert run(store, record("m1", message("ev_unsure")), model=model) == []
    assert store.saved["ev_unsure"].source == "rules"


def test_the_model_is_skipped_when_time_is_short(model: FakeModel) -> None:
    store = FakeStore()
    assert run(store, record("m1", message("ev_unsure")), model=model, remaining_ms=7_000) == []
    assert store.saved["ev_unsure"].source == "rules"
    assert model.requests == []


def test_a_wrong_configuration_only_turns_the_model_off(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "nope")
    handler._model_settings.cache_clear()
    assert handler._model_settings() is None
    handler._model_settings.cache_clear()
