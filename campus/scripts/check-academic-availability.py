"""Run the offline availability converter against generated synthetic exports."""

import argparse
from copy import deepcopy
from datetime import date, timedelta
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

import xlwt


CONVERTER = Path(__file__).with_name("convert-academic-availability.py")
TERM = "2030-2031-1"
START = date.fromisocalendar(2030, 36, 1)
DATES = [START + timedelta(days=offset) for offset in range(14)]
FULL_COVERAGE = {"state": "complete", "startDate": DATES[0].isoformat(), "endDate": DATES[-1].isoformat()}
PERIODS = [
    {"section": 1, "startMinute": 480, "endMinute": 525},
    {"section": 2, "startMinute": 535, "endMinute": 580},
    {"section": 3, "startMinute": 600, "endMinute": 645},
]
BORROW_HEADER = ["教室", "节次", "周次", "星期", "申请人", "周次", "星期"]
BORROW_ROW = ("A101", "102", "2", "2", "模拟原始姓名甲", "1", "1")
PRIVATE_FIELDS = (
    "模拟原始姓名甲", "模拟原始教师甲", "模拟原始学号甲", "模拟原始内部备注",
    "模拟原始教学班标签甲", "模拟原始教学班标签乙", "模拟原始教学班标签丙",
    "模拟原始课程甲", "模拟原始课程乙", "模拟原始分组甲", "fixture-hidden-offering",
)


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")


def record(path, count, coverage=None):
    descriptor = {"file": path.name, "sha256": sha256(path.read_bytes()).hexdigest(), "rows": count}
    if coverage is not None:
        descriptor["coverage"] = coverage
    return descriptor


def write_xls(base, role, labels, rows, *, coverage=None):
    path = base / f"{role}.xls"
    book = xlwt.Workbook(encoding="utf-8")
    sheet = book.add_sheet("合成教务")
    sheet.write(0, 0, "模拟原始内部备注")
    for column, label in enumerate(labels):
        sheet.write(2, column, label)
    for index, row in enumerate(rows, start=3):
        assert len(row) == len(labels)
        for column, value in enumerate(row):
            sheet.write(index, column, value)
    book.save(str(path))
    return record(path, len(rows), coverage)


def calendar_sources(base):
    civil = []
    html_rows = []
    for week in range(1, 3):
        dates = DATES[(week - 1) * 7:week * 7]
        for item in dates:
            civil.append({"date": item.isoformat(), "week": week, "weekday": item.isoweekday()})
        cells = ["合成周历", str(week), *(f"{item.month}-{item.day}" for item in dates)]
        html_rows.append("<tr>" + "".join(f"<td>{cell}</td>" for cell in cells) + "</tr>")
    # Monday is suspended and Saturday copies Monday's timetable. Borrowing still uses civil dates.
    civil[0].update(week=None, weekday=None)
    civil[5].update(week=1, weekday=1)
    path = base / "calendar.xls"
    path.write_text("<html><table>" + "".join(html_rows) + "</table></html>", encoding="utf-8")
    policy_path = base / "calendar-policy.json"
    policy_path.write_bytes(json_bytes(
        {"schemaVersion": 1, "termId": TERM, "timeZone": "Asia/Shanghai", "days": civil, "periods": PERIODS}
    ))
    return record(path, 2), policy_path.name


