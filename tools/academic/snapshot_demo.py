"""直接运行本文件。只使用内置合成数据和两个临时 SQLite 库，退出即清理。

模拟边界：函数调用代替 HTTPS，预置身份代替设备认证、校方核验和微信上下文。
源序号和源文件完整性由合成场景提供。独立复核仅以预置审批行模拟，正式审批、凭据及云部署另行验收。
"""

import hashlib
import json
import re
import sqlite3
import tempfile
import unicodedata
from contextlib import closing
from datetime import datetime
from pathlib import Path


SCHOOL = "demo-school"
TERM = "demo-term"
TRUSTED_APP = "demo-app"
DEVICE = "demo-device"
# 正式系统从服务端登记记录获取范围。此处的调用者参数来自测试夹具。
GRANTS = {(DEVICE, SCHOOL, student, TERM) for student in ("demo-a", "demo-b")}


class Rejected(ValueError):
    pass


def serialize(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise Rejected("INVALID_SCHEMA")
    return result


def integer_between(value, low, high):
    return type(value) is int and low <= value <= high


def valid_text(value, limit):
    return (isinstance(value, str) and 0 < len(value) <= limit and value == value.strip()
            and all(unicodedata.category(c) not in {"Cc", "Cs"} for c in value))


def valid_slots(values, limit):
    return (isinstance(values, list) and 0 < len(values) <= limit
            and all(integer_between(value, 1, limit) for value in values)
            and all(a < b for a, b in zip(values, values[1:])))


def read_body(body):
    if len(body) > 65536:
        raise Rejected("TOO_LARGE")
    try:
        data = json.loads(body.decode("utf-8"), object_pairs_hook=unique_fields)
    except (ValueError, RecursionError):
        raise Rejected("INVALID_SCHEMA") from None
    fields = {"schemaVersion", "mode", "batchId", "grantId", "schoolId", "termId", "studentRef",
              "sourceSeq", "baseRevision", "sourceExportedAt", "items"}
    if not isinstance(data, dict) or set(data) != fields:
        raise Rejected("INVALID_SCHEMA")
    if not integer_between(data["schemaVersion"], 1, 1) or data["mode"] != "full":
        raise Rejected("INVALID_SCHEMA")
    for field in ("batchId", "grantId", "schoolId", "termId", "studentRef"):
        value = data[field]
        if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", value):
            raise Rejected("INVALID_FIELD")
    if not (integer_between(data["sourceSeq"], 1, 2**53-1) and integer_between(data["baseRevision"], 0, 2**53-1)):
        raise Rejected("INVALID_FIELD")
    timestamp = data["sourceExportedAt"]
    if not isinstance(timestamp, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", timestamp):
        raise Rejected("INVALID_FIELD")
    try:
        datetime.strptime(timestamp, "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        raise Rejected("INVALID_FIELD") from None
    items = data["items"]
    if not isinstance(items, list):
        raise Rejected("INVALID_FIELD")
    if len(items) > 128:
        raise Rejected("TOO_LARGE")
    seen = set()
    for item in items:
        if not isinstance(item, dict) or set(item) != {"courseCode", "courseName", "room", "weekday", "sections", "weeks"}:
            raise Rejected("INVALID_SCHEMA")
        if not (valid_text(item["courseCode"], 64) and valid_text(item["courseName"], 128)
                and (item["room"] is None or valid_text(item["room"], 128))
                and integer_between(item["weekday"], 1, 7) and valid_slots(item["sections"], 12)
                and valid_slots(item["weeks"], 19)):
            raise Rejected("INVALID_FIELD")
        key = serialize(item)
        if key in seen:
            raise Rejected("INVALID_FIELD")
        seen.add(key)
    return data


def decode_lesson(code, name, kcsj, kkzcmx, room):
    if not re.fullmatch(r"[1-7](?:[0-9]{2})+", kcsj):
        raise Rejected("INVALID_PERIODS")
    sections = [int(kcsj[i:i + 2]) for i in range(1, len(kcsj), 2)]
    if min(sections) < 1 or max(sections) > 12 or len(set(sections)) != len(sections):
        raise Rejected("INVALID_PERIODS")
    if not re.fullmatch(r",[0-9]+(?:,[0-9]+)*,", kkzcmx):
        raise Rejected("INVALID_WEEKS")
    weeks = sorted(int(value) for value in kkzcmx[1:-1].split(","))
    if weeks[0] < 1 or weeks[-1] > 19 or len(set(weeks)) != len(weeks):
        raise Rejected("INVALID_WEEKS")
    return dict(courseCode=code, courseName=name, weekday=int(kcsj[0]),
                sections=sorted(sections), weeks=weeks, room=room.strip() or None)


def batch(batch_id, student, seq, base, items, grant_id=None):
    return dict(schemaVersion=1, batchId=batch_id, grantId=grant_id or f"grant-{student}-v1",
                schoolId=SCHOOL, studentRef=student,
                termId=TERM, sourceSeq=seq, baseRevision=base, sourceExportedAt="2026-11-18T01:00:00Z",
                mode="full", items=items)


def setup(local, cloud):
    with closing(sqlite3.connect(local)) as db, db:
        db.execute("CREATE TABLE outbox (batch_id TEXT PRIMARY KEY, body BLOB NOT NULL)")
    with closing(sqlite3.connect(cloud)) as db, db:
        db.executescript("""
            CREATE TABLE heads (
                school TEXT, student TEXT, term TEXT, grant_id TEXT, source_seq INTEGER, revision INTEGER,
                items TEXT, PRIMARY KEY (school, student, term, grant_id));
            CREATE TABLE receipts (
                school TEXT, batch_id TEXT, grant_id TEXT, device TEXT, body_hash TEXT, result TEXT,
                PRIMARY KEY (school, batch_id));
            CREATE TABLE reductions (
                school TEXT, batch_id TEXT, body_hash TEXT,
                PRIMARY KEY (school, batch_id));
            CREATE TABLE bindings (
                app TEXT, openid TEXT, school TEXT, student TEXT,
                PRIMARY KEY (app, openid, school), UNIQUE (school, student));
            CREATE TABLE term_grants (
                school TEXT, student TEXT, term TEXT, grant_id TEXT PRIMARY KEY, min_source_seq INTEGER, active INTEGER);
            CREATE UNIQUE INDEX one_active_grant ON term_grants(school, student, term) WHERE active=1;
        """)
        db.executemany("INSERT INTO bindings VALUES (?, ?, ?, ?)", [
            (TRUSTED_APP, "wx-a", SCHOOL, "demo-a"), (TRUSTED_APP, "wx-b", SCHOOL, "demo-b")])
        db.executemany("INSERT INTO term_grants VALUES (?, ?, ?, ?, 1, 1)",
                       [(SCHOOL, student, TERM, f"grant-{student}-v1") for student in ("demo-a", "demo-b")])


def enqueue(local, payload):
    body = serialize(payload).encode("utf-8")
    with closing(sqlite3.connect(local)) as db, db:
        db.execute("INSERT INTO outbox VALUES (?, ?)", (payload["batchId"], body))
    return body


def approve_reduction(cloud, payload):
    # 模拟校方另一角色核对范围与正文后登记批准，写端不能随请求自批。
    digest = hashlib.sha256(serialize(payload).encode("utf-8")).hexdigest()
    with closing(sqlite3.connect(cloud)) as db, db:
        db.execute("INSERT INTO reductions VALUES (?, ?, ?)", (payload["schoolId"], payload["batchId"], digest))


def publish(cloud, device, body):
    data = read_body(body)
    scope = (data["schoolId"], data["studentRef"], data["termId"])
    if (device, *scope) not in GRANTS:
        raise Rejected("SCOPE_DENIED")
    grant_id = data["grantId"]
    versioned_scope = (*scope, grant_id)
    receipt_key = (scope[0], data["batchId"])
    digest = hashlib.sha256(body).hexdigest()
    with closing(sqlite3.connect(cloud)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        eligible = db.execute("SELECT min_source_seq FROM term_grants WHERE school=? AND student=? AND term=? "
                              "AND grant_id=? AND active=1", versioned_scope).fetchone()
        if not eligible:
            raise Rejected("SCOPE_DENIED")
        previous = db.execute("SELECT grant_id, device, body_hash, result FROM receipts WHERE school=? AND batch_id=?",
                              receipt_key).fetchone()
        if previous:
            if previous[:2] != (grant_id, device):
                raise Rejected("SCOPE_DENIED")
            if previous[2] != digest:
                raise Rejected("BATCH_ID_CONFLICT")
            return json.loads(previous[3])
        head = db.execute("SELECT source_seq, revision, items FROM heads "
                          "WHERE school=? AND student=? AND term=? AND grant_id=?", versioned_scope).fetchone()
        source_seq, revision, old_items = head or (0, 0, "[]")
        if data["sourceSeq"] <= source_seq or data["sourceSeq"] < eligible[0]:
            raise Rejected("STALE_SOURCE")
        if data["baseRevision"] != revision:
            raise Rejected("BASE_CONFLICT")
        if not data["items"] or len(data["items"]) < len(json.loads(old_items)):
            approved = db.execute("SELECT 1 FROM reductions WHERE school=? AND batch_id=? AND body_hash=?",
                                  (*receipt_key, digest)).fetchone()
            if not approved:
                raise Rejected("REVIEW_REQUIRED")
            db.execute("DELETE FROM reductions WHERE school=? AND batch_id=?", receipt_key)

        items = serialize(sorted(data["items"], key=serialize))
        changed = head is None or items != old_items
        revision += int(changed)
        result = dict(batchId=data["batchId"], sourceSeq=data["sourceSeq"], revision=revision,
                      status="published" if changed else "unchanged")
        db.execute("INSERT OR REPLACE INTO heads VALUES (?, ?, ?, ?, ?, ?, ?)",
                   (*versioned_scope, data["sourceSeq"], revision, items))
        db.execute("INSERT INTO receipts VALUES (?, ?, ?, ?, ?, ?)", (*receipt_key, grant_id, device, digest, serialize(result)))
        return result


def deliver(local, cloud, online=True, lose_ack=False):
    # 每次打开磁盘队列，从相同的不可变正文重试；只在回执到达时删除队首。
    with closing(sqlite3.connect(local)) as db, db:
        row = db.execute("SELECT batch_id, body FROM outbox ORDER BY rowid LIMIT 1").fetchone()
        if row is None:
            return None
        if not online:
            raise ConnectionError("NETWORK_OFFLINE")
        batch_id, body = row
        result = publish(cloud, DEVICE, body)
        if lose_ack:
            raise ConnectionError("ACK_LOST")
        db.execute("DELETE FROM outbox WHERE batch_id=?", (batch_id,))
        return result


def get_my_timetable(cloud, trusted_app, trusted_openid, request):
    if set(request) != {"termId"}:
        raise Rejected("INVALID_QUERY")
    with closing(sqlite3.connect(cloud)) as db, db:
        db.execute("BEGIN")
        row = db.execute("""
            SELECT g.term, h.items FROM bindings b LEFT JOIN term_grants g
                ON g.school=b.school AND g.student=b.student AND g.term=? AND g.active=1
            LEFT JOIN heads h ON h.school=g.school AND h.student=g.student AND h.term=g.term AND h.grant_id=g.grant_id
            WHERE b.app=? AND b.openid=? AND b.school=?
        """, (request["termId"], trusted_app, trusted_openid, SCHOOL)).fetchone()
    if row is None:
        raise Rejected("BINDING_REQUIRED")
    if row[0] is None:
        raise Rejected("ACCESS_DENIED")
    return None if row[1] is None else json.loads(row[1])


def check(condition, label):
    if not condition:
        raise AssertionError(label)
    print("通过", label)


def expect_error(code, operation):
    try:
        operation()
    except (Rejected, ConnectionError) as exc:
        if str(exc) == code:
            return
        raise
    raise AssertionError("预期拒绝 " + code)


def run(local, cloud):
    setup(local, cloud)
    a = decode_lesson("DEMO01", "合成课程甲", "21012", ",1,3,7,", "")
    b = decode_lesson("DEMO02", "合成课程乙", "40102", ",2,4,", "演示教室")
    check((a["weekday"], a["sections"], a["weeks"], a["room"]) == (2, [10, 12], [1, 3, 7], None),
          "保留不连续节次、精确周次和空地点")
    for invalid in (",1,01,", ",1,,3,", "1,3,", ",1,3", ",１,", ",0,", ",20,"):
        def convert_and_queue():
            invalid_lesson = decode_lesson("DEMO03", "合成课程丙", "30203", invalid, "")
            enqueue(local, batch("invalid-export", "demo-a", 1, 0, [a, invalid_lesson]))
        expect_error("INVALID_WEEKS", convert_and_queue)
    check(deliver(local, cloud) is None, "周次重复、空段、缺首尾逗号、非 ASCII 数字或越界时整批未入队")
    first = batch("batch-a1", "demo-a", 1, 0, [a, b])
    first_body = enqueue(local, first)
    expect_error("NETWORK_OFFLINE", lambda: deliver(local, cloud, online=False))
    query = {"termId": TERM}
    check(get_my_timetable(cloud, TRUSTED_APP, "wx-a", query) is None, "断网时队列留存，云端尚无发布")
    expect_error("ACK_LOST", lambda: deliver(local, cloud, lose_ack=True))
    retry = deliver(local, cloud)
    check(retry == publish(cloud, DEVICE, first_body) and retry["revision"] == 1
          and deliver(local, cloud) is None, "提交后丢回执，重开数据库重传，返回原回执并清空队列")

    def submit(payload):
        return publish(cloud, DEVICE, serialize(payload).encode("utf-8"))

    candidate = batch("invalid-payload", "demo-a", 2, 1, [a, b])
    for malformed in (dict(candidate, xh="synthetic-only"), dict(candidate, items=[dict(a, XSXM="demo")]),
                      dict(candidate, items=[{key: value for key, value in a.items() if key != "weeks"}])):
        expect_error("INVALID_SCHEMA", lambda: submit(malformed))
    dup_key = serialize(candidate).replace('"mode":"full"', '"mode":"full","mode":"full"').encode("utf-8")
    expect_error("INVALID_SCHEMA", lambda: publish(cloud, DEVICE, dup_key))
    for invalid_item in (dict(a, weekday=True), dict(a, sections=[0]), dict(a, weeks=[3, 1]),
                         dict(a, weeks=[]), dict(a, weeks=[1, 1]), dict(a, weeks=[20]), dict(a, room=12)):
        expect_error("INVALID_FIELD", lambda: submit(dict(candidate, items=[invalid_item])))
    expect_error("INVALID_FIELD", lambda: submit(dict(candidate, items=[a, a])))
    check(len(get_my_timetable(cloud, TRUSTED_APP, "wx-a", query)) == 2,
          "云端独立拒绝多传的身份字段、缺键、重复键、非法数组及重复行，原课表仍可读")

    expect_error("BATCH_ID_CONFLICT", lambda: submit(dict(first, items=[b])))
    same = submit(batch("batch-a2", "demo-a", 2, 1, [b, a]))
    check(same["revision"] == 1 and same["status"] == "unchanged",
          "同号异文拒绝；新导出仅调整行序时业务版本保持 1")
    expect_error("STALE_SOURCE", lambda: submit(batch("stale", "demo-a", 2, 1, [a])))
    expect_error("BASE_CONFLICT", lambda: submit(batch("old-base", "demo-a", 3, 0, [a])))
    expect_error("REVIEW_REQUIRED", lambda: submit(batch("empty", "demo-a", 3, 1, [])))
    check(len(get_my_timetable(cloud, TRUSTED_APP, "wx-a", query)) == 2,
          "无变化也推进来源序号；过期来源、旧基线及未经审批的空表均保留上一版")
    moved = dict(a, room="另一演示教室")
    update = submit(batch("batch-a3", "demo-a", 3, 1, [moved, b]))
    check(update["revision"] == 2 and moved in get_my_timetable(cloud, TRUSTED_APP, "wx-a", query),
          "新完整快照改教室，发布版本升至 2")
    withdrawn = batch("batch-a4", "demo-a", 4, 2, [moved])
    expect_error("REVIEW_REQUIRED", lambda: submit(withdrawn))
    approve_reduction(cloud, withdrawn)
    expect_error("REVIEW_REQUIRED", lambda: submit(dict(withdrawn, items=[b])))
    removal = submit(withdrawn)
    check(removal["revision"] == 3 and get_my_timetable(cloud, TRUSTED_APP, "wx-a", query) == [moved],
          "退课减行先暂停，模拟独立复核绑定原正文后才移除课程并升至版本 3")
    empty = batch("batch-b1", "demo-b", 1, 0, [])
    expect_error("REVIEW_REQUIRED", lambda: submit(empty))
    before = get_my_timetable(cloud, TRUSTED_APP, "wx-b", query)
    approve_reduction(cloud, empty)
    confirmed = submit(empty)
    check(before is None and confirmed["revision"] == 1 and confirmed["status"] == "published"
          and get_my_timetable(cloud, TRUSTED_APP, "wx-b", query) == [],
          "首次空表经独立复核后发布为版本 1，能区分尚未同步与已确认无课")
    submit(batch("batch-b2", "demo-b", 2, 1, [b]))
    expect_error("SCOPE_DENIED", lambda: submit(batch("foreign", "demo-c", 1, 0, [a])))
    expect_error("INVALID_QUERY", lambda: get_my_timetable(cloud, TRUSTED_APP, "wx-b",
                                                         dict(query, studentRef="demo-a")))
    check(get_my_timetable(cloud, TRUSTED_APP, "wx-b", query) == [b],
          "设备写入范围生效，两个合成账号只能读各自绑定的课表")
    with closing(sqlite3.connect(cloud)) as db, db:
        db.execute("UPDATE term_grants SET active=0 WHERE school=? AND student=? AND term=?", (SCHOOL, "demo-a", TERM))
    expect_error("ACCESS_DENIED", lambda: get_my_timetable(cloud, TRUSTED_APP, "wx-a", query))
    expect_error("SCOPE_DENIED", lambda: publish(cloud, DEVICE, first_body))
    expect_error("SCOPE_DENIED", lambda: submit(batch("batch-a5", "demo-a", 5, 3, [moved])))
    check(get_my_timetable(cloud, TRUSTED_APP, "wx-b", query) == [b],
          "学校撤销甲的学期资格后，既有绑定拒读，设备新写与旧批重传均拒绝，乙仍可读")
    next_grant = "grant-demo-a-v2"
    with closing(sqlite3.connect(cloud)) as db, db:
        db.execute("INSERT INTO term_grants VALUES (?, ?, ?, ?, ?, 1)", (SCHOOL, "demo-a", TERM, next_grant, 6))
    pending = get_my_timetable(cloud, TRUSTED_APP, "wx-a", query) is None
    expect_error("SCOPE_DENIED", lambda: publish(cloud, DEVICE, first_body))
    expect_error("STALE_SOURCE", lambda: submit(batch("early", "demo-a", 5, 0, [b], next_grant)))
    expect_error("BASE_CONFLICT", lambda: submit(batch("wrong-base", "demo-a", 6, 3, [b], next_grant)))
    new_first = submit(batch("fresh", "demo-a", 6, 0, [b], next_grant))
    check(pending and new_first["revision"] == 1 and get_my_timetable(cloud, TRUSTED_APP, "wx-a", query) == [b],
          "重授权后先显示待同步，旧授权批次不能重传，新授权以新导出从版本 1 开始")
    with closing(sqlite3.connect(cloud)) as db, db:
        db.execute("DELETE FROM bindings WHERE app=? AND openid=? AND school=?", (TRUSTED_APP, "wx-b", SCHOOL))
    expect_error("BINDING_REQUIRED", lambda: get_my_timetable(cloud, TRUSTED_APP, "wx-b", query))
    check(submit(batch("batch-b3", "demo-b", 3, 2, [b]))["status"] == "unchanged",
          "乙单独解绑后微信端拒读；校方的学期写入资格仍有效")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="academic-sync-demo-") as directory:
        root = Path(directory)
        run(root / "school.sqlite", root / "cloud.sqlite")
    print("临时数据库已清理。以上结果使用纯合成数据和本地替身。")
