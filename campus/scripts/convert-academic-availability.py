"""Turn registered offline teaching exports into a minimal availability snapshot."""

import argparse
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
import hashlib
from html.parser import HTMLParser
import io
import json
import os
from pathlib import Path
import re
import struct
import sys
import tempfile

import xlrd
from xlrd.compdoc import CompDocError

from academic_availability_cohorts import ARRANGEMENT_FIELDS, TIME_FIELDS, normalize_cohorts
from academic_availability_rooms import BORROW_FIELDS, EXAM_FIELDS, NORMAL_FIELDS, ROOM_FIELDS, room_blocks, rooms_by_key


WORKSPACE = Path(__file__).resolve().parents[3]
BIFF_SIGNATURE = bytes.fromhex("D0 CF 11 E0 A1 B1 1A E1")
MAX_SOURCE_BYTES = 16 * 1024 * 1024
REQUIRED_ROLES = {"rooms", "arrangements", "byTime", "periods", "calendar"}
OCCUPANCY_ROLES = {"normal": "byTime", "borrow": "borrow", "exam": "exam"}
OPTIONAL_ROLES = {"borrow", "exam", "legacyNormal"}
COVERAGE_ROLES = {"arrangements", *OCCUPANCY_ROLES.values()}
HEX = re.compile(r"[0-9a-fA-F]{64}")
DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
MONTH_DAY = re.compile(r"([0-9]{1,2})[-/月]([0-9]{1,2})日?")
DAY = timedelta(days=1)
UNAVAILABLE = {"state": "unavailable", "startDate": None, "endDate": None}


class ConversionError(ValueError):
    pass


def require(ok, message):
    if not ok:
        raise ConversionError(message)


def fields(value, expected):
    return isinstance(value, dict) and value.keys() == set(expected)


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "JSON 含重复字段。")
        result[key] = value
    return result


def read_json(raw):
    return json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_fields)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")


def file_bytes(path):
    require(path.is_file() and path.stat().st_size <= MAX_SOURCE_BYTES, "来源必须是限额内的本机文件。")
    return path.read_bytes()


def local_input(base, filename, suffix):
    require(isinstance(filename, str) and 1 <= len(filename) <= 350, "来源文件登记无效。")
    relative = Path(filename)
    require(not relative.anchor and ".." not in relative.parts and relative.suffix.lower() == suffix,
            "来源必须位于同批次目录，并使用所需文件格式。")
    path = (base / relative).resolve(strict=True)
    require(path.is_relative_to(base), "来源不得越过批次目录。")
    return file_bytes(path)


def registered(base, source, role):
    keys = {"file", "sha256", "rows"}
    if role in COVERAGE_ROLES:
        keys.add("coverage")
    require(fields(source, keys) and type(source["rows"]) is int and 0 <= source["rows"] <= 100_000
            and isinstance(source["sha256"], str) and HEX.fullmatch(source["sha256"]), f"{role} 缺少摘要、行数或范围登记。")
    raw = local_input(base, source["file"], ".xls")
    require(digest(raw) == source["sha256"].lower(), f"{role} 摘要与登记不符。")
    return raw


def workbook(raw, labels, role, *, second_dated_columns=False):
    require(raw.startswith(BIFF_SIGNATURE), f"{role} 需要单表 BIFF8。")
    try:
        with xlrd.open_workbook(file_contents=raw, logfile=io.StringIO(), on_demand=True) as book:
            require(book.biff_version == 80 and book.nsheets == 1, f"{role} 需要单表 BIFF8。")
            sheet = book.sheet_by_index(0)
            heads = [index for index in range(min(8, sheet.nrows)) if set(labels) <= set(sheet.row_values(index))]
            require(len(heads) == 1, f"{role} 缺少唯一的业务表头。")
            header = heads[0]
            cols = sheet.row_values(header)
            indexes = {}
            allowed_labels = (*labels, "审核状态") if role in {"borrow", "exam"} and "审核状态" in cols else labels
            for label in allowed_labels:
                found = [i for i, key in enumerate(cols) if key == label]
                if label in {"周次", "星期"} and role in {"borrow", "legacyNormal"}:
                    require(len(found) == 2, f"{role} 的两组日期栏发生变化。")
                    indexes[label] = found[int(second_dated_columns)]
                else:
                    require(len(found) == 1, f"{role} 的业务列重复。")
                    indexes[label] = found[0]
            return [(index + 1, {label: sheet.cell_value(index, column) for label, column in indexes.items()})
                    for index in range(header + 1, sheet.nrows) if any(v != "" for v in sheet.row_values(index))]
    except (xlrd.XLRDError, CompDocError, struct.error, IndexError, UnicodeError):
        raise ConversionError(f"{role} 的工作簿无法读取。") from None


