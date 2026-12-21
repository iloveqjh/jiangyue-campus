"""Build local personal timetable handoffs from registered teaching-class exports."""

import argparse
from collections import Counter, defaultdict
import csv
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

from convert_supply_xls import OLE_SIGNATURE, ReviewRequired, sha256, week_list, write_handoff
from snapshot_demo import Rejected, decode_lesson, serialize, unique_fields, valid_text


ARRANGEMENT_FIELDS = ("通知单编号", "课程编号", "课程名称", "分组名", "是否停开", "选课人数", "排课状态")
SCHEDULE_FIELDS = ("通知单号", "课程名称", "节次", "周次", "星期", "教室")
TIME_SCHEDULE_FIELDS = ("开课编号", "开课课程", "开课时间", "上课地点", "上课周次", "单双周", "分组名")
ROSTER_FIELDS = ("学号", "姓名", "学籍状态")
MEMBERSHIP_FIELDS = ("学号", "姓名", "选课状态")
MEMBERSHIP_TABLE_FIELDS = ("学年学期", "开课编号", *MEMBERSHIP_FIELDS)
INACTIVE_SELECTIONS = {"退选", "未选中"}
ID = re.compile(r"[A-Za-z0-9_-]{1,80}")
WINDOWS_DEVICE = re.compile(r"CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]", re.I)


def check(condition, message):
    if not condition:
        raise ReviewRequired(message)


def text_field(value, limit, where):
    value = value.strip() if isinstance(value, str) else value
    check(valid_text(value, limit), f"{where}须为有效文本。")
    return value


def identifier(value, where):
    check(isinstance(value, str) and ID.fullmatch(value), f"{where}须为保留原值的文本编号。")
    return value


def whole_number(value, where):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,8}", value.strip()):
        return int(value)
    if type(value) is float and 0 <= value <= 99_999_999 and value.is_integer():
        return int(value)
    raise ReviewRequired(f"{where}须为非负整数。")


def read_json(path):
    data = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_fields)
    check(isinstance(data, dict), "来源登记或学生映射必须是 JSON 对象。")
    return data


def read_registered_source(base, source, label, suffix):
    check(isinstance(source, dict) and isinstance(source.get("file"), str)
          and isinstance(source.get("sha256"), str) and type(source.get("rows")) is int
          and source["rows"] >= 0, f"{label}缺少文件、SHA-256 或明细行数。")
    path = (base / source["file"]).resolve()
    check(path.is_relative_to(base) and path.suffix.lower() == suffix,
          f"{label}须为批次目录内的 {suffix[1:].upper()}。")
    raw = path.read_bytes()
    check(sha256(raw) == source["sha256"].lower(), f"{label}的原件摘要与登记不符。")
    return raw


def read_table(base, source, fields, label, title=None):
    raw = read_registered_source(base, source, label, ".xls")
    rows = workbook_rows(raw, fields, label, title)
    check(len(rows) == source["rows"], f"{label}的明细行数与登记不符。")
    return rows


def workbook_rows(raw, fields, label, title):
    check(raw.startswith(OLE_SIGNATURE), f"{label}须为单表 BIFF8 报表。")
    try:
        with xlrd.open_workbook(file_contents=raw, logfile=io.StringIO(), on_demand=True) as book:
            check(book.biff_version == 80 and book.nsheets == 1, f"{label}须为单表 BIFF8 报表。")
            sheet = book.sheet_by_index(0)
            check(sheet.nrows > 0, f"{label}为空工作表。")
            if title:
                check(sheet.cell_value(0, 0) == title, f"{label}的标题与登记的学期或开课编号不符。")
            header_rows = [i for i in range(min(8, sheet.nrows)) if set(fields) <= set(sheet.row_values(i))]
            check(len(header_rows) == 1, f"{label}缺少唯一的官方业务表头。")
            header = header_rows[0]
            columns = sheet.row_values(header)
            # 场地报表后半部还有借用、考试列，正常上课使用第一组周次和星期。
            indices = [columns.index(field) for field in fields]
            return [(i + 1, dict(zip(fields, (sheet.cell_value(i, col) for col in indices))))
                    for i in range(header + 1, sheet.nrows) if any(v != "" for v in sheet.row_values(i))]
    except (xlrd.XLRDError, CompDocError, struct.error, IndexError, UnicodeError):
        raise ReviewRequired(f"{label}无法读取为已核格式的 XLS。") from None


