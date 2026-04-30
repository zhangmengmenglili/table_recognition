"""模板 CRUD + 结构化提取 API"""
from fastapi import APIRouter, HTTPException

from server.models.schemas import (
    TemplateSaveRequest, ExtractionRequest, BatchExtractionRequest,
)
from server.services import extraction_service

router = APIRouter(prefix="/api", tags=["extraction"])


# ==================== 模板 CRUD ====================

@router.post("/templates/save")
async def save_template(req: TemplateSaveRequest):
    data = {
        "template_name": req.template_name,
        "image_file": req.image_file,
        "image_width": req.image_width,
        "image_height": req.image_height,
        "boxes": [b.model_dump() for b in req.boxes],
        "relationships": req.relationships.model_dump(),
    }
    extraction_service.save_template(req.template_name, data)
    return {"status": "ok", "template_name": req.template_name}


@router.get("/templates")
async def list_templates():
    return {"templates": extraction_service.list_templates()}


@router.get("/templates/{name}")
async def get_template(name: str):
    try:
        return extraction_service.get_template(name)
    except FileNotFoundError:
        raise HTTPException(404, f"Template not found: {name}")


@router.delete("/templates/{name}")
async def delete_template(name: str):
    extraction_service.delete_template(name)
    return {"status": "ok"}


# ==================== 提取 ====================

@router.post("/extraction/run")
async def run_extraction(req: ExtractionRequest):
    """单页提取"""
    try:
        aug = req.augmentation.model_dump() if req.augmentation else None
        result = extraction_service.extract_single(
            template_name=req.template_name,
            image_file=req.image_file,
            iou_threshold=req.iou_threshold,
            augmentation=aug,
        )
        return result
    except FileNotFoundError as e:
        raise HTTPException(404, str(e))
    except Exception as e:
        raise HTTPException(500, f"提取失败: {e}")


@router.post("/extraction/batch")
async def run_batch_extraction(req: BatchExtractionRequest):
    """批量提取：多页各自指定模板"""
    try:
        aug = req.augmentation.model_dump() if req.augmentation else None
        pages = [p.model_dump() for p in req.pages]
        result = extraction_service.extract_batch(
            pages=pages,
            iou_threshold=req.iou_threshold,
            augmentation=aug,
        )
        return result
    except FileNotFoundError as e:
        raise HTTPException(404, str(e))
    except Exception as e:
        raise HTTPException(500, f"批量提取失败: {e}")
