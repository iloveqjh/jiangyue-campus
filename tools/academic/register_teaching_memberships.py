"""Register official teaching-class membership workbooks in a new batch manifest."""

import argparse
import csv
import io
import os
from pathlib import Path
import re
import sys
import tempfile

from build_teaching_class_timetables import (
    MEMBERSHIP_FIELDS, MEMBERSHIP_TABLE_FIELDS, build_preview, check, identifier,
    read_json, read_table, workbook_rows,
)
from convert_supply_xls import ReviewRequired, sha256, write_handoff
from snapshot_demo import serialize


EXPORT_STEM = re.compile(r"选课学生_([0-9]{4}-[0-9]{4}-[0-9])_([A-Za-z0-9_-]{1,80})")


def describe_export(path, base, offering):
    raw = path.read_bytes()
    rows = workbook_rows(raw, MEMBERSHIP_FIELDS, f"通知单 {offering} 选课名单", path.stem)
    return {"offeringId": offering, "file": path.relative_to(base).as_posix(),
            "sha256": sha256(raw), "rows": len(rows)}


def consolidate_memberships(base, term, memberships):
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(MEMBERSHIP_TABLE_FIELDS)
    row_count = 0
    for entry in sorted(memberships, key=lambda item: item["offeringId"]):
        offering = entry["offeringId"]
        rows = read_table(base, entry, MEMBERSHIP_FIELDS, f"通知单 {offering} 选课名单",
                          f"选课学生_{term}_{offering}")
        for _, row in rows:
            writer.writerow([term, offering, *(row[field] for field in MEMBERSHIP_FIELDS)])
        row_count += len(rows)
    return buffer.getvalue().encode("utf-8-sig"), row_count


def write_consolidated_batch(base, updated, output, csv_path):
    check(csv_path.parent == base and csv_path.suffix.lower() == ".csv",
          "选课总表须保存为批次同目录的 CSV。")
    check(updated["memberships"], "当前没有可合并的教学班名单。")
    source_files = updated.pop("memberships")
    raw, row_count = consolidate_memberships(base, updated["termId"], source_files)
    updated["membershipSourceFiles"] = source_files
    updated["membershipTable"] = {"file": csv_path.name, "sha256": sha256(raw), "rows": row_count}
    with tempfile.TemporaryDirectory(prefix=".jy-memberships-", dir=base) as temporary:
        staging = Path(temporary) / "memberships.csv"
        staging.write_bytes(raw)
        staged_manifest = Path(temporary) / "batch.json"
        digest = write_handoff(staged_manifest, updated)
        check(not output.exists() or output.read_bytes() == staged_manifest.read_bytes(),
              "交接路径已存在不同内容，请选用新文件名。")
        created_csv = False
        try:
            try:
                os.link(staging, csv_path)
                created_csv = True
            except FileExistsError:
                check(csv_path.read_bytes() == raw, "选课总表路径已存在不同数据，请使用新文件名。")
            report, _ = build_preview(base, updated)
            write_handoff(output, updated)
        except Exception:
            if created_csv and csv_path.exists() and os.path.samefile(staging, csv_path):
                csv_path.unlink()
            raise
    return digest, report


def register(batch_path, directory, output, membership_csv=None):
    base = batch_path.parent
    check(batch_path.suffix.lower() == ".json" and output.suffix.lower() == ".json"
          and output.parent == base and output != batch_path, "新版批次须使用与原批次同目录的不同 JSON 文件名。")
    check(not directory.anchor and ".." not in directory.parts, "选课名单目录须使用批次根目录内的相对路径。")
    membership_dir = (base / directory).resolve()
    check(membership_dir.is_relative_to(base) and membership_dir.is_dir(), "找不到批次目录内的选课名单目录。")

    batch = read_json(batch_path)
    term = identifier(batch.get("termId"), "学期")
    existing = batch.get("memberships")
    check(isinstance(existing, list), "选课名单登记须为数组。")
    by_offering = {}
    for entry in existing:
        check(isinstance(entry, dict), "既有选课名单登记结构无效。")
        offering = identifier(entry.get("offeringId"), "选课名单登记")
        check(offering not in by_offering, "既有选课名单重复登记。")
        by_offering[offering] = entry

    discovered = unchanged = 0
    additions = []
    for path in sorted(membership_dir.iterdir()):
        if path.suffix.lower() != ".xls" or not path.name.startswith("选课学生_"):
            continue
        match = EXPORT_STEM.fullmatch(path.stem)
        check(match and match[1] == term and path.is_file() and not path.is_symlink(),
              "发现错学期或不符合官方命名的选课名单。")
        discovered += 1
        offering = match[2]
        incoming = describe_export(path, base, offering)
        previous = by_offering.get(offering)
        if previous is not None:
            prior_digest = previous.get("sha256")
            check(isinstance(prior_digest, str) and prior_digest.lower() == incoming["sha256"]
                  and previous.get("rows") == incoming["rows"],
                  "发现同一通知单的不同版本。请复核原登记与新原件后另建批次。")
            unchanged += 1
            continue
        by_offering[offering] = incoming
        additions.append(incoming)

    updated = {**batch, "memberships": [*existing, *additions]}
    report, _ = build_preview(base, updated)
    if membership_csv is not None:
        digest, report = write_consolidated_batch(base, updated, output, membership_csv)
    else:
        digest = write_handoff(output, updated)
    return {
        "status": "REGISTERED",
        "previewStatus": report["status"],
        "termId": term,
        "filesDiscovered": discovered,
        "unchangedFiles": unchanged,
        "retainedMemberships": len(existing),
        "addedMemberships": len(additions),
        "summary": report["summary"],
        "issueCounts": {key: len(entries) for key, entries in report["issues"].items()},
        "scheduleScopeVerified": report["scheduleScopeVerified"],
        "manifestSha256": digest,
    }


def cli():
    parser = argparse.ArgumentParser(description="从批次的相对目录核对并登记官方选课名单 XLS")
    parser.add_argument("--batch", type=Path, required=True, help="已有批次清单")
    parser.add_argument("--membership-dir", type=Path, required=True, help="批次根目录下的相对目录")
    parser.add_argument("--output", type=Path, required=True, help="与原批次同目录的新版 JSON")
    parser.add_argument("--membership-csv", type=Path, help="将官网分班名单合为批次同目录的 CSV")
    args = parser.parse_args()
    try:
        result = register(args.batch.resolve(), args.membership_dir, args.output.resolve(),
                          args.membership_csv.resolve() if args.membership_csv else None)
    except ReviewRequired as error:
        print(serialize({"status": "REVIEW_REQUIRED", "message": str(error)}))
        return 2
    except (OSError, UnicodeError, ValueError, RecursionError):
        print(serialize({"status": "REVIEW_REQUIRED", "message": "无法读取原件与批次登记，或写入新版清单。"}))
        return 2
    print(serialize(result))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(cli())
