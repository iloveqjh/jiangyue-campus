"""Exercise receipt reconciliation with two fictitious students and local files."""

from base64 import b64decode
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from check_teaching_class_timetables import ELECTIVE, MEMBERSHIP, PEOPLE, TERM, load_json, make_batch, save_json
from convert_supply_xls import ReviewRequired
from manage_academic_intake import review_batch
from write_supply_fixture_xls import encode_workbook


def check_intake(workspace):
    batch, mapping, refs = make_batch(workspace / "private")
    directory = Path("选课归属样本")
    (batch.parent / directory).mkdir()
    downloads = workspace / "downloads"
    downloads.mkdir()
    document = load_json(batch)
    elective = document["memberships"].pop()
    assert elective["offeringId"] == ELECTIVE
    save_json(batch, document)
    sources = [document[key] for key in ("arrangements", "schedule", "roster")]
    originals = save_json(batch.parent / "originals.json", {"files": [
        {"file": source["file"], "sha256": source["sha256"], "size": (batch.parent / source["file"]).stat().st_size}
        for source in sources
    ]})
    approval = save_json(batch.parent / "approval.json", {
        "schemaVersion": 1, "termId": TERM, "students": [
            {"studentRef": ref, "studentNumber": number, "name": name, "qualification": "pilot",
             "status": "active", "eligibleFrom": "2026-09-01T00:00:00.000Z",
             "eligibleUntil": "2027-02-01T00:00:00.000Z"}
            for ref, (number, name) in zip(refs, PEOPLE, strict=True)
        ],
    })

    def review(receipts=None, authority=None):
        return review_batch(batch, directory, originals, receipts, mapping, authority,
                            now=datetime(2026, 12, 2, tzinfo=timezone.utc))

    _, _, report = review()
    assert report["status"] == "REVIEW_REQUIRED" and report["missingMembershipRows"] == 1

    stem = f"选课学生_{TERM}_{ELECTIVE}"
    export = downloads / f"{stem} (1).xls"
    archived = batch.parent / directory / f"{stem}.xls"
    valid = (batch.parent / elective["file"]).read_bytes()
    export.write_bytes(valid)
    old_membership = batch.parent / document["memberships"][0]["file"]
    old_bytes = old_membership.read_bytes()
    old_membership.write_bytes(old_bytes + b"tampered")
    try:
        review(downloads)
    except ReviewRequired:
        assert not archived.exists()
    else:
        raise AssertionError("new export archived before rejecting a changed prior membership")
    old_membership.write_bytes(old_bytes)
    _, inventory, report = review(downloads)
    new_item = next(item for item in inventory["files"] if item.get("offeringId") == ELECTIVE)
    assert new_item["sha256"] == elective["sha256"] and archived.read_bytes() == valid
    assert report["downloads"] == {"archived": 1} and report["status"] == "REVIEW_REQUIRED"

    approved_batch, _, report = review(downloads, approval)
    assert report["downloads"] == {"sameBytes": 1} and report["status"] == "READY_FOR_LOCAL_REHEARSAL"
    ready_batch = save_json(batch.parent / "ready.json", approved_batch)
    handoff = subprocess.run([
        sys.executable, "-B", "-X", "utf8", str(Path(__file__).with_name("build_teaching_class_timetables.py")),
        "--batch", str(ready_batch), "--student-map", str(mapping), "--approve", report["preview"]["previewId"],
        "--output-dir", str(workspace / "handoff"),
    ], capture_output=True, text=True, encoding="utf-8", check=True)
    handoff_receipt = json.loads(handoff.stdout)
    assert handoff_receipt["status"] == "HANDOFF_READY"
    assert handoff_receipt["handoffSetSha256"] == report["handoffSetSha256"]
    proof = load_json(approval)
    for expected, field, value in (
        ("expired", "eligibleUntil", "2026-12-02T00:00:00.000Z"),
        ("notYetActive", "eligibleFrom", "2026-12-03T00:00:00.000Z"),
        ("inactive", "status", "inactive"),
    ):
        edited = load_json(approval)
        edited["students"][0][field] = value
        edited_path = save_json(batch.parent / f"{expected}.json", edited)
        _, _, rejected = review(downloads, edited_path)
        assert rejected["approvedRosterStatusCounts"] == {expected: 1, "active": 1}
        assert rejected["status"] == "REVIEW_REQUIRED"
    proof["students"][0]["eligibleUntil"] = "2027-03-01T00:00:00.000Z"
    updated = save_json(batch.parent / "approval-new.json", proof)
    _, _, renewed = review(downloads, updated)
    assert renewed["status"] == "READY_FOR_LOCAL_REHEARSAL"
    assert renewed["sourceSha256"]["approvedRoster"] != report["sourceSha256"]["approvedRoster"]

    def record_sheet(rows):
        export.write_bytes(b64decode(encode_workbook("重新打印", [[stem], MEMBERSHIP, *rows])))

    record_sheet([(*PEOPLE[1], "退选"), (*PEOPLE[0], "选中")])
    _, _, report = review(downloads, approval)
    assert report["downloads"] == {"sameRows": 1} and archived.read_bytes() == valid

    record_sheet([(*PEOPLE[0], "退选"), (*PEOPLE[1], "选中")])
    _, _, report = review(downloads, approval)
    assert len(report["refused"]) == 1 and report["status"] == "REVIEW_REQUIRED" and archived.read_bytes() == valid

    schedule = batch.parent / document["schedule"]["file"]
    schedule.write_bytes(schedule.read_bytes() + b"tampered")
    try:
        review()
    except ReviewRequired as error:
        assert "摘要不符" in str(error)
    else:
        raise AssertionError("tampered original passed intake")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="jy-academic-intake-check-") as path:
        check_intake(Path(path))
    print("12/12: intake, duplicates, conflicts, source integrity, eligibility and handoff receipts")
