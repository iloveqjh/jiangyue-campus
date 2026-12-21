"""Run the supply converter against the checked-in synthetic workbooks."""

import argparse
import copy
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from convert_supply_xls import ReviewRequired, read_workbook, sha256, timetable_from, week_list, write_handoff


HERE = Path(__file__).resolve().parent
FIXTURES = HERE / "合成供数夹具"
REGISTRATION = FIXTURES / "registration.json"
TERM = "2026-2027-1"
STUDENT_A = "fixture-student-a"
STUDENT_B = "fixture-student-b"
ITEM_FIELDS = {"courseCode", "courseName", "weekday", "sections", "weeks", "room"}


def convert(source_id, student=STUDENT_A, term=TERM, *, registry=REGISTRATION, source=None, extra=()):
    path = source or FIXTURES / f"{source_id}.xls"
    return subprocess.run(
        [sys.executable, "-B", "-X", "utf8", str(HERE / "convert_supply_xls.py"),
         "--source", str(path), "--registration", str(registry), "--source-id", source_id,
         "--student-ref", student, "--term-id", term, *extra],
        capture_output=True, encoding="utf-8", timeout=30, check=False,
    )


def approved(output, preview_id):
    return ("--output", str(output), "--approve", preview_id)


def assert_review(result, phrase):
    assert result.returncode == 2, (result.returncode, result.stderr, result.stdout)
    assert phrase in result.stderr, result.stderr
    assert "PREVIEW_ID" not in result.stdout and "HANDOFF_READY" not in result.stdout


