"""Reconcile official academic receipts and generate a resumable, local batch."""

import argparse
from collections import Counter
from datetime import datetime, timezone
import os
from pathlib import Path
import re
import sys
import tempfile

from build_teaching_class_timetables import (
    ARRANGEMENT_FIELDS, MEMBERSHIP_FIELDS, ROSTER_FIELDS, arrangements_by_id, build_preview,
    check, handoff_set_sha256, identifier, membership_by_id, read_json, read_table, roster_by_number, selected_members, student_mapping,
    workbook_rows,
)
from convert_supply_xls import ReviewRequired, sha256, write_handoff
from register_teaching_memberships import EXPORT_STEM
from snapshot_demo import serialize


def rows_for_export(raw, term, offering):
    title = f"选课学生_{term}_{offering}"
    return workbook_rows(raw, MEMBERSHIP_FIELDS, f"通知单 {offering} 选课名单", title)


def validated_export(path, term, offering, parent, roster):
    raw = path.read_bytes()
    rows = rows_for_export(raw, term, offering)
    selected = selected_members(rows, f"通知单 {offering}")
    check(len(selected) == parent["selected"], "选中人数与教学安排不一致。")
    check(all(roster.get(number) == name for number, name in selected.items()),
          "存在姓名或学号与名册不符的选中记录。")
    return raw, rows


def discover_downloads(downloads, term):
    for path in sorted(downloads.iterdir()):
        if path.suffix.lower() != ".xls" or not path.is_file() or path.is_symlink():
            continue
        stem = re.sub(r" \([1-9][0-9]*\)$", "", path.stem)
        match = EXPORT_STEM.fullmatch(stem)
        if match and match[1] == term:
            yield path, match[2]


def archive_download(path, term, offering, parent, roster, target):
    raw, rows = validated_export(path, term, offering, parent, roster)
    with tempfile.TemporaryDirectory(prefix=".academic-intake-", dir=target.parent) as staging:
        staged = Path(staging) / target.name
        staged.write_bytes(raw)
        try:
            os.link(staged, target)
        except FileExistsError:
            check(target.is_file() and not target.is_symlink(), "归档目标无法核对。")
            prior = target.read_bytes()
            if prior == raw:
                return "sameBytes"
            previous_rows = rows_for_export(prior, term, offering)
            previous = {row["学号"]: row for _, row in previous_rows}
            current = {row["学号"]: row for _, row in rows}
            check(len(previous_rows) == len(rows) and previous == current,
                  "同一通知单已有不同选课记录，保留原件并请人工核订。")
            return "sameRows"
    return "archived"


def audit_originals(base, manifest):
    files = read_json(manifest).get("files")
    check(isinstance(files, list), "原件清单缺少文件目录。")
    seen = set()
    for item in files:
        check(isinstance(item, dict) and isinstance(item.get("file"), str), "原件登记无效。")
        path = (base / item["file"]).resolve()
        check(path.is_relative_to(base) and path not in seen, "原件清单存在越界或重复路径。")
        seen.add(path)
        raw = path.read_bytes()
        check(len(raw) == item.get("size") and sha256(raw) == item.get("sha256"),
              f"原件大小或摘要不符：{path.relative_to(base).as_posix()}")
    return files


