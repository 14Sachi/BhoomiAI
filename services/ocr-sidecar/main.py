"""FastAPI OCR sidecar wrapping PaddlePaddle/PaddleOCR-VL-1.6.

Loads the model once at startup, selects CUDA GPU if available (else CPU),
and exposes GET /health and POST /ocr. Logs only operational metadata
(never OCR text or personal data).
"""

from __future__ import annotations

import hmac
import math
import os
import re
import threading
import time
from contextlib import asynccontextmanager
from io import BytesIO
from typing import Any

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from PIL import Image, UnidentifiedImageError

DEFAULT_MODEL_ID = "PaddlePaddle/PaddleOCR-VL-1.6"
MODEL_ID = os.environ.get("PADDLEOCR_VL_MODEL_ID", DEFAULT_MODEL_ID).strip() or DEFAULT_MODEL_ID
MAX_UPLOAD_BYTES = int(os.environ.get("OCR_SIDECAR_MAX_UPLOAD_BYTES", str(20 * 1024 * 1024)))
MAX_NEW_TOKENS = int(os.environ.get("OCR_SIDECAR_MAX_NEW_TOKENS", "2048"))
API_KEY = os.environ.get("OCR_SIDECAR_API_KEY", "").strip()

Image.MAX_IMAGE_PIXELS = 40_000_000

_state: dict[str, Any] = {
    "model": None,
    "processor": None,
    "torch": None,
    "device": "cpu",
    "loading": False,
    "model_loaded": False,
    "load_error": None,
}

# Optional grounding pattern sometimes emitted in PaddleOCR-VL spotting outputs:
# e.g. <box>x1, y1, x2, y2</box> or [x1, y1, x2, y2]
_BOX_TAG_RE = re.compile(
    r"(?:<box>|\[)\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*(?:</box>|\])"
)


def _detect_device(torch_mod: Any) -> str:
    forced = os.environ.get("OCR_SIDECAR_DEVICE", "").strip().lower()
    if forced in ("cuda", "cpu"):
        if forced == "cuda" and not torch_mod.cuda.is_available():
            return "cpu"
        return forced
    return "cuda" if torch_mod.cuda.is_available() else "cpu"


def _load_model() -> None:
    _state["loading"] = True
    _state["load_error"] = None
    try:
        try:
            import torch  # type: ignore[import-not-found]
            from transformers import AutoProcessor  # type: ignore[import-not-found]

            try:
                from transformers import AutoModelForImageTextToText as AutoVlmModel  # type: ignore[import-not-found]
            except ImportError:
                from transformers import AutoModelForVision2Seq as AutoVlmModel  # type: ignore[import-not-found]
        except ImportError as exc:
            _state["load_error"] = f"Missing ML dependency: {exc}"
            print(f"[ocr-sidecar] Startup error: {_state['load_error']}", flush=True)
            return

        device = _detect_device(torch)
        _state["torch"] = torch
        _state["device"] = device
        dtype = torch.bfloat16 if device == "cuda" else torch.float32

        started = time.perf_counter()
        print(f"[ocr-sidecar] Loading model '{MODEL_ID}' on device '{device}'...", flush=True)
        try:
            processor = AutoProcessor.from_pretrained(MODEL_ID, trust_remote_code=True)
            try:
                model = AutoVlmModel.from_pretrained(
                    MODEL_ID,
                    trust_remote_code=True,
                    dtype=dtype,
                ).to(device)
            except TypeError:
                model = AutoVlmModel.from_pretrained(
                    MODEL_ID,
                    trust_remote_code=True,
                    torch_dtype=dtype,
                ).to(device)
            model.eval()
            _state["processor"] = processor
            _state["model"] = model
            _state["model_loaded"] = True
            _state["load_error"] = None
            elapsed = time.perf_counter() - started
            print(f"[ocr-sidecar] Model ready on '{device}' in {elapsed:.1f}s.", flush=True)
        except Exception as exc:  # noqa: BLE001
            _state["model_loaded"] = False
            _state["load_error"] = f"{type(exc).__name__}: {exc}"
            print(f"[ocr-sidecar] Failed to load model '{MODEL_ID}': {_state['load_error']}", flush=True)
    finally:
        _state["loading"] = False


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if os.environ.get("OCR_SIDECAR_SKIP_MODEL_LOAD", "").strip().lower() != "true":
        loader = threading.Thread(target=_load_model, name="paddleocr-vl-loader", daemon=True)
        loader.start()
    yield
    _state["loading"] = False
    _state["model"] = None
    _state["processor"] = None
    _state["model_loaded"] = False