def make_fixture(base):
    room_sources = write_xls(
        base, "rooms", ["教室名称", "所属校区", "所属教学楼", "座位数", "有效座位数", "维护人"],
        [("A101", "模拟校区", "模拟一楼", 100, 80, "模拟原始姓名甲"),
         ("B201", "模拟校区", "模拟二楼", 60, "", "模拟原始姓名甲")],
    )
    arrangement_header = ["通知单编号", "课程名称", "分组名", "是否停开", "排课状态", "班级名称", "教师姓名"]
    arrangement_rows = [
        ("fixture-hidden-offering-a", "模拟原始课程甲", "模拟原始分组甲", "否", "已排", "模拟原始教学班标签甲", "模拟原始教师甲"),
        ("fixture-hidden-offering-b", "模拟原始课程乙", "", "否", "已排", "模拟原始教学班标签乙", "模拟原始教师甲"),
        ("fixture-hidden-offering-c", "模拟原始课程乙", "", "否", "未排", "模拟原始教学班标签丙", "模拟原始教师甲"),
    ]
    arrangement_sources = write_xls(base, "arrangements", arrangement_header, arrangement_rows, coverage=FULL_COVERAGE)
    time_header = ["开课编号", "开课课程", "开课时间", "上课周次", "单双周", "分组名", "上课班级", "上课地点", "学号"]
    time_rows = [
        ("fixture-hidden-offering-a", "模拟原始课程甲", "10103", "1-2", "单周", "模拟原始分组甲",
         "模拟原始教学班标签甲", "A101", "模拟原始学号甲"),
        ("fixture-hidden-offering-b", "模拟原始课程乙", "20102", "1-2", "双周", "",
         "模拟原始教学班标签乙", "待核模拟房间", "模拟原始学号甲"),
    ]
    time_sources = write_xls(base, "byTime", time_header, time_rows, coverage=FULL_COVERAGE)
    period_sources = write_xls(
        base, "periods", ["节次", "开始时间", "结束时间"],
        [("1", "08:00", "08:45"), ("2", "08:55", "09:40"), ("3", "10:00", "10:45")],
    )
    borrow_sources = write_xls(
        base, "borrow", [*BORROW_HEADER, "审核状态"],
        [(*BORROW_ROW, "审核通过")], coverage=FULL_COVERAGE,
    )
    exam_sources = write_xls(
        base, "exam", ["教室", "考试时间", "考试课程", "学号"],
        [("B201", f"{DATES[1]} 12:00~{DATES[1]} 13:00", "模拟原始课程乙", "模拟原始学号甲"),
         ("B201", f"{DATES[8]} 23:30~{DATES[9]} 00:20", "模拟原始课程甲", "模拟原始学号甲")],
        coverage=FULL_COVERAGE,
    )
    old_normal = write_xls(
        base, "legacyNormal", ["教室", "节次", "周次", "星期", "周次", "星期"],
        [("A101", "303", "2", "3", "", "")],
    )
    calendar_descriptor, policy_name = calendar_sources(base)
    manifest = {
        "schemaVersion": 1, "termId": TERM, "revision": 3,
        "asOf": "2030-09-02T12:00:00Z", "calendarPolicy": policy_name,
        "sources": {"rooms": room_sources, "arrangements": arrangement_sources, "byTime": time_sources, "periods": period_sources,
                    "calendar": calendar_descriptor, "borrow": borrow_sources, "exam": exam_sources, "legacyNormal": old_normal},
        "approvedScopes": [
            {"year": 2030, "major": "模拟专业", "className": "模拟一班", "aliases": ["模拟原始教学班标签甲"]},
            {"year": 2030, "major": "模拟专业", "className": "模拟二班", "aliases": ["模拟原始教学班标签乙"]},
        ],
    }
    return manifest, time_header, time_rows, arrangement_header, arrangement_rows


def cli(base, manifest, *options, expected_error=None):
    path = base / "manifest.json"
    path.write_bytes(json_bytes(manifest))
    run = subprocess.run(
        [sys.executable, "-B", "-X", "utf8", str(CONVERTER), str(path), *options],
        capture_output=True, encoding="utf-8", check=False,
    )
    for private_value in PRIVATE_FIELDS:
        assert private_value not in run.stdout and private_value not in run.stderr
    if expected_error:
        assert run.returncode == 2 and not run.stdout.strip(), (run.returncode, run.stdout, run.stderr)
        assert expected_error in run.stderr, run.stderr
        return None
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