def check_approved_roster(path, term, roster, mapping, now):
    data = read_json(path)
    check(type(data.get("schemaVersion")) is int and data["schemaVersion"] == 1 and data.get("termId") == term
          and isinstance(data.get("students"), list), "正式资格表缺少学期、版本或学生清单。")
    states = Counter()
    seen = set()
    for index, row in enumerate(data["students"], 1):
        where = f"正式资格表第 {index} 行"
        check(isinstance(row, dict) and set(row) == {"studentRef", "studentNumber", "name", "qualification",
              "status", "eligibleFrom", "eligibleUntil"}, f"{where}字段不匹配。")
        number = identifier(row["studentNumber"], where)
        check(number in roster and roster[number] == row["name"] and number not in seen
              and number in mapping and mapping[number] == row["studentRef"], f"{where}与名册或校方代号不一致。")
        check(row["qualification"] in ("pilot", "enrolled") and row["status"] in ("active", "inactive"),
              f"{where}缺少有效资格或状态。")
        first, last = row["eligibleFrom"], row["eligibleUntil"]
        times = (first, last)
        check(all(isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z", value)
                  for value in times), f"{where}资格起止时间格式不正确。")
        try:
            start, end = (datetime.fromisoformat(value.replace("Z", "+00:00")) for value in times)
        except ValueError:
            raise ReviewRequired(f"{where}资格时间无效。") from None
        check(start.year >= 1970 and start < end, f"{where}资格起止时间不正确。")
        seen.add(number)
        state = row["status"]
        if state == "active" and now < start:
            state = "notYetActive"
        elif state == "active" and now >= end:
            state = "expired"
        states[state] += 1
    check(seen == roster.keys(), "正式资格表未覆盖本批全部学生。")
    return dict(states)


def review_batch(batch_path, directory, original_inventory, downloads=None, mapping=None, approved_roster=None, *, now=None):
    base = batch_path.parent
    checked_at = now if now is not None else datetime.now(timezone.utc)
    source_paths = {"batch": batch_path, "originalInventory": original_inventory,
                    "studentMapping": mapping, "approvedRoster": approved_roster}
    source_digests = {label: sha256(path.read_bytes()) for label, path in source_paths.items() if path is not None}
    membership_dir = (base / directory).resolve()
    check(membership_dir.is_relative_to(base) and membership_dir != base and membership_dir.is_dir(),
          "请指定私有批次目录内的选课名单子目录。")
    batch = read_json(batch_path)
    term = identifier(batch.get("termId"), "学期")
    offerings = arrangements_by_id(read_table(base, batch.get("arrangements"), ARRANGEMENT_FIELDS, "教学安排",
                                             f"教学安排列表 学年学期：{term}"))
    roster = roster_by_number(read_table(base, batch.get("roster"), ROSTER_FIELDS, "学籍名单"))
    original_files = audit_originals(base, original_inventory)
    check(not approved_roster or (mapping and approved_roster.resolve().is_relative_to(base)),
          "正式资格表须位于该私有批次目录，且提供校方学生代号映射。")
    check(not downloads or "membershipTable" not in batch, "收件续批请使用分教学班来源登记。")
    approved = (check_approved_roster(approved_roster, term, roster, student_mapping(mapping, term, roster), checked_at)
                if approved_roster else None)
    downloaded, refused = Counter(), []
    if downloads is not None:
        # Verify the current batch before a fresh download can add another original.
        build_preview(base, batch, mapping)
        for path, offering in discover_downloads(downloads, term):
            try:
                check(offering in offerings, "开课编号无对应教学安排。")
                target = membership_dir / f"选课学生_{term}_{offering}.xls"
                downloaded[archive_download(path, term, offering, offerings[offering], roster, target)] += 1
            except (ReviewRequired, OSError) as error:
                reason = str(error) if isinstance(error, ReviewRequired) else "下载文件暂不可读或归档失败。"
                refused.append({"offeringId": offering, "reason": reason})

    registered = batch.get("memberships", [])
    if "membershipTable" not in batch:
        # Registered originals are pinned. Re-scanning must not silently substitute another file.
        membership_by_id(base, registered, term, offerings)
        prior = {item["offeringId"]: item for item in registered}
        for path in sorted(membership_dir.glob("选课学生_*.xls")):
            match = EXPORT_STEM.fullmatch(path.stem)
            check(match and match[1] == term and match[2] in offerings and not path.is_symlink(),
                  "归档目录内存在未登记学期或未知通知单的文件。")
            offering = match[2]
            raw = path.read_bytes()
            item = {"offeringId": offering, "file": path.relative_to(base).as_posix(),
                    "sha256": sha256(raw), "rows": len(rows_for_export(raw, term, offering))}
            check(offering not in prior or prior[offering] == item, "选课原件与已有批次登记不一致。")
            prior[offering] = item
        batch["memberships"] = list(prior.values())
    preview, handoffs = build_preview(base, batch, mapping)
    records = {item["file"]: item for item in original_files}
    for member in batch.get("memberships", []):
        if member["file"] not in records:
            path = (base / member["file"]).resolve()
            raw = path.read_bytes()
            check(sha256(raw) == member["sha256"].lower(), "选课原件在复核期间发生变化。")
            records[member["file"]] = {"file": member["file"], "size": len(raw), "sha256": sha256(raw),
                                       "offeringId": member["offeringId"], "rows": member["rows"]}
    inventory = {
        "schoolTerm": term, "priorArchive": original_inventory.name, "files": list(records.values()),
        "categories": dict(Counter(Path(name).parts[0] for name in records)),
    }
    check(all(sha256(source_paths[label].read_bytes()) == digest for label, digest in source_digests.items()),
          "批次、原件清单或资格证明在复核期间发生变化，请重新核对。")
    counts = preview["summary"]
    gate = approved == {"active": len(roster)} and preview["status"] == "PREVIEW" and not refused and (
        counts["mappedStudents"] == counts["candidateHandoffs"] == len(roster)
    )
    pending = set(preview["issues"].get("missingMemberships", []))
    report = {
        "termId": term, "status": "READY_FOR_LOCAL_REHEARSAL" if gate else "REVIEW_REQUIRED",
        "checkedAt": checked_at.isoformat(), "sourceSha256": source_digests,
        "handoffSetSha256": handoff_set_sha256(handoffs) if gate else None,
        "verifiedBaselineOriginals": len(original_files), "verifiedOriginals": len(records),
        "downloads": dict(downloaded), "refused": refused,
        "approvedRosterStatusCounts": approved,
        "missingMembershipRows": sum(offerings[key]["selected"] for key in pending),
        "missingMembershipsBySchedule": dict(Counter(
            "已排" if offerings[key]["scheduled"] else "未排" for key in sorted(pending)
        )),
        "preview": preview,
    }
    return batch, inventory, report