app = FastAPI(
    title="BhoomiAI PaddleOCR-VL Sidecar",
    version="1.0.0",
    lifespan=lifespan,
)


def _verify_api_key(x_sidecar_key: str | None) -> None:
    if not API_KEY:
        return
    if not x_sidecar_key or not hmac.compare_digest(x_sidecar_key, API_KEY):
        raise HTTPException(status_code=401, detail="Invalid or missing X-Sidecar-Key header.")


def _parse_lines_and_boxes(
    raw_text: str,
    token_probs: list[tuple[str, float]],
) -> tuple[str, list[dict[str, Any]], float]:
    """Splits output text into lines, attaches optional parsed boxes, and computes per-line confidence."""
    raw_lines = [ln.strip() for ln in raw_text.replace("\r\n", "\n").split("\n") if ln.strip()]
    if not raw_lines:
        return "", [], 0.0

    global_mean_conf = (
        round((sum(p for _, p in token_probs) / len(token_probs)) * 100.0, 1)
        if token_probs
        else 0.0
    )

    # Walk token pieces once to attribute probabilities roughly to each output line
    line_conf_buckets: list[list[float]] = [[] for _ in raw_lines]
    if token_probs:
        full_cursor = 0
        line_idx = 0
        joined_lines = "\n".join(raw_lines)
        for piece, prob in token_probs:
            if not piece:
                continue
            newline_pos = piece.find("\n")
            if newline_pos >= 0:
                if line_idx < len(line_conf_buckets):
                    line_conf_buckets[line_idx].append(prob)
                line_idx += piece.count("\n")
                full_cursor += len(piece)
                continue
            if line_idx < len(line_conf_buckets):
                line_conf_buckets[line_idx].append(prob)
            full_cursor += len(piece)
            if full_cursor >= len(joined_lines):
                break

    cleaned_lines: list[str] = []
    structured_lines: list[dict[str, Any]] = []
    for idx, line in enumerate(raw_lines):
        box: list[float] | None = None
        box_match = _BOX_TAG_RE.search(line)
        if box_match:
            coords = [float(box_match.group(g)) for g in range(1, 5)]
            if all(math.isfinite(c) for c in coords):
                box = coords
            line_text = _BOX_TAG_RE.sub("", line).strip()
        else:
            line_text = line

        if not line_text:
            continue

        bucket = line_conf_buckets[idx] if idx < len(line_conf_buckets) else []
        if bucket:
            conf = round((sum(bucket) / len(bucket)) * 100.0, 1)
        else:
            conf = global_mean_conf
        conf = max(0.0, min(100.0, conf))

        cleaned_lines.append(line_text)
        structured_lines.append(
            {
                "text": line_text,
                "confidence": conf,
                "box": box,
            }
        )

    final_text = "\n".join(cleaned_lines)
    if structured_lines:
        mean_conf = round(
            sum(item["confidence"] for item in structured_lines) / len(structured_lines), 1
        )
    else:
        mean_conf = 0.0
    return final_text, structured_lines, mean_conf


