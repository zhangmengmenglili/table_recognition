"""FastAPI 入口"""
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from server.config import BASE_DIR
from server.routers import images, annotations, detection, extraction

app = FastAPI(title="表格标注工具")

# 注册路由
app.include_router(images.router)
app.include_router(annotations.router)
app.include_router(detection.router)
app.include_router(extraction.router)

# 静态文件 - 前端
app.mount("/", StaticFiles(directory=str(BASE_DIR / "frontend"), html=True), name="frontend")
