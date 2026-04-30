"""模板保存 + 倾斜校正 + IoU 匹配 + 内容验证 + 结构化提取"""
import json
import logging
import os
import tempfile
from difflib import SequenceMatcher
from pathlib import Path

import cv2
import numpy as np

from server.config import TEMPLATE_DIR, EXTRACTION_DIR, IMAGE_DIR

logger = logging.getLogger(__name__)


# ==================== 模板 CRUD ====================

def save_template(name: str, data: dict) -> Path:
    path = TEMPLATE_DIR / f"{name}.json"
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return path


def list_templates() -> list[str]:
    return sorted(p.stem for p in TEMPLATE_DIR.glob("*.json"))


def get_template(name: str) -> dict:
    path = TEMPLATE_DIR / f"{name}.json"
    if not path.exists():
        raise FileNotFoundError(f"Template not found: {name}")
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def delete_template(name: str):
    path = TEMPLATE_DIR / f"{name}.json"
    if path.exists():
        path.unlink()


# ==================== 第1步：倾斜校正 ====================

def deskew(img: np.ndarray) -> tuple[np.ndarray, float]:
    """
    检测表格线倾斜角度并矫正。
    用 HoughLinesP 找接近水平/垂直的直线，取中位数角度旋转回来。
    """
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if len(img.shape) == 3 else img
    _, binary = cv2.threshold(gray, 180, 255, cv2.THRESH_BINARY_INV)

    edges = cv2.Canny(binary, 50, 150)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 180,
                            threshold=200, minLineLength=200, maxLineGap=10)

    if lines is None:
        return img, 0.0

    angles = []
    for line in lines:
        x1, y1, x2, y2 = line[0]
        angle = np.degrees(np.arctan2(y2 - y1, x2 - x1))
        if abs(angle) < 30:
            angles.append(angle)
        elif abs(abs(angle) - 90) < 30:
            angles.append(angle - 90 if angle > 0 else angle + 90)

    if not angles:
        return img, 0.0

    median_angle = float(np.median(angles))
    if abs(median_angle) < 0.1:
        return img, median_angle

    h, w = img.shape[:2]
    M = cv2.getRotationMatrix2D((w / 2, h / 2), median_angle, 1.0)
    corrected = cv2.warpAffine(img, M, (w, h),
                               borderMode=cv2.BORDER_CONSTANT,
                               borderValue=(255, 255, 255))

    logger.info(f"Deskew: corrected {median_angle:.2f}° (from {len(angles)} lines)")
    return corrected, median_angle


# ==================== 第2步：检测（cell + OCR）====================

def _detect_on_file(image_path: str) -> dict:
    """对图片文件运行 cell 检测 + OCR"""
    from server.services.detection_service import (
        _detect_table_cells, _is_inside, _get_ocr_engine,
    )

    img = cv2.imread(image_path)
    if img is None:
        raise FileNotFoundError(f"Cannot read image: {image_path}")

    cells = _detect_table_cells(image_path)

    engine = _get_ocr_engine()
    ocr_result = engine.ocr(image_path, cls=True)
    ocr_items = []
    for group in (ocr_result or []):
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
            "id": f"det_{i + 1:04d}",
            "bbox": cell_bbox,
            "label": "standalone",
            "text": text,
            "confidence": round(avg_conf, 4),
        })

    return {
        "boxes": boxes,
        "ocr_items": ocr_items,
        "image_width": img.shape[1],
        "image_height": img.shape[0],
    }


def _detect_on_array(img_array: np.ndarray) -> dict:
    """对 numpy 图像运行检测（写临时文件）"""
    tmp_path = os.path.join(tempfile.gettempdir(), "_extraction_tmp.png")
    cv2.imwrite(tmp_path, img_array)
    try:
        return _detect_on_file(tmp_path)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


# ==================== 第3步：空间匹配（两轮：粗匹配→对齐→精匹配）====================

def _normalize_bbox(bbox, img_w, img_h):
    return [bbox[0] / img_w, bbox[1] / img_h, bbox[2] / img_w, bbox[3] / img_h]


