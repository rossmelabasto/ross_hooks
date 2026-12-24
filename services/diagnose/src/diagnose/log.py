import json
from typing import Literal


def log(level: Literal["info", "warn", "error"], message: str, **fields: object) -> None:
    """One JSON object per line, with the same fields as the TypeScript functions."""
    print(
        json.dumps({"level": level, "message": message, **fields}, ensure_ascii=False), flush=True
    )