def arrangements_by_id(rows):
    offerings = {}
    for row_no, row in rows:
        where = f"教学安排第 {row_no} 行"
        offering = identifier(row["通知单编号"], f"{where}通知单编号")
        check(offering not in offerings, f"{where}通知单编号重复。")
        check(row["是否停开"] in {"是", "否"} and row["排课状态"] in {"已排", "未排"},
              f"{where}停开或排课状态待核。")
        offerings[offering] = {
            "courseCode": text_field(row["课程编号"], 64, f"{where}课程编号"),
            "courseName": text_field(row["课程名称"], 128, f"{where}课程名称"),
            "group": text_field(row["分组名"], 80, f"{where}分组名") if row["分组名"] != "" else None,
            "cancelled": row["是否停开"] == "是",
            "scheduled": row["排课状态"] == "已排",
            "selected": whole_number(row["选课人数"], f"{where}选课人数"),
        }
    check(offerings, "教学安排没有明细。")
    return offerings


def schedule_by_id(rows, offerings):
    schedule = defaultdict(dict)
    for row_no, row in rows:
        where = f"排课第 {row_no} 行"
        offering = identifier(row["通知单号"], f"{where}通知单号")
        course = offerings.get(offering)
        name = text_field(row["课程名称"], 128, f"{where}课程名称")
        check(course and course["courseName"] == name, f"{where}找不到对应的通知单与课名。")
        room = text_field(row["教室"], 128, f"{where}教室") if row["教室"] != "" else ""
        periods = text_field(row["节次"], 25, f"{where}节次")
        try:
            item = decode_lesson(course["courseCode"], course["courseName"], periods,
                                 week_list(row["周次"], row_no), room)
        except Rejected:
            raise ReviewRequired(f"{where}星期、节次或周次待核。") from None
        check(item["weekday"] == whole_number(row["星期"], f"{where}星期"), f"{where}星期与节次编码不一致。")
        # 同一教学班可因多位老师重复出现，同一星期节次周次和教室在学生课表只显示一次。
        schedule[offering].setdefault(serialize(item), item)
    return schedule


def time_schedule_by_id(rows, offerings):
    schedule = defaultdict(dict)
    for row_no, row in rows:
        where = f"按时间课次第 {row_no} 行"
        offering = identifier(row["开课编号"], f"{where}开课编号")
        course = offerings.get(offering)
        name = text_field(row["开课课程"], 128, f"{where}开课课程")
        group = row["分组名"] or None
        check(course and course["courseName"] == name and course["group"] == group,
              f"{where}开课编号、课名或分组与教学安排不符。")
        room = text_field(row["上课地点"], 128, f"{where}上课地点") if row["上课地点"] != "" else ""
        periods = text_field(row["开课时间"], 25, f"{where}开课时间")
        parity = row["单双周"]
        check(parity in {"全周", "全部", "单周", "双周"}, f"{where}单双周口径待核。")
        try:
            item = decode_lesson(course["courseCode"], name, periods, week_list(row["上课周次"], row_no), room)
        except Rejected:
            raise ReviewRequired(f"{where}星期、节次或周次待核。") from None
        if parity in {"单周", "双周"}:
            week_parity = 1 if parity == "单周" else 0
            item["weeks"] = [week for week in item["weeks"] if week % 2 == week_parity]
            check(item["weeks"], f"{where}按单双周筛选后无有效课次。")
        schedule[offering].setdefault(serialize(item), item)
    return schedule


def roster_by_number(rows):
    roster = {}
    for row_no, row in rows:
        where = f"学籍名单第 {row_no} 行"
        number = identifier(row["学号"], f"{where}学号")
        check(number not in roster and row["学籍状态"] == "有学籍", f"{where}学号重复或不具备已核学籍。")
        roster[number] = text_field(row["姓名"], 128, f"{where}姓名")
    check(roster, "学籍名单没有明细。")
    return roster


def selected_members(rows, label):
    seen = set()
    selected = {}
    for row_no, row in rows:
        where = f"{label}第 {row_no} 行"
        number = identifier(row["学号"], f"{where}学号")
        check(number not in seen, f"{where}学号重复，需确认最终选课状态。")
        seen.add(number)
        status = row["选课状态"]
        check(status == "选中" or status in INACTIVE_SELECTIONS, f"{where}选课状态待核。")
        if status == "选中":
            selected[number] = text_field(row["姓名"], 128, f"{where}姓名")
    return selected


def membership_by_id(base, sources, term, offerings):
    check(isinstance(sources, list), "选课名单登记须为数组。")
    memberships = {}
    for source in sources:
        check(isinstance(source, dict), "选课名单登记结构无效。")
        offering = identifier(source.get("offeringId"), "选课名单登记")
        check(offering in offerings and offering not in memberships, "选课名单的通知单不存在或重复登记。")
        label = f"通知单 {offering} 选课名单"
        rows = read_table(base, source, MEMBERSHIP_FIELDS, label, f"选课学生_{term}_{offering}")
        memberships[offering] = selected_members(rows, label)
    return memberships