def _bbox_center(bbox):
    return ((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2)


def _compute_iou(box_a, box_b):
    x1 = max(box_a[0], box_b[0])
    y1 = max(box_a[1], box_b[1])
    x2 = min(box_a[2], box_b[2])
    y2 = min(box_a[3], box_b[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    area_a = (box_a[2] - box_a[0]) * (box_a[3] - box_a[1])
    area_b = (box_b[2] - box_b[0]) * (box_b[3] - box_b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


def _greedy_iou_match(tmpl_norm, det_norm, iou_threshold):
    """贪心 IoU 匹配，返回 [(tmpl_idx, det_idx, tmpl_box, det_box, iou)]"""
    candidates = []
    for ti, (tn, tb) in enumerate(tmpl_norm):
        for di, (dn, db) in enumerate(det_norm):
            iou = _compute_iou(tn, dn)
            if iou >= iou_threshold:
                candidates.append((iou, ti, di, tb, db))

    candidates.sort(key=lambda x: x[0], reverse=True)
    used_tmpl, used_det = set(), set()
    result = []
    for iou, ti, di, tb, db in candidates:
        if ti in used_tmpl or di in used_det:
            continue
        result.append((ti, di, tb, db, iou))
        used_tmpl.add(ti)
        used_det.add(di)
    return result


def _estimate_global_offset(matched_pairs, tmpl_w, tmpl_h, det_w, det_h):
    """
    从粗匹配的 cell 对中估算全局偏移 (dx, dy) 和缩放 (sx, sy)。
    用中位数抗异常值。
    """
    dxs, dys = [], []
    sxs, sys_ = [], []

    for _, _, tb, db, _ in matched_pairs:
        tc = _bbox_center(_normalize_bbox(tb["bbox"], tmpl_w, tmpl_h))
        dc = _bbox_center(_normalize_bbox(db["bbox"], det_w, det_h))
        dxs.append(dc[0] - tc[0])
        dys.append(dc[1] - tc[1])

        tw = (tb["bbox"][2] - tb["bbox"][0]) / tmpl_w
        th = (tb["bbox"][3] - tb["bbox"][1]) / tmpl_h
        dw = (db["bbox"][2] - db["bbox"][0]) / det_w
        dh = (db["bbox"][3] - db["bbox"][1]) / det_h
        if tw > 0:
            sxs.append(dw / tw)
        if th > 0:
            sys_.append(dh / th)

    dx = float(np.median(dxs)) if dxs else 0.0
    dy = float(np.median(dys)) if dys else 0.0
    sx = float(np.median(sxs)) if sxs else 1.0
    sy = float(np.median(sys_)) if sys_ else 1.0

    return dx, dy, sx, sy


def _apply_affine_to_bbox(bbox_norm, tx, ty, sx, sy):
    """
    对归一化 bbox 应用仿射变换: new_coord = coord * scale + translate
    位置和尺寸都会被缩放。
    """
    return [
        bbox_norm[0] * sx + tx,
        bbox_norm[1] * sy + ty,
        bbox_norm[2] * sx + tx,
        bbox_norm[3] * sy + ty,
    ]


def _compute_table_bbox(boxes, img_w, img_h):
    """计算所有 cell 的外接大框（归一化坐标）"""
    if not boxes:
        return [0, 0, 1, 1]
    xs = []
    ys = []
    for b in boxes:
        bbox = b["bbox"]
        xs.extend([bbox[0], bbox[2]])
        ys.extend([bbox[1], bbox[3]])
    return [min(xs) / img_w, min(ys) / img_h,
            max(xs) / img_w, max(ys) / img_h]


def _align_by_table_bbox(tmpl_table, det_table):
    """
    用模板大框和检测大框算仿射变换: new = old * scale + translate
    返回 (tx, ty, sx, sy)
    """
    tc = _bbox_center(tmpl_table)
    dc = _bbox_center(det_table)

    tw = tmpl_table[2] - tmpl_table[0]
    th = tmpl_table[3] - tmpl_table[1]
    dw = det_table[2] - det_table[0]
    dh = det_table[3] - det_table[1]
    sx = dw / tw if tw > 0 else 1.0
    sy = dh / th if th > 0 else 1.0

    # new_center = old_center * scale + translate → translate = new_center - old_center * scale
    tx = dc[0] - tc[0] * sx
    ty = dc[1] - tc[1] * sy

    return tx, ty, sx, sy


def _compute_residual(matched_pairs, aligned_tmpl, det_norm):
    """
    计算已对齐模板坐标和检测坐标之间的残差仿射变换 (tx, ty, sx, sy)。
    new = old * scale + translate
    用中位数抗异常值。
    """
    # 先算缩放
    sxs, sys_ = [], []
    for ti, di, tb, db, iou in matched_pairs:
        an = aligned_tmpl[ti][0]
        dn = det_norm[di][0]
        aw = an[2] - an[0]
        ah = an[3] - an[1]
        dw = dn[2] - dn[0]
        dh = dn[3] - dn[1]
        if aw > 0:
            sxs.append(dw / aw)
        if ah > 0:
            sys_.append(dh / ah)

    rsx = float(np.median(sxs)) if sxs else 1.0
    rsy = float(np.median(sys_)) if sys_ else 1.0

    # 再算平移：tx = det_center - aligned_center * scale
    txs, tys = [], []
    for ti, di, tb, db, iou in matched_pairs:
        an = aligned_tmpl[ti][0]
        dn = det_norm[di][0]
        ac = _bbox_center(an)
        dc = _bbox_center(dn)
        txs.append(dc[0] - ac[0] * rsx)
        tys.append(dc[1] - ac[1] * rsy)

    rtx = float(np.median(txs)) if txs else 0.0
    rty = float(np.median(tys)) if tys else 0.0

    return rtx, rty, rsx, rsy


def match_cells(template_boxes, detected_boxes, tmpl_w, tmpl_h, det_w, det_h,
                iou_threshold=0.3):
    """
    三轮匹配：
    1. 大框对齐 → 粗��配
    2. 用匹配上的 cell 微调偏移/缩放
    3. 微调后精匹配
    返回 { template_box_id: (detected_box, iou) }
    """
    tmpl_norm = [(_normalize_bbox(b["bbox"], tmpl_w, tmpl_h), b)
                 for b in template_boxes]
    det_norm = [(_normalize_bbox(b["bbox"], det_w, det_h), b)
                for b in detected_boxes]

    # 第1轮：大框对齐（仿射: new = old * scale + translate）
    tmpl_table = _compute_table_bbox(template_boxes, tmpl_w, tmpl_h)
    det_table = _compute_table_bbox(detected_boxes, det_w, det_h)
    tx1, ty1, sx1, sy1 = _align_by_table_bbox(tmpl_table, det_table)
    logger.info(f"Round1 table-align: tx={tx1:.4f}, ty={ty1:.4f}, sx={sx1:.4f}, sy={sy1:.4f}")

    # 大框校正后粗匹配
    aligned_tmpl = [(_apply_affine_to_bbox(tn, tx1, ty1, sx1, sy1), tb)
                    for tn, tb in tmpl_norm]
    coarse_matches = _greedy_iou_match(aligned_tmpl, det_norm, max(0.1, iou_threshold - 0.1))

    if len(coarse_matches) < 3:
        final = _greedy_iou_match(aligned_tmpl, det_norm, iou_threshold)
        return {tb["id"]: (db, iou) for _, _, tb, db, iou in final}

    # 第2轮：用匹配上的 cell 微调残差（也是仿射）
    tx2, ty2, sx2, sy2 = _compute_residual(coarse_matches, aligned_tmpl, det_norm)
    logger.info(f"Round2 cell-refine: tx={tx2:.4f}, ty={ty2:.4f}, sx={sx2:.4f}, sy={sy2:.4f}")

    # 叠加: final = aligned * s2 + t2 = (orig * s1 + t1) * s2 + t2
    #      = orig * (s1*s2) + (t1*s2 + t2)
    refined_tmpl = [(_apply_affine_to_bbox(an, tx2, ty2, sx2, sy2), tb)
                    for an, tb in aligned_tmpl]

    # 第3轮：精匹配
    fine_matches = _greedy_iou_match(refined_tmpl, det_norm, iou_threshold)

    return {tb["id"]: (db, iou) for _, _, tb, db, iou in fine_matches}


# ==================== 第3.5步：用验证通过的 key 做锚点补救匹配 ====================

def rematch_with_verified_keys(template, matches, verified, detected_boxes,
                               tmpl_w, tmpl_h, det_w, det_h,
                               iou_threshold=0.3):
    """
    第4轮匹配：用内容验证通过的 key 框作为可靠锚点，
    重新估算偏移，对未匹配的模板框做补救匹配。

    返回更新后的 matches dict。
    """
    tmpl_box_map = {b["id"]: b for b in template["boxes"]}
    v_matches = verified["verified_matches"]

    # 收集验证通过的 key 锚点（空间 + 文本都对上了的）
    key_ids = set()
    for kv in template["relationships"].get("key_value_pairs", []):
        key_ids.add(kv["key_box_id"])
    for tg in template["relationships"].get("table_groups", []):
        for hcid in tg.get("header_cell_ids", []):
            key_ids.add(hcid)

    anchor_pairs = []  # [(tmpl_norm_bbox, det_norm_bbox)]
    for tmpl_id, info in v_matches.items():
        if not info["verified"]:
            continue
        if tmpl_id not in key_ids:
            continue
        if info["text_sim"] is not None and info["text_sim"] < 0.5:
            continue
        tb = tmpl_box_map.get(tmpl_id)
        db = info["det_box"]
        if tb and db:
            tn = _normalize_bbox(tb["bbox"], tmpl_w, tmpl_h)
            dn = _normalize_bbox(db["bbox"], det_w, det_h)
            anchor_pairs.append((tn, dn))

    if len(anchor_pairs) < 2:
        logger.info("Round4 key-anchor: too few anchors (%d), skip", len(anchor_pairs))
        return matches

    # 用锚点估算仿射变换: new = old * scale + translate
    sxs, sys_ = [], []
    for tn, dn in anchor_pairs:
        tw = tn[2] - tn[0]
        th = tn[3] - tn[1]
        dw = dn[2] - dn[0]
        dh = dn[3] - dn[1]
        if tw > 0:
            sxs.append(dw / tw)
        if th > 0:
            sys_.append(dh / th)

    asx = float(np.median(sxs)) if sxs else 1.0
    asy = float(np.median(sys_)) if sys_ else 1.0

    # translate = det_center - tmpl_center * scale
    txs, tys = [], []
    for tn, dn in anchor_pairs:
        tc = _bbox_center(tn)
        dc = _bbox_center(dn)
        txs.append(dc[0] - tc[0] * asx)
        tys.append(dc[1] - tc[1] * asy)

    atx = float(np.median(txs))
    aty = float(np.median(tys))
    logger.info(f"Round4 key-anchor: {len(anchor_pairs)} anchors, "
                f"tx={atx:.4f}, ty={aty:.4f}, sx={asx:.4f}, sy={asy:.4f}")

    # 找未匹配的模板框和检测框
    matched_tmpl_ids = set(matches.keys())
    matched_det_ids = set(id(db) for db, _ in matches.values())

    unmatched_tmpl = [b for b in template["boxes"] if b["id"] not in matched_tmpl_ids]
    unmatched_det = [b for b in detected_boxes
                     if id(b) not in matched_det_ids]

    if not unmatched_tmpl or not unmatched_det:
        return matches

    # 对未匹配的模板框应用锚点仿射，和未匹配检测框做 IoU 匹配
    um_tmpl_norm = [(_apply_affine_to_bbox(
        _normalize_bbox(b["bbox"], tmpl_w, tmpl_h), atx, aty, asx, asy), b)
        for b in unmatched_tmpl]
    um_det_norm = [(_normalize_bbox(b["bbox"], det_w, det_h), b)
                   for b in unmatched_det]

    new_matches = _greedy_iou_match(um_tmpl_norm, um_det_norm, iou_threshold)

    added = 0
    for _, _, tb, db, iou in new_matches:
        if tb["id"] not in matches:
            matches[tb["id"]] = (db, iou)
            added += 1

    logger.info(f"Round4 key-anchor: recovered {added} cells "
                f"(unmatched tmpl={len(unmatched_tmpl)}, det={len(unmatched_det)})")
    return matches


# ==================== 第4.5步：高匹配率 fallback ====================

def _bbox_area(bbox):
    return max(0, bbox[2] - bbox[0]) * max(0, bbox[3] - bbox[1])


def fallback_unmatched_by_template(template, matches, ocr_items,
                                   tmpl_w, tmpl_h, det_w, det_h,
                                   perfect_iou=0.9, area_ratio=0.7):
    """
    如果 IoU > perfect_iou 的匹配框面积占模板总面积 70%+，
    则认为布局几乎一致，未匹配框直接用模板位置（经仿射变换）提取 OCR 文本。
    """
    from server.services.detection_service import _is_inside

    tmpl_boxes = template["boxes"]
    tmpl_box_map = {b["id"]: b for b in tmpl_boxes}

    # 计算模板所有框的总面积
    total_area = sum(_bbox_area(b["bbox"]) for b in tmpl_boxes)
    if total_area <= 0:
        return matches

    # 计算 IoU > perfect_iou 的匹配框面积
    perfect_area = 0
    perfect_pairs = []  # (tmpl_norm, det_norm) for affine estimation
    for tmpl_id, (det_box, iou) in matches.items():
        tb = tmpl_box_map.get(tmpl_id)
        if not tb:
            continue
        if iou >= perfect_iou:
            perfect_area += _bbox_area(tb["bbox"])
            tn = _normalize_bbox(tb["bbox"], tmpl_w, tmpl_h)
            dn = _normalize_bbox(det_box["bbox"], det_w, det_h)
            perfect_pairs.append((tn, dn))

    ratio = perfect_area / total_area
    logger.info(f"Fallback check: perfect IoU>{perfect_iou} area ratio = {ratio:.2%} "
                f"({len(perfect_pairs)} boxes)")

    if ratio < area_ratio:
        logger.info("Fallback skipped: area ratio below threshold")
        return matches

    # 用完美匹配框估算仿射变换: det = tmpl * scale + translate
    if len(perfect_pairs) < 3:
        return matches

    sxs, sys_ = [], []
    for tn, dn in perfect_pairs:
        tw = tn[2] - tn[0]
        th = tn[3] - tn[1]
        dw = dn[2] - dn[0]
        dh = dn[3] - dn[1]
        if tw > 0:
            sxs.append(dw / tw)
        if th > 0:
            sys_.append(dh / th)
    sx = float(np.median(sxs))
    sy = float(np.median(sys_))

    txs, tys = [], []
    for tn, dn in perfect_pairs:
        tc = _bbox_center(tn)
        dc = _bbox_center(dn)
        txs.append(dc[0] - tc[0] * sx)
        tys.append(dc[1] - tc[1] * sy)
    tx = float(np.median(txs))
    ty = float(np.median(tys))

    logger.info(f"Fallback affine: tx={tx:.4f}, ty={ty:.4f}, sx={sx:.4f}, sy={sy:.4f}")

    # 对未匹配模板框，用仿射变换投影到检测图坐标，收集 OCR 文本
    matched_ids = set(matches.keys())
    added = 0
    for tb in tmpl_boxes:
        if tb["id"] in matched_ids:
            continue

        # 模板 bbox → 归一化 → 仿射变换 → 检测图像素坐标
        tn = _normalize_bbox(tb["bbox"], tmpl_w, tmpl_h)
        projected = _apply_affine_to_bbox(tn, tx, ty, sx, sy)
        proj_px = [
            projected[0] * det_w,
            projected[1] * det_h,
            projected[2] * det_w,
            projected[3] * det_h,
        ]

        # 在 OCR 结果中找落在这个区域内的文本
        region_texts = []
        for ocr_item in ocr_items:
            if _is_inside(ocr_item["bbox"], proj_px, threshold=0.5):
                region_texts.append(ocr_item)
        region_texts.sort(key=lambda t: (t["bbox"][1], t["bbox"][0]))
        text = " ".join(t["text"] for t in region_texts)
        avg_conf = (
            sum(t["confidence"] for t in region_texts) / len(region_texts)
            if region_texts else 0.0
        )

        # 创建合成检测框
        synthetic_box = {
            "id": f"fallback_{tb['id']}",
            "bbox": proj_px,
            "label": tb["label"],
            "text": text,
            "confidence": round(avg_conf, 4),
        }
        matches[tb["id"]] = (synthetic_box, 1.0)  # IoU=1.0 表示来自 fallback
        added += 1

    logger.info(f"Fallback: filled {added} unmatched boxes by template position")
    return matches


# ==================== 第4步：内容验证 ====================

def _text_similarity(a: str, b: str) -> float:
    """两个字符串的相似度 (0~1)，去空格后比较"""
    a = a.replace(" ", "").strip()
    b = b.replace(" ", "").strip()
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    return SequenceMatcher(None, a, b).ratio()


def verify_matches(template: dict, matches: dict) -> dict:
    """
    对每个匹配的 cell 做内容验证：
    - key 框：模板 key 文字 vs 检测 key 文字 → 应该高度相似
    - value 框：不验证文字内容（不同表格内容本来就不同）

    返回 {
        "verified_matches": { tmpl_id: {det_box, iou, text_sim, verified} },
        "key_verify_rate": float,  # key 框文字验证通过率
        "details": [...]           # 逐个验证详情
    }
    """
    tmpl_box_map = {b["id"]: b for b in template["boxes"]}
    key_ids = set()
    for kv in template["relationships"].get("key_value_pairs", []):
        key_ids.add(kv["key_box_id"])
    for tg in template["relationships"].get("table_groups", []):
        for hcid in tg.get("header_cell_ids", []):
            key_ids.add(hcid)

    verified = {}
    details = []
    key_total = 0
    key_pass = 0

    for tmpl_id, (det_box, iou) in matches.items():
        tmpl_box = tmpl_box_map.get(tmpl_id, {})
        is_key = tmpl_id in key_ids
        tmpl_text = tmpl_box.get("text", "")
        det_text = det_box.get("text", "")

        if is_key and tmpl_text.strip():
            sim = _text_similarity(tmpl_text, det_text)
            key_total += 1
            passed = sim >= 0.5
            if passed:
                key_pass += 1
        else:
            sim = None
            passed = True  # value 框不验证

        verified[tmpl_id] = {
            "det_box": det_box,
            "iou": iou,
            "text_sim": sim,
            "verified": passed,
        }
        details.append({
            "tmpl_id": tmpl_id,
            "is_key": is_key,
            "tmpl_text": tmpl_text,
            "det_text": det_text,
            "iou": round(iou, 4),
            "text_sim": round(sim, 4) if sim is not None else None,
            "verified": passed,
        })

    key_verify_rate = key_pass / key_total if key_total > 0 else 1.0

    return {
        "verified_matches": verified,
        "key_verify_rate": round(key_verify_rate, 4),
        "key_total": key_total,
        "key_pass": key_pass,
        "details": details,
    }


# ==================== 结构化提取 ====================

def _extract_structured(template: dict, verified: dict) -> dict:
    """根据模板 relationships + 验证后的匹配，提取 KV 和表格"""
    tmpl_boxes = template["boxes"]
    tmpl_rels = template["relationships"]
    tmpl_box_map = {b["id"]: b for b in tmpl_boxes}
    v_matches = verified["verified_matches"]

    # KV（跳过空白 value）
    key_values = {}
    for kv in tmpl_rels.get("key_value_pairs", []):
        key_id = kv["key_box_id"]
        key_box = tmpl_box_map.get(key_id, {})
        key_name = key_box.get("text", key_id).replace(" ", "").strip() or key_id

        values = []
        for vid in kv["value_box_ids"]:
            if vid in v_matches and v_matches[vid]["verified"]:
                text = v_matches[vid]["det_box"].get("text", "").strip()
                if text:
                    values.append(text)
            else:
                values.append("[未匹配]")
        value_str = " ".join(values)
        if value_str and value_str != "[未匹配]":
            key_values[key_name] = value_str

    # Table Groups（表名由嵌套 key 提供，这里用 tg.id 作为默认名）
    table_groups = {}
    for tg in tmpl_rels.get("table_groups", []):
        group_name = tg["id"]

        col_names = []
        for hcid in tg.get("header_cell_ids", []):
            hc = tmpl_box_map.get(hcid, {})
            col_names.append(hc.get("text", "").replace(" ", "").strip() or hcid)

        rows_data = []
        for row in tg.get("rows", []):
            row_dict = {}
            for ci, cid in enumerate(row.get("cell_ids", [])):
                col = col_names[ci] if ci < len(col_names) else f"col_{ci}"
                if cid in v_matches and v_matches[cid]["verified"]:
                    text = v_matches[cid]["det_box"].get("text", "").strip()
                    if text:
                        row_dict[col] = text
                else:
                    row_dict[col] = "[未匹配]"
            # 跳过全空行
            if any(v and v != "[未匹配]" for v in row_dict.values()):
                rows_data.append(row_dict)
        if rows_data:
            table_groups[group_name] = rows_data

    # Nested values
    nested_values = {}
    for nv in tmpl_rels.get("nested_values", []):
        nest_key_id = nv["key_box_id"]
        nest_key_box = tmpl_box_map.get(nest_key_id, {})
        nest_name = nest_key_box.get("text", nest_key_id).replace(" ", "").strip() or nest_key_id

        nest_dict = {}

        # 提取包含的 KV 对
        included_kv_ids = set(nv.get("included_kv_ids", []))
        if included_kv_ids:
            nest_kv = {}
            for kv in tmpl_rels.get("key_value_pairs", []):
                if kv["id"] not in included_kv_ids:
                    continue
                kv_key_id = kv["key_box_id"]
                kv_key_box = tmpl_box_map.get(kv_key_id, {})
                kv_name = kv_key_box.get("text", kv_key_id).replace(" ", "").strip() or kv_key_id
                values = []
                for vid in kv["value_box_ids"]:
                    if vid in v_matches and v_matches[vid]["verified"]:
                        text = v_matches[vid]["det_box"].get("text", "").strip()
                        if text:
                            values.append(text)
                    else:
                        values.append("[未匹配]")
                value_str = " ".join(values)
                if value_str and value_str != "[未匹配]":
                    nest_kv[kv_name] = value_str
            if nest_kv:
                nest_dict["key_values"] = nest_kv

        # 提取包含的表格组
        included_tg_ids = set(nv.get("included_tg_ids", []))
        if included_tg_ids:
            nest_tg = {}
            for tg in tmpl_rels.get("table_groups", []):
                if tg["id"] not in included_tg_ids:
                    continue
                tg_name = tg["id"]

                col_names = []
                for hcid in tg.get("header_cell_ids", []):
                    hc = tmpl_box_map.get(hcid, {})
                    col_names.append(hc.get("text", "").replace(" ", "").strip() or hcid)

                rows_data = []
                for row in tg.get("rows", []):
                    row_dict = {}
                    for ci, cid in enumerate(row.get("cell_ids", [])):
                        col = col_names[ci] if ci < len(col_names) else f"col_{ci}"
                        if cid in v_matches and v_matches[cid]["verified"]:
                            text = v_matches[cid]["det_box"].get("text", "").strip()
                            if text:
                                row_dict[col] = text
                        else:
                            row_dict[col] = "[未匹配]"
                    if any(v and v != "[未匹配]" for v in row_dict.values()):
                        rows_data.append(row_dict)
                if rows_data:
                    nest_tg[tg_name] = rows_data
            if nest_tg:
                nest_dict["table_groups"] = nest_tg

        # 提取 standalone cell（在 selected_box_ids 中但不属于任何 KV/TG）
        selected_ids = set(nv.get("selected_box_ids", []))
        kv_cell_ids = set()
        for kv in tmpl_rels.get("key_value_pairs", []):
            if kv["id"] in included_kv_ids:
                kv_cell_ids.add(kv["key_box_id"])
                kv_cell_ids.update(kv["value_box_ids"])
        tg_cell_ids = set()
        for tg in tmpl_rels.get("table_groups", []):
            if tg["id"] in included_tg_ids:
                tg_cell_ids.update(tg.get("header_cell_ids", []))
                for row in tg.get("rows", []):
                    tg_cell_ids.update(row.get("cell_ids", []))
        standalone_ids = selected_ids - kv_cell_ids - tg_cell_ids
        if standalone_ids:
            standalone_items = {}
            for sid in standalone_ids:
                if sid in v_matches and v_matches[sid]["verified"]:
                    text = v_matches[sid]["det_box"].get("text", "").strip()
                    if text:
                        s_box = tmpl_box_map.get(sid, {})
                        s_name = s_box.get("text", sid).replace(" ", "").strip() or sid
                        standalone_items[s_name] = text
            if standalone_items:
                nest_dict["standalone"] = standalone_items

        if nest_dict:
            nested_values[nest_name] = nest_dict

    total = len(tmpl_boxes)
    matched = len(v_matches)
    return {
        "key_values": key_values,
        "table_groups": table_groups,
        "nested_values": nested_values,
        "match_rate": round(matched / total, 4) if total else 0.0,
        "matched_cells": matched,
        "total_template_cells": total,
        "key_verify_rate": verified["key_verify_rate"],
        "key_verified": f"{verified['key_pass']}/{verified['key_total']}",
    }


# ==================== 结构化输出（干净 JSON）====================

def generate_structured_output(template: dict, extracted: dict) -> dict:
    """
    根据模板的关系定义，生成只含结构化信息的干净 JSON。
    - 所有 KV 对的 key 名 → 值（无值则 None）
    - 嵌套关系 → 嵌套字典（内含 KV、表格、standalone）
    - 表格组 → 列表（不在嵌套内的独立表格）
    - standalone cell → 独立字段
    空值统一填 None。
    """
    tmpl_rels = template["relationships"]
    tmpl_box_map = {b["id"]: b for b in template["boxes"]}
    ext_kv = extracted.get("key_values", {})
    ext_tg = extracted.get("table_groups", {})
    ext_nv = extracted.get("nested_values", {})

    result = {}

    # 收集被嵌套包含的 KV/TG/standalone id，避免重复输出
    nested_kv_ids = set()
    nested_tg_ids = set()
    nested_standalone_ids = set()
    for nv in tmpl_rels.get("nested_values", []):
        nested_kv_ids.update(nv.get("included_kv_ids", []))
        nested_tg_ids.update(nv.get("included_tg_ids", []))
        # standalone = selected_box_ids 中不属于任何 KV/TG 的 cell
        selected = set(nv.get("selected_box_ids", []))
        kv_cells = set()
        for kv in tmpl_rels.get("key_value_pairs", []):
            if kv["id"] in nested_kv_ids:
                kv_cells.add(kv["key_box_id"])
                kv_cells.update(kv["value_box_ids"])
        tg_cells = set()
        for tg in tmpl_rels.get("table_groups", []):
            if tg["id"] in nested_tg_ids:
                tg_cells.update(tg.get("header_cell_ids", []))
                for row in tg.get("rows", []):
                    tg_cells.update(row.get("cell_ids", []))
        nested_standalone_ids.update(selected - kv_cells - tg_cells)

    # 1) 顶层 KV 对（不在嵌套内的）
    for kv in tmpl_rels.get("key_value_pairs", []):
        if kv["id"] in nested_kv_ids:
            continue
        key_box = tmpl_box_map.get(kv["key_box_id"], {})
        key_name = key_box.get("text", "").replace(" ", "").strip() or kv["key_box_id"]
        result[key_name] = ext_kv.get(key_name) or None

    # 2) 顶层表格组（不在嵌套内的）
    for tg in tmpl_rels.get("table_groups", []):
        if tg["id"] in nested_tg_ids:
            continue
        tg_data = ext_tg.get(tg["id"])
        if tg_data:
            result[tg["id"]] = tg_data
        else:
            # 用模板列头生成空结构
            col_names = []
            for hcid in tg.get("header_cell_ids", []):
                hc = tmpl_box_map.get(hcid, {})
                col_names.append(hc.get("text", "").replace(" ", "").strip() or hcid)
            result[tg["id"]] = None

    # 3) 嵌套关系
    for nv in tmpl_rels.get("nested_values", []):
        nest_key_box = tmpl_box_map.get(nv["key_box_id"], {})
        nest_name = nest_key_box.get("text", "").replace(" ", "").strip() or nv["key_box_id"]
        ext_nest = ext_nv.get(nest_name)

        if not ext_nest:
            result[nest_name] = None
            continue

        nest_out = {}

        # 嵌套内的 KV
        for kv in tmpl_rels.get("key_value_pairs", []):
            if kv["id"] not in set(nv.get("included_kv_ids", [])):
                continue
            kv_key_box = tmpl_box_map.get(kv["key_box_id"], {})
            kv_name = kv_key_box.get("text", "").replace(" ", "").strip() or kv["key_box_id"]
            nest_kv_data = ext_nest.get("key_values", {})
            nest_out[kv_name] = nest_kv_data.get(kv_name) or None

        # 嵌套内的表格组
        for tg in tmpl_rels.get("table_groups", []):
            if tg["id"] not in set(nv.get("included_tg_ids", [])):
                continue
            nest_tg_data = ext_nest.get("table_groups", {})
            nest_out[tg["id"]] = nest_tg_data.get(tg["id"]) or None

        # 嵌套内的 standalone
        selected = set(nv.get("selected_box_ids", []))
        kv_cells = set()
        for kv in tmpl_rels.get("key_value_pairs", []):
            if kv["id"] in set(nv.get("included_kv_ids", [])):
                kv_cells.add(kv["key_box_id"])
                kv_cells.update(kv["value_box_ids"])
        tg_cells = set()
        for tg in tmpl_rels.get("table_groups", []):
            if tg["id"] in set(nv.get("included_tg_ids", [])):
                tg_cells.update(tg.get("header_cell_ids", []))
                for row in tg.get("rows", []):
                    tg_cells.update(row.get("cell_ids", []))
        standalone_ids = selected - kv_cells - tg_cells
        standalone_ext = ext_nest.get("standalone", {})
        for sid in standalone_ids:
            s_box = tmpl_box_map.get(sid, {})
            s_name = s_box.get("text", "").replace(" ", "").strip() or sid
            nest_out[s_name] = standalone_ext.get(s_name) or None

        result[nest_name] = nest_out if nest_out else None

    # 4) 顶层 standalone cell（不在任何关系中的 cell）
    all_rel_ids = set()
    for kv in tmpl_rels.get("key_value_pairs", []):
        all_rel_ids.add(kv["key_box_id"])
        all_rel_ids.update(kv["value_box_ids"])
    for tg in tmpl_rels.get("table_groups", []):
        all_rel_ids.update(tg.get("header_cell_ids", []))
        for row in tg.get("rows", []):
            all_rel_ids.update(row.get("cell_ids", []))
    for nv in tmpl_rels.get("nested_values", []):
        all_rel_ids.add(nv["key_box_id"])
        all_rel_ids.update(nv.get("selected_box_ids", []))

    for box in template["boxes"]:
        if box["id"] in all_rel_ids:
            continue
        box_name = box.get("text", "").replace(" ", "").strip() or box["id"]
        # 从提取结果的 verification_details 中找值
        result[box_name] = None

    return result


# ==================== 图像增强（鲁棒性测试用）====================

def augment_image(img: np.ndarray, params: dict) -> np.ndarray:
    """对图像施加噪声 + 旋转 + 平移 + 缩放"""
    h, w = img.shape[:2]

    scale = params.get("scale", 1.0)
    if abs(scale - 1.0) > 0.001:
        new_w, new_h = int(w * scale), int(h * scale)
        img = cv2.resize(img, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
        if scale > 1.0:
            cx, cy = new_w // 2, new_h // 2
            img = img[cy - h // 2:cy - h // 2 + h, cx - w // 2:cx - w // 2 + w]
        else:
            canvas = np.full((h, w, 3), 255, dtype=np.uint8)
            y0, x0 = (h - new_h) // 2, (w - new_w) // 2
            canvas[y0:y0 + new_h, x0:x0 + new_w] = img
            img = canvas

    rot = params.get("rotate_deg", 0.0)
    tx = params.get("translate_x", 0.0)
    ty = params.get("translate_y", 0.0)
    if abs(rot) > 0.01 or abs(tx) > 0.01 or abs(ty) > 0.01:
        M = cv2.getRotationMatrix2D((w / 2, h / 2), rot, 1.0)
        M[0, 2] += tx
        M[1, 2] += ty
        img = cv2.warpAffine(img, M, (w, h),
                             borderMode=cv2.BORDER_CONSTANT,
                             borderValue=(255, 255, 255))

    sigma = params.get("noise_sigma", 0.0)
    if sigma > 0:
        noise = np.random.normal(0, sigma, img.shape).astype(np.float32)
        img = np.clip(img.astype(np.float32) + noise, 0, 255).astype(np.uint8)

    return img


# ==================== 主入口 ====================

def extract_single(template_name: str, image_file: str,
                   iou_threshold: float = 0.3,
                   augmentation: dict | None = None) -> dict:
    """
    完整提取流程：
    1. 读取图片（可选增强）
    2. 倾斜校正
    3. 检测 cell + OCR
    4. IoU 空间匹配
    5. 内容验证（key 框文字相似度）
    6. 结构化提取
    """
    template = get_template(template_name)
    tmpl_w = template["image_width"]
    tmpl_h = template["image_height"]

    image_path = str(IMAGE_DIR / image_file)
    img = cv2.imread(image_path)
    if img is None:
        raise FileNotFoundError(f"Cannot read image: {image_file}")

    # 可选增强（鲁棒性测试）
    if augmentation and any(
        abs(augmentation.get(k, 0)) > 0.001
        for k in ["noise_sigma", "rotate_deg", "translate_x", "translate_y"]
    ) or (augmentation and abs(augmentation.get("scale", 1.0) - 1.0) > 0.001):
        img = augment_image(img, augmentation)

    # 第1步：倾斜校正
    img, deskew_angle = deskew(img)

    # 第2步：检测 cell + OCR
    det = _detect_on_array(img)
    det_boxes = det["boxes"]
    det_w, det_h = det["image_width"], det["image_height"]

    # 第3步：空间匹配（三轮）
    matches = match_cells(template["boxes"], det_boxes,
                          tmpl_w, tmpl_h, det_w, det_h, iou_threshold)

    # 第4步：内容验证
    verified = verify_matches(template, matches)

    # 第4.5步：用验证通过的 key 做锚点，补救未匹配框
    matches = rematch_with_verified_keys(
        template, matches, verified, det_boxes,
        tmpl_w, tmpl_h, det_w, det_h, iou_threshold)

    # 第4.6步：高匹配率 fallback — 用模板位置补全未匹配框
    matches = fallback_unmatched_by_template(
        template, matches, det.get("ocr_items", []),
        tmpl_w, tmpl_h, det_w, det_h)

    # 重新验证（包含补救 + fallback 的框）
    verified = verify_matches(template, matches)

    # 第5步：结构化提取
    structured = _extract_structured(template, verified)

    # 第6步：生成干净的结构化 JSON
    structured_output = generate_structured_output(template, structured)
    structured_path = EXTRACTION_DIR / f"{template_name}_structured.json"
    with open(structured_path, "w", encoding="utf-8") as f:
        json.dump(structured_output, f, ensure_ascii=False, indent=2)

    # 保存完整结果
    full_result = {
        "image_file": image_file,
        "template_name": template_name,
        "deskew_angle": round(deskew_angle, 2),
        "verification_details": verified["details"],
        **structured,
    }
    result_path = EXTRACTION_DIR / f"{template_name}_result.json"
    with open(result_path, "w", encoding="utf-8") as f:
        json.dump(full_result, f, ensure_ascii=False, indent=2)

    return full_result


def extract_batch(pages: list[dict], iou_threshold: float = 0.3,
                  augmentation: dict | None = None) -> dict:
    """批量提取：每页指定模板。"""
    results = []
    for i, page in enumerate(pages):
        try:
            r = extract_single(
                template_name=page["template_name"],
                image_file=page["image_file"],
                iou_threshold=iou_threshold,
                augmentation=augmentation,
            )
            r["page_index"] = i
            results.append(r)
        except Exception as e:
            logger.error(f"Page {i} extraction failed: {e}")
            results.append({
                "page_index": i,
                "image_file": page["image_file"],
                "template_name": page["template_name"],
                "error": str(e),
                "key_values": {},
                "table_groups": {},
                "match_rate": 0.0,
                "matched_cells": 0,
                "total_template_cells": 0,
                "key_verify_rate": 0.0,
                "key_verified": "0/0",
            })

    output = {"pages": results}
    result_name = f"batch_{results[0]['image_file'].split('_')[0]}" if results else "batch"
    result_path = EXTRACTION_DIR / f"{result_name}.json"
    with open(result_path, "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)

    return output