def run(scratch):
    original_registry = json.loads(REGISTRATION.read_text(encoding="utf-8"))
    source_hashes = {key: sha256((FIXTURES / f"{key}.xls").read_bytes()) for key in original_registry["sources"]}
    checks = []
    handoffs = {}
    receipts = {}
    for source_id, student, count in (
        ("a-initial", STUDENT_A, 2), ("b-initial", STUDENT_B, 2), ("a-update", STUDENT_A, 3),
    ):
        before = convert(source_id, student)
        assert before.returncode == 0 and "范围取自所选登记" in before.stdout, before.stderr
        assert "示例教师" not in before.stdout and "0000000" not in before.stdout
        preview_id = re.search(r"^PREVIEW_ID ([a-f0-9]{64})$", before.stdout, re.MULTILINE)[1]
        target = scratch / f"{source_id}.json"
        after = convert(source_id, student, extra=approved(target, preview_id))
        assert after.returncode == 0 and f"HANDOFF_READY {source_id} {count}" in after.stdout, after.stderr
        handoff = json.loads(target.read_text(encoding="utf-8"))
        assert set(handoff) == {"studentRef", "termId", "items"}
        assert (handoff["studentRef"], handoff["termId"], len(handoff["items"])) == (student, TERM, count)
        assert all(set(item) == ITEM_FIELDS for item in handoff["items"])
        assert "开课编号" not in target.read_text(encoding="utf-8")
        assert "学号" not in target.read_text(encoding="utf-8")
        handoffs[source_id] = handoff
        receipts[source_id] = {"studentRef": student, "termId": TERM, "rowCount": count,
                               "sourceSha256": source_hashes[source_id], "previewId": preview_id,
                               "handoffSha256": sha256(target.read_bytes())}
        checks.append(f"{source_id} 经预览确认后得到 {count} 条")

    first, second, update = (handoffs[key]["items"] for key in ("a-initial", "b-initial", "a-update"))
    assert first[0] == second[0] == update[0] and first[0]["room"] is None
    assert first[1]["courseCode"] == "DX20260002" and second[1]["courseCode"] == "DX20260003"
    assert first[1]["sections"] == [3, 5] and first[1]["weeks"] == [1, 2, 3, 5]
    assert update[1]["weeks"] == [1, 2, 5] and update[1]["room"] == "示例楼 A201"
    assert update[2]["weeks"] == [3] and update[2]["sections"] == [4, 5] and update[2]["room"] == "示例楼 A202"
    assert "00001002 → DX20260002" in convert("a-initial").stdout
    checks.append("甲乙选修隔离，前导零、跳节、离散周、空地点及甲第 3 周调整均可核对")

    unused = scratch / "must-not-exist.json"
    bad_approval = approved(unused, "0" * 64)
    assert_review(convert("unresolved", extra=bad_approval), "课程号对应")
    assert_review(convert("scope-mismatch", extra=bad_approval), "学号")
    assert_review(convert("a-initial", STUDENT_B, extra=bad_approval), "与来源登记不一致")
    assert_review(convert("a-initial", term="2026-2027-2", extra=bad_approval), "与来源登记不一致")
    assert_review(convert("a-initial", extra=bad_approval), "预览号不匹配")
    assert not unused.exists()
    checks.extend(["未知开课编号留待核", "报表内学号冲突拒绝", "错学生拒绝",
                   "错学期拒绝", "错预览号不写出"])

    scope_source = FIXTURES / "scope-mismatch.xls"
    scope_rows = read_workbook(scope_source, scope_source.read_bytes())
    course_map = original_registry["courses"][TERM]
    student_number = original_registry["students"][STUDENT_B]["studentNumber"]
    accepted = timetable_from(scope_rows, {"学号": student_number, "学年学期": TERM}, course_map, 1)
    assert accepted[2] == {"学号", "学年学期"}
    try:
        timetable_from(scope_rows, {"学号": student_number, "学年学期": "2026-2027-2"}, course_map, 1)
    except ReviewRequired as error:
        assert "学年学期" in str(error)
    else:
        raise AssertionError("Report term evidence was ignored")
    checks.append("表内学号和学期可交叉核对，显式错学期拒绝")

    original_id = receipts["a-initial"]["previewId"]
    tampered = scratch / "a-edited.xls"
    tampered.write_bytes((FIXTURES / "a-initial.xls").read_bytes() + b"changed")
    assert_review(convert("a-initial", source=tampered, extra=approved(unused, original_id)), "原件摘要")
    checks.append("报表字节变化拒绝")

    changed_registry = scratch / "edited-registration.json"
    modified = copy.deepcopy(original_registry)
    modified["students"][STUDENT_A]["studentNumber"] = "00000101"
    changed_registry.write_text(json.dumps(modified, ensure_ascii=False), encoding="utf-8")
    assert_review(convert("a-initial", registry=changed_registry, extra=approved(unused, original_id)), "预览号不匹配")
    checks.append("学生映射变化后需重新核对")

    modified = copy.deepcopy(original_registry)
    modified["sources"]["a-initial"].pop("rowCount")
    changed_registry.write_text(json.dumps(modified, ensure_ascii=False), encoding="utf-8")
    assert_review(convert("a-initial", registry=changed_registry, extra=approved(unused, original_id)), "明细数量")
    assert not unused.exists()
    checks.append("缺少已核明细数拒绝")

    target = scratch / "a-initial.json"
    before = target.read_bytes()
    second_write = convert("a-initial", extra=approved(target, original_id))
    assert second_write.returncode == 0 and target.read_bytes() == before
    occupied = scratch / "existing.json"
    occupied.write_bytes(b"{}")
    assert_review(convert("a-initial", extra=approved(occupied, original_id)), "不同内容")
    assert occupied.read_bytes() == b"{}"
    checks.append("重复交接无字节变化，已有不同交接文件保留")

    assert week_list(7.0, 4) == ",7,"
    for date_or_invalid_week in ("2026-11-29", 7.5, "1-20"):
        try:
            week_list(date_or_invalid_week, 4)
        except ReviewRequired:
            continue
        raise AssertionError("未知日期或周次被当作教学周")
    checks.append("整数单周保留，日期、非整数、越界周留待核")
    assert source_hashes == {key: sha256((FIXTURES / f"{key}.xls").read_bytes()) for key in original_registry["sources"]}
    checks.append("五份原件摘要复核一致")
    return handoffs, {"fixtureOnly": True, "checks": checks, "handoffs": receipts}


def main():
    parser = argparse.ArgumentParser(description="以合成 XLS 实测校内供数转换入口")
    parser.add_argument("--output-dir", type=Path, help="选择保存三份合成交接及回执的目录")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="jy-supply-test-") as directory:
        handoffs, receipts = run(Path(directory))
    if args.output_dir:
        for key, handoff in handoffs.items():
            digest = write_handoff(args.output_dir / f"{key}.json", handoff)
            assert digest == receipts["handoffs"][key]["handoffSha256"]
        write_handoff(args.output_dir / "receipts.json", receipts)
    for label in receipts["checks"]:
        print(f"PASS {label}")
    print(f"{len(receipts['checks'])}/{len(receipts['checks'])} passed")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