def read_snapshot(path):
    raw = path.read_bytes()
    snapshot = json.loads(raw)
    unsigned = {key: value for key, value in snapshot.items() if key != "snapshotId"}
    assert snapshot["snapshotId"] == sha256(json_bytes(unsigned)).hexdigest()
    assert not any(mark in raw.decode("utf-8") for mark in PRIVATE_FIELDS)
    assert set(snapshot) == {
        "schemaVersion", "termId", "revision", "asOf", "snapshotId", "calendar", "periods",
        "rooms", "roomOccupancy", "roomCoverage", "cohorts", "teachingClasses", "cohortCoverage",
    }
    assert all(set(room) == {"id", "name", "campus", "building", "capacity"} for room in snapshot["rooms"])
    assert all(set(slot) == {"roomId", "kind", "date", "startMinute", "endMinute"} for slot in snapshot["roomOccupancy"])
    assert all(set(entry) in ({"id", "year", "major"}, {"id", "year", "major", "className"}) for entry in snapshot["cohorts"])
    assert all(set(entry) == {"id", "status", "scopeIds", "meetings"}
               and all(set(item) == {"weekday", "weeks", "sections"} for item in entry["meetings"])
               for entry in snapshot["teachingClasses"])
    return snapshot


def verify_coverage(snapshot, report):
    rooms = {room["name"]: room for room in snapshot["rooms"]}
    assert rooms["A101"]["capacity"] == 80 and rooms["B201"]["capacity"] == 60
    observed = {(slot["roomId"], slot["kind"], slot["date"], slot["startMinute"], slot["endMinute"])
                for slot in snapshot["roomOccupancy"]}
    first = rooms["A101"]["id"]
    second = rooms["B201"]["id"]
    assert observed == {
        (first, "normal", DATES[5].isoformat(), 480, 525), (first, "normal", DATES[5].isoformat(), 600, 645),
        (first, "borrow", START.isoformat(), 535, 580), (second, "exam", DATES[1].isoformat(), 720, 780),
        (second, "exam", DATES[8].isoformat(), 1410, 1440), (second, "exam", DATES[9].isoformat(), 0, 20),
    }
    assert report["roomIssues"]["normal"]["unknownRoom"] == 1
    assert {kind: data["state"] for kind, data in snapshot["roomCoverage"].items()} == {
        "normal": "partial", "borrow": "complete", "exam": "complete"
    }
    assert report["cohortIssues"] == {"unresolvedScopes": 1, "scopeConflicts": 0, "scheduledWithoutMeetings": 0}
    assert snapshot["cohortCoverage"]["state"] == "partial"
    assert snapshot["calendar"]["days"][0]["week"] is None
    aggregate = next(item["id"] for item in snapshot["cohorts"] if "className" not in item)
    classes = {entry.get("className"): entry["id"] for entry in snapshot["cohorts"]}
    scheduled = sorted((item for item in snapshot["teachingClasses"] if item["status"] == "scheduled"),
                       key=lambda item: item["meetings"][0]["weekday"])
    assert set(scheduled[0]["scopeIds"]) == {aggregate, classes["模拟一班"]}
    assert set(scheduled[1]["scopeIds"]) == {aggregate, classes["模拟二班"]}
    assert scheduled[0]["meetings"] == [{"weekday": 1, "sections": [1, 3], "weeks": [1]}]
    assert scheduled[1]["meetings"] == [{"weekday": 2, "sections": [1, 2], "weeks": [2]}]
    pending = [item for item in snapshot["teachingClasses"] if item["status"] == "unscheduled"]
    assert len(pending) == 1 and not pending[0]["meetings"] and not pending[0]["scopeIds"]


