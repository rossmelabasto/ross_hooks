"""Makes text written by strangers safe to store, show and send."""

import re
import unicodedata

REDACTED = "[redacted]"

_SENSITIVE_NAMES = (
    r"token|secret|password|passwd|pwd|api[_-]?key|authorization|credential|cookie|session"
    r"|contraseña|clave"
)
# Order matters: named values first, then anything that merely looks like a secret.
_SECRETS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(Bearer|Basic)\s+[\w.~+/=-]{6,}", re.I), rf"\1 {REDACTED}"),
    (
        re.compile(
            rf"""([\w-]*(?:{_SENSITIVE_NAMES})[\w-]*["']?\s*[:=]\s*)"""
            r"""(?!["']?(?:Bearer|Basic)\s)("[^"]*"?|'[^']*'?|[^\s"',;&<>}]+)""",
            re.I,
        ),
        rf"\1{REDACTED}",
    ),
    (re.compile(r"\beyJ[\w-]+(?:\.[\w-]*)*"), REDACTED),
    (re.compile(r"\b(?:sk|pk|rk|whsec|rhk|gh[a-z]|xox[a-z]|glpat)[_-][\w-]{6,}"), REDACTED),
    (re.compile(r"(?<=://)[^\s/@]+@"), f"{REDACTED}@"),
    (re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+"), REDACTED),
    (re.compile(r"(?=[\w+/-]*\d)(?=[\w+/-]*[A-Za-z])[\w+/-]{20,}={0,2}"), REDACTED),
    (re.compile(r"\b\d(?:[ -]?\d){12,}\b"), REDACTED),
]

_LINK = re.compile(
    r"(?:\w+://|www\.)\S+"
    r"|\b(?:[\w-]+\.)+(?:com|net|org|io|dev|app|co|info|xyz|top|site|online|me|ly)\b\S*",
    re.I,
)


def clean(text: str, limit: int) -> str:
    """One line of visible characters. Drops control, zero-width and text-direction characters."""
    kept: list[str] = []
    for char in text:
        kind = unicodedata.category(char)
        if kind == "Cc" or kind.startswith("Z"):
            kept.append(" ")
        elif not kind.startswith("C"):
            kept.append(char)
    line = " ".join("".join(kept).split())
    return line if len(line) <= limit else line[: limit - 3].rstrip() + "..."


def redact(text: str) -> str:
    """Hides what looks like a secret. Prefers hiding too much over sending a credential."""
    for pattern, replacement in _SECRETS:
        text = pattern.sub(replacement, text)
    return text


def remove_links(text: str) -> str:
    return _LINK.sub("[link removed]", text)
