# BhoomiAI PaddleOCR-VL-1.6 OCR Sidecar

Optional local Python/FastAPI service that runs `PaddlePaddle/PaddleOCR-VL-1.6` once at startup (GPU if CUDA is available, else CPU) and exposes:

- `GET /health` — model load status, model ID, and device (`cuda` or `cpu`)
- `POST /ocr` — multipart `file` upload returning `{ text, meanConfidence, lines: [{ text, confidence, box }], model, device, processingTimeMs }`

BhoomiAI keeps Tesseract.js as the first tier and fallback. When `OCR_SIDECAR_URL` is unset or the sidecar is stopped, uploads complete via Tesseract and sidecar failures are recorded in `ocrFailureReason` (`local_vlm_unavailable`).

## Windows (PowerShell) Setup

```powershell
cd services\ocr-sidecar
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# Optional: install CUDA-enabled PyTorch wheels instead of default CPU wheels if you have an NVIDIA GPU
# pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124

$env:PADDLEOCR_VL_MODEL_ID="PaddlePaddle/PaddleOCR-VL-1.6"
# Optional shared secret matching OCR_SIDECAR_API_KEY in the Node server .env
# $env:OCR_SIDECAR_API_KEY="choose-a-strong-random-key"

uvicorn main:app --host 127.0.0.1 --port 8001
```

Then configure the Node backend `.env`:

```env
OCR_SIDECAR_URL=http://127.0.0.1:8001
OCR_TIER_ORDER=tesseract,local_vlm,vision
```

## Docker Setup

### CPU

```bash
docker build -t bhoomiai-ocr-sidecar services/ocr-sidecar
docker run --rm -p 8001:8001 \
  -v bhoomi-hf-cache:/home/sidecar/.cache/huggingface \
  bhoomiai-ocr-sidecar
```

### NVIDIA GPU

```bash
docker run --rm --gpus all -p 8001:8001 \
  -v bhoomi-hf-cache:/home/sidecar/.cache/huggingface \
  bhoomiai-ocr-sidecar
```

## Measuring Seconds per Page

No seconds/page figure is pre-filled here because `PaddlePaddle/PaddleOCR-VL-1.6` weights are not bundled inside the Node build container. Once the sidecar is running on your CPU or GPU host, run:

```bash
OCR_SIDECAR_URL=http://127.0.0.1:8001 npm run eval
```

The eval prints and writes the measured `sec/page` for `local_vlm` alongside `tesseract` and (when `GEMINI_API_KEY` + `GEMINI_VISION_MODEL` are configured) `vision`.

## Security Notes

- Bind the sidecar to loopback (`127.0.0.1`) or a private container network, and set `OCR_SIDECAR_API_KEY` when reachable across hosts.
- The sidecar enforces a 20 MB upload cap and Pillow pixel cap (`40M` pixels) and never logs OCR text or personal data.
