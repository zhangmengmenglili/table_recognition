"""检测相关路由"""
from fastapi import APIRouter, HTTPException

from server.models.schemas import DetectionRequest
from server.services.detection_service import run_detection

router = APIRouter(prefix="/api", tags=["detection"])


@router.post("/detection/run")
def detect(req: DetectionRequest):
    """运行表格 cell 检测 + 自动 KV 配对"""
    try:
        result = run_detection(req.image_file)
        return {"status": "ok", **result}
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
