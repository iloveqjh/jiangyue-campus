"""Exercise the batch handoff CLI using only synthetic input files."""

import argparse
from base64 import b64decode
import csv
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from time import perf_counter

from write_supply_fixture_xls import encode_workbook


CLI = Path(__file__).with_name("build_teaching_class_timetables.py")
REGISTER_CLI = CLI.with_name("register_teaching_memberships.py")
TERM = "2026-2027-1"
CORE, GROUP_A, GROUP_B, ELECTIVE = (f"{index:08d}" for index in range(1, 5))
ARRANGEMENTS = ("通知单编号", "课程编号", "课程名称", "分组名", "是否停开", "选课人数", "排课状态")
SCHEDULE = ("节次", "课程名称", "周次", "星期", "通知单号", "教室", "周次", "星期", "教师")
TIME_SCHEDULE = ("上课班级", "排课人数", "开课编号", "开课课程", "授课教师", "教师所在院系", "开课时间",
                 "上课地点", "上课周次", "单双周", "分组名")
ROSTER = ("学号", "姓名", "学籍状态")
MEMBERSHIP = ("学号", "姓名", "选课状态")
MEMBERSHIP_TABLE = ("学年学期", "开课编号", *MEMBERSHIP)
PEOPLE = (("00009001", "虚构同班甲"), ("00009002", "虚构同班乙"))
REFERENCES = ("fixture-teaching-a", "fixture-teaching-b")


def save_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def workbook(directory, filename, title, header, rows):
    path = directory / filename
    data = b64decode(encode_workbook("模拟教务", [[title], header, *rows]))
    path.write_bytes(data)
    return {"file": path.name, "sha256": sha256(data).hexdigest(), "rows": len(rows)}


def write_time_schedule(batch, rows, term=TERM):
    manifest = load_json(batch)
    manifest["schedule"].update(workbook(batch.parent, "schedule.xls", f"按时间课次_{term}", TIME_SCHEDULE, rows))
    manifest["schedule"]["format"] = "by_time"
    save_json(batch, manifest)


def membership_file(directory, offering, rows, *, title_offering=None):
    title = f"选课学生_{TERM}_{title_offering or offering}"
    descriptor = workbook(directory, f"members-{offering}.xls", title, MEMBERSHIP, rows)
    return {"offeringId": offering, **descriptor}


