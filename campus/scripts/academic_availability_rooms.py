"""Minimize validated room exports to a directory and civil-date occupancy."""

import re
import unicodedata
from collections import defaultdict
from datetime import date, timedelta
from hashlib import sha256

from academic_availability_cohorts import parse_teaching_slot


ROOM_FIELDS = ("教室名称", "所属校区", "所属教学楼", "座位数", "有效座位数")
NORMAL_FIELDS = ("上课地点", "开课时间", "上课周次", "单双周")
BORROW_FIELDS = ("教室", "节次", "周次", "星期")
EXAM_FIELDS = ("教室", "考试时间")
APPROVED = {"审核通过", "已通过", "通过"}
WITHDRAWN = {"已撤销", "取消", "已取消", "未通过", "审核未通过", "审核不通过"}
TIME_RANGE = re.compile(
    r"(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})\s*[~～至]\s*"
    r"(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})",
    re.ASCII,
)


def location_label(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 100:
        raise ValueError("ROOM_LABEL_INVALID")
    label = unicodedata.normalize("NFKC", value).strip()
    if not label or any(unicodedata.category(char).startswith("C") for char in label):
        raise ValueError("ROOM_LABEL_INVALID")
    return label


def alias(value):
    return "".join(location_label(value).split()).casefold()


def whole_number(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,6}", value.strip()):
        return int(value)
    if type(value) in {int, float} and 0 <= value <= 999_999 and value % 1 == 0:
        return int(value)
    raise ValueError("ROOM_INTEGER_INVALID")


def room_capacity(row):
    for field in ("有效座位数", "座位数"):
        value = row.get(field)
        if value not in (None, ""):
            capacity = whole_number(value)
            if capacity > 0:
                return capacity
    return None


def rooms_by_key(rows):
    """Return the minimized directory and an exact, unique room-name resolver."""
    rooms = {}
    ids_by_alias = defaultdict(set)
    for row_no, row in rows:
        try:
            name = location_label(row.get("教室名称"))
            campus = location_label(row.get("所属校区"))
            building = location_label(row.get("所属教学楼"))
            capacity = room_capacity(row)
        except ValueError as error:
            raise ValueError(f"ROOM_DIRECTORY_ROW_{row_no}: {error}") from None

        key = tuple(map(alias, (campus, building, name)))
        room_id = "room-" + sha256("\x00".join(key).encode("utf-8")).hexdigest()[:24]
        item = {"id": room_id, "name": name, "building": building, "campus": campus}
        if capacity is not None:
            item["capacity"] = capacity
        if room_id in rooms:
            raise ValueError(f"ROOM_DIRECTORY_ROW_{row_no}: DUPLICATE_ROOM")
        rooms[room_id] = item
        for name_alias in (
            name,
            building + name,
            building + "/" + name,
            campus + building + name,
            campus + "/" + building + "/" + name,
        ):
            ids_by_alias[alias(name_alias)].add(room_id)

    if not rooms:
        raise ValueError("ROOM_DIRECTORY_EMPTY")

    def resolve_room(value):
        try:
            candidates = ids_by_alias.get(alias(value), ())
        except ValueError:
            return None
        return next(iter(candidates)) if len(candidates) == 1 else None

    return sorted(rooms.values(), key=lambda room: (room["campus"], room["building"], room["name"])), resolve_room


def period_windows(sections, periods):
    """Join a continuous reservation but leave out unreserved periods."""
    first = last = sections[0]
    for section in sections[1:]:
        if section != last + 1:
            yield periods[first][0], periods[last][1]
            first = section
        last = section
    yield periods[first][0], periods[last][1]


def exam_windows(value, covered_dates):
    match = TIME_RANGE.fullmatch(value.strip()) if isinstance(value, str) else None
    if not match:
        raise ValueError("EXAM_TIME_INVALID")
    first, h1, m1, last, h2, m2 = match.groups()
    start_date, end_date = date.fromisoformat(first), date.fromisoformat(last)
    if max(int(h1), int(h2)) >= 24 or max(int(m1), int(m2)) >= 60:
        raise ValueError("EXAM_TIME_INVALID")
    start, end = int(h1) * 60 + int(m1), int(h2) * 60 + int(m2)
    if start_date == end_date and start < end:
        windows = [(first, start, end)]
    elif end_date - start_date == timedelta(days=1) and end <= start:
        windows = [(first, start, 1440)]
        if end > 0:
            windows.append((last, 0, end))
    else:
        raise ValueError("EXAM_TIME_INVALID")
    covered = [window for window in windows if window[0] in covered_dates]
    return covered, len(covered) != len(windows)


def teaching_windows(row, kind, calendar, civil_calendar, periods):
    if kind == "normal":
        encoded, weeks, parity = (row.get(field) for field in NORMAL_FIELDS[1:])
    else:
        encoded, weeks, parity = row.get("节次"), row.get("周次"), "全周"
    week_source = civil_calendar or calendar
    max_week = max(week for week, _ in week_source)
    weekday, sections, weeks = parse_teaching_slot(
        encoded, weeks, parity, max_week=max_week, section_numbers=periods
    )
    if kind == "borrow" and whole_number(row.get("星期")) != weekday:
        raise ValueError("BORROW_WEEKDAY_CONFLICT")
    periods_for_class = list(period_windows(sections, periods))
    dates = []
    for week in weeks:
        if kind == "borrow":
            # Borrowing is a civil-week reservation, unaffected by teaching-day swaps.
            dates.append(civil_calendar[(week, weekday)])
        else:
            dates.extend(calendar.get((week, weekday), ()))
    return [(day, start, end) for day in dates for start, end in periods_for_class]


def room_blocks(rows, kind, resolve_room, calendar, periods, *, civil_calendar=None):
    """Read one declared role. Occupancy has no source notes, groups, or people."""
    if kind not in {"normal", "borrow", "exam"}:
        raise ValueError("ROOM_SOURCE_KIND_INVALID")
    if kind != "normal" and not civil_calendar:
        raise ValueError("ROOM_CIVIL_CALENDAR_REQUIRED")

    issue_counts = {"unknownRoom": 0, "unknownTime": 0, "unknownStatus": 0, "withdrawn": 0}
    occupancy = []
    covered_dates = set((civil_calendar or {}).values()) if kind == "exam" else set()
    for _, row in rows:
        status = row.get("审核状态")
        if status in WITHDRAWN or row.get("是否停开") == "是":
            issue_counts["withdrawn"] += 1
            continue
        if status not in APPROVED and (kind == "borrow" or status not in (None, "")):
            issue_counts["unknownStatus"] += 1
            continue
        room_id = resolve_room(row.get(NORMAL_FIELDS[0] if kind == "normal" else "教室"))
        if room_id is None:
            issue_counts["unknownRoom"] += 1
        try:
            if kind == "exam":
                windows, crosses_coverage = exam_windows(row.get("考试时间"), covered_dates)
                if crosses_coverage:
                    # Keep the known occupancy while retaining partial source coverage.
                    issue_counts["unknownTime"] += 1
            else:
                windows = teaching_windows(row, kind, calendar, civil_calendar, periods)
        except (ValueError, KeyError):
            issue_counts["unknownTime"] += 1
            continue
        if room_id is not None:
            occupancy.extend((day, start, end, room_id) for day, start, end in windows)
    # Preserve duplicate base class intervals in the private snapshot. The
    # page can display them once but must reject a replacement of either one.
    blocks = occupancy if kind == "normal" else set(occupancy)
    return [
        {"roomId": room_id, "kind": kind, "date": day, "startMinute": start, "endMinute": end}
        for day, start, end, room_id in sorted(blocks)
    ], issue_counts