def verify_versions(base, manifest, snapshot):
    output = base / "snapshot.json"
    before = output.read_bytes()
    assert cli(base, manifest, "--previous", output.name, "--output", output.name)["output"] == "unchanged"
    assert cli(base, manifest, "--output", "repeat.json")["output"] == "written"
    assert before == (base / "repeat.json").read_bytes()
    older = {**manifest, "revision": manifest["revision"] - 1}
    cli(base, older, "--previous", output.name, "--output", "older.json", expected_error="不能覆盖")
    changed = {**manifest, "asOf": "2030-09-02T12:01:00Z"}
    cli(base, changed, "--previous", output.name, "--output", "conflict.json", expected_error="不能覆盖")
    cli(base, changed, "--output", output.name, expected_error="内容不同")
    tampered = {**snapshot, "revision": 7}
    (base / "tampered.json").write_bytes(json_bytes(tampered))
    cli(base, manifest, "--previous", "tampered.json", expected_error="完整性校验失败")
    newer = {**manifest, "revision": manifest["revision"] + 1}
    assert cli(base, newer, "--previous", output.name, "--output", "newer.json")["output"] == "written"
    assert read_snapshot(base / "newer.json")["revision"] == newer["revision"]
    assert output.read_bytes() == before and not (base / "older.json").exists() and not (base / "conflict.json").exists()


def page_snapshot(path, *, with_covered_dates=False):
    raw = path.read_bytes()
    assert not any(mark in raw.decode("utf-8") for mark in PRIVATE_FIELDS)
    page = json.loads(raw)
    required = {"schemaVersion", "termId", "campus", "source", "verifiedAt", "validUntil",
                "dateFrom", "dateThrough", "rooms", "groups"}
    assert set(page) == (required | {"coveredDates"} if with_covered_dates else required)
    assert all(set(room) == {"id", "building", "name", "coverage", "completeDates", "busy", "open", "selfStudy"}
               for room in page["rooms"])
    assert all(set(group) == {"id", "grade", "major", "name", "coverage", "busy"} for group in page["groups"])
    assert all(set(slot) == {"date", "start", "end", "kind"}
               for resource in [*page["rooms"], *page["groups"]] for slot in resource["busy"])
    assert all(set(slot) == {"date", "start", "end"} for room in page["rooms"] for slot in room["open"])
    return page


