"""
BhoomiAI — OpenCV Document Preprocessing Module (Reference Implementation)
---------------------------------------------------------------------------
Standalone Python/OpenCV preprocessing service for deployments with
`opencv-python` and `numpy` installed. In Node.js-only runtimes, BhoomiAI
executes an equivalent libvips/Sharp preprocessing profile in
`src/pipeline/preprocessor.ts` while preserving the original file untouched.
"""

from __future__ import annotations
import json
import sys
from pathlib import Path


def preprocess_land_record(input_path: str, output_path: str) -> dict:
    import cv2
    import numpy as np

    image = cv2.imread(input_path)
    if image is None:
        raise ValueError(f"Could not read image at {input_path}")

    operations = []
    orig_h, orig_w = image.shape[:2]

    # 1. Resize low-resolution scans for clearer Devanagari/English glyph edges
    if orig_w < 1600:
        scale = min(2.0, 1600.0 / max(1, orig_w))
        image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        operations.append(f"resize_cubic_{scale:.2f}x")

    # 2. Grayscale conversion
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    operations.append("grayscale_conversion")

    # 3. Noise reduction (fast non-local means / median blur)
    denoised = cv2.medianBlur(gray, 3)
    operations.append("median_noise_reduction_3x3")

    # 4. Local contrast enhancement (CLAHE)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    enhanced = clahe.apply(denoised)
    operations.append("clahe_contrast_enhancement")

    # 5. Skew estimation and correction using minimum-area text bounding box
    inv = cv2.bitwise_not(enhanced)
    _, thresh_for_skew = cv2.threshold(inv, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
    coords = np.column_stack(np.where(thresh_for_skew > 0))
    angle = 0.0
    if len(coords) > 200:
        rect_angle = cv2.minAreaRect(coords)[-1]
        if rect_angle < -45:
            angle = -(90 + rect_angle)
        else:
            angle = -rect_angle
        if 0.4 < abs(angle) < 12.0:
            h, w = enhanced.shape[:2]
            rot_mat = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
            enhanced = cv2.warpAffine(
                enhanced,
                rot_mat,
                (w, h),
                flags=cv2.INTER_CUBIC,
                borderMode=cv2.BORDER_REPLICATE,
            )
            operations.append(f"deskew_correction_{angle:.2f}deg")

    # 6. Adaptive thresholding for faded paper contrast
    mean_lum = float(np.mean(enhanced))
    std_lum = float(np.std(enhanced))
    if std_lum < 45:
        final_img = cv2.adaptiveThreshold(
            enhanced, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 12
        )
        operations.append("adaptive_gaussian_threshold")
    else:
        kernel = np.array([[0, -1, 0], [-1, 5, -1], [0, -1, 0]])
        final_img = cv2.filter2D(enhanced, -1, kernel)
        operations.append("sharpen_kernel")

    Path(output_path).parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(output_path, final_img)

    return {
        "applied": True,
        "engine": "opencv-python",
        "originalWidth": orig_w,
        "originalHeight": orig_h,
        "processedWidth": int(final_img.shape[1]),
        "processedHeight": int(final_img.shape[0]),
        "meanLuminanceBefore": round(mean_lum, 1),
        "contrastStdBefore": round(std_lum, 1),
        "estimatedSkewDeg": round(angle, 2),
        "operations": operations,
    }


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print("Usage: python3 opencv_preprocess.py <input_image> <output_png>", file=sys.stderr)
        sys.exit(1)
    result = preprocess_land_record(sys.argv[1], sys.argv[2])
    print(json.dumps(result))
