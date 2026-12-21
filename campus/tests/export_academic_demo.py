"""用校方合成发布演示生成本机预览的 academicSelf 响应。仅使用 Python 标准库。"""

import argparse
import json
import sys
import tempfile
from pathlib import Path


CANDIDATE = Path(__file__).resolve().parents[1]
SOURCE = CANDIDATE.parents[1] / "教务对接" / "演示"
OUTPUT = CANDIDATE / "src" / "data" / "academic-demo-publications.json"
TERM = "2026-2027-1"

# 示例协议在独立的临时 SQLite 中运行，按页面所用学期预置两人的绑定与资质。
sys.dont_write_bytecode = True
sys.path.insert(0, str(SOURCE))
import snapshot_demo as protocol

protocol.TERM = TERM
protocol.GRANTS = {
    (protocol.DEVICE, protocol.SCHOOL, student, TERM) for student in ("demo-a", "demo-b")
}


def lessons(student, moved=False):
    # 校方合成导出的 KCSJ、KKZCMX 使用与原演示相同的解码器。
    weeks = list(range(1, 17))
    odd_weeks = weeks[::2]
    rows = [
        ("DE101", "设计与观察", "10304", weeks, "设计楼 A203"),
        ("DS201", "数据可视化", "20102", weeks, "实验楼 B201"),
        ("CI102", "城市影像笔记", "20607", odd_weeks, "影像工作室 102"),
        ("IN205", "交互原型实验", "30305", odd_weeks, ""),
        ("DS201", "数据可视化", "40304", weeks, "实验楼 B201"),
        ("CI102", "城市影像笔记", "50607", weeks, "影像工作室 102"),
    ]
    if student == "b":
        rows.append(("PE101", "篮球", "30607", weeks, "篮球场 2 号场"))
    elif moved:
        # 2026-11-25 是第 11 周周三。契约 v1 用精确周次表达这次单日换馆。
        rows.append(("PE101", "羽毛球", "30607", [w for w in weeks if w != 11], "体育馆 A 场"))
        rows.append(("PE101", "羽毛球", "30607", [11], "体育馆 B 场"))
    else:
        rows.append(("PE101", "羽毛球", "30607", weeks, "体育馆 A 场"))
    return [
        protocol.decode_lesson(code, name, slots, "," + ",".join(map(str, active)) + ",", room)
        for code, name, slots, active, room in rows
    ]


def build(directory):
    local, cloud = directory / "school.sqlite", directory / "cloud.sqlite"
    protocol.setup(local, cloud)
    query = {"termId": TERM}

    def read(student):
        return protocol.get_my_timetable(cloud, protocol.TRUSTED_APP, f"wx-{student}", query)

    def publish(student, seq, base, items, exported_at, accepted_at):
        batch = protocol.batch(f"preview-{student}-{seq}", f"demo-{student}", seq, base, items)
        batch["sourceExportedAt"] = exported_at
        protocol.enqueue(local, batch)
        receipt = protocol.deliver(local, cloud)
        if receipt["batchId"] != batch["batchId"] or receipt["status"] != "published":
            raise ValueError(f"未发布预期的完整课表：{batch['batchId']}")
        # 原协议演示的回执未存时间。合成接受时钟固定到本次成功发布时刻。
        return {
            "state": "ready",
            "termId": TERM,
            "revision": receipt["revision"],
            "sourceExportedAt": batch["sourceExportedAt"],
            "verifiedAt": accepted_at,
            "publishedAt": accepted_at,
            "items": read(student),
        }

    if read("a") is not None or read("b") is not None:
        raise ValueError("首次发布前的本人查询应为待同步")
    first_times = ("2026-11-23T01:20:00Z", "2026-11-23T01:30:00Z")
    first_a = publish("a", 1, 0, lessons("a"), *first_times)
    first_b = publish("b", 1, 0, lessons("b"), *first_times)
    moved_a = publish("a", 2, first_a["revision"], lessons("a", moved=True),
                      "2026-11-24T23:50:00Z", "2026-11-25T00:00:00Z")
    if read("b") != first_b["items"]:
        raise ValueError("甲的修订影响了乙的本人查询")
    return {"pending": {"state": "pending"}, "a": {"published": first_a, "moved": moved_a},
            "b": {"published": first_b}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="重新发布并与现有 JSON 比对，无写入")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="academic-preview-") as tmp:
        snapshots = build(Path(tmp))
    rendered = json.dumps(snapshots, ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if not OUTPUT.exists() or OUTPUT.read_text(encoding="utf-8") != rendered:
            sys.exit("合成发布与页面样本不一致，请重新运行本脚本更新 JSON。")
        print("临时 SQLite 本人查询与页面样本一致：待同步、甲 r1/r2、乙 r1。")
    else:
        OUTPUT.write_bytes(rendered.encode("utf-8"))
        print(f"已生成 {OUTPUT.name}")