def verify_page_projection(base, manifest, complete_manifest):
    room_ids = {room["name"]: room["id"] for room in read_snapshot(base / "snapshot.json")["rooms"]}
    room_id, other_room_id = room_ids["A101"], room_ids["B201"]
    published = {
        "campus": "模拟校区", "source": "合成教务验收",
        "verifiedAt": manifest["asOf"], "validUntil": "2030-10-01T00:00:00Z",
        "dateFrom": FULL_COVERAGE["startDate"], "dateThrough": FULL_COVERAGE["endDate"],
        "roomScope": {"building": "模拟一楼", "roomIds": [room_id]},
    }
    publication = base / "publication.json"
    publication.write_bytes(json_bytes(published))
    cli(base, manifest, "--publication", publication.name, expected_error="须提供发布登记和输出名")
    cli(base, manifest, "--output", "same.json", "--publication", publication.name, "--page-output", "same.json",
        expected_error="须使用不同文件名")
    assert not (base / "same.json").exists()
    no_open = cli(base, manifest, "--publication", publication.name, "--page-output", "no-openings.json")
    assert no_open["page"]["output"] == "written"
    baseline = page_snapshot(base / "no-openings.json")
    assert [room["id"] for room in baseline["rooms"]] == [room_id]
    assert all(room["coverage"] == "partial" and room["completeDates"] == [] and room["open"] == []
               and not room["selfStudy"] for room in baseline["rooms"])
    assert all(item["coverage"] == "partial" for item in baseline["groups"])
    group_id = next(group["id"] for group in baseline["groups"] if group["name"] == "模拟一班")
    prior = {"targetId": group_id, "date": DATES[5].isoformat(), "start": "08:00", "end": "08:45"}
    day = DATES[5].isoformat()
    published.update(
        roomOpenings=[{"roomId": target, "date": item.isoformat(), "start": "07:00", "end": "20:00"}
                      for target in [room_id, other_room_id] for item in DATES],
        roomClosureCoverage=[{"roomId": target, "date": item.isoformat()}
                             for target in [room_id, other_room_id] for item in DATES],
        selfStudyRooms=[room_id, other_room_id],
        overrides=[
            {"scope": "group", "targetId": group_id, "kind": "fixed", "date": day,
             "start": "12:00", "end": "12:45", "replaces": prior},
            {"scope": "group", "targetId": group_id, "kind": "temporary", "date": day,
             "start": "13:00", "end": "13:45", "replaces": prior},
            {"scope": "room", "targetId": room_id, "kind": "closure", "date": day,
             "start": "17:00", "end": "18:00"},
        ],
    )
    publication.write_bytes(json_bytes(published))
    ready = cli(base, complete_manifest, "--publication", publication.name, "--page-output", "page.json")
    assert ready["page"]["output"] == "written"
    page = page_snapshot(base / "page.json")
    assert {key: page[key] for key in ("campus", "source", "verifiedAt", "validUntil", "dateFrom", "dateThrough")} == {
        key: published[key] for key in ("campus", "source", "verifiedAt", "validUntil", "dateFrom", "dateThrough")
    }
    rooms = {item["name"]: item for item in page["rooms"]}
    assert set(rooms) == {"A101"}
    assert other_room_id not in json.dumps(page, ensure_ascii=False)
    assert rooms["A101"]["selfStudy"] and rooms["A101"]["coverage"] == "complete" and len(rooms["A101"]["open"]) == 14
    assert rooms["A101"]["completeDates"] == [item.isoformat() for item in DATES]
    assert {"date": day, "start": "17:00", "end": "18:00", "kind": "closure"} in rooms["A101"]["busy"]
    assert {"date": START.isoformat(), "start": "08:55", "end": "09:40", "kind": "booking"} in rooms["A101"]["busy"]
    assert all(item["coverage"] == "complete" for item in page["groups"])
    group = next(item for item in page["groups"] if item["id"] == group_id)
    assert {"date": day, "start": "13:00", "end": "13:45", "kind": "temporary"} in group["busy"]
    assert {"date": day, "start": "10:00", "end": "10:45", "kind": "class"} in group["busy"]
    assert {"date": day, "start": "08:00", "end": "08:45", "kind": "class"} not in group["busy"]
    assert not any(slot["kind"] == "fixed" for slot in group["busy"])
    before = (base / "page.json").read_bytes()
    assert cli(base, complete_manifest, "--publication", publication.name, "--page-output", "page.json")["page"]["output"] == "unchanged"
    assert before == (base / "page.json").read_bytes()

    def project(name, overrides, expected_error=None):
        target = base / f"{name}.json"
        publication.write_bytes(json_bytes({**published, **overrides}))
        cli(base, complete_manifest, "--publication", publication.name, "--page-output", target.name,
            expected_error=expected_error)
        if expected_error:
            assert not target.exists()
            return None
        return page_snapshot(target)

    second = project("second-building", {"roomScope": {"building": "模拟二楼", "roomIds": [other_room_id]}})
    assert [room["name"] for room in second["rooms"]] == ["B201"]
    other_busy = second["rooms"][0]["busy"]
    assert {"date": DATES[8].isoformat(), "start": "23:30", "end": "23:59", "kind": "exam"} in other_busy
    assert {"date": DATES[9].isoformat(), "start": "00:00", "end": "00:20", "kind": "exam"} in other_busy
    empty = project("empty-room-scope", {"roomScope": {"building": "模拟一楼", "roomIds": []}})
    assert empty["rooms"] == [] and empty["groups"] == page["groups"]
    project("outside-room-scope", {"roomScope": {"building": "模拟一楼", "roomIds": [other_room_id]}},
            "不属于该校区楼栋")
    project("duplicate-room-scope", {"roomScope": {"building": "模拟一楼", "roomIds": [room_id, room_id]}},
            "签核房间重复")
    missing = project("no-closure-coverage", {"roomClosureCoverage": []})["rooms"][0]
    assert missing["coverage"] == "partial" and missing["completeDates"] == []
    assert missing["busy"] == rooms["A101"]["busy"]
    one_day = {"roomId": room_id, "date": day}
    one = project("one-closure-day", {"roomClosureCoverage": [one_day]})["rooms"][0]
    assert one["coverage"] == "partial" and one["completeDates"] == [day]
    project("duplicate-closure-day", {"roomClosureCoverage": [one_day, one_day]}, "覆盖日期重复")
    project("unknown-closure-date", {"roomClosureCoverage": [{**one_day, "date": "2040-01-01"}]}, "超出校历")
    project("private-approval-field", {"overrides": [{**published["overrides"][2], "receiptId": "fixture-private-receipt"}]},
            "调课或关闭行无效")
    project("missing-room-scope", {"roomScope": None}, "须登记签核楼栋")

    assert project("verification-offset", {"verifiedAt": f"{START}T20:00:00+08:00"})["rooms"] == page["rooms"]
    precision = {"verifiedAt": f"{START}T12:00:00.000900Z", "validUntil": f"{START}T20:00:00.001100+08:00"}
    precision_page = project("window-crosses-millisecond", precision)
    assert {field: precision_page[field] for field in precision} == precision
    for name, verified_at, valid_until, error in [
        ("expiry-before-batch", f"{START}T08:00:00Z", f"{START}T10:00:00Z", "页面失效时刻必须晚于批次"),
        ("expiry-at-batch", f"{START}T08:00:00Z", f"{START}T20:00:00+08:00", "页面失效时刻必须晚于批次"),
        ("verification-before-batch", f"{START}T19:59:59+08:00", published["validUntil"], "页面核验时刻不得早于批次"),
        ("verification-at-expiry", published["validUntil"], published["validUntil"], "须早于页面失效时刻"),
        ("window-collapses-to-millisecond", f"{START}T12:00:00.000100Z", f"{START}T20:00:00.000900+08:00", "按页面毫秒精度比较"),
    ]:
        publication.write_bytes(json_bytes({**published, "verifiedAt": verified_at, "validUntil": valid_until}))
        cli(base, complete_manifest, "--publication", publication.name, "--page-output", f"{name}.json",
            "--output", f"{name}-internal.json", expected_error=error)
        assert not (base / f"{name}.json").exists() and not (base / f"{name}-internal.json").exists()

    covered_dates = [DATES[5].isoformat(), DATES[9].isoformat()]
    publication.write_bytes(json_bytes({**published, "coveredDates": list(reversed(covered_dates))}))
    cli(base, complete_manifest, "--publication", publication.name, "--page-output", "gapped-page.json")
    gapped = page_snapshot(base / "gapped-page.json", with_covered_dates=True)
    assert gapped["coveredDates"] == covered_dates
    assert gapped["rooms"][0]["completeDates"] == covered_dates
    assert all(slot["date"] in covered_dates for resource in [*gapped["rooms"], *gapped["groups"]] for slot in resource["busy"])
    assert all(slot["date"] in covered_dates for room in gapped["rooms"] for slot in room["open"])
    publication.write_bytes(json_bytes({**published, "coveredDates": [day, day]}))
    cli(base, complete_manifest, "--publication", publication.name, "--page-output", "bad-gapped-page.json",
        expected_error="覆盖日期重复或超出发布范围")
    assert not (base / "bad-gapped-page.json").exists()
    publication.write_bytes(json_bytes(published))
    return page


