# 表格识别与结构化提取系统

基于模板匹配的表格文档结构化提取工具。标注一份模板，自动从同类文档批量提取结构化数据。

## 安装

```bash
pip install -r requirements.txt
```

> PaddlePaddle 安装可能需要指定平台，参考 https://www.paddlepaddle.org.cn/install/quick

## 使用流程

### 第一步：制作模板

1. 将一份**样本表格图片**（PNG/JPG）放入 `data/images/` 目录

2. 启动标注服务：
```bash
python run.py
```

3. 浏览器打开 http://localhost:8000 ，进入标注界面

4. 选择图片 → 点击 **"运行检测"** → 系统自动识别所有单元格并 OCR 文字

5. 标注关系：
   - 给每个框打标签（数字键 1-5）
   - 用 **KV 配对模式(K)** 建立"字段名→字段值"关系
   - 用 **表格分组模式(T)** 建立"列头→数据行"关系
   - 用 **嵌套模式(N)** 将一组关系打包到一个 Key 下

6. 点击 **"导出模板"** → 模板保存到 `data/templates/` 目录

### 第二步：批量提取

将所有待提取的表格图片放入一个目录，然后运行：

```bash
python extract.py <模板文件> <图片目录>
```

示例：
```bash
python extract.py data/templates/副研究员_page_0.json ./scanned_tables/
```

指定输出目录：
```bash
python extract.py data/templates/副研究员_page_0.json ./scanned_tables/ --output_dir ./results/
```

输出文件（默认在图片目录的 `output/` 子目录下）：
- `<图片名>_structured.json` — 干净的结构化数据（空值为 null）
- `<图片名>_result.json` — 完整结果（含匹配详情、验证信息）
- `_summary.json` — 批量汇总（成功/失败数、各图匹配率）

### 输出示例

`_structured.json`：
```json
{
  "姓名": "张三",
  "性别": "男",
  "学历": "博士研究生",
  "从事专业": "机械工程",
  "教育教学工作：": {
    "tg_001": [
      {"时间": "2023", "课程": "机械制造", "学时": "48"}
    ],
    "主讲课程:年均48学时": "主讲课程:年均48学时"
  },
  "加入团队情况": {
    "加入团队名称": "智能制造团队",
    "团队负责人姓名": "李四",
    "团队成员": null
  }
}
```

`_summary.json`：
```json
{
  "template": "data/templates/副研究员_page_0.json",
  "total": 10,
  "success": 10,
  "fail": 0,
  "results": [
    {"file": "table_001.png", "match_rate": 1.0, "key_verified": "23/23", "status": "ok"},
    {"file": "table_002.png", "match_rate": 1.0, "key_verified": "22/23", "status": "ok"}
  ]
}
```

## 标注快捷键

| 快捷键 | 功能 |
|--------|------|
| V | 选择模式 |
| D | 绘制模式（拖拽画新框）|
| K | KV 配对（点 Key → 点 Value → Enter）|
| T | 表格分组（点列头 → Enter → 拖选数据行）|
| N | 嵌套（点嵌套 Key → 点选内部 cell → Shift+Enter）|
| 1-5 | 标签：1=Key 2=Value 3=HeaderCell 4=RowValue 5=Standalone |
| Ctrl+S | 保存标注进度 |
| Ctrl+Z / Ctrl+Shift+Z | 撤销 / 重做 |
| Delete | 删除选中框 |
| 鼠标中键拖动 | 平移画布 |

## 项目结构

```
├── extract.py              # 批量提取 CLI 脚本
├── run.py                  # 启动标注服务
├── requirements.txt        # Python 依赖
├── server/                 # 后端（FastAPI）
│   ├── main.py
│   ├── config.py
│   ├── models/schemas.py   # 数据模型
│   ├── routers/            # API 路由
│   └── services/           # 核心逻辑
│       ├── detection_service.py   # OpenCV 线检测 + PaddleOCR
│       └── extraction_service.py  # 模板匹配 + 结构化提取
├── frontend/               # Web 标注界面
│   ├── index.html
│   ├── css/style.css
│   ├── lib/fabric.min.js
│   └── js/
└── data/                   # 数据（自动创建）
    ├── images/             # 表格图片
    ├── templates/          # 导出的模板
    └── ...
```

## 匹配算法

1. **大框对齐**：用所有 cell 的外接框做仿射变换粗对齐
2. **IoU 匹配**：贪心匹配，IoU 最高的优先配对
3. **Cell 微调**：用已匹配的 cell 估算残差偏移
4. **Key 锚点补救**：用文字验证通过的 Key 框做锚点，补救未匹配框
5. **高匹配率 Fallback**：若 IoU>0.9 的框面积占 70%+，未匹配框直接用模板位置提取

## 示例数据

`data/` 目录下包含：
- 示例 PDF 和转换后的图片
- 已标注的模板文件
- 测试图片（含噪声、旋转、平移、缩放等增强版本）

可直接运行体验：
```bash
python run.py                    # 启动标注服务查看模板
python extract.py data/templates/副研究员_page_0.json data/images/  # 批量提取
```