@app.get("/health")
def health() -> dict[str, Any]:
    loaded = bool(_state["model_loaded"])
    loading = bool(_state["loading"])
    status = "ready" if loaded else "loading" if loading else "degraded"
    payload: dict[str, Any] = {
        "status": status,
        "model": MODEL_ID,
        "device": _state["device"],
        "modelLoaded": loaded,
        "loading": loading,
        "ready": loaded,
    }
    if _state["load_error"]:
        payload["error"] = str(_state["load_error"])[:300]
    elif loading:
        payload["message"] = "Model is downloading/loading in the background."
    return payload


@app.post("/ocr")
async def ocr_image(
    file: UploadFile = File(...),
    language: str = Form("eng+hin"),
    include_boxes: bool = Form(False),
    x_sidecar_key: str | None = Header(default=None, alias="X-Sidecar-Key"),
) -> dict[str, Any]:
    _verify_api_key(x_sidecar_key)

    if not _state["model_loaded"] or _state["model"] is None or _state["processor"] is None:
        if _state["loading"]:
            raise HTTPException(status_code=503, detail="OCR model is still loading.")
        detail = _state["load_error"] or "OCR model is not loaded."
        raise HTTPException(status_code=503, detail=str(detail)[:300])

    raw_bytes = await file.read(MAX_UPLOAD_BYTES + 1)
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty file uploaded.")
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded image exceeds sidecar size limit.")

    try:
        image = Image.open(BytesIO(raw_bytes))
        image = image.convert("RGB")
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError):
        raise HTTPException(status_code=400, detail="Invalid or unsupported image file.")

    started = time.perf_counter()
    torch = _state["torch"]
    processor = _state["processor"]
    model = _state["model"]
    device = _state["device"]

    prompt_text = "Spotting:" if include_boxes else "OCR:"
    messages = [
        {
            "role": "user",
            "content": [
                {"type": "image"},
                {"type": "text", "text": prompt_text},
            ],
        }
    ]

    try:
        text_prompt = processor.apply_chat_template(
            messages, tokenize=False, add_generation_prompt=True
        )
        inputs = processor(
            text=[text_prompt],
            images=[image],
            padding=True,
            return_tensors="pt",
        ).to(device)

        with torch.no_grad():
            generated = model.generate(
                **inputs,
                max_new_tokens=MAX_NEW_TOKENS,
                do_sample=False,
                output_scores=True,
                return_dict_in_generate=True,
            )

        input_len = inputs["input_ids"].shape[1]
        seq_tokens = generated.sequences[0, input_len:]
        raw_text = processor.decode(seq_tokens, skip_special_tokens=True).strip()

        token_probs: list[tuple[str, float]] = []
        scores = getattr(generated, "scores", None) or []
        tokenizer = getattr(processor, "tokenizer", processor)
        for step_idx, step_logits in enumerate(scores):
            if step_idx >= len(seq_tokens):
                break
            tok_id = int(seq_tokens[step_idx].item())
            probs = torch.softmax(step_logits[0].float(), dim=-1)
            tok_prob = float(probs[tok_id].item())
            if not math.isfinite(tok_prob):
                continue
            piece = tokenizer.decode([tok_id], skip_special_tokens=True)
            token_probs.append((piece, max(0.0, min(1.0, tok_prob))))
    except Exception as exc:  # noqa: BLE001
        print(f"[ocr-sidecar] Inference error: {type(exc).__name__}", flush=True)
        raise HTTPException(status_code=500, detail=f"OCR inference failed: {type(exc).__name__}")

    text, lines, mean_confidence = _parse_lines_and_boxes(raw_text, token_probs)
    elapsed_ms = max(1, int((time.perf_counter() - started) * 1000))
    print(
        f"[ocr-sidecar] OCR completed: device={device} lang={language} lines={len(lines)} conf={mean_confidence} time_ms={elapsed_ms}",
        flush=True,
    )

    return {
        "text": text,
        "meanConfidence": mean_confidence,
        "lines": lines,
        "model": MODEL_ID,
        "device": device,
        "processingTimeMs": elapsed_ms,
    }
