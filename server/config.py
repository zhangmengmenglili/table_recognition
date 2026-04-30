"""配置文件"""
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
PDF_DIR = DATA_DIR / "pdfs"
IMAGE_DIR = DATA_DIR / "images"
ANNOTATION_DIR = DATA_DIR / "annotations"
DETECTION_DIR = DATA_DIR / "detections"
TEMPLATE_DIR = DATA_DIR / "templates"
EXTRACTION_DIR = DATA_DIR / "extractions"

# PDF 转图片 DPI
PDF_DPI = 300

# 确保目录存在
for d in [PDF_DIR, IMAGE_DIR, ANNOTATION_DIR, DETECTION_DIR, TEMPLATE_DIR, EXTRACTION_DIR]:
    d.mkdir(parents=True, exist_ok=True)