def verify_borrow_approval(base, manifest):
    with_status = [*BORROW_HEADER, "审核状态"]
    cases = (
        ("blank", with_status, [(*BORROW_ROW, "")], 1, 0),
        ("pending", with_status, [(*BORROW_ROW, "待审批")], 1, 0),
        ("no-column", BORROW_HEADER, [BORROW_ROW], 1, 0),
        ("confirmed-empty", BORROW_HEADER, [], 0, 0),
        ("mixed", with_status, [(*BORROW_ROW, "审核通过"), (*BORROW_ROW, "")], 1, 1),
    )
    for name, header, records, unknown_rows, bookings in cases:
        current = deepcopy(manifest)
        current["sources"]["borrow"] = write_xls(
            base, f"borrow-{name}", header, records, coverage=FULL_COVERAGE,
        )
        output = f"borrow-{name}-public.json"
        report = cli(base, current, "--publication", "publication.json", "--page-output", output)
        expected_coverage = "partial" if unknown_rows else "complete"
        assert report["roomIssues"]["borrow"]["unknownStatus"] == unknown_rows
        assert report["roomCoverage"]["borrow"]["state"] == expected_coverage
        assert report["occupancy"].get("borrow", 0) == bookings
        room = page_snapshot(base / output)["rooms"][0]
        assert room["coverage"] == expected_coverage
        assert bool(room["completeDates"]) == (not unknown_rows)
        assert sum(slot["kind"] == "booking" for slot in room["busy"]) == bookings
        assert any(slot["kind"] == "closure" for slot in room["busy"])


