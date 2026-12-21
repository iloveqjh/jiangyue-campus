"""End-to-end synthetic academic handoff, no external services or student inputs."""
import json
from datetime import datetime, timezone, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
import sys

from check_teaching_class_timetables import (
    load_json, save_json, PEOPLE, TERM, make_batch, approve, require_status,
)
from manage_academic_intake import review_batch


def check(base, people, elective):
    batch, mapping, refs = make_batch(base / "private", people, include_elective=elective)
    source = load_json(batch)
    original = save_json(batch.parent / "originals.json", {"files": [
        {"file": f["file"], "sha256": f["sha256"], "size": (batch.parent / f["file"]).stat().st_size}
        for f in (source[k] for k in ("arrangements", "schedule", "roster"))
    ]})
    delta = timedelta(days=1)
    now = datetime.now(timezone.utc)
    def iso(d):
        return d.isoformat(timespec="milliseconds").replace("+00:00", "Z")
    roster = {"schemaVersion": 1, "termId": TERM, "students": [
        {"studentRef": ref, "studentNumber": number, "name": name, "qualification": "pilot",
         "status": "active", "eligibleFrom": iso(now-delta), "eligibleUntil": iso(now+delta)}
        for ref, (number, name) in zip(refs, people, strict=True)
    ]}
    approved = save_json(batch.parent / "approval.json", roster)
    registered = Path("选课归属样本")
    (batch.parent / registered).mkdir()
    fresh, _, receipt = review_batch(batch, registered, original, None, mapping, approved, now=now)
    assert receipt["status"] == "READY_FOR_LOCAL_REHEARSAL", receipt["status"]
    cli = Path(__file__).with_name("rehearse_academic_accounts.mjs")
    handoffs = base / "handoff"
    saved = save_json(batch.parent / "ready.json", fresh)
    result = require_status(approve(saved, mapping, receipt["preview"]["previewId"], handoffs), "HANDOFF_READY")
    assert result["handoffSetSha256"] == receipt["handoffSetSha256"]
    intake = save_json(base / "intake.json", receipt)
    attestation = save_json(base / "receipt.json", result)
    def run(code, expected):
        proc = subprocess.run([
            "node", str(cli), "--intake", str(intake), "--approved-roster", str(approved),
            "--handoff-receipt", str(attestation), "--handoff-dir", str(handoffs),
        ], text=True, encoding="utf-8", capture_output=True, timeout=120, check=False)
        if not proc.stdout.strip():
            raise RuntimeError("No receipt. Check Node 24 and npm ci in the restored cloudfunctions/communityApi directory.")
        out = json.loads(proc.stdout)
        assert proc.returncode == code and out.get("code", out["status"]) == expected, (
            proc.returncode, out.get("phase"), out.get("code", out["status"]))
        for name in ("password", "sessionToken", "studentNumber", "studentRef"):
            assert '"'+name+'"' not in proc.stdout
        return out
    ok = run(0, "PASSED")
    assert all(ok["isolation"].values())
    assert ok["counts"]["verifiedTimetables"] == len(people)
    assert ok["counts"]["verifiedLessons"] == 2 * len(people) + int(elective)
    file = handoffs / (refs[0]+".json")
    original_bytes = file.read_bytes()
    file.write_bytes(original_bytes+b"\n")
    run(2, "HANDOFF_FILE_DIGEST_MISMATCH")
    file.write_bytes(original_bytes)
    approved.write_bytes(approved.read_bytes()+b"\n")
    run(2, "APPROVED_ROSTER_DIGEST_MISMATCH")
    return {"system": ok["environment"], "counts": ok["counts"], "isolation": ok["isolation"],
            "milliseconds": ok["wallMs"], "rejectChangedTimetable": True, "rejectChangedRoster": True}


if __name__ == "__main__":
    if not __debug__:
        sys.exit("Enable Python assertions")
    for entries, extra in [
        (PEOPLE, False),
        (tuple((f"0002{i:04d}",f"虚构样本{i:04d}") for i in range(18)),True)
    ]:
        with TemporaryDirectory(prefix="jy-synthetic-only-") as temp:
            print(json.dumps(check(Path(temp), entries, extra), ensure_ascii=False))
