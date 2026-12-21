"""Extract conditional teaching blocks from the authorized academic exports."""

import hashlib
import json
import math
import re
import unicodedata
from collections import Counter, defaultdict


ARRANGEMENT_FIELDS = (
    "通知单编号", "课程名称", "分组名", "是否停开", "排课状态", "班级名称",
)
TIME_FIELDS = (
    "开课编号", "开课课程", "开课时间", "上课周次", "单双周", "分组名", "上课班级",
)
PERIOD_CODE = re.compile(r"[1-7](?:[0-9]{2}){1,24}")
WEEK_RANGE = re.compile(r"([0-9]{1,2})(?:\s*-\s*([0-9]{1,2}))?")
SOURCE_ID = re.compile(r"[A-Za-z0-9_-]{1,80}")
SCOPE_SEPARATOR = re.compile(r"[,，、;；\n]")


def parse_teaching_slot(encoded, week_text, parity, *, max_week, section_numbers):
    """Return the weekday and exact section/week sets from one by-time export cell."""
    encoded = integral_text(encoded)
    if not isinstance(encoded, str) or not PERIOD_CODE.fullmatch(encoded.strip()):
        raise ValueError("invalid teaching sections")
    encoded = encoded.strip()
    weekday = int(encoded[0])
    sections = [int(encoded[index:index + 2]) for index in range(1, len(encoded), 2)]
    if len(set(sections)) != len(sections) or not set(sections) <= set(section_numbers):
        raise ValueError("invalid teaching sections")

    week_text = integral_text(week_text)
    if not isinstance(week_text, str):
        raise ValueError("invalid teaching weeks")
    weeks = set()
    for token in week_text.split(","):
        match = WEEK_RANGE.fullmatch(token.strip())
        if not match:
            raise ValueError("invalid teaching weeks")
        first, last = int(match[1]), int(match[2] or match[1])
        if not 1 <= first <= last <= max_week:
            raise ValueError("invalid teaching weeks")
        expanded = set(range(first, last + 1))
        if weeks & expanded:
            raise ValueError("duplicate teaching weeks")
        weeks.update(expanded)

    if parity in ("单周", "双周"):
        remainder = int(parity == "单周")
        weeks = {week for week in weeks if week % 2 == remainder}
    elif parity not in ("全周", "全部"):
        raise ValueError("invalid teaching parity")
    if not weeks:
        raise ValueError("empty teaching weeks after parity")
    return weekday, sorted(sections), sorted(weeks)


def integral_text(value):
    if type(value) is int or (type(value) is float and math.isfinite(value) and value.is_integer()):
        return str(int(value))
    return value


def normalized_text(value, limit, *, optional=False, line_breaks=False):
    if not isinstance(value, str):
        raise ValueError("invalid text cell")
    normalized = unicodedata.normalize("NFC", value.strip())
    if len(normalized) > limit or (not normalized and not optional):
        raise ValueError("invalid text cell")
    if any(unicodedata.category(char) in {"Cc", "Cs"} and not (line_breaks and char in "\r\n")
           for char in normalized):
        raise ValueError("invalid text cell")
    return normalized


def stable_id(prefix, value):
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return f"{prefix}-{hashlib.sha256(payload.encode('utf-8')).hexdigest()[:24]}"


def approved_cohorts(approved_scopes):
    if not isinstance(approved_scopes, list):
        raise ValueError("approved scopes must be a list")
    cohorts = {}
    aliases = defaultdict(set)
    for scope in approved_scopes:
        allowed = {"year", "major", "className", "aliases"}
        if not isinstance(scope, dict) or not {"year", "major", "aliases"} <= set(scope) <= allowed:
            raise ValueError("invalid approved scope")
        year = scope["year"]
        if type(year) is not int or not 1900 <= year <= 2200:
            raise ValueError("invalid approved cohort year")
        major = normalized_text(scope["major"], 100)
        canonical = (year, major, None)
        cohorts.setdefault(canonical, {"id": stable_id("cohort", canonical), "year": year, "major": major})
        if "className" in scope:
            class_name = normalized_text(scope["className"], 100)
            canonical = (year, major, class_name)
            cohorts.setdefault(canonical, {"id": stable_id("cohort", canonical), "year": year, "major": major,
                                           "className": class_name})
        if not isinstance(scope["aliases"], list) or not scope["aliases"]:
            raise ValueError("missing approved scope aliases")
        for alias in scope["aliases"]:
            aliases[normalized_text(alias, 500, line_breaks=True)].add(canonical)

    children = defaultdict(set)
    for year, major, class_name in cohorts:
        if class_name:
            children[(year, major)].add(cohorts[(year, major, class_name)]["id"])

    resolved_aliases = {}
    for alias, keys in aliases.items():
        ids = set()
        for year, major, class_name in keys:
            ids.add(cohorts[(year, major, None)]["id"])
            if class_name:
                ids.add(cohorts[(year, major, class_name)]["id"])
            else:
                ids.update(children[(year, major)])
        resolved_aliases[alias] = ids
    return sorted(cohorts.values(), key=lambda cohort: cohort["id"]), resolved_aliases