def membership_table_by_id(base, source, term, offerings):
    label = "学期选课总表"
    raw = read_registered_source(base, source, label, ".csv")
    grouped = defaultdict(list)
    count = 0
    try:
        reader = csv.reader(io.StringIO(raw.decode("utf-8-sig"), newline=""), strict=True)
        check(tuple(next(reader, ())) == MEMBERSHIP_TABLE_FIELDS, f"{label}表头与约定的五列不符。")
        for values in reader:
            if not values:
                continue
            where = f"{label}第 {reader.line_num} 行"
            check(len(values) == len(MEMBERSHIP_TABLE_FIELDS), f"{where}列数与表头不符。")
            row = dict(zip(MEMBERSHIP_TABLE_FIELDS, values))
            check(row["学年学期"] == term, f"{where}学年学期与批次不符。")
            offering = identifier(row["开课编号"], f"{where}开课编号")
            check(offering in offerings, f"{where}开课编号未在本期教学安排中登记。")
            grouped[offering].append((reader.line_num, row))
            count += 1
    except (csv.Error, UnicodeError):
        raise ReviewRequired(f"{label}无法读取为 UTF-8 CSV。") from None
    check(count == source["rows"], f"{label}的明细行数与登记不符。")
    return {offering: selected_members(rows, label) for offering, rows in grouped.items()}


def student_mapping(path, term, roster):
    if path is None:
        return {}
    data = read_json(path)
    mapping = data.get("students")
    check(data.get("termId") == term and isinstance(mapping, dict) and mapping, "学生代号映射缺少对应学期或学生。")
    normalized = set()
    for number, ref in mapping.items():
        identifier(ref, "学生代号")
        key = ref.lower()
        check(number in roster and key != number.lower() and not WINDOWS_DEVICE.fullmatch(ref)
              and key not in normalized, "学生代号映射不唯一、含学号或不属于本批名册。")
        normalized.add(key)
    check(normalized.isdisjoint(number.lower() for number in roster), "学生代号须独立于校内学号。")
    return mapping


def conflicting_rooms(items):
    locations = {}
    for item in items:
        for week in item["weeks"]:
            for section in item["sections"]:
                slot = (week, item["weekday"], section)
                if locations.setdefault(slot, item["room"]) != item["room"]:
                    return True
    return False


def assemble(offerings, schedule, roster, memberships):
    records = defaultdict(list)
    issues = defaultdict(list)
    clean_memberships = assignments = 0
    for offering, course in offerings.items():
        items = schedule.get(offering, {})
        schedule_matches = bool(items) == (course["scheduled"] and not course["cancelled"])
        if not schedule_matches:
            issues["scheduleStatusMismatch"].append(offering)
        members = memberships.get(offering)
        if members is None:
            if course["selected"]:
                issues["missingMemberships"].append(offering)
            members = {}
        elif len(members) != course["selected"]:
            issues["countMismatches"].append({
                "offeringId": offering, "expected": course["selected"], "selected": len(members),
            })
        else:
            clean_memberships += 1
        mismatch = sum(roster.get(number) != name for number, name in members.items())
        if mismatch:
            issues["unmatchedRoster"].append({"offeringId": offering, "rows": mismatch})
        if course["cancelled"] or (not course["selected"] and not members):
            continue
        if not items:
            issues["missingSchedule"].append(offering)
            continue
        if conflicting_rooms(items.values()):
            issues["conflictingRooms"].append(offering)
            continue
        if len(members) != course["selected"] or not schedule_matches:
            continue
        for number, name in members.items():
            if roster.get(number) == name:
                records[number].extend(items.values())
                assignments += 1
    return records, issues, clean_memberships, assignments


def handoffs_for(mapping, term, records):
    handoffs = {}
    problems = Counter()
    for number, student in mapping.items():
        items = sorted(records.get(number, ()), key=serialize)
        payload = {"studentRef": student, "termId": term, "items": items}
        if not items:
            problems["missingStudentTimetable"] += 1
        elif len(items) > 128 or len(serialize(payload).encode("utf-8")) > 65_536:
            problems["sizeLimit"] += 1
        elif len({serialize(item) for item in items}) != len(items):
            problems["duplicateStudentLessons"] += 1
        else:
            handoffs[student] = payload
    return handoffs, dict(problems)


def preview(batch_path, mapping_path):
    return build_preview(batch_path.parent, read_json(batch_path), mapping_path)


