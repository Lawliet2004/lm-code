"""Independent CPU reference for the Rust golden test. Use an isolated environment."""
import hashlib
import os
from pathlib import Path

os.environ["TOKENIZERS_PARALLELISM"] = "false"
os.environ["OPENBLAS_NUM_THREADS"] = "1"

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

root = Path(os.environ["LMCODE_JINA_MODEL"])


def verified(name, expected):
    path = root / name
    with path.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != expected:
            raise ValueError(f"Unexpected content in {name}")
    return str(path)


tok = Tokenizer.from_file(verified("tokenizer.json", "b01c78a902aa4facb2f47f95449f48e2f7bbfea5d2472ee2f6ce92323c6f86e5"))
tok.enable_padding(pad_id=1, pad_token="<pad>")
texts = ["sort a list", "fn sorted(mut v: Vec<i32>) { v.sort(); }", 'fn café() { println!("こんにちは"); }']
encoded = tok.encode_batch(texts)
ids = np.array([x.ids for x in encoded], dtype=np.int64)
mask = np.array([x.attention_mask for x in encoded], dtype=np.int64)
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.add_session_config_entry("session.intra_op.allow_spinning", "0")


def run(name, sha):
    session = ort.InferenceSession(verified(name, sha), options, providers=["CPUExecutionProvider"])
    assert session.get_providers() == ["CPUExecutionProvider"]
    output = session.run(None, {"input_ids": ids, "attention_mask": mask})[0]
    pooled = (output * mask[:, :, None]).sum(axis=1)
    pooled /= np.linalg.norm(pooled, axis=1)[:, None]
    print(name, session.get_providers(), pooled @ pooled.T)
    return pooled


quantized = run("onnx/model_quantized.onnx", "ed45870251c9f0cf656e78aab0d37a23489066df8a222bb1c8caf8a45f2cb16d")
if (root / "onnx/model.onnx").exists():
    full = run("onnx/model.onnx", "63363fc178428b74620c6f3780cbc7191883fa5c7f84c0945c45eb5c4256733b")
    print("FP32 vs INT8 vector similarity", (full * quantized).sum(axis=1))