def verify_exam_calendar_edges(base, manifest):
    first, last = DATES[0], DATES[-1]
    before, after = first - timedelta(days=1), last + timedelta(days=1)
    edge_manifest = deepcopy(manifest)
    edge_manifest["sources"]["exam"] = write_xls(
        base, "exam-edge", ["教室", "考试时间"], [
            ("A101", f"{before} 23:50~{first} 00:10"),
            ("A101", f"{last} 23:50~{after} 00:10"),
            ("B201", f"{last} 23:40~{after} 00:00"),
            ("B201", f"{after} 06:00~{after} 07:00"),
        ], coverage=FULL_COVERAGE,
    )
    report = cli(base, edge_manifest, "--output", "exam-edge-internal.json",
                 "--publication", "publication.json", "--page-output", "exam-edge-public.json")
    assert report["roomCoverage"]["exam"]["state"] == "partial"
    assert report["roomIssues"]["exam"]["unknownTime"] == 3
    snapshot = read_snapshot(base / "exam-edge-internal.json")
    names = {room["id"]: room["name"] for room in snapshot["rooms"]}
    exams = [(names[row["roomId"]], row["date"], row["startMinute"], row["endMinute"])
             for row in snapshot["roomOccupancy"] if row["kind"] == "exam"]
    assert len(exams) == 3 and set(exams) == {
        ("A101", first.isoformat(), 0, 10),
        ("B201", last.isoformat(), 1420, 1440),
        ("A101", last.isoformat(), 1430, 1440),
    }
    room = page_snapshot(base / "exam-edge-public.json")["rooms"][0]
    assert room["coverage"] == "partial"
    assert [slot for slot in room["busy"] if slot["kind"] == "exam"] == [
        {"date": first.isoformat(), "start": "00:00", "end": "00:10", "kind": "exam"},
        {"date": last.isoformat(), "start": "23:50", "end": "23:59", "kind": "exam"},
    ]


