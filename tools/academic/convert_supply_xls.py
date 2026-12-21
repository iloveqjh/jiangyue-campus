"""Preview a registered personal timetable and export a local handoff."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import struct
import sys
import tempfile

from snapshot_demo import Rejected, decode_lesson, serialize, unique_fields, valid_text


HEADERS = (
    "上课班级", "排课人数", "开课编号", "开课课程", "授课教师", "教师院系",
    "开课时间", "上课地点", "上课周次", "单双周", "分组名", "周学时",
    "讲课学时", "实践学时", "讲座学时", "实验学时",
)
SCOPE_FIELDS = ("学号", "学年学期")
OLE_SIGNATURE = bytes.fromhex("D0 CF 11 E0 A1 B1 1A E1")
UNSUPPORTED_CELL = object()


class ReviewRequired(ValueError):
    pass


def sha256(raw):
    return hashlib.sha256(raw).hexdigest()


def registration_for(args):
    try:
        registry = json.loads(args.registration.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_fields)
        sources = registry["sources"]
        selected = sources[args.source_id]
        actual_scope = (selected["studentRef"], selected["termId"])
    except (ValueError, KeyError, TypeError):
        raise ReviewRequired("登记缺少所选来源、学生或学期的对应记录。") from None
    expected_scope = (args.student_ref, args.term_id)
    if actual_scope != expected_scope:
        raise ReviewRequired("所选学生或学期与来源登记不一致。")
    try:
        students = registry["students"]
        student_number = students[args.student_ref]["studentNumber"]
        course_map = registry["courses"][args.term_id]
    except (KeyError, TypeError):
        raise ReviewRequired("登记缺少所选学生的学号或所选学期的课程号对照。") from None
    digest = selected.get("sha256")
    expected_rows = selected.get("rowCount")
    if (not isinstance(digest, str) or not re.fullmatch(r"[0-9A-Fa-f]{64}", digest)
            or not valid_text(selected.get("evidenceRef"), 512)
            or not valid_text(student_number, 80) or not isinstance(course_map, dict)
            or type(expected_rows) is not int or not 1 <= expected_rows <= 128):
        raise ReviewRequired("请核对登记的文件摘要、来源依据、文本学号、明细数量和开课对照。")
    if args.student_ref.casefold() == student_number.casefold() or any(
        ref != args.student_ref and isinstance(student, dict)
        and isinstance(student.get("studentNumber"), str)
        and student["studentNumber"].casefold() == student_number.casefold()
        for ref, student in students.items()
    ):
        raise ReviewRequired("请核对学生代号和校内学号的唯一映射。")
    digest = digest.lower()
    for entry in sources.values():
        if (isinstance(entry, dict) and str(entry.get("sha256", "")).lower() == digest
                and (entry.get("studentRef"), entry.get("termId")) != expected_scope):
            raise ReviewRequired("同一文件被登记到不同学生或学期，需复核来源归属。")
    return selected, student_number, course_map, digest


def read_workbook(path, raw):
    if path.suffix.lower() != ".xls" or not raw.startswith(OLE_SIGNATURE):
        raise ReviewRequired("请提供登记对应的 Excel 97–2003 .xls 报表。")
    try:
        import xlrd
        from xlrd.compdoc import CompDocError
    except ImportError:
        raise ReviewRequired("读取 XLS 需要安装 requirements-supply.txt。") from None
    try:
        # 内存解析已核摘要的同一份字节，原件无需重开或另存。
        with xlrd.open_workbook(file_contents=raw, logfile=io.StringIO(), on_demand=True) as book:
            if book.biff_version != 80 or book.nsheets != 1:
                raise ReviewRequired("请用单工作表的 Excel 97–2003 静态报表。")
            sheet = book.sheet_by_index(0)
            if sheet.nrows > 256 or not 16 <= sheet.ncols <= 18:
                raise ReviewRequired("工作表范围与已支持的报表结构不符。")
            scalar_types = {xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK, xlrd.XL_CELL_TEXT, xlrd.XL_CELL_NUMBER}
            return [[cell.value if cell.ctype in scalar_types else UNSUPPORTED_CELL for cell in sheet.row(i)]
                    for i in range(sheet.nrows)]
    except (xlrd.XLRDError, CompDocError, struct.error, UnicodeError, IndexError):
        raise ReviewRequired("原件无法读成有效 XLS，请在校内复核报表。") from None


def blank(value):
    return value is None or (isinstance(value, str) and not value.strip())


def verify_scope_cell(field, observed, expected, row):
    if not isinstance(observed, str) or observed != expected[field]:
        raise ReviewRequired(f"第 {row} 行的「{field}」与登记不一致或缺少可核对的文本。")


def week_list(value, row):
    # XLS 把范围与离散周放在同一列，先还原为旧转换器的逗号周序列。
    if type(value) is int or (type(value) is float and value.is_integer()):
        value = str(int(value))
    if not isinstance(value, str):
        raise ReviewRequired(f"第 {row} 行的「上课周次」缺少可核对的教学周。")
    weeks = []
    for segment in value.split(","):
        match = re.fullmatch(r"([0-9]{1,2})(?:\s*-\s*([0-9]{1,2}))?", segment.strip())
        if not match:
            raise ReviewRequired(f"第 {row} 行的「上课周次」不是已核的周序列。")
        first = int(match[1])
        last = int(match[2] or match[1])
        if not 1 <= first <= last <= 19:
            raise ReviewRequired(f"第 {row} 行的「上课周次」不在试点的 1–19 周。")
        weeks.extend(range(first, last + 1))
    return "," + ",".join(map(str, weeks)) + ","


def timetable_from(rows, expected, course_map, row_count):
    headers_at = [i for i, row in enumerate(rows) if tuple(row[:len(HEADERS)]) == HEADERS]
    if len(headers_at) != 1:
        raise ReviewRequired("找不到唯一一行且顺序一致的官方 16 列表头。")
    header = headers_at[0]
    extra_headers = rows[header][len(HEADERS):]
    evidence_columns = {}
    for col, field in enumerate(extra_headers, len(HEADERS)):
        if blank(field):
            continue
        if field not in SCOPE_FIELDS or field in evidence_columns:
            raise ReviewRequired("业务表含无法解释的额外表头。")
        evidence_columns[field] = col

    matched_evidence = set()
    for row_no, row in enumerate(rows[:header], 1):
        for col, value in enumerate(row):
            if value in expected:
                actual = row[col + 1] if col + 1 < len(row) else None
                verify_scope_cell(value, actual, expected, row_no)
                matched_evidence.add(value)

    items = []
    preview = []
    seen = set()
    for row_no, row in enumerate(rows[header + 1:], header + 2):
        if all(blank(value) for value in row):
            continue
        for field, col in evidence_columns.items():
            verify_scope_cell(field, row[col], expected, row_no)
            matched_evidence.add(field)
        for col, field in enumerate(extra_headers, len(HEADERS)):
            if blank(field) and not blank(row[col]):
                raise ReviewRequired(f"第 {row_no} 行含没有表头的附加数据。")
        _, _, offering, name, _, _, periods, room, weeks, parity, *_ = row
        if not valid_text(offering, 80):
            raise ReviewRequired(f"第 {row_no} 行的「开课编号」须为保留原值的文本。")
        name = name.strip() if isinstance(name, str) else None
        mapping = course_map.get(offering)
        if (not isinstance(mapping, dict) or not valid_text(name, 128)
                or mapping.get("courseName") != name or not valid_text(mapping.get("courseCode"), 64)):
            raise ReviewRequired(f"第 {row_no} 行的「开课编号」与课程名缺少已登记的课程号对应。")
        if parity != "全部":
            raise ReviewRequired(f"第 {row_no} 行的「单双周」口径待核。")
        if not blank(room) and (not isinstance(room, str) or not valid_text(room.strip(), 128)):
            raise ReviewRequired(f"第 {row_no} 行的「上课地点」格式待核。")
        if not isinstance(periods, str):
            raise ReviewRequired(f"第 {row_no} 行的「开课时间」须为已核的星期节次文本编码。")
        try:
            item = decode_lesson(mapping["courseCode"], name, periods.strip(),
                                 week_list(weeks, row_no), "" if blank(room) else room)
        except Rejected as error:
            field = "上课周次" if str(error) == "INVALID_WEEKS" else "开课时间"
            raise ReviewRequired(f"第 {row_no} 行的「{field}」有重复或无法确认的值。") from None
        key = serialize(item)
        if key in seen:
            raise ReviewRequired(f"第 {row_no} 行与另一条标准化安排完全重复。")
        seen.add(key)
        items.append(item)
        preview.append((row_no, offering, item))

    if not items or len(items) > 128:
        raise ReviewRequired("空表或超过 128 条安排，请由教务复核完整性。")
    if len(items) != row_count:
        raise ReviewRequired("工作簿的明细数量与来源登记不一致。")
    return items, preview, matched_evidence


def write_handoff(path, payload):
    path = path.resolve()
    if path.suffix.lower() != ".json":
        raise ReviewRequired("请将交接输出保存为 .json。")
    raw = (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".jy-handoff-", dir=path.parent) as directory:
        temporary = Path(directory) / "payload.json"
        temporary.write_bytes(raw)
        try:
            os.link(temporary, path)
        except FileExistsError:
            if path.read_bytes() != raw:
                raise ReviewRequired("交接路径已存在不同内容，请选用新文件名。") from None
    return sha256(raw)


def cli():
    parser = argparse.ArgumentParser(description="核对校内 XLS 并生成本人课表交接文件")
    parser.add_argument("--source", type=Path, required=True, help="登记绑定的校内 .xls")
    parser.add_argument("--registration", type=Path, required=True, help="既有来源、学生和课程号登记 JSON")
    parser.add_argument("--source-id", required=True, help="选择登记中的来源编号")
    parser.add_argument("--student-ref", required=True, help="选择登记中的校内学生代号")
    parser.add_argument("--term-id", required=True, help="选择登记中的学期编号")
    parser.add_argument("--approve", help="人工核对后使用本次预览号")
    parser.add_argument("--output", type=Path, help="标准化交接 JSON 的保存位置")
    args = parser.parse_args()
    if bool(args.output) != bool(args.approve):
        parser.error("导出需同时提供 --approve 和 --output，预览时省略两项。")
    try:
        if any(not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", value)
               for value in (args.source_id, args.student_ref, args.term_id)):
            raise ReviewRequired("来源、学生代号和学期须使用登记编号。")
        selected, student_number, course_map, source_digest = registration_for(args)
        source = args.source.resolve()
        raw = source.read_bytes()
        if sha256(raw) != source_digest:
            raise ReviewRequired("原件摘要与选定来源登记不一致。")
        rows = read_workbook(source, raw)
        items, printable, seen_evidence = timetable_from(
            rows, {"学号": student_number, "学年学期": args.term_id}, course_map, selected.get("rowCount"),
        )
        payload = {"studentRef": args.student_ref, "termId": args.term_id, "items": items}
        if len(serialize(payload).encode("utf-8")) > 65536:
            raise ReviewRequired("标准化课表超过 64 KiB，请复核报表范围。")
        receipt = sha256(serialize({
            "selection": args.source_id, "source": selected, "studentNumber": student_number, "items": printable,
        }).encode("utf-8"))
        if args.output:
            if args.approve != receipt:
                raise ReviewRequired("预览号不匹配，请重新预览并核对。")
            if args.output.resolve() in (source, args.registration.resolve()):
                raise ReviewRequired("交接文件请另选路径，保留原件和登记。")
            digest = write_handoff(args.output, payload)
            print(f"HANDOFF_READY {args.source_id} {len(items)} SHA256 {digest}")
        else:
            print(f"来源 {args.source_id}　学生 {args.student_ref}　学期 {args.term_id}　{len(items)} 条")
            print(f"登记依据 {selected['evidenceRef']}")
            print("表内交叉核对 " + ("、".join(field for field in SCOPE_FIELDS if field in seen_evidence)
                                       or "未见学号或学期字段，范围取自所选登记。"))
            for row_no, offering, item in printable:
                sections = "、".join(map(str, item["sections"]))
                weeks = "、".join(map(str, item["weeks"]))
                room = item["room"] or "地点未提供"
                print(f"第 {row_no} 行　{offering} → {item['courseCode']}　{item['courseName']}　"
                      f"星期 {item['weekday']}　第 {sections} 节　周次 {weeks}　{room}")
            print(f"PREVIEW_ID {receipt}")
    except ReviewRequired as error:
        print(f"REVIEW_REQUIRED {error}", file=sys.stderr)
        return 2
    except OSError:
        print("REVIEW_REQUIRED 无法读取原件、登记或写入交接位置，请检查路径及目录权限。", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    raise SystemExit(cli())