def build_preview(base, batch, mapping_path=None):
    term = identifier(batch.get("termId"), "学期")
    check(re.fullmatch(r"[0-9]{4}-[0-9]{4}-[0-9]", term), "学期须为教务系统的学年学期编号。")
    rows = read_table(base, batch.get("arrangements"), ARRANGEMENT_FIELDS, "教学安排",
                      f"教学安排列表 学年学期：{term}")
    offerings = arrangements_by_id(rows)
    source = batch.get("schedule")
    schedule_format = source.get("format") if isinstance(source, dict) else None
    check(schedule_format in (None, "by_time"), "排课登记格式待核。")
    if schedule_format == "by_time":
        rows = read_table(base, source, TIME_SCHEDULE_FIELDS, "按时间课次", f"按时间课次_{term}")
        schedule = time_schedule_by_id(rows, offerings)
    else:
        rows = read_table(base, source, SCHEDULE_FIELDS, "排课")
        schedule = schedule_by_id(rows, offerings)
    roster = roster_by_number(read_table(base, batch.get("roster"), ROSTER_FIELDS, "学籍名单"))
    if "membershipTable" in batch:
        check(batch.get("memberships", []) == [], "学期选课总表与分教学班名单不可同时登记。")
        memberships = membership_table_by_id(base, batch["membershipTable"], term, offerings)
    else:
        memberships = membership_by_id(base, batch.get("memberships"), term, offerings)
    records, issues, clean_memberships, assignments = assemble(offerings, schedule, roster, memberships)
    mapping = student_mapping(mapping_path, term, roster)
    handoffs, problems = handoffs_for(mapping, term, records)
    verified_schedule = source.get("verifiedForPersonalTimetables") is True and valid_text(source.get("evidence"), 512)
    counts = {
        "offerings": len(offerings), "rosterStudents": len(roster), "sourceScheduleRows": len(rows),
        "distinctScheduleRows": sum(map(len, schedule.values())), "registeredMemberships": len(memberships),
        "countMatchedMemberships": clean_memberships, "matchedAssignments": assignments,
        "matchedStudents": len(records), "matchedPersonalRows": sum(map(len, records.values())),
        "mappedStudents": len(mapping), "candidateHandoffs": len(handoffs),
    }
    report = {
        "termId": term, "summary": counts, "issues": {key: value for key, value in issues.items() if value},
        "handoffIssues": problems, "scheduleScopeVerified": verified_schedule,
    }
    report["status"] = "PREVIEW" if not report["issues"] and not problems and verified_schedule else "REVIEW_REQUIRED"
    report["previewId"] = sha256(serialize([batch, mapping, report, handoffs]).encode("utf-8"))
    return report, handoffs


def handoff_file_bytes(handoffs):
    return {f"{ref}.json": (serialize(payload) + "\n").encode("utf-8") for ref, payload in handoffs.items()}


def handoff_set_sha256(handoffs):
    entries = sorted((filename, sha256(raw)) for filename, raw in handoff_file_bytes(handoffs).items())
    return sha256(serialize(entries).encode("utf-8"))


def write_batch(output, handoffs):
    files = handoff_file_bytes(handoffs)

    def verify_existing():
        check(output.is_dir() and {p.name for p in output.iterdir()} == set(files)
              and all((output / name).is_file() and (output / name).read_bytes() == raw
                      for name, raw in files.items()),
              "交接目录已存在不同内容，请使用新目录。")

    if output.exists():
        verify_existing()
        return
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".jy-teaching-batch-", dir=output.parent) as temporary:
        staging = Path(temporary) / "handoff"
        staging.mkdir()
        for name, raw in files.items():
            (staging / name).write_bytes(raw)
        try:
            os.rename(staging, output)
        except FileExistsError:
            verify_existing()


def cli():
    parser = argparse.ArgumentParser(description="按教学班名单与排课，在本机预检或生成本人课表")
    parser.add_argument("--batch", type=Path, required=True)
    parser.add_argument("--student-map", type=Path)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--approve")
    parser.add_argument("--output-dir", type=Path)
    args = parser.parse_args()
    if bool(args.approve) != bool(args.output_dir) or (args.approve and not args.student_map):
        parser.error("生成交接须同时提供 --student-map、--approve 和 --output-dir。")
    if args.approve and args.report:
        parser.error("--report 用于保存预检，生成交接时回执输出到终端。")
    try:
        report, handoffs = preview(args.batch.resolve(), args.student_map)
        if args.approve:
            check(report["status"] == "PREVIEW" and handoffs, "批次仍有待核项或没有可交接的个人课表。")
            check(args.approve == report["previewId"], "预览号不匹配，请重新预检。")
            write_batch(args.output_dir.resolve(), handoffs)
            report["status"] = "HANDOFF_READY"
            report["handoffSetSha256"] = handoff_set_sha256(handoffs)
        if args.report:
            write_handoff(args.report, report)
    except ReviewRequired as error:
        print(serialize({"status": "REVIEW_REQUIRED", "message": str(error)}))
        return 2
    except (OSError, UnicodeError, ValueError, RecursionError):
        print(serialize({"status": "REVIEW_REQUIRED", "message": "原件、登记或交接位置无法读取或写入。"}))
        return 2
    print(serialize(report))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(cli())