def write_membership_table(batch, rows, *, encoding="utf-8", memberships=()):
    path = batch.parent / "memberships.csv"
    with path.open("w", encoding=encoding, newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(MEMBERSHIP_TABLE)
        writer.writerows(rows)
    manifest = load_json(batch)
    manifest["memberships"] = list(memberships)
    manifest["membershipTable"] = {"file": path.name, "sha256": sha256(path.read_bytes()).hexdigest(),
                                   "rows": len(rows)}
    save_json(batch, manifest)


def make_batch(directory, people=PEOPLE, *, include_elective=True, edit_schedule=None, edit_arrangements=None):
    directory.mkdir()
    split = len(people) // 2
    group_a, group_b = people[:split], people[split:]
    arrangements = [
        (CORE, "C-SHARED", "虚构公共课", "", "否", len(people), "已排"),
        (GROUP_A, "C-LAB", "虚构分组实验", "甲组", "否", len(group_a), "已排"),
        (GROUP_B, "C-LAB", "虚构分组实验", "乙组", "否", len(group_b), "已排"),
    ]
    schedule = [
        ("10102", "虚构公共课", "1-16", "1", CORE, None, "18", "7", "虚构教师甲"),
        ("30304", "虚构分组实验", "1,3,5", "3", GROUP_A, "虚构 A101", "18", "7", "虚构教师甲"),
        ("40305", "虚构分组实验", "1,3,5", "4", GROUP_B, "虚构 B101", "18", "7", "虚构教师乙"),
    ]
    memberships = [
        membership_file(directory, CORE, [(*person, "选中") for person in people]),
        membership_file(directory, GROUP_A, [(*person, "选中") for person in group_a] + [(*group_b[0], "退选")]),
        membership_file(directory, GROUP_B, [(*person, "选中") for person in group_b] + [(*group_a[0], "未选中")]),
    ]
    if include_elective:
        arrangements.append((ELECTIVE, "C-ART", "虚构选修课", "", "否", 1, "已排"))
        schedule.append(("50607", "虚构选修课", "7-8", "5", ELECTIVE, "虚构 C101", "18", "7", "虚构教师丙"))
        memberships.append(membership_file(directory, ELECTIVE, [(*group_a[0], "选中"), (*group_b[0], "退选")]))

    if edit_schedule is not None:
        schedule = edit_schedule(schedule)
    if edit_arrangements is not None:
        arrangements = edit_arrangements(arrangements)

    manifest = {
        "termId": TERM,
        "arrangements": workbook(directory, "arrangements.xls", f"教学安排列表 学年学期：{TERM}", ARRANGEMENTS, arrangements),
        "schedule": {
            **workbook(directory, "schedule.xls", f"教室使用情况查询 学年学期：{TERM}", SCHEDULE, schedule),
            "verifiedForPersonalTimetables": True,
            "evidence": "synthetic fixture",
        },
        "roster": workbook(directory, "roster.xls", "学籍名单", ROSTER, [(*person, "有学籍") for person in people]),
        "memberships": memberships,
    }
    student_refs = REFERENCES if people == PEOPLE else tuple(f"fixture-teaching-{i:04d}" for i in range(len(people)))
    student_map = {"termId": TERM, "students": {number: ref for (number, _), ref in zip(people, student_refs, strict=True)}}
    return save_json(directory / "batch.json", manifest), save_json(directory / "students.json", student_map), student_refs


def invoke(batch, *args, student_map=None):
    command = [sys.executable, "-B", "-X", "utf8", str(CLI), "--batch", str(batch)]
    if student_map is not None:
        command.extend(("--student-map", str(student_map)))
    result = subprocess.run([*command, *map(str, args)], capture_output=True, encoding="utf-8", timeout=30, check=False)
    try:
        report = json.loads(result.stdout)
    except json.JSONDecodeError:
        report = None
    return result, report


def require_status(response, status, code=0):
    result, report = response
    assert result.returncode == code, (status, result.returncode, result.stdout, result.stderr)
    assert report is not None and report.get("status") == status, (status, result.stdout, result.stderr)
    return report


def refused(response, output_dir):
    report = require_status(response, "REVIEW_REQUIRED", code=2)
    assert report.get("message"), report
    assert not output_dir.exists() or not any(output_dir.rglob("*.json")), output_dir
    return report


def approve(batch, student_map, preview_id, output_dir):
    return invoke(batch, "--approve", preview_id, "--output-dir", output_dir, student_map=student_map)


def assert_no_student_identifiers(report, people=PEOPLE):
    text = json.dumps(report, ensure_ascii=False)
    for number, name in people:
        assert f'"{number}"' not in text and name not in text, "Report exposed an input student identifier"


def item(code, name, day, sections, weeks, room):
    return {"courseCode": code, "courseName": name, "weekday": day, "sections": sections, "weeks": weeks, "room": room}


def expected_handoff(student_ref, group_a, include_elective=False, *, lab_weeks=None):
    shared = item("C-SHARED", "虚构公共课", 1, [1, 2], list(range(1, 17)), None)
    lab = item("C-LAB", "虚构分组实验", 3 if group_a else 4, [3, 4] if group_a else [3, 5],
               [1, 3, 5] if lab_weeks is None else lab_weeks, "虚构 A101" if group_a else "虚构 B101")
    items = [shared, lab]
    if include_elective:
        items.append(item("C-ART", "虚构选修课", 5, [6, 7], [7, 8], "虚构 C101"))
    return {"studentRef": student_ref, "termId": TERM, "items": items}


def assert_handoff(path, expected):
    actual = load_json(path)
    assert set(actual) == {"studentRef", "termId", "items"}
    actual["items"].sort(key=lesson_order)
    expected["items"].sort(key=lesson_order)
    assert actual == expected, (actual, expected)


def lesson_order(value):
    return (value["courseCode"], value["weekday"], value["weeks"], value["sections"], value["room"] or "")


def check_handoffs(directory, refs):
    assert_handoff(directory / f"{refs[0]}.json", expected_handoff(refs[0], True, True))
    assert_handoff(directory / f"{refs[1]}.json", expected_handoff(refs[1], False))


def require_partial(batch, student_map, output_dir):
    preview = require_status(invoke(batch, student_map=student_map), "REVIEW_REQUIRED")
    assert_no_student_identifiers(preview)
    refused(approve(batch, student_map, preview["previewId"], output_dir), output_dir)
    return preview


def add_assistant_teacher(rows):
    group_a = next(row for row in rows if row[4] == GROUP_A)
    return [*rows, (*group_a[:-1], "虚构教师丁")]


def add_overlap_and_remove_schedule(rows):
    overlap = ("304", "虚构分组实验", "3", "3", GROUP_A, "虚构 A102", "18", "7", "虚构教师丁")
    return [*(row for row in rows if row[4] != GROUP_B), overlap]


def mark_group_b_unarranged(rows):
    return [(*row[:-1], "未排") if row[0] == GROUP_B else row for row in rows]


def move_group_a_week_three(rows):
    unaffected = [row for row in rows if row[4] != GROUP_A]
    return [*unaffected,
            ("30304", "虚构分组实验", "1,5", "3", GROUP_A, "虚构 A101", "18", "7", "虚构教师甲"),
            ("30304", "虚构分组实验", "3", "3", GROUP_A, "虚构 A102", "18", "7", "虚构教师甲")]


def schedule_cases(scratch, baseline, preview_id, output, refs):
    duplicate, duplicate_map, _ = make_batch(scratch / "multiple-teachers", edit_schedule=add_assistant_teacher)
    preview = require_status(invoke(duplicate, student_map=duplicate_map), "PREVIEW")
    assert preview["summary"]["sourceScheduleRows"] == 5 and preview["summary"]["distinctScheduleRows"] == 4
    duplicate_output = scratch / "multiple-teachers-handoff"
    require_status(approve(duplicate, duplicate_map, preview["previewId"], duplicate_output), "HANDOFF_READY")
    assert baseline == {ref: (duplicate_output / f"{ref}.json").read_bytes() for ref in refs}

    conflicted, conflicting_map, _ = make_batch(scratch / "schedule-conflict", edit_schedule=add_overlap_and_remove_schedule,
                                                edit_arrangements=mark_group_b_unarranged)
    partial = require_partial(conflicted, conflicting_map, scratch / "no-result-schedule-conflict")
    assert partial["issues"]["conflictingRooms"] == [GROUP_A]
    assert partial["issues"]["missingSchedule"] == [GROUP_B]
    assert "scheduleStatusMismatch" not in partial["issues"]

    changed, changed_map, _ = make_batch(scratch / "rescheduled", edit_schedule=move_group_a_week_three)
    preview = require_status(invoke(changed, student_map=changed_map), "PREVIEW")
    assert preview["previewId"] != preview_id
    changed_output = scratch / "rescheduled-handoff"
    refused(approve(changed, changed_map, preview_id, changed_output), changed_output)
    require_status(approve(changed, changed_map, preview["previewId"], changed_output), "HANDOFF_READY")
    revised_a = expected_handoff(refs[0], True, True)
    group_a = next(row for row in revised_a["items"] if row["courseCode"] == "C-LAB")
    group_a["weeks"] = [1, 5]
    revised_a["items"].append({**group_a, "weeks": [3], "room": "虚构 A102"})
    assert_handoff(changed_output / f"{refs[0]}.json", revised_a)
    assert (changed_output / f"{refs[1]}.json").read_bytes() == baseline[refs[1]]
    assert {ref: (output / f"{ref}.json").read_bytes() for ref in refs} == baseline

    return ["同一通知单因两位教师重复的完全相同课次只生成一次",
            "同一通知单同周同节重叠教室不一致，按通知单拒绝交付",
            "有学生选中而明确未排及无课次的通知单仍待核",
            "已知第 3 周换教室只修改所属教学班学生，旧预览号无法批准新版"]


def time_schedule_cases(scratch):
    batch, mapping, refs = make_batch(scratch / "schedule-by-time")
    rows = [
        ("虚构一班", "2", CORE, "虚构公共课", "虚构教师甲", "虚构学院", "10102", None, "1-16", "全周", None),
        ("虚构一班", "1", GROUP_A, "虚构分组实验", "虚构教师甲", "虚构学院", "30304", "虚构 A101", "1-16", "单周", "甲组"),
        ("虚构一班", "1", GROUP_B, "虚构分组实验", "虚构教师乙", "虚构学院", "40305", "虚构 B101", "2-6,8,10,13", "双周", "乙组"),
        ("虚构一班", "1", ELECTIVE, "虚构选修课", "虚构教师丙", "虚构学院", "50607", "虚构 C101", "7-8", "全周", None),
    ]
    write_time_schedule(batch, rows)
    preview = require_status(invoke(batch, student_map=mapping), "PREVIEW")
    assert_no_student_identifiers(preview)
    assert preview["summary"]["sourceScheduleRows"] == 4 and preview["summary"]["candidateHandoffs"] == 2
    output = scratch / "by-time-handoff"
    require_status(approve(batch, mapping, preview["previewId"], output), "HANDOFF_READY")
    assert_handoff(output / f"{refs[0]}.json", expected_handoff(refs[0], True, True, lab_weeks=list(range(1, 17, 2))))
    assert_handoff(output / f"{refs[1]}.json", expected_handoff(refs[1], False, lab_weeks=[2, 4, 6, 8, 10]))

    wrong_group = [rows[0], (*rows[1][:-1], "乙组"), *rows[2:]]
    empty_parity = [*rows[:2], (*rows[2][:-3], "1,3,5", "双周", "乙组"), rows[3]]
    cases = [
        ("wrong-term", rows, "2026-2027-2", "标题", "按时间课次标题学期错配时拒绝交付"),
        ("wrong-group", wrong_group, TERM, "分组", "按时间课次与相同课名的另一教学分组错配时拒绝交付"),
        ("empty-parity", empty_parity, TERM, "筛选后无有效课次", "按单双周过滤后没有有效教学周时拒绝交付"),
    ]
    checks = ["按时间课次逐人核验全周、单周与双周，保留源范围和离散周次"]
    for name, invalid, term, error, description in cases:
        write_time_schedule(batch, invalid, term)
        bad = require_status(invoke(batch, student_map=mapping), "REVIEW_REQUIRED", code=2)
        assert error in bad["message"] and "previewId" not in bad, bad
        bad_output = scratch / f"no-result-by-time-{name}"
        rejected = refused(approve(batch, mapping, preview["previewId"], bad_output), bad_output)
        assert error in rejected["message"], rejected
        checks.append(description)
    return checks


def membership_table_cases(scratch, baseline, refs):
    batch, mapping, _ = make_batch(scratch / "term-membership-table")
    original_memberships = load_json(batch)["memberships"]
    rows = [
        (TERM, CORE, *PEOPLE[0], "选中"),
        (TERM, CORE, *PEOPLE[1], "选中"),
        (TERM, GROUP_A, *PEOPLE[0], "选中"),
        (TERM, GROUP_A, *PEOPLE[1], "退选"),
        (TERM, GROUP_B, *PEOPLE[1], "选中"),
        (TERM, GROUP_B, *PEOPLE[0], "未选中"),
        (TERM, ELECTIVE, *PEOPLE[0], "选中"),
        (TERM, ELECTIVE, *PEOPLE[1], "退选"),
    ]
    for encoding, output_name in (("utf-8", "table-plain-handoff"), ("utf-8-sig", "table-bom-handoff")):
        write_membership_table(batch, rows, encoding=encoding)
        preview = require_status(invoke(batch, student_map=mapping), "PREVIEW")
        assert_no_student_identifiers(preview)
        assert preview["summary"]["registeredMemberships"] == 4
        output = scratch / output_name
        receipt = require_status(approve(batch, mapping, preview["previewId"], output), "HANDOFF_READY")
        assert_no_student_identifiers(receipt)
        assert baseline == {ref: (output / f"{ref}.json").read_bytes() for ref in refs}

    write_membership_table(batch, [row for row in rows if row[1] != ELECTIVE])
    partial = require_partial(batch, mapping, scratch / "no-result-table-missing")
    assert partial["issues"]["missingMemberships"] == [ELECTIVE]

    short_number = (TERM, CORE, PEOPLE[0][0].lstrip("0"), PEOPLE[0][1], "选中")
    write_membership_table(batch, [short_number, *rows[1:]])
    partial = require_partial(batch, mapping, scratch / "no-result-table-number")
    assert partial["issues"]["unmatchedRoster"] == [{"offeringId": CORE, "rows": 1}]

    invalid_sources = [
        ("wrong-term", [("2026-2027-2", *rows[0][1:]), *rows[1:]], ()),
        ("duplicate", [*rows, rows[0]], ()),
        ("mixed", rows, original_memberships[:1]),
    ]
    for name, invalid, memberships in invalid_sources:
        write_membership_table(batch, invalid, memberships=memberships)
        result = require_status(invoke(batch, student_map=mapping), "REVIEW_REQUIRED", code=2)
        assert result["message"] and "previewId" not in result, result
        assert_no_student_identifiers(result)
        output = scratch / f"no-result-table-{name}"
        refused(approve(batch, mapping, preview["previewId"], output), output)

    return ["总表普通 UTF-8 和带 BOM 都与分档生成相同课表，保留同课异组与退选状态",
            "总表缺少教学班时只作待核，无法交付缺课的课表",
            "总表文本学号去掉前导零后按不同学号处理，无法交付",
            "总表拒绝错学期、同学生同开课编号重复和总表与分档混用"]


def run(scratch):
    controls, mapping, refs = make_batch(scratch / "complete")
    output = scratch / "handoff"
    report_path = scratch / "preview.json"
    preview = require_status(invoke(controls, "--report", report_path, student_map=mapping), "PREVIEW")
    assert load_json(report_path) == preview
    assert_no_student_identifiers(preview)
    assert preview["summary"]["candidateHandoffs"] == 2 and preview["summary"]["matchedPersonalRows"] == 5
    preview_id = preview["previewId"]

    refused(approve(controls, mapping, "0" * 64, scratch / "wrong-approval"), scratch / "wrong-approval")
    approved = require_status(approve(controls, mapping, preview_id, output), "HANDOFF_READY")
    assert_no_student_identifiers(approved)
    check_handoffs(output, refs)
    checks = ["同班异选修、同课异组、退选和未选中，按学生生成完整课表", "重复表头用首次值，跳节、离散周和空教室准确保留", "预览报告不含学生学号和姓名，错预览号无交付"]

    before = {ref: (output / f"{ref}.json").read_bytes() for ref in refs}
    require_status(approve(controls, mapping, preview_id, output), "HANDOFF_READY")
    assert before == {ref: (output / f"{ref}.json").read_bytes() for ref in refs}
    checks.append("同一预览重投不改变已经交付的课表文件")

    missing, missing_map, _ = make_batch(scratch / "missing-membership")
    manifest = load_json(missing)
    manifest["memberships"].pop()
    save_json(missing, manifest)
    partial = require_partial(missing, missing_map, scratch / "no-result-missing")
    assert partial["issues"]["missingMemberships"] == [ELECTIVE]
    require_status(approve(missing, missing_map, partial["previewId"], output), "REVIEW_REQUIRED", code=2)
    assert before == {ref: (output / f"{ref}.json").read_bytes() for ref in refs}
    checks.append("缺少本人所属选课表时保留待核，不能产出删课后的部分课表")

    wrong, wrong_map, _ = make_batch(scratch / "wrong-notice")
    manifest = load_json(wrong)
    manifest["memberships"][1] = membership_file(wrong.parent, GROUP_A, [(*PEOPLE[0], "选中")], title_offering=GROUP_B)
    save_json(wrong, manifest)
    wrong_notice = require_status(invoke(wrong, student_map=wrong_map), "REVIEW_REQUIRED", code=2)
    assert "标题" in wrong_notice["message"] and "previewId" not in wrong_notice
    checks.append("选中人数相同但通知单标题错配的子表无法交付")

    unknown, unknown_map, _ = make_batch(scratch / "unknown-student")
    manifest = load_json(unknown)
    manifest["memberships"][1] = membership_file(unknown.parent, GROUP_A, [("00009999", "虚构未登记学生", "选中")])
    save_json(unknown, manifest)
    partial = require_partial(unknown, unknown_map, scratch / "no-result-unknown")
    assert partial["issues"]["unmatchedRoster"] == [{"offeringId": GROUP_A, "rows": 1}]
    assert_no_student_identifiers(partial, (("00009999", "虚构未登记学生"),))
    checks.append("选课人数一致但文本学号在校内名单未找到时无法交付")

    unverified, unverified_map, _ = make_batch(scratch / "unverified")
    manifest = load_json(unverified)
    manifest["schedule"]["verifiedForPersonalTimetables"] = False
    del manifest["schedule"]["evidence"]
    save_json(unverified, manifest)
    partial = require_partial(unverified, unverified_map, scratch / "no-result-unverified")
    assert partial["scheduleScopeVerified"] is False and not partial["issues"]
    checks.append("未确认供本人课表使用的排课导出只预检，无法交付")

    checks.extend(schedule_cases(scratch, before, preview_id, output, refs))
    checks.extend(time_schedule_cases(scratch))
    checks.extend(membership_table_cases(scratch, before, refs))

    people = tuple((f"{9000000 + index:08d}", f"虚构规模学生{index:04d}") for index in range(2000))
    batch, student_map, refs = make_batch(scratch / "scale-2000", people, include_elective=False)
    scale_output = scratch / "scale-handoff"
    started = perf_counter()
    scale_preview = require_status(invoke(batch, student_map=student_map), "PREVIEW")
    preview_ms = round((perf_counter() - started) * 1000, 2)
    started = perf_counter()
    scale_receipt = require_status(approve(batch, student_map, scale_preview["previewId"], scale_output), "HANDOFF_READY")
    approve_ms = round((perf_counter() - started) * 1000, 2)
    assert_no_student_identifiers(scale_preview, people)
    assert_no_student_identifiers(scale_receipt, people)
    assert {path.name for path in scale_output.glob("fixture-teaching-*.json")} == {f"{ref}.json" for ref in refs}
    for index, ref in enumerate(refs):
        assert_handoff(scale_output / f"{ref}.json", expected_handoff(ref, index < 1000))
    checks.append("两千名虚构学生逐个核对交付，每人只有公共课和本人分组课")

    csv_path = batch.parent / "term-memberships.csv"
    combined_batch = batch.parent / "batch-combined.json"
    registration = [sys.executable, "-B", "-X", "utf8", str(REGISTER_CLI), "--batch", str(batch),
                    "--membership-dir", ".", "--membership-csv", str(csv_path)]
    occupied = batch.parent / "occupied.json"
    occupied.write_bytes(b"keep existing contents")
    registration_conflict = subprocess.run(
        [*registration, "--output", str(occupied)],
        capture_output=True, encoding="utf-8", timeout=30, check=False,
    )
    assert registration_conflict.returncode == 2
    assert json.loads(registration_conflict.stdout)["status"] == "REVIEW_REQUIRED"
    assert not csv_path.exists() and occupied.read_bytes() == b"keep existing contents"
    checks.append("批次输出文件有冲突时，保留旧文件且不留下新名单 CSV")
    registered = subprocess.run(
        [*registration, "--output", str(combined_batch)],
        capture_output=True, encoding="utf-8", timeout=30, check=False,
    )
    assert registered.returncode == 0, (registered.stdout, registered.stderr)
    combined_manifest = load_json(combined_batch)
    assert combined_manifest["membershipTable"]["rows"] == 4002
    assert combined_manifest["membershipSourceFiles"] == load_json(batch)["memberships"]
    started = perf_counter()
    csv_preview = require_status(invoke(combined_batch, student_map=student_map), "PREVIEW")
    combined_preview_ms = round((perf_counter() - started) * 1000, 2)
    assert csv_preview["summary"] == scale_preview["summary"]
    csv_output = scratch / "scale-combined-handoff"
    started = perf_counter()
    csv_receipt = require_status(approve(combined_batch, student_map, csv_preview["previewId"], csv_output), "HANDOFF_READY")
    combined_approve_ms = round((perf_counter() - started) * 1000, 2)
    assert_no_student_identifiers(csv_receipt, people)
    assert {path.name for path in csv_output.iterdir()} == {path.name for path in scale_output.iterdir()}
    for path in scale_output.iterdir():
        assert path.read_bytes() == (csv_output / path.name).read_bytes()
    checks.append("两千人分班 XLS 合并为学期 CSV 后，全部个人课表与分班导入逐字节相同")

    return {"syntheticOnly": True, "checks": checks, "scale": {"students": 2000, "scheduleItems": 4000,
            "previewMs": preview_ms, "approveAndWriteMs": approve_ms,
            "combinedPreviewMs": combined_preview_ms, "combinedApproveAndWriteMs": combined_approve_ms}}


def main():
    parser = argparse.ArgumentParser(description="用合成 XLS 与 CSV 核对批量个人课表交接")
    parser.add_argument("--report", type=Path, help="可选的合成测试结果 JSON 路径")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="jy-teaching-class-test-") as directory:
        report = run(Path(directory))
    if args.report:
        save_json(args.report, report)
    for message in report["checks"]:
        print(f"PASS {message}")
    print(f"{len(report['checks'])}/{len(report['checks'])} passed")
    print(json.dumps(report["scale"], ensure_ascii=False))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
