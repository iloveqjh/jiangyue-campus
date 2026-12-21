"""Project a minimized offline availability snapshot into the page contract."""

import re
import unicodedata
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta

from academic_availability_rooms import period_windows


DAY = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
STAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T(?:[01][0-9]|2[0-3]):[0-5][0-9]"
                   r"(?::[0-5][0-9](?:\.[0-9]{1,6})?)?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])")
CLOCK = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]")
PUBLICATION_FIELDS = {"campus", "source", "verifiedAt", "validUntil", "dateFrom", "dateThrough", "roomScope"}
PUBLICATION_OPTIONS = {"roomOpenings", "roomClosureCoverage", "selfStudyRooms", "overrides", "coveredDates"}
TIME_FIELDS = {"date", "start", "end"}
ROOM_KINDS = {"normal": "class", "borrow": "booking", "exam": "exam"}
OVERRIDE_PRIORITY = {"fixed": 1, "temporary": 2}


class PageProjectionError(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise PageProjectionError(message)


def fields(row, required, optional=()):
    return isinstance(row, dict) and required <= row.keys() <= required | set(optional)


def rows(value, message):
    require(isinstance(value, list), message)
    return value


def label(value, message):
    require(isinstance(value, str) and value == value.strip() and 0 < len(value) <= 240
            and not any(unicodedata.category(char).startswith("C") for char in value), message)
    return value


def day(value):
    require(isinstance(value, str) and DAY.fullmatch(value), "页面日期须为 YYYY-MM-DD。")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise PageProjectionError("页面日期无效。") from None


def stamp(value):
    require(isinstance(value, str) and STAMP.fullmatch(value), "页面核验时刻须附有 ISO 时区。")
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        raise PageProjectionError("页面核验时刻无效。") from None


def minute(value, *, endpoint=False):
    if endpoint and value == "24:00":
        return 1440
    require(isinstance(value, str) and CLOCK.fullmatch(value), "时段须使用 HH:mm 时刻。")
    return int(value[:2]) * 60 + int(value[3:])


def check_interval(start, end):
    require(type(start) is int and type(end) is int and 0 <= start < end <= 1440, "时段起止无效。")


def input_interval(row, calendar_days):
    date_string = row["date"]
    day(date_string)
    require(date_string in calendar_days, "开放、调课或关闭时段超出校历。")
    start, end = minute(row["start"]), minute(row["end"], endpoint=True)
    check_interval(start, end)
    return date_string, start, end


def page_interval(window):
    date_string, start, end = window
    # The page's latest supported query endpoint is 23:59. A source interval
    # may end at midnight, but its final minute is outside the viewer's range.
    end = min(end, 1439)
    if end <= start:
        return None
    return {"date": date_string, "start": f"{start // 60:02}:{start % 60:02}",
            "end": f"{end // 60:02}:{end % 60:02}"}


def resource_index(value, kind):
    index = {}
    for row in rows(value, "快照资源列表无效。"):
        require(isinstance(row, dict), "快照资源记录无效。")
        resource_id = label(row.get("id"), "快照资源标识无效。")
        require(resource_id not in index, "快照资源标识重复。")
        if kind == "room":
            for field in ("name", "campus", "building"):
                label(row.get(field), "快照教室标签无效。")
        else:
            require(type(row.get("year")) is int and 1900 <= row["year"] <= 2200, "快照年级无效。")
            label(row.get("major"), "快照专业标签无效。")
            if "className" in row:
                label(row["className"], "快照班级标签无效。")
        index[resource_id] = row
    return index


def calendar_index(calendar):
    require(isinstance(calendar, dict) and calendar.get("timeZone") == "Asia/Shanghai", "页面须使用北京时间校历。")
    by_teaching_day = defaultdict(list)
    calendar_days = set()
    previous = None
    for row in rows(calendar.get("days"), "快照校历无效。"):
        require(fields(row, {"date", "week", "weekday"}), "快照校历行无效。")
        current = day(row["date"])
        require(previous is None or current - previous == timedelta(days=1), "快照校历日期不连续。")
        week, weekday = row["week"], row["weekday"]
        require((week is None and weekday is None)
                or (type(week) is int and week > 0 and type(weekday) is int and 1 <= weekday <= 7),
                "快照校历的教学日无效。")
        calendar_days.add(row["date"])
        if week is not None:
            by_teaching_day[(week, weekday)].append(row["date"])
        previous = current
    require(calendar_days, "快照校历为空。")
    return calendar_days, by_teaching_day


def section_index(value):
    periods = {}
    for row in rows(value, "快照节次无效。"):
        require(fields(row, {"section", "startMinute", "endMinute"}), "快照节次行无效。")
        section = row["section"]
        require(type(section) is int and section > 0 and section not in periods, "快照节次重复或无效。")
        check_interval(row["startMinute"], row["endMinute"])
        periods[section] = (row["startMinute"], row["endMinute"])
    require(periods, "快照节次为空。")
    return periods


def room_busy(snapshot, room_ids, calendar_days):
    busy = defaultdict(Counter)
    for row in rows(snapshot.get("roomOccupancy"), "快照场地占用无效。"):
        require(fields(row, {"roomId", "kind", "date", "startMinute", "endMinute"}), "快照场地占用行无效。")
        target = row["roomId"]
        kind = row["kind"]
        require(isinstance(target, str) and target in room_ids and isinstance(kind, str) and kind in ROOM_KINDS,
                "快照场地占用的范围或类型无效。")
        require(isinstance(row["date"], str) and row["date"] in calendar_days, "快照场地占用超出校历。")
        check_interval(row["startMinute"], row["endMinute"])
        busy[target][(row["date"], row["startMinute"], row["endMinute"], ROOM_KINDS[kind])] += 1
    return busy


def group_busy(snapshot, group_ids, teaching_calendar, periods):
    busy = defaultdict(Counter)
    incomplete = False
    for row in rows(snapshot.get("teachingClasses"), "快照教学班无效。"):
        require(fields(row, {"id", "status", "scopeIds", "meetings"})
                and row["status"] in ("scheduled", "unscheduled"), "快照教学班行无效。")
        scopes = rows(row["scopeIds"], "快照教学范围无效。")
        require(all(isinstance(target, str) and target in group_ids for target in scopes)
                and len(set(scopes)) == len(scopes), "快照教学范围重复或未知。")
        meetings = rows(row["meetings"], "快照教学课次无效。")
        if row["status"] == "unscheduled":
            require(not meetings, "未排教学班包含课次。")
        if row["status"] == "unscheduled" or not scopes or not meetings:
            incomplete = True
        for meeting in meetings:
            require(fields(meeting, {"weekday", "weeks", "sections"}), "快照教学课次行无效。")
            weekday = meeting["weekday"]
            weeks = rows(meeting["weeks"], "快照教学周无效。")
            sections = rows(meeting["sections"], "快照教学节次无效。")
            require(type(weekday) is int and 1 <= weekday <= 7 and weeks and sections
                    and all(type(week) is int and week > 0 for week in weeks)
                    and all(type(section) is int and section in periods for section in sections)
                    and weeks == sorted(set(weeks)) and sections == sorted(set(sections)),
                    "快照教学课次的星期、周次或节次无效。")
            slots = tuple(period_windows(sections, periods))
            for week in weeks:
                for date_string in teaching_calendar.get((week, weekday), ()):
                    for target in scopes:
                        for start, end in slots:
                            busy[target][(date_string, start, end, "class")] += 1
    return busy, incomplete


def covers(coverage, first, last):
    if not isinstance(coverage, dict) or coverage.get("state") != "complete":
        return False
    return day(coverage.get("startDate")) <= first <= last <= day(coverage.get("endDate"))


def approved_rooms(publication, rooms, campus):
    scope = publication["roomScope"]
    require(fields(scope, {"building", "roomIds"}), "须登记签核楼栋与房间清单。")
    building = label(scope["building"], "签核楼栋无效。")
    in_building = {target for target, room in rooms.items()
                   if room["campus"] == campus and room["building"] == building}
    require(in_building, "签核楼栋未匹配发布校区的目录。")
    selected = rows(scope["roomIds"], "签核房间清单无效。")
    require(all(isinstance(target, str) and target in in_building for target in selected)
            and len(set(selected)) == len(selected), "签核房间重复或不属于该校区楼栋。")
    return set(selected)


def closure_coverage(publication, rooms, calendar_days):
    covered = defaultdict(set)
    for row in rows(publication.get("roomClosureCoverage", []), "临时关闭覆盖清单无效。"):
        require(fields(row, {"roomId", "date"}) and isinstance(row["roomId"], str)
                and row["roomId"] in rooms, "临时关闭覆盖引用未知地点。")
        date_string = row["date"]
        day(date_string)
        dates = covered[row["roomId"]]
        require(date_string in calendar_days and date_string not in dates, "临时关闭覆盖日期重复或超出校历。")
        dates.add(date_string)
    return covered


def opened_rooms(publication, room_ids, calendar_days):
    openings = defaultdict(set)
    for row in rows(publication.get("roomOpenings", []), "教室开放清单无效。"):
        require(fields(row, TIME_FIELDS | {"roomId"}) and isinstance(row["roomId"], str)
                and row["roomId"] in room_ids, "教室开放时段引用未知地点。")
        openings[row["roomId"]].add(input_interval(row, calendar_days))
    self_study = rows(publication.get("selfStudyRooms", []), "自习教室清单无效。")
    require(all(isinstance(room_id, str) and room_id in room_ids for room_id in self_study)
            and len(set(self_study)) == len(self_study), "自习教室引用重复或未知。")
    return openings, set(self_study)


def apply_overrides(overrides, targets, occupancies, calendar_days):
    additions = []
    replacement_options = defaultdict(dict)
    for row in rows(overrides, "调课和关闭清单无效。"):
        require(fields(row, TIME_FIELDS | {"scope", "targetId", "kind"}, {"replaces"}), "调课或关闭行无效。")
        scope, target, kind = row["scope"], row["targetId"], row["kind"]
        require(scope in ("room", "group") and isinstance(target, str) and target in targets[scope]
                and kind in ("temporary", "fixed", "closure"), "调课或关闭引用的资源或类型无效。")
        window = (*input_interval(row, calendar_days), kind)
        if "replaces" not in row:
            additions.append((scope, target, window))
            continue
        replacement = row["replaces"]
        require(kind != "closure" and fields(replacement, TIME_FIELDS | {"targetId"})
                and isinstance(replacement["targetId"], str) and replacement["targetId"] in targets[scope],
                "替换记录须指向同类资源的原课程记录。")
        old_target = replacement["targetId"]
        old_window = (*input_interval(replacement, calendar_days), "class")
        require(occupancies[scope][old_target][old_window] == 1, "待替换原课程不存在或不唯一。")
        old_key = (scope, old_target, old_window)
        priority = OVERRIDE_PRIORITY[kind]
        require(priority not in replacement_options[old_key], "同一原课程存在同级别的多条调课。")
        replacement_options[old_key][priority] = (scope, target, window)

    for (scope, old_target, old_window), alternatives in replacement_options.items():
        del occupancies[scope][old_target][old_window]
        additions.append(alternatives[max(alternatives)])
    for scope, target, window in additions:
        occupancies[scope][target][window] += 1


def viewed_busy(windows, days):
    visible = []
    for date_string, start, end, kind in sorted(windows):
        if date_string in days:
            interval = page_interval((date_string, start, end))
            if interval is not None:
                visible.append({**interval, "kind": kind})
    return visible


def project_page(snapshot, publication):
    """Return the minimal schema accepted directly by the availability pages."""
    require(isinstance(snapshot, dict) and type(snapshot.get("schemaVersion")) is int
            and snapshot["schemaVersion"] == 1, "页面投影需要离线快照 v1。")
    require(fields(publication, PUBLICATION_FIELDS, PUBLICATION_OPTIONS), "页面发布登记字段无效。")
    term_id = label(snapshot.get("termId"), "快照学期无效。")
    campus = label(publication["campus"], "发布校区无效。")
    source = label(publication["source"], "发布来源无效。")
    verified_at = stamp(publication["verifiedAt"])
    valid_until = stamp(publication["validUntil"])
    as_of = stamp(snapshot.get("asOf"))
    require(as_of < valid_until, "页面失效时刻必须晚于批次来源核对时刻。")
    require(as_of <= verified_at < valid_until, "页面核验时刻不得早于批次来源核对时刻，且须早于页面失效时刻。")
    # Date.parse uses millisecond precision for the public page and build check.
    verified_ms = verified_at.replace(microsecond=verified_at.microsecond // 1000 * 1000)
    expiry_ms = valid_until.replace(microsecond=valid_until.microsecond // 1000 * 1000)
    require(verified_ms < expiry_ms, "按页面毫秒精度比较时，核验时刻须早于失效时刻。")
    first, last = day(publication["dateFrom"]), day(publication["dateThrough"])
    calendar_days, teaching_calendar = calendar_index(snapshot.get("calendar"))
    require(first <= last and publication["dateFrom"] in calendar_days and publication["dateThrough"] in calendar_days,
            "页面日期范围超出校历或顺序无效。")
    days = {day_string for day_string in calendar_days if publication["dateFrom"] <= day_string <= publication["dateThrough"]}
    if "coveredDates" in publication:
        declared = rows(publication["coveredDates"], "覆盖日期清单无效。")
        require(all(isinstance(value, str) and value in days for value in declared)
                and len(set(declared)) == len(declared), "覆盖日期重复或超出发布范围。")
        days = set(declared)

    rooms = resource_index(snapshot.get("rooms"), "room")
    selected_rooms = approved_rooms(publication, rooms, campus)
    groups = resource_index(snapshot.get("cohorts"), "group")
    periods = section_index(snapshot.get("periods"))
    room_occupancy = room_busy(snapshot, rooms, calendar_days)
    group_occupancy, groups_incomplete = group_busy(snapshot, groups, teaching_calendar, periods)
    apply_overrides(publication.get("overrides", []), {"room": rooms, "group": groups},
                    {"room": room_occupancy, "group": group_occupancy}, calendar_days)
    openings, self_study = opened_rooms(publication, rooms, calendar_days)
    closure_days = closure_coverage(publication, rooms, calendar_days)
    room_coverage = snapshot.get("roomCoverage")
    require(isinstance(room_coverage, dict), "快照缺少场地覆盖范围。")
    rooms_complete = all(covers(room_coverage.get(kind), first, last) for kind in ROOM_KINDS)
    groups_complete = not groups_incomplete and covers(snapshot.get("cohortCoverage"), first, last)

    public_rooms = []
    for target in sorted(selected_rooms):
        room = rooms[target]
        windows = room_occupancy[target]
        actual_open = [page_interval(window) for window in sorted(openings[target]) if window[0] in days]
        actual_open = [window for window in actual_open if window is not None]
        known_hours_days = {window["date"] for window in actual_open}
        known_hours_days.update(date_string for date_string, start, end, kind in windows
                                if start == 0 and end >= 1439 and kind == "closure")
        complete_dates = days & known_hours_days & closure_days[target] if rooms_complete and actual_open else set()
        complete = bool(days) and days <= complete_dates
        public_rooms.append({"id": target, "building": room["building"], "name": room["name"],
                             "coverage": "complete" if complete else "partial",
                             "busy": viewed_busy(windows, days), "open": actual_open, "completeDates": sorted(complete_dates),
                             "selfStudy": bool(actual_open) and target in self_study})

    public_groups = [
        {"id": target, "grade": str(group["year"]), "major": group["major"],
         "name": group.get("className", "全年级"), "coverage": "complete" if groups_complete else "partial",
         "busy": viewed_busy(group_occupancy[target], days)}
        for target, group in sorted(groups.items())
    ]
    return {
        "schemaVersion": 1, "termId": term_id, "campus": campus, "source": source,
        "verifiedAt": publication["verifiedAt"], "validUntil": publication["validUntil"],
        "dateFrom": publication["dateFrom"], "dateThrough": publication["dateThrough"],
        **({"coveredDates": sorted(days)} if "coveredDates" in publication else {}),
        "rooms": public_rooms, "groups": public_groups,
    }
