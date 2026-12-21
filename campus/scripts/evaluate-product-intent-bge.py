"""Offline BGE question-to-question routing experiment. No product imports, downloads or model updates."""
import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

DATA = Path(__file__).with_name("data")
CORPUS = DATA / "product-intent-synthetic.json"
CONFIG = DATA / "product-intent-bge.json"
REVISION = "75c43b069aac4d136ba6bc1122f995fedcfd2781"
MODEL_HASH = "15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc"
TOKENIZER_HASH = "48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26"


def file_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def make_ranker(cache, train):
    weights = cache / "model_quantized.onnx"
    tokenizer_file = cache / "tokenizer.json"
    if file_hash(weights) != MODEL_HASH or file_hash(tokenizer_file) != TOKENIZER_HASH:
        raise ValueError("Local BGE weights/tokenizer differ from the pinned files.")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(weights), sess_options=options, providers=["CPUExecutionProvider"])
    tokenizer = Tokenizer.from_file(str(tokenizer_file))
    tokenizer.enable_truncation(max_length=512)
    names = [entry.name for entry in session.get_inputs()]

    def encode(text):
        tokens = tokenizer.encode(text)
        values = {"input_ids": tokens.ids, "attention_mask": tokens.attention_mask, "token_type_ids": tokens.type_ids}
        feed = {name: np.asarray([values[name]], dtype=np.int64) for name in names}
        cls = session.run(None, feed)[0][0, 0]
        return cls / np.linalg.norm(cls)

    labels = list(train)
    groups = [np.stack([encode(text) for text in train[label]]) for label in labels]
    centers = np.stack([group.mean(axis=0) for group in groups])
    centers /= np.linalg.norm(centers, axis=1, keepdims=True)

    def rank(question):
        if not isinstance(question, str):
            raise ValueError("Input must be an array of question strings.")
        if not question.strip() or len(question) > 140:
            return "outside", 0.0, 0.0
        query = encode(question)
        neighbors = np.asarray([np.max(group @ query) for group in groups])
        scores = 0.6 * (centers @ query) + 0.4 * neighbors
        best, second = np.argsort(-scores, kind="stable")[:2]
        return labels[best], float(scores[best]), float(scores[best] - scores[second])

    return rank


def calibrate(ranked):
    # With no erroneous acceptance on development, maximize correct acceptances.
    # Ties favor a larger separation and then a higher absolute similarity.
    best = None
    for si in range(40, 100):
        score = si / 100
        for mi in range(1, 61):
            margin = mi / 1000
            accepted = [(true, label) for true, (label, s, m) in ranked
                        if label != "outside" and s >= score and m >= margin]
            if not accepted or any(true != label for true, label in accepted):
                continue
            result = len(accepted), margin, score
            if best is None or result > best:
                best = result
    if best is None:
        raise ValueError("No threshold passes the development criterion.")
    return best


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("calibrate", "predict"))
    parser.add_argument("cache", type=Path)
    parser.add_argument("--input", type=Path, help="UTF-8 JSON array of questions; default stdin")
    parser.add_argument("--output", type=Path, help="JSON array of topic IDs or null; default stdout")
    args = parser.parse_args()
    corpus = json.loads(CORPUS.read_text(encoding="utf-8"))
    texts = [text for split in ("train", "development") for group in corpus[split].values() for text in group]
    if len(texts) != len(set(texts)):
        raise ValueError("Duplicate question within or between train/development.")
    fingerprint = {
        "source": "Xenova/bge-small-zh-v1.5",
        "revision": REVISION,
        "modelSHA256": MODEL_HASH,
        "tokenizerSHA256": TOKENIZER_HASH,
        "corpusSHA256": file_hash(CORPUS),
        "representation": "L2-normalized CLS, symmetric short questions without a prefix",
        "similarity": "0.6 normalized class centroid + 0.4 nearest training question",
    }
    rank = make_ranker(args.cache, corpus["train"])
    if args.mode == "calibrate":
        ranked = [(label, rank(q)) for label, qs in corpus["development"].items() for q in qs]
        correct, margin, score = calibrate(ranked)
        config = {**fingerprint, "minimumScore": score, "minimumMargin": margin,
                  "training": sum(map(len, corpus["train"].values())), "development": len(ranked),
                  "developmentPositive": len(ranked) - len(corpus["development"]["outside"]),
                  "developmentOutside": len(corpus["development"]["outside"]),
                  "correctAccepted": correct, "wrongAccepted": 0, "abstained": len(ranked) - correct}
        CONFIG.write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(config, ensure_ascii=False))
        return
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    if not all(config[key] == value for key, value in fingerprint.items()):
        raise ValueError("Frozen configuration and local dataset/model differ.")
    source = args.input.read_text(encoding="utf-8-sig") if args.input else sys.stdin.buffer.read().decode("utf-8-sig")
    questions = json.loads(source)
    if not isinstance(questions, list):
        raise ValueError("Input must be an array of question strings.")
    output = []
    for question in questions:
        label, score, margin = rank(question)
        output.append(label if label != "outside" and score >= config["minimumScore"]
                      and margin >= config["minimumMargin"] else None)
    encoded = json.dumps(output, ensure_ascii=False)
    if args.output:
        args.output.write_text(encoded + "\n", encoding="utf-8")
    else:
        print(encoded)


if __name__ == "__main__":
    main()
