"""Pydantic 数据模型"""
from typing import Optional
from pydantic import BaseModel


class BoxSchema(BaseModel):
    id: str
    bbox: list[float]  # [x1, y1, x2, y2]
    label: str = "standalone"  # key|value|header_cell|row_value|standalone
    text: str = ""
    confidence: float = 1.0
    manual: bool = True


class KeyValuePair(BaseModel):
    id: str
    key_box_id: str
    value_box_ids: list[str]


class TableRow(BaseModel):
    row_index: int
    cell_ids: list[str]


class TableGroup(BaseModel):
    id: str
    header_cell_ids: list[str]
    rows: list[TableRow]


class NestedValue(BaseModel):
    id: str
    key_box_id: str
    selected_box_ids: list[str] = []
    included_kv_ids: list[str] = []
    included_tg_ids: list[str] = []


class Relationships(BaseModel):
    key_value_pairs: list[KeyValuePair] = []
    table_groups: list[TableGroup] = []
    nested_values: list[NestedValue] = []


class Metadata(BaseModel):
    created_at: str = ""
    updated_at: str = ""
    status: str = "in_progress"


class AnnotationSchema(BaseModel):
    version: str = "1.0"
    source_file: str = ""
    page_index: int = 0
    image_file: str = ""
    image_width: int = 0
    image_height: int = 0
    boxes: list[BoxSchema] = []
    relationships: Relationships = Relationships()
    metadata: Metadata = Metadata()


class PDFConvertRequest(BaseModel):
    filename: str


class DetectionRequest(BaseModel):
    image_file: str


# ========== 模板 & 提取 ==========

class TemplateSaveRequest(BaseModel):
    template_name: str
    image_file: str  # 来源图片
    image_width: int
    image_height: int
    boxes: list[BoxSchema]
    relationships: Relationships


class AugmentationParams(BaseModel):
    """图像增强参数（鲁棒性测试用）"""
    noise_sigma: float = 0.0
    rotate_deg: float = 0.0
    translate_x: float = 0.0
    translate_y: float = 0.0
    scale: float = 1.0


class PageTemplateAssignment(BaseModel):
    """单页的模板分配"""
    image_file: str
    template_name: str


class ExtractionRequest(BaseModel):
    """单页提取请求"""
    template_name: str
    image_file: str
    iou_threshold: float = 0.3
    augmentation: Optional[AugmentationParams] = None  # None = 不增强


class BatchExtractionRequest(BaseModel):
    """批量提取：多页 × 各自模板"""
    pages: list[PageTemplateAssignment]
    iou_threshold: float = 0.3
    augmentation: Optional[AugmentationParams] = None


class PageExtractionResult(BaseModel):
    page_index: int = 0
    image_file: str = ""
    template_name: str = ""
    key_values: dict[str, str] = {}
    table_groups: dict[str, list[dict[str, str]]] = {}
    match_rate: float = 0.0
    matched_cells: int = 0
    total_template_cells: int = 0


class ExtractionResult(BaseModel):
    pdf_filename: str = ""
    pages: list[PageExtractionResult] = []
