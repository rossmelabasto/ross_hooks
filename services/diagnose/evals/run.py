"""Scores the rules, and rules plus model if one is configured: `python -m evals.run`."""

import json
import os
import time
from collections import defaultdict
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from diagnose import llm, rules
from diagnose.models import Attempt, Category, Diagnosis
from diagnose.service import ASK_BELOW, diagnose

# The production retry schedule, so the spans in the summaries look real.
_WAITS = (5, 30, 120, 600, 1800, 7200, 21600)


@dataclass(frozen=True, slots=True)
class Case:
    id: str
    group: str
    attempts: list[Attempt]
    expected: Category


def load_cases() -> list[Case]:
    lines = Path(__file__).with_name("cases.jsonl").read_text().splitlines()
    return [
        Case(raw["id"], raw["group"], list(_attempts(raw["attempts"])), Category(raw["expected"]))
        for raw in map(json.loads, lines)
    ]


def _attempts(groups: list[dict[str, Any]]) -> Iterator[Attempt]:
    at = datetime(2026, 12, 1, tzinfo=UTC)
    waits = iter(_WAITS)
    for group in groups:
        for _ in range(group.get("times", 1)):
            yield Attempt(
                started_at=at,
                duration_ms=10_000 if group.get("error") == "timeout" else 120,
                permanent=group.get("permanent", False),
                status_code=group.get("status"),
                error_kind=group.get("error", "http_status"),
                error_message=group.get("message"),
                response_snippet=group.get("text"),
            )
            at += timedelta(seconds=next(waits, 0))


def score(title: str, cases: list[Case], run: Callable[[Case], Diagnosis]) -> list[Diagnosis]:
    results = [run(case) for case in cases]
    print(f"\n{title}")
    _tally("group", [case.group for case in cases], cases, results)
    _tally("expected category", [case.expected.value for case in cases], cases, results)
    right = sum(r.category is c.expected for c, r in zip(cases, results, strict=True))
    print(f"  total {right}/{len(cases)} ({right / len(cases):.0%})")
    for case, result in zip(cases, results, strict=True):
        if result.category is not case.expected:
            print(
                f"  miss {case.id}: expected {case.expected}, got {result.category} "
                f"({result.source}, {result.confidence})"
            )
    return results


def _tally(title: str, keys: list[str], cases: list[Case], results: list[Diagnosis]) -> None:
    hits: defaultdict[str, list[bool]] = defaultdict(list)
    for key, case, result in zip(keys, cases, results, strict=True):
        hits[key].append(result.category is case.expected)
    print(f"  by {title}")
    for key, marks in hits.items():
        print(f"    {key:<18} {sum(marks):>2}/{len(marks)}")


def main() -> None:
    cases = load_cases()
    by_rules = score("Rules", cases, lambda case: rules.diagnose(case.attempts))
    unsure = sum(result.confidence < ASK_BELOW for result in by_rules)
    print(f"  {unsure} cases are below {ASK_BELOW} and would be sent to a model")

    settings = llm.settings_from_env(lambda _: os.environ["LLM_API_KEY"])
    if settings is None:
        print("\nNo model configured (LLM_PROVIDER), so only the rules were scored.")
        return
    started = time.monotonic()
    results = score(
        f"Rules + {settings.model}", cases, lambda case: diagnose(case.attempts, settings)
    )
    used = sum(result.source == "llm" for result in results)
    print(f"  the model decided {used} cases, {time.monotonic() - started:.0f} s in total")
    for case, result in zip(cases, results, strict=True):
        if result.source == "llm":
            print(f"  {case.id}: {result.category}. {result.summary.split('answer: ')[-1]}")


if __name__ == "__main__":
    main()