def resolve_scope(value, aliases):
    raw = normalized_text(value, 500, optional=True, line_breaks=True)
    if not raw:
        return None
    if raw in aliases:
        return aliases[raw]
    parts = [part.strip() for part in SCOPE_SEPARATOR.split(raw) if part.strip()]
    if parts and all(part in aliases for part in parts):
        return set().union(*(aliases[part] for part in parts))
    return None


def source_id(value):
    if not isinstance(value, str) or not SOURCE_ID.fullmatch(value):
        raise ValueError("invalid teaching identifier")
    return value


def normalize_cohorts(arrangement_rows, times_rows, approved_scopes, *, max_week, section_numbers):
    """Return approved cohort options, teaching times, and aggregate gaps."""
    cohorts, aliases = approved_cohorts(approved_scopes)
    offerings = {}
    for row_number, row in arrangement_rows:
        try:
            key = source_id(row["通知单编号"])
            if key in offerings:
                raise ValueError("duplicate teaching identifier")
            if row["是否停开"] not in ("是", "否") or row["排课状态"] not in ("已排", "未排"):
                raise ValueError("invalid teaching status")
            offerings[key] = {
                "name": normalized_text(row["课程名称"], 128),
                "group": normalized_text(row["分组名"], 80, optional=True),
                "cancelled": row["是否停开"] == "是",
                "status": "scheduled" if row["排课状态"] == "已排" else "unscheduled",
                "scope": resolve_scope(row["班级名称"], aliases),
                "timeScopes": [],
                "meetings": {},
            }
        except (KeyError, ValueError):
            raise ValueError(f"invalid teaching arrangement at row {row_number}") from None
    if not offerings:
        raise ValueError("teaching arrangement has no rows")

    for row_number, row in times_rows:
        try:
            teaching = offerings[source_id(row["开课编号"])]
            if teaching["name"] != normalized_text(row["开课课程"], 128) or (
                teaching["group"] != normalized_text(row["分组名"], 80, optional=True)
            ):
                raise ValueError("teaching course/group mismatch")
            if teaching["cancelled"] or teaching["status"] != "scheduled":
                raise ValueError("meeting contradicts teaching status")
            weekday, sections, weeks = parse_teaching_slot(
                row["开课时间"], row["上课周次"], row["单双周"], max_week=max_week, section_numbers=section_numbers,
            )
            teaching["timeScopes"].append(resolve_scope(row["上课班级"], aliases))
            teaching["meetings"][(weekday, tuple(weeks), tuple(sections))] = {
                "weekday": weekday, "weeks": weeks, "sections": sections,
            }
        except (KeyError, ValueError):
            raise ValueError(f"invalid by-time teaching meeting at row {row_number}") from None

    issues = {"unresolvedScopes": 0, "scopeConflicts": 0, "scheduledWithoutMeetings": 0}
    teaching_classes = []
    occurrences = Counter()
    for key in sorted(offerings):
        teaching = offerings[key]
        if teaching["cancelled"]:
            continue
        scopes = [teaching["scope"], *teaching["timeScopes"]]
        scope_ids = set()
        if any(scope is None for scope in scopes):
            issues["unresolvedScopes"] += 1
        else:
            scope_ids = set().union(*scopes)
            if any(scope != scopes[0] for scope in scopes[1:]):
                issues["scopeConflicts"] += 1
        meetings = [teaching["meetings"][slot] for slot in sorted(teaching["meetings"])]
        if teaching["status"] == "scheduled" and not meetings:
            issues["scheduledWithoutMeetings"] += 1
        record = {"status": teaching["status"], "scopeIds": sorted(scope_ids), "meetings": meetings}
        fingerprint = stable_id("class", record)
        occurrences[fingerprint] += 1
        teaching_classes.append({"id": f"{fingerprint}-{occurrences[fingerprint]}", **record})
    return cohorts, sorted(teaching_classes, key=lambda teaching: teaching["id"]), issues
