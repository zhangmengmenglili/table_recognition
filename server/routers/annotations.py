"""标注数据路由"""
import json
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException

from server.config import ANNOTATION_DIR
from server.models.schemas import AnnotationSchema

router = APIRouter(prefix="/api", tags=["annotations"])


def _annotation_path(image_name: str) -> Path:
    stem = Path(image_name).stem
    return ANNOTATION_DIR / f"{stem}.json"


@router.get("/annotations/{image_name}")
def get_annotation(image_name: str):
    """加载标注"""
    path = _annotation_path(image_name)
    if not path.exists():
        # 返回空标注
        return AnnotationSchema(image_file=image_name).model_dump()
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


@router.put("/annotations/{image_name}")
def save_annotation(image_name: str, data: AnnotationSchema):
    """保存标注"""
    path = _annotation_path(image_name)
    data.metadata.updated_at = datetime.now().isoformat()
    if not data.metadata.created_at:
        data.metadata.created_at = data.metadata.updated_at
    data.image_file = image_name
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data.model_dump(), f, ensure_ascii=False, indent=2)
    return {"status": "ok"}
