"""Extra variables and survey answers."""

import re
from typing import Any

import yaml

SURVEY_TYPES = ("text", "textarea", "password", "choice", "multichoice", "integer", "float", "boolean")
VARIABLE_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def parse_vars(text: str, label: str = "Variables") -> dict[str, Any]:
    """Parse YAML (or JSON, which is valid YAML) that must be a mapping."""
    try:
        value = yaml.safe_load(text or "")
    except yaml.YAMLError as e:
        raise ValueError(f"{label}: not valid YAML. {e}") from e
    if value is None:
        return {}
    if not isinstance(value, dict) or not all(isinstance(k, str) for k in value):
        raise ValueError(f"{label}: must be 'name: value' pairs")
    return value


def _coerce(question: dict, value: Any) -> Any:
    kind, label = question["type"], question["label"]
    choices = question.get("choices") or []
    if kind == "boolean":
        if isinstance(value, bool):
            return value
        if str(value).lower() in {"true", "yes", "1"}:
            return True
        if str(value).lower() in {"false", "no", "0"}:
            return False
        raise ValueError(f"{label}: must be true or false")
    if kind in {"integer", "float"}:
        cast = int if kind == "integer" else float
        try:
            if isinstance(value, bool) or (kind == "integer" and isinstance(value, float) and value % 1):
                raise ValueError
            value = cast(value)
            if value != value or value in (float("inf"), float("-inf")):
                raise ValueError
        except (TypeError, ValueError, OverflowError):
            article = "a whole number" if kind == "integer" else "a number"
            raise ValueError(f"{label}: must be {article}") from None
        low, high = question.get("min"), question.get("max")
        if (low is not None and value < low) or (high is not None and value > high):
            limits = [f"at least {low:g}"] if low is not None else []
            limits += [f"at most {high:g}"] if high is not None else []
            raise ValueError(f"{label}: must be {' and '.join(limits)}")
        return value
    if kind == "multichoice":
        values = value if isinstance(value, list) else [value]
        if any(v not in choices for v in values):
            raise ValueError(f"{label}: pick from the listed choices")
        return values
    if not isinstance(value, str):
        value = str(value)
    if kind == "choice" and value not in choices:
        raise ValueError(f"{label}: pick one of the listed choices")
    return value


def _blank(value: Any) -> bool:
    return value is None or value == "" or value == []


def check_answers(survey: list[dict], answers: dict[str, Any], provided: set[str] = frozenset()) -> dict:
    """Validate survey answers and fill in defaults.

    `provided` names variables that already have a value from elsewhere (such as a workflow), so the
    survey neither demands them nor overrides them with a default. An answer that is sent but blank means
    "leave this variable out", even if the question has a default.
    """
    known = {q["variable"] for q in survey}
    if unknown := set(answers) - known:
        raise ValueError(f"Not in the survey: {', '.join(sorted(unknown))}")
    result = {}
    for question in survey:
        name = question["variable"]
        value = answers.get(name)
        if _blank(value):
            if name in provided:
                continue
            if name not in answers:
                value = question.get("default")
        if _blank(value):
            if question.get("required"):
                raise ValueError(f"{question['label']}: an answer is required")
            continue
        result[name] = _coerce(question, value)
    return result


class _Unsafe(str):
    pass


class _Dumper(yaml.SafeDumper):
    pass


_Dumper.add_representer(_Unsafe, lambda d, v: d.represent_scalar("!unsafe", str(v), style='"'))


def _mark_unsafe(value: Any) -> Any:
    if isinstance(value, str):
        return _Unsafe(value)
    if isinstance(value, list):
        return [_mark_unsafe(v) for v in value]
    return value


def dump_vars(extra: dict[str, Any], answers: dict[str, Any]) -> str:
    """Write the extra-vars file.

    Survey answers are literal text: tagging them !unsafe stops Ansible from treating a '{{' in, say,
    a password as a template.
    """
    merged = {**extra, **{k: _mark_unsafe(v) for k, v in answers.items()}}
    return yaml.dump(merged, Dumper=_Dumper, allow_unicode=True, sort_keys=False)
