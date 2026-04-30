"""表格检测服务 - OpenCV 线检测 + PaddleOCR 文字识别"""
import json
import logging
from pathlib import Path

import cv2
import numpy as np

from server.config import IMAGE_DIR, DETECTION_DIR

logger = logging.getLogger(__name__)

_ocr_engine = None


def _get_ocr_engine():
    global _ocr_engine
    if _ocr_engine is None:
        try:
            from paddleocr import PaddleOCR
            _ocr_engine = PaddleOCR(
                use_angle_cls=True,
                lang="ch",
                show_log=False,
            )
        except ImportError:
            raise RuntimeError("PaddleOCR is not installed on this server")
    return _ocr_engine


def _detect_table_cells(image_path: str) -> list[list[int]]:
    """用 OpenCV 检测表格线，从闭合区域提取所有 cell（含空白）"""
    img = cv2.imread(image_path, cv2.IMREAD_GRAYSCALE)
    if img is None:
        raise FileNotFoundError(f"Cannot read image: {image_path}")

    _, binary = cv2.threshold(img, 180, 255, cv2.THRESH_BINARY_INV)

    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (80, 1))
    h_lines = cv2.morphologyEx(binary, cv2.MORPH_OPEN, h_kernel)

    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 80))
    v_lines = cv2.morphologyEx(binary, cv2.MORPH_OPEN, v_kernel)

    grid = cv2.add(h_lines, v_lines)
    contours, _ = cv2.findContours(grid, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)

    img_area = img.shape[0] * img.shape[1]
    cells = []
    for c in contours:
        x, y, w, h = cv2.boundingRect(c)
        area = w * h
        if w > 30 and h > 30 and area < img_area * 0.5:
            cells.append([x, y, x + w, y + h])

    cells.sort(key=lambda c: (c[1], c[0]))
    return cells


def _is_inside(inner, outer, threshold=0.5):
    x1 = max(inner[0], outer[0])
    y1 = max(inner[1], outer[1])
    x2 = min(inner[2], outer[2])
    y2 = min(inner[3], outer[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    area_inner = (inner[2] - inner[0]) * (inner[3] - inner[1])
    return (inter / area_inner) >= threshold if area_inner > 0 else False





def run_detection(image_file: str) -> dict:
    """
    检测表格 cell + OCR 文字（不做自动配对，所有关系手动标注）。
    返回 { "boxes": [...], "relationships": { ... } }
    """
    image_path = IMAGE_DIR / image_file
    if not image_path.exists():
        raise FileNotFoundError(f"Image not found: {image_file}")

    cache_path = DETECTION_DIR / f"{Path(image_file).stem}.json"
    if cache_path.exists():
        with open(cache_path, "r", encoding="utf-8") as f:
            return json.load(f)

    # 1) OpenCV 检测所有 cell
    cells = _detect_table_cells(str(image_path))

    # 2) OCR 检测文字
    engine = _get_ocr_engine()
    ocr_result = engine.ocr(str(image_path), cls=True)
    ocr_items = []
    for group in ocr_result:
        if group is None:
            continue
        for line in group:
            points, (text, confidence) = line
            xs = [p[0] for p in points]
            ys = [p[1] for p in points]
            ocr_items.append({
                "bbox": [min(xs), min(ys), max(xs), max(ys)],
                "text": text,
                "confidence": confidence,
            })

    # 3) 给每个 cell 匹配文字
    boxes = []
    used_ocr = set()

    for i, cell_bbox in enumerate(cells):
        cell_texts = []
        for oi, ocr_item in enumerate(ocr_items):
            if oi in used_ocr:
                continue
            if _is_inside(ocr_item["bbox"], cell_bbox, threshold=0.5):
                cell_texts.append(ocr_item)
                used_ocr.add(oi)

        cell_texts.sort(key=lambda t: (t["bbox"][1], t["bbox"][0]))
        text = " ".join(t["text"] for t in cell_texts)
        avg_conf = (
            sum(t["confidence"] for t in cell_texts) / len(cell_texts)
            if cell_texts else 0.0
        )

        boxes.append({
            "id": f"cell_{i + 1:04d}",
            "bbox": cell_bbox,
            "label": "standalone",  # 默认独立 cell，由用户手动改标签
            "text": text,
            "confidence": round(avg_conf, 4),
            "manual": False,
        })

    result = {
        "boxes": boxes,
        "relationships": {
            "key_value_pairs": [],
            "table_groups": [],
            "nested_values": [],
        },
    }

    # 缓存
    with open(cache_path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    return result
