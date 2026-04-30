"""PDF 转图片服务 (PyMuPDF)"""
from pathlib import Path

import fitz  # PyMuPDF

from server.config import PDF_DIR, IMAGE_DIR, PDF_DPI


def convert_pdf_to_images(filename: str) -> list[dict]:
    """将 PDF 文件转为页面图片，返回图片信息列表"""
    pdf_path = PDF_DIR / filename
    if not pdf_path.exists():
        raise FileNotFoundError(f"PDF not found: {filename}")

    doc = fitz.open(str(pdf_path))
    results = []
    stem = pdf_path.stem

    for page_idx in range(len(doc)):
        page = doc[page_idx]
        # 用 DPI 计算缩放因子
        zoom = PDF_DPI / 72.0
        mat = fitz.Matrix(zoom, zoom)
        pix = page.get_pixmap(matrix=mat)

        image_name = f"{stem}_page_{page_idx}.png"
        image_path = IMAGE_DIR / image_name
        pix.save(str(image_path))

        results.append({
            "page_index": page_idx,
            "image_file": image_name,
            "width": pix.width,
            "height": pix.height,
        })

    doc.close()
    return results
