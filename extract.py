#!/usr/bin/env python3
"""
批量提取脚本：用模板对整个目录的表格图片做结构化提取。

用法:
    python extract.py <template_file> <images_dir> [--output_dir OUTPUT_DIR] [--iou 0.3]

示例:
    python extract.py data/templates/副研究员_page_0.json ./scanned_tables/
    python extract.py data/templates/副研究员_page_0.json ./scanned_tables/ --output_dir ./results/

说明:
    - template_file: 模板 JSON 文件路径（通过 Web 界面标注后导出）
    - images_dir: 包含待提取表格图片的目录（支持 .png/.jpg/.jpeg）
    - output_dir: 输出目录，默认为 images_dir 下的 output/ 子目录
    - 每张图片生成两个文件：
        *_result.json    完整提取结果（含匹配详情）
        *_structured.json 干净的结构化数据（空值为 null）
"""
import argparse
import json
import logging
import os
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np

# 将项目根目录加入 path
ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from server.services.extraction_service import (
    deskew, _detect_on_array, match_cells, verify_matches,
    rematch_with_verified_keys, fallback_unmatched_by_template,
    _extract_structured, generate_structured_output,
)

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger(__name__)

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".bmp", ".tiff", ".tif"}


def load_template(template_path: str) -> dict:
    with open(template_path, "r", encoding="utf-8") as f:
        return json.load(f)


def extract_one(template: dict, image_path: str, iou_threshold: float = 0.3) -> dict:
    """对单张图片执行完整提取流程，返回 (full_result, structured_output)"""
    tmpl_w = template["image_width"]
    tmpl_h = template["image_height"]

    img = cv2.imread(image_path)
    if img is None:
        raise FileNotFoundError(f"无法读取图片: {image_path}")

    # 倾斜校正
    img, deskew_angle = deskew(img)

    # 检测 cell + OCR
    det = _detect_on_array(img)
    det_boxes = det["boxes"]
    det_w, det_h = det["image_width"], det["image_height"]
    ocr_items = det.get("ocr_items", [])

    # 4 轮匹配
    matches = match_cells(template["boxes"], det_boxes,
                          tmpl_w, tmpl_h, det_w, det_h, iou_threshold)

    verified = verify_matches(template, matches)

    matches = rematch_with_verified_keys(
        template, matches, verified, det_boxes,
        tmpl_w, tmpl_h, det_w, det_h, iou_threshold)

    matches = fallback_unmatched_by_template(
        template, matches, ocr_items,
        tmpl_w, tmpl_h, det_w, det_h)

    verified = verify_matches(template, matches)

    # 结构化提取
    structured = _extract_structured(template, verified)
    structured_output = generate_structured_output(template, structured)

    full_result = {
        "image_file": os.path.basename(image_path),
        "template_name": template.get("template_name", ""),
        "deskew_angle": round(deskew_angle, 2),
        "verification_details": verified["details"],
        **structured,
    }

    return full_result, structured_output


def main():
    parser = argparse.ArgumentParser(
        description="批量表格结构化提取",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument("template_file", help="模板 JSON 文件路径")
    parser.add_argument("images_dir", help="待提取图片目录")
    parser.add_argument("--output_dir", default=None, help="输出目录（默认: images_dir/output/）")
    parser.add_argument("--iou", type=float, default=0.3, help="IoU 匹配阈值（默认 0.3）")
    args = parser.parse_args()

    # 校验输入
    template_path = Path(args.template_file)
    images_dir = Path(args.images_dir)

    if not template_path.exists():
        print(f"错误: 模板文件不存在: {template_path}")
        sys.exit(1)
    if not images_dir.is_dir():
        print(f"错误: 图片目录不存在: {images_dir}")
        sys.exit(1)

    # 输出目录
    output_dir = Path(args.output_dir) if args.output_dir else images_dir / "output"
    output_dir.mkdir(parents=True, exist_ok=True)

    # 加载模板
    template = load_template(str(template_path))
    logger.info(f"模板: {template.get('template_name', template_path.stem)}, "
                f"{len(template['boxes'])} 个框")

    # 扫描图片
    image_files = sorted(
        f for f in images_dir.iterdir()
        if f.is_file() and f.suffix.lower() in IMAGE_EXTS
    )
    if not image_files:
        print(f"错误: {images_dir} 中没有找到图片文件")
        sys.exit(1)

    logger.info(f"找到 {len(image_files)} 张图片，开始提取...")

    # 汇总
    summary = []
    success = 0
    fail = 0

    for i, img_path in enumerate(image_files, 1):
        stem = img_path.stem
        logger.info(f"[{i}/{len(image_files)}] {img_path.name}")

        try:
            full_result, structured = extract_one(template, str(img_path), args.iou)

            # 保存结果
            result_path = output_dir / f"{stem}_result.json"
            with open(result_path, "w", encoding="utf-8") as f:
                json.dump(full_result, f, ensure_ascii=False, indent=2)

            structured_path = output_dir / f"{stem}_structured.json"
            with open(structured_path, "w", encoding="utf-8") as f:
                json.dump(structured, f, ensure_ascii=False, indent=2)

            mr = full_result.get("match_rate", 0)
            kv = full_result.get("key_verified", "?/?")
            logger.info(f"  -> 匹配率: {mr:.0%}, Key验证: {kv}")
            summary.append({"file": img_path.name, "match_rate": mr, "key_verified": kv, "status": "ok"})
            success += 1

        except Exception as e:
            logger.error(f"  -> 失败: {e}")
            summary.append({"file": img_path.name, "status": "error", "error": str(e)})
            fail += 1

    # 保存汇总
    summary_path = output_dir / "_summary.json"
    with open(summary_path, "w", encoding="utf-8") as f:
        json.dump({
            "template": str(template_path),
            "total": len(image_files),
            "success": success,
            "fail": fail,
            "results": summary,
        }, f, ensure_ascii=False, indent=2)

    print(f"\n完成: {success} 成功, {fail} 失败")
    print(f"结果保存在: {output_dir}/")


if __name__ == "__main__":
    main()