def cli():
    parser = argparse.ArgumentParser(description="校内收件归档、按学期查缺和出具验收前置回执")
    parser.add_argument("--batch", type=Path, required=True)
    parser.add_argument("--original-inventory", type=Path, required=True)
    parser.add_argument("--membership-dir", type=Path, default=Path("选课归属样本"))
    parser.add_argument("--downloads", type=Path)
    parser.add_argument("--student-map", type=Path)
    parser.add_argument("--approved-roster", type=Path)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--next-batch", type=Path)
    parser.add_argument("--next-inventory", type=Path)
    args = parser.parse_args()
    try:
        source = args.batch.resolve()
        original_inventory = args.original_inventory.resolve()
        output = args.next_batch.resolve() if args.next_batch else None
        inventory_path = args.next_inventory.resolve() if args.next_inventory else None
        check(not output or (output.parent == source.parent and output != source and output.suffix.lower() == ".json"),
              "新版批次须使用同目录的新 JSON 文件。")
        check(not inventory_path or (inventory_path.parent == source.parent
              and inventory_path not in (source, output, original_inventory) and inventory_path.suffix.lower() == ".json"),
              "新版原件清单须使用同目录的独立 JSON 文件。")
        batch, inventory, report = review_batch(source, args.membership_dir, original_inventory, args.downloads,
                                                args.student_map, args.approved_roster)
        if output:
            write_handoff(output, batch)
        if inventory_path:
            write_handoff(inventory_path, inventory)
        if args.report:
            write_handoff(args.report, report)
        print(serialize(report))
        return 0 if report["status"] == "READY_FOR_LOCAL_REHEARSAL" else 1
    except (ReviewRequired, OSError, UnicodeError, ValueError, RecursionError) as error:
        reason = str(error) if isinstance(error, ReviewRequired) else "无法读取或写入批次原件。"
        print(serialize({"status": "ERROR", "message": reason}))
        return 2


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(cli())
