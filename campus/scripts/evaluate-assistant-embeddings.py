"""Compare a pinned local BGE encoder with the frozen campus question set."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import statistics
import time

import numpy as np
import onnxruntime as ort
import tokenizers
from tokenizers import Tokenizer


MODEL_SHA256 = "15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc"
TOKENIZER_SHA256 = "48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26"
INSTRUCTION = "为这个句子生成表示以用于检索相关文章："


def file_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def article_text(row):
    return " ".join([row["campus"], row["title"], *row["aliases"], row["section"], row["body"]])


def metrics(questions, mode):
    unique = [q for q in questions if len(q["targets"]) == 1]
    ambiguous = [q for q in questions if len(q["targets"]) > 1]
    empty = [q for q in questions if not q["targets"]]
    return {
        "oneExpectedSource": len(unique),
        "top1Correct": sum(q[mode][0]["id"] == q["targets"][0] for q in unique),
        "top2ContainsExpected": sum(q["targets"][0] in [r["id"] for r in q[mode][:2]] for q in unique),
        "severalExpectedSources": len(ambiguous),
        "allExpectedInTop2": sum(set(q["targets"]) <= {r["id"] for r in q[mode][:2]} for q in ambiguous),
        "noExpectedSourceIncludingPrivate": len(empty),
        "abstainedOnNoSource": sum(not q[mode] for q in empty),
    }


def main():
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument("book", type=Path)
    parser.add_argument("cache", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    book = json.loads(args.book.read_text(encoding="utf-8"))
    weights = args.cache / "model_quantized.onnx"
    tokenizer_file = args.cache / "tokenizer.json"
    if file_hash(weights) != MODEL_SHA256 or file_hash(tokenizer_file) != TOKENIZER_SHA256:
        raise ValueError("模型或分词器字节与固定版本不一致")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    started = time.perf_counter()
    session = ort.InferenceSession(str(weights), sess_options=options, providers=["CPUExecutionProvider"])
    tokenizer = Tokenizer.from_file(str(tokenizer_file))
    tokenizer.enable_truncation(max_length=512)
    load_ms = 1000 * (time.perf_counter() - started)
    input_names = [s.name for s in session.get_inputs()]
    output_name = session.get_outputs()[0].name

    def vector(text):
        tokenized = tokenizer.encode(text)
        parts = dict(input_ids=tokenized.ids, attention_mask=tokenized.attention_mask, token_type_ids=tokenized.type_ids)
        feed = {name: np.array([parts[name]], dtype=np.int64) for name in input_names}
        output = session.run([output_name], feed)[0]
        embedding = output[0, 0]
        if embedding.shape != (512,):
            raise ValueError(f"预期 CLS 为 512 维，实际得到 {embedding.shape}")
        return embedding / np.linalg.norm(embedding)

    def build(rows):
        return np.stack([vector(article_text(row)) for row in rows])

    def rank(query, rows, embeddings):
        sims = embeddings @ vector(INSTRUCTION + query)
        order = np.argsort(-sims, kind="stable")
        return [{"id": rows[i]["id"], "score": round(float(sims[i]), 6)} for i in order]

    rows = book["sources"]
    begin_index = time.perf_counter()
    embeddings = build(rows)
    initial_index_ms = (time.perf_counter() - begin_index) * 1000
    questions = []
    times = []
    for group, cases in book["questions"].items():
        for case in cases:
            turns = case["turns"]
            start = time.perf_counter()
            single = rank(turns[-1], rows, embeddings)
            times.append((time.perf_counter() - start) * 1000)
            history = rank(" ".join(turns), rows, embeddings) if len(turns) > 1 else single
            questions.append({
                "group": group, "id": case["id"], "turns": turns,
                "targets": case["source"].split(",") if case["source"] else [],
                "currentOnly": single, "allUserTurns": history,
            })

    # Explicitly replace one public record under its stable ID, then withdraw it.
    # These checks exercise derived indexes. The pure encoder has no publication state.
    first_case = book["questions"]["development"][0]
    query = first_case["turns"][0]
    revised = [{**row, "body": "青灯书角调整至杉林楼三层北侧。"} if row["id"] == "lamp" else row for row in rows]
    remaining = [row for row in revised if row["id"] != "lamp"]
    revision_checks = []
    for label, active_rows, matrix in [("v1", rows, embeddings), ("v2", revised, build(revised)), ("withdrawn", remaining, build(remaining))]:
        ranked = rank(query, active_rows, matrix)
        hit = next(row for row in active_rows if row["id"] == ranked[0]["id"])
        revision_checks.append({"state": label, "top1": ranked[0], "top1Body": hit["body"], "indexedIDs": [r["id"] for r in active_rows]})
    summary = {
        group: {mode: metrics([q for q in questions if q["group"] == group], mode) for mode in ("currentOnly", "allUserTurns")}
        for group in book["questions"]
    }
    result = {
        "bookSHA256": file_hash(args.book), "clock": book["clock"], "model": "Xenova/bge-small-zh-v1.5",
        "revision": "75c43b069aac4d136ba6bc1122f995fedcfd2781", "modelSHA256": MODEL_SHA256,
        "weightBytes": weights.stat().st_size, "tokenizerSHA256": TOKENIZER_SHA256, "queryPrefix": INSTRUCTION,
        "method": "单线程 CPU、CLS 归一化、余弦排序、无相似度门槛或拒答机制。多轮另报拼接全部学生输入，不使用标准答案或上一轮命中 ID。相似度不是答题分数。",
        "runtime": {"python": platform.python_version(), "numpy": np.__version__, "tokenizers": tokenizers.__version__,
                    "onnxruntime": ort.__version__, "cpu": os.environ.get("PROCESSOR_IDENTIFIER", platform.machine()),
                    "providers": session.get_providers(), "threads": 1, "modelInputs": input_names, "modelOutput": output_name},
        "milliseconds": {"loadSessionAndTokenizer": round(load_ms, 2), "encodeFiveSources": round(initial_index_ms, 2),
                         "medianCurrentTurn": round(statistics.median(times), 2), "maximumCurrentTurn": round(max(times), 2),
                         "numQueriesTimed": len(times)},
        "summary": summary, "revisionChecks": revision_checks, "questions": questions,
    }
    args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
