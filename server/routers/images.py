"""图片和 PDF 相关路由"""
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from server.config import PDF_DIR, IMAGE_DIR
from server.models.schemas import PDFConvertRequest
from server.services.pdf_service import convert_pdf_to_images

router = APIRouter(prefix="/api", tags=["images"])


@router.get("/pdfs")
def list_pdfs():
    """列出所有可用 PDF"""
    files = sorted(f.name for f in PDF_DIR.glob("*.pdf"))
    return {"pdfs": files}


@router.post("/pdf/convert")
def convert_pdf(req: PDFConvertRequest):
    """PDF 转图片"""
    try:
        results = convert_pdf_to_images(req.filename)
        return {"status": "ok", "pages": results}
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/images")
def list_images():
    """列出所有图片"""
    files = sorted(f.name for f in IMAGE_DIR.iterdir()
                   if f.suffix.lower() in (".png", ".jpg", ".jpeg"))
    return {"images": files}


@router.get("/images/{filename}")
def get_image(filename: str):
    """获取图片文件"""
    path = IMAGE_DIR / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail="Image not found")
    return FileResponse(str(path), media_type="image/png")
