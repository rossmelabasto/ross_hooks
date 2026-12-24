"""Runs the handler against the local emulators: `python -m diagnose.local`."""

import json
import os
import signal
from pathlib import Path
from types import FrameType

import boto3

from diagnose.handler import SqsEvent, handler

_STATE_FILE = Path(__file__).parents[4] / ".local" / "dev.json"


class _LocalContext:
    def get_remaining_time_in_millis(self) -> int:
        return 60_000


def main() -> None:
    state = json.loads(_STATE_FILE.read_text())
    # Set, not defaulted: a real profile in the shell must never be used here.
    os.environ.update(
        AWS_ACCESS_KEY_ID="local",
        AWS_SECRET_ACCESS_KEY="local",  # noqa: S106
        AWS_DEFAULT_REGION="us-east-1",
        DYNAMODB_ENDPOINT=state["dynamodbEndpoint"],
        TABLE_NAME=state["tableName"],
    )
    os.environ.pop("AWS_PROFILE", None)
    os.environ.pop("AWS_SESSION_TOKEN", None)
    sqs = boto3.client("sqs", endpoint_url=state["sqsEndpoint"])
    queue = state["diagnosesQueueUrl"]
    running = True

    def stop(_signal: int, _frame: FrameType | None) -> None:
        nonlocal running
        running = False

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    print(f"Waiting for dead deliveries in {queue}", flush=True)
    while running:
        received = sqs.receive_message(QueueUrl=queue, MaxNumberOfMessages=10, WaitTimeSeconds=2)
        messages = received.get("Messages", [])
        if not messages:
            continue
        event: SqsEvent = {
            "Records": [{"messageId": m["MessageId"], "body": m["Body"]} for m in messages]
        }
        failed = {f["itemIdentifier"] for f in handler(event, _LocalContext())["batchItemFailures"]}
        for message in messages:
            if message["MessageId"] not in failed:
                sqs.delete_message(QueueUrl=queue, ReceiptHandle=message["ReceiptHandle"])


if __name__ == "__main__":
    main()
