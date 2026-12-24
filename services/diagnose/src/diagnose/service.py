from collections.abc import Sequence
from dataclasses import replace

from diagnose import llm, rules
from diagnose.log import log
from diagnose.models import Attempt, Category, Diagnosis

ASK_BELOW = 0.8
# Fixed here: a model's own confidence is not a measurement.
_CONFIDENCE_WHEN_AGREED = 0.9
_CONFIDENCE_WHEN_NOT = 0.7


def diagnose(attempts: Sequence[Attempt], settings: llm.Settings | None = None) -> Diagnosis:
    """Rules first. The model is asked only when they are unsure and there is a text to read."""
    result = rules.diagnose(attempts)
    if settings is None or result.confidence >= ASK_BELOW:
        return result
    answer = _latest_answer(attempts, result.category)
    if not answer:
        return result
    try:
        reading = llm.read_answer(settings, rules.count(attempts), answer)
    except Exception as error:  # noqa: BLE001  nothing about the model may fail the message
        reason = str(error) if isinstance(error, llm.LlmError) else type(error).__name__
        log("warn", "model not used", reason=reason)
        return result
    if reading.category is Category.UNKNOWN:
        return result
    agreed = reading.category is result.category
    return replace(
        result,
        category=reading.category,
        confidence=_CONFIDENCE_WHEN_AGREED if agreed else _CONFIDENCE_WHEN_NOT,
        summary=f"{rules.count(attempts)} From the receiver's answer: {reading.finding}",
        # Never the model's words: this is the part a person acts on.
        suggested_action=rules.ACTION[reading.category],
        source="llm",
        model=reading.model,
    )


def _latest_answer(attempts: Sequence[Attempt], category: Category) -> str | None:
    """The newest answer among the attempts behind the chosen category."""
    for attempt in reversed(attempts):
        if attempt.response_snippet and rules.categorize(attempt)[0] is category:
            return attempt.response_snippet
    return None