def check(base):
    manifest, time_header, time_rows, arrangement_header, arrangement_rows = make_fixture(base)
    initial = cli(base, manifest)
    assert initial["output"] == "check" and not list(base.glob("snapshot*.json"))
    report = cli(base, manifest, "--output", "snapshot.json")
    assert report["output"] == "written" and initial["snapshotId"] == report["snapshotId"]
    snapshot = read_snapshot(base / "snapshot.json")
    verify_coverage(snapshot, report)
    verify_versions(base, manifest, snapshot)

    corrupt_sha = deepcopy(manifest)
    corrupt_sha["sources"]["rooms"]["sha256"] = "0" * 64
    cli(base, corrupt_sha, "--output", "corrupt.json", expected_error="摘要与登记不符")
    corrupt_rows = deepcopy(manifest)
    corrupt_rows["sources"]["byTime"]["rows"] += 1
    cli(base, corrupt_rows, "--output", "corrupt.json", expected_error="明细数与登记不符")
    assert not (base / "corrupt.json").exists()

    incomplete = deepcopy(manifest)
    del incomplete["sources"]["borrow"]
    del incomplete["sources"]["exam"]
    missing = cli(base, incomplete, "--output", "missing.json")
    assert missing["roomCoverage"]["borrow"] == missing["roomCoverage"]["exam"] == {
        "state": "unavailable", "startDate": None, "endDate": None
    }
    assert set(missing["occupancy"]) == {"normal"}

    fixed = deepcopy(manifest)
    fixed["sources"]["byTime"] = write_xls(
        base, "byTime-resolved", time_header, [time_rows[0], (*time_rows[1][:-2], "B201", time_rows[1][-1])],
        coverage=FULL_COVERAGE,
    )
    resolved = cli(base, fixed, "--output", "resolved.json")
    assert resolved["roomCoverage"]["normal"]["state"] == "complete" and resolved["occupancy"]["normal"] == 3

    different_periods = deepcopy(fixed)
    different_periods["sources"]["periods"] = write_xls(
        base, "periods-different", ["节次", "开始时间", "结束时间"],
        [("1", "08:05", "08:45"), ("2", "08:55", "09:40"), ("3", "10:00", "10:45")],
    )
    cli(base, different_periods, "--output", "bad-periods.json", expected_error="需明确确认")
    assert not (base / "bad-periods.json").exists()
    accepted = cli(base, {**different_periods, "useCandidatePeriods": True}, "--output", "adopted-periods.json")
    assert accepted["periodDifferences"] == 1
    assert {kind: data["state"] for kind, data in accepted["roomCoverage"].items()} == {
        "normal": "partial", "borrow": "partial", "exam": "complete"
    }
    assert read_snapshot(base / "adopted-periods.json")["periods"] == PERIODS
    complete = deepcopy(fixed)
    complete["sources"]["arrangements"] = write_xls(
        base, "arrangements-complete", arrangement_header, arrangement_rows[:2], coverage=FULL_COVERAGE,
    )
    page = verify_page_projection(base, fixed, complete)
    verify_borrow_approval(base, complete)
    verify_exam_calendar_edges(base, complete)

    # Equal room intervals can represent separate source rows. A replacement
    # identified only by room and time must not accidentally remove both.
    duplicate = deepcopy(fixed)
    duplicate["sources"]["byTime"] = write_xls(
        base, "byTime-ambiguous", time_header, [time_rows[0], time_rows[0], (*time_rows[1][:-2], "B201", time_rows[1][-1])],
        coverage=FULL_COVERAGE,
    )
    ambiguous = cli(base, duplicate, "--output", "ambiguous.json")
    assert ambiguous["occupancy"]["normal"] == 5
    publication_path = base / "publication.json"
    publication = json.loads(publication_path.read_bytes())
    room_id = next(room["id"] for room in page["rooms"] if room["name"] == "A101")
    day = DATES[5].isoformat()
    old_block = {"targetId": room_id, "date": day, "start": "08:00", "end": "08:45"}
    publication["overrides"] = [{"scope": "room", "targetId": room_id, "kind": "temporary",
                                 "date": day, "start": "12:00", "end": "12:45", "replaces": old_block}]
    publication_path.write_bytes(json_bytes(publication))
    cli(base, duplicate, "--publication", publication_path.name, "--page-output", "ambiguous-page.json",
        expected_error="待替换原课程不存在或不唯一")
    assert not (base / "ambiguous-page.json").exists()
    print("PASS: evidence checks, exact periods, civil-day separation, deterministic version handling, "
          "signed building/room scope, daily closure coverage and private publication field rejection.")
    return snapshot, page


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--example", type=Path, help="Optionally save the verified synthetic example at a new path")
    parser.add_argument("--page-example", type=Path, help="Optionally save the verified synthetic page example at a new path")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="jy-availability-fixture-") as folder:
        snapshot, page = check(Path(folder).resolve())
    if args.example:
        with args.example.open("xb") as handle:
            handle.write(json_bytes(snapshot))
    if args.page_example:
        with args.page_example.open("xb") as handle:
            handle.write((json.dumps(page, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-8"))


if __name__ == "__main__":
    main()