def date_value(value):
    require(isinstance(value, str) and DATE.fullmatch(value), "日期须为 ISO 民用日期。")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise ConversionError("日期须为有效民用日期。") from None


def bounded_coverage(value, first, last):
    require(fields(value, UNAVAILABLE) and value["state"] in {"complete", "partial", "unavailable"},
            "来源覆盖状态无效。")
    if value["state"] == "unavailable":
        require(value == UNAVAILABLE, "未可用来源的日期范围须留空。")
    else:
        require(first <= date_value(value["startDate"]) <= date_value(value["endDate"]) <= last,
                "来源覆盖范围超出当前校历。")
    return dict(value)


def overlapping_coverage(left, right):
    if "unavailable" in {left["state"], right["state"]}:
        return dict(UNAVAILABLE)
    start = max(left["startDate"], right["startDate"])
    end = min(left["endDate"], right["endDate"])
    if start > end:
        return dict(UNAVAILABLE)
    return {"state": "partial" if "partial" in {left["state"], right["state"]} else "complete",
            "startDate": start, "endDate": end}


def partial_when(coverage, incomplete):
    return {**coverage, "state": "partial"} if coverage["state"] == "complete" and incomplete else coverage


def read_policy(base, filename, term):
    obj = read_json(local_input(base, filename, ".json"))
    require(fields(obj, {"schemaVersion", "termId", "timeZone", "days", "periods"})
            and type(obj["schemaVersion"]) is int and obj["schemaVersion"] == 1
            and obj["termId"] == term and obj["timeZone"] == "Asia/Shanghai"
            and isinstance(obj["days"], list) and 7 <= len(obj["days"]) <= 30 * 7 and len(obj["days"]) % 7 == 0
            and isinstance(obj["periods"], list) and 1 <= len(obj["periods"]) <= 24, "校历参考格式或学期无效。")
    term_weeks = len(obj["days"]) // 7
    dates = []
    teaching, civil = defaultdict(list), {}
    for offset, row in enumerate(obj["days"]):
        require(fields(row, {"date", "week", "weekday"}), "校历日期行无效。")
        day = date_value(row["date"])
        if dates:
            require(day == dates[-1] + DAY, "校历日期必须连续。")
        else:
            require(day.isoweekday() == 1, "教学周须从周一开始。")
        dates.append(day)
        civil[(offset // 7 + 1, day.isoweekday())] = row["date"]
        week, weekday = row["week"], row["weekday"]
        if week is None:
            require(weekday is None, "停课日须同时留空教学周和星期。")
        else:
            require(type(week) is int and 1 <= week <= term_weeks and type(weekday) is int and 1 <= weekday <= 7,
                    "上课日的来源周次或星期无效。")
            teaching[(week, weekday)].append(row["date"])
    periods = {}
    for index, row in enumerate(obj["periods"], start=1):
        require(fields(row, {"section", "startMinute", "endMinute"})
                and all(type(value) is int for value in row.values()) and row["section"] == index
                and 0 <= row["startMinute"] < row["endMinute"] <= 1440
                and (index == 1 or periods[index - 1][1] <= row["startMinute"]), "节次参考存在无效或重叠记录。")
        periods[index] = (row["startMinute"], row["endMinute"])
    return obj, dates, term_weeks, {key: tuple(values) for key, values in teaching.items()}, civil, periods


class HtmlRows(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []
        self.row = None
        self.cell = None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.row = []
        elif tag in ("td", "th") and self.row is not None:
            self.cell = []

    def handle_data(self, content):
        if self.cell is not None:
            self.cell.append(content)

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.row is not None and self.cell is not None:
            self.row.append("".join(self.cell).strip())
            self.cell = None
        elif tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = None
            self.cell = None


def check_archive_calendar(raw, dates, term_weeks):
    parser = HtmlRows()
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            html = raw.decode(encoding)
            break
        except UnicodeError:
            continue
    else:
        raise ConversionError("校历 HTML 编码无法识别。")
    require("<table" in html.lower(), "校历来源须为官方 HTML 表格。")
    parser.feed(html)
    parser.close()
    expected_weeks = set(range(1, term_weeks + 1))
    seen = set()
    for row in parser.rows:
        if len(row) < 9 or not re.fullmatch(r"[0-9]{1,2}", row[1]):
            continue
        week = int(row[1])
        if week not in expected_weeks:
            continue
        cells = [MONTH_DAY.fullmatch(s) for s in row[2:9]]
        require(all(cells) and week not in seen, "校历周次重复或日期列结构变化。")
        observed = [(int(cell[1]), int(cell[2])) for cell in cells]
        expected = [(dt.month, dt.day) for dt in dates[(week - 1) * 7:week * 7]]
        require(observed == expected, "校历原件和候选教学周日期不同。")
        seen.add(week)
    require(seen == expected_weeks, "校历原件未覆盖参考中的全部教学周。")
    return len(seen)


def parse_clock(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9]{1,2}:[0-9]{2}(?::00)?", value.strip()), "节次表的时间格式待核。")
    hours, minutes, *_ = value.strip().split(":")
    h, m = int(hours), int(minutes)
    require(0 <= h < 24 and 0 <= m < 60, "节次表时间超出一天。")
    return h * 60 + m


def parse_section(value):
    require(isinstance(value, (str, int, float)) and type(value) is not bool, "节次标识无效。")
    match = re.fullmatch(r"(?:第)?([0-9]{1,2})(?:节|\.0)?", str(value).strip())
    require(match, "节次标识无效。")
    return int(match[1])


def period_differences(rows, reference, labels):
    seen = {}
    section, start, end = labels
    for _, row in rows:
        number = parse_section(row[section])
        require(number not in seen, "节次原件含重复编号。")
        seen[number] = (parse_clock(row[start]), parse_clock(row[end]))
    require(seen.keys() == reference.keys(), "节次原件和候选的节次编号不一致。")
    return sum(seen[number] != reference[number] for number in reference)


def manifest_info(base, manifest):
    required = {"schemaVersion", "termId", "revision", "asOf", "calendarPolicy", "sources", "approvedScopes"}
    require(isinstance(manifest, dict) and required <= manifest.keys() <= required | {"useCandidatePeriods"}
            and type(manifest["schemaVersion"]) is int and manifest["schemaVersion"] == 1
            and isinstance(manifest["termId"], str) and re.fullmatch(r"20[0-9]{2}-20[0-9]{2}-[12]", manifest["termId"])
            and type(manifest["revision"]) is int and 1 <= manifest["revision"] <= 2**31 - 1
            and isinstance(manifest["approvedScopes"], list)
            and type(manifest.get("useCandidatePeriods", False)) is bool, "版本或批次登记结构无效。")
    as_of = manifest["asOf"]
    require(isinstance(as_of, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z", as_of),
            "核对时点须是 ISO UTC 文本。")
    datetime.fromisoformat(as_of)
    sources = manifest["sources"]
    require(isinstance(sources, dict) and REQUIRED_ROLES <= sources.keys() <= REQUIRED_ROLES | OPTIONAL_ROLES,
            "来源角色登记无效。")
    return {role: registered(base, desc, role) for role, desc in sources.items()}


def convert(base, manifest):
    registered_data = manifest_info(base, manifest)
    sources = manifest["sources"]
    term_id = manifest["termId"]
    policy, dates, term_weeks, teaching, civil, periods = read_policy(base, manifest["calendarPolicy"], term_id)
    received = {}

    def rows(role, labels):
        result = workbook(registered_data[role], labels, role, second_dated_columns=role == "borrow")
        received[role] = len(result)
        require(received[role] == sources[role]["rows"], f"{role} 明细数与登记不符。")
        return result

    received["calendar"] = check_archive_calendar(registered_data["calendar"], dates, term_weeks)
    require(received["calendar"] == sources["calendar"]["rows"], "校历周数与登记不符。")
    period_labels = ("节次", "开始时间", "结束时间")
    period_diff = period_differences(rows("periods", period_labels), periods, period_labels)
    require(period_diff == 0 or manifest.get("useCandidatePeriods") is True,
            "节次时刻与候选有差异，需明确确认采用候选时刻后再转换。")
    directory, resolve_room = rooms_by_key(rows("rooms", ROOM_FIELDS))
    require(directory, "教室目录为空，无法核对占用。")
    arrangements = rows("arrangements", ARRANGEMENT_FIELDS)
    by_time = rows("byTime", tuple(dict.fromkeys((*TIME_FIELDS, *NORMAL_FIELDS))))
    cohorts, classes, cohort_issues = normalize_cohorts(
        arrangements, by_time, manifest["approvedScopes"], max_week=term_weeks, section_numbers=periods)
    room_lists = {"normal": by_time}
    for role, labels in (("borrow", BORROW_FIELDS), ("exam", EXAM_FIELDS)):
        if role in sources:
            room_lists[role] = rows(role, labels)
    if "legacyNormal" in sources:
        rows("legacyNormal", ("教室", "节次", "周次", "星期"))
    coverage = {role: bounded_coverage(sources[role]["coverage"], dates[0], dates[-1])
                for role in COVERAGE_ROLES if role in sources}
    require(all(value["state"] != "unavailable" or received[role] == 0 for role, value in coverage.items()),
            "有明细的来源须登记部分或完整覆盖，保留已知占用。")
    occupied = []
    room_issues = {}
    room_coverage = {}
    for kind, role in OCCUPANCY_ROLES.items():
        if role not in coverage or coverage[role]["state"] == "unavailable":
            room_coverage[kind] = dict(UNAVAILABLE)
            continue
        blocks, issues = room_blocks(room_lists[kind], kind, resolve_room, teaching, periods, civil_calendar=civil)
        for block in blocks:
            require(dates[0] <= date_value(block["date"]) <= dates[-1], f"{kind} 占用日期超出校历。")
        occupied.extend(blocks)
        room_issues[kind] = issues
        uncertain = any(count for key, count in issues.items() if key != "withdrawn")
        room_coverage[kind] = partial_when(coverage[role], uncertain or (period_diff > 0 and kind != "exam"))
    scoped = overlapping_coverage(coverage["arrangements"], coverage["byTime"])
    class_counts = Counter(row["status"] for row in classes)
    scoped = partial_when(scoped, class_counts["unscheduled"] or any(cohort_issues.values()) or period_diff)
    if not cohorts:
        scoped = dict(UNAVAILABLE)
    snapshot = {
        "schemaVersion": 1, "termId": term_id, "revision": manifest["revision"], "asOf": manifest["asOf"],
        "calendar": {"timeZone": policy["timeZone"], "days": policy["days"]}, "periods": policy["periods"],
        "rooms": directory,
        "roomOccupancy": sorted(occupied, key=lambda x: (x["date"], x["roomId"], x["startMinute"], x["endMinute"], x["kind"])),
        "roomCoverage": room_coverage, "cohorts": cohorts, "teachingClasses": classes, "cohortCoverage": scoped,
    }
    snapshot["snapshotId"] = digest(json_bytes(snapshot))
    report = {
        "schemaVersion": 1, "termId": term_id, "revision": manifest["revision"], "snapshotId": snapshot["snapshotId"],
        "sourceRows": received, "calendarDays": len(dates), "periods": len(periods),
        "periodDifferences": period_diff, "rooms": len(directory),
        "occupancy": dict(Counter(block["kind"] for block in occupied)), "roomIssues": room_issues,
        "roomCoverage": room_coverage, "cohorts": len(cohorts), "teachingClasses": dict(class_counts),
        "cohortIssues": cohort_issues, "cohortCoverage": scoped,
    }
    return snapshot, report


def check_previous(base, filename, snapshot):
    old = read_json(local_input(base, filename, ".json"))
    require(isinstance(old, dict) and old.get("schemaVersion") == 1 and type(old.get("revision")) is int
            and old["revision"] >= 1 and old.get("termId") == snapshot["termId"],
            "上一份快照学期或版本无效。")
    stored_id = old.pop("snapshotId", None)
    require(stored_id == digest(json_bytes(old)), "上一份快照完整性校验失败。")
    require(stored_id == snapshot["snapshotId"] or old["revision"] < snapshot["revision"], "新批次不能覆盖同版或更高的修订。")


def output_snapshot(base, filename, snapshot):
    require(not base.is_relative_to(WORKSPACE) and not WORKSPACE.is_relative_to(base),
            "真实和合成快照均写入项目外的单独批次目录。")
    require(isinstance(filename, str) and Path(filename).name == filename and Path(filename).suffix.lower() == ".json"
            and ":" not in filename, "输出只接受同批次目录里的新 JSON 文件名。")
    destination = base / filename
    data = json_bytes(snapshot)
    if destination.exists() or destination.is_symlink():
        require(not destination.is_symlink() and destination.is_file()
                and file_bytes(destination) == data, "输出已存在且内容不同。")
        return "unchanged"
    with tempfile.NamedTemporaryFile(dir=base, suffix=".tmp", delete=False) as temp:
        staged = Path(temp.name)
        temp.write(data)
        temp.flush()
        os.fsync(temp.fileno())
    try:
        os.link(staged, destination)
    finally:
        staged.unlink()
    return "written"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--output", help="在私有批次目录内新建快照 JSON")
    parser.add_argument("--previous", help="在同批次目录内复核上一修订")
    parser.add_argument("--publication", help="同批次目录内的页面范围和生效时点登记")
    parser.add_argument("--page-output", help="在同批次目录内新建页面导入 JSON")
    args = parser.parse_args()
    try:
        path = args.manifest.resolve(strict=True)
        require(path.suffix.lower() == ".json", "批次登记须为 JSON 文件。")
        base = path.parent
        snapshot, report = convert(base, read_json(file_bytes(path)))
        if args.previous:
            check_previous(base, args.previous, snapshot)
        require(bool(args.publication) == bool(args.page_output), "页面转换须提供发布登记和输出名。")
        page = None
        if args.page_output:
            require(not args.output or args.page_output.casefold() != args.output.casefold(), "两种快照须使用不同文件名。")
            from academic_availability_page import PageProjectionError, project_page

            try:
                page = project_page(snapshot, read_json(local_input(base, args.publication, ".json")))
            except PageProjectionError as error:
                raise ConversionError(str(error)) from None
        report["output"] = output_snapshot(base, args.output, snapshot) if args.output else "check"
        if page is not None:
            report["page"] = {
                "output": output_snapshot(base, args.page_output, page),
                "rooms": len(page["rooms"]),
                "groups": len(page["groups"]),
                "roomCoverage": dict(Counter(room["coverage"] for room in page["rooms"])),
                "groupCoverage": dict(Counter(group["coverage"] for group in page["groups"])),
            }
        print(json.dumps(report, ensure_ascii=False, sort_keys=True))
        return 0
    except ConversionError as error:
        print(f"转换失败。{error}", file=sys.stderr)
    except (OSError, ValueError, TypeError, KeyError):
        # Third-party or input exceptions can contain private file paths and raw cells.
        print("转换失败。请复核登记、工作簿结构和私有输出位置。", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
