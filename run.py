#!/usr/bin/env python3
"""启动脚本 - 表格标注工具"""
import uvicorn

if __name__ == "__main__":
    uvicorn.run(
        "server.main:app",
        host="0.0.0.0",
        port=8000,
        reload=True,
    )
