/**
 * 框管理 - 增删改、标签分配
 */
const BoxManager = {
    boxes: [],       // 所有框数据
    boxObjects: {},  // boxId -> { rect, label } fabric objects
    selectedBoxId: null,
    nextBoxNum: 1,

    init() {
        // 绘制模式下鼠标画框
        let drawStart = null;
        let drawRect = null;

        CanvasManager.canvas.on('mouse:down', (opt) => {
            if (App.mode !== 'draw') return;
            if (opt.e.button !== 0) return;
            const pointer = CanvasManager.canvas.getPointer(opt.e);
            drawStart = { x: pointer.x, y: pointer.y };
            drawRect = new fabric.Rect({
                left: pointer.x,
                top: pointer.y,
                width: 0,
                height: 0,
                fill: 'rgba(52, 152, 219, 0.15)',
                stroke: '#3498db',
                strokeWidth: 2 / CanvasManager.scale,
                selectable: false,
                evented: false,
            });
            CanvasManager.canvas.add(drawRect);
        });

        CanvasManager.canvas.on('mouse:move', (opt) => {
            if (!drawRect || !drawStart) return;
            const pointer = CanvasManager.canvas.getPointer(opt.e);
            const x = Math.min(drawStart.x, pointer.x);
            const y = Math.min(drawStart.y, pointer.y);
            const w = Math.abs(pointer.x - drawStart.x);
            const h = Math.abs(pointer.y - drawStart.y);
            drawRect.set({ left: x, top: y, width: w, height: h });
            CanvasManager.canvas.requestRenderAll();
        });

        CanvasManager.canvas.on('mouse:up', (opt) => {
            if (!drawRect || !drawStart) return;
            if (App.mode !== 'draw') {
                if (drawRect) CanvasManager.canvas.remove(drawRect);
                drawRect = null;
                drawStart = null;
                return;
            }
            const pointer = CanvasManager.canvas.getPointer(opt.e);
            const x1 = Math.min(drawStart.x, pointer.x);
            const y1 = Math.min(drawStart.y, pointer.y);
            const x2 = Math.max(drawStart.x, pointer.x);
            const y2 = Math.max(drawStart.y, pointer.y);

            CanvasManager.canvas.remove(drawRect);
            drawRect = null;
            drawStart = null;

            // 最小尺寸过滤
            if ((x2 - x1) < 5 || (y2 - y1) < 5) return;

            // 创建新框
            const bbox = [
                Math.round(x1), Math.round(y1),
                Math.round(x2), Math.round(y2)
            ];
            App.pushUndo();
            const box = this.addBox(bbox, 'standalone', '', 1.0, true);
            this.selectBox(box.id);
            App.markDirty();
        });

        // 表格行拖选状态
        let tableDragStart = null;
        let tableDragRect = null;
        let tableDragMoved = false;

        // 选择模式下点击框 / 表格行拖选
        CanvasManager.canvas.on('mouse:down', (opt) => {
            if (App.mode === 'draw') return;
            if (opt.e.button !== 0) return;

            // 表格 rows 阶段：任意位置按下都准备拖选
            if (App.mode === 'table' && RelationshipManager.tableState
                && RelationshipManager.tableState.phase === 'rows') {
                const pointer = CanvasManager.canvas.getPointer(opt.e);
                tableDragStart = { x: pointer.x, y: pointer.y };
                tableDragMoved = false;
                // 先不创建矩形，等移动了再创建
                return;  // 不走下面的点击逻辑，统一在 mouse:up 处理
            }

            const target = opt.target;
            if (target && target.boxId) {
                if (App.mode === 'select') {
                    this.selectBox(target.boxId);
                } else if (App.mode === 'kv' || App.mode === 'table' || App.mode === 'nest') {
                    RelationshipManager.handleBoxClick(target.boxId);
                }
            } else if (App.mode === 'select' && !target) {
                this.deselectAll();
            }
        });

        CanvasManager.canvas.on('mouse:move', (opt) => {
            if (!tableDragStart) return;
            const pointer = CanvasManager.canvas.getPointer(opt.e);
            const dx = Math.abs(pointer.x - tableDragStart.x);
            const dy = Math.abs(pointer.y - tableDragStart.y);

            // 移动超过阈值才开始画拖选框
            if (!tableDragRect && (dx > 5 || dy > 5)) {
                tableDragMoved = true;
                tableDragRect = new fabric.Rect({
                    left: tableDragStart.x,
                    top: tableDragStart.y,
                    width: 0,
                    height: 0,
                    fill: 'rgba(46, 204, 113, 0.15)',
                    stroke: '#2ecc71',
                    strokeWidth: 1.5 / CanvasManager.scale,
                    strokeDashArray: [4 / CanvasManager.scale, 3 / CanvasManager.scale],
                    selectable: false,
                    evented: false,
                });
                CanvasManager.canvas.add(tableDragRect);
            }

            if (tableDragRect) {
                const x = Math.min(tableDragStart.x, pointer.x);
                const y = Math.min(tableDragStart.y, pointer.y);
                const w = Math.abs(pointer.x - tableDragStart.x);
                const h = Math.abs(pointer.y - tableDragStart.y);
                tableDragRect.set({ left: x, top: y, width: w, height: h });
                CanvasManager.canvas.requestRenderAll();
            }
        });

        CanvasManager.canvas.on('mouse:up', (opt) => {
            if (!tableDragStart) return;

            // 没拖动 = 单击，走正常点击逻辑
            if (!tableDragMoved) {
                const target = opt.target;
                if (target && target.boxId) {
                    RelationshipManager.handleBoxClick(target.boxId);
                }
                tableDragStart = null;
                return;
            }

            if (!tableDragRect) {
                tableDragStart = null;
                return;
            }
            const pointer = CanvasManager.canvas.getPointer(opt.e);
            const rx1 = Math.min(tableDragStart.x, pointer.x);
            const ry1 = Math.min(tableDragStart.y, pointer.y);
            const rx2 = Math.max(tableDragStart.x, pointer.x);
            const ry2 = Math.max(tableDragStart.y, pointer.y);

            CanvasManager.canvas.remove(tableDragRect);
            tableDragRect = null;
            tableDragStart = null;

            // 最小拖动距离
            if ((rx2 - rx1) < 10 || (ry2 - ry1) < 10) return;

            // 找出与拖选矩形有任意交集的框
            const hitBoxes = [];
            for (const box of this.boxes) {
                const [bx1, by1, bx2, by2] = box.bbox;
                // 有交集 = 不分离
                if (bx1 < rx2 && bx2 > rx1 && by1 < ry2 && by2 > ry1) {
                    hitBoxes.push(box);
                }
            }
            if (hitBoxes.length === 0) return;

            // 按 Y 中点分行（容差 = 平均框高的一半）
            const avgH = hitBoxes.reduce((s, b) => s + (b.bbox[3] - b.bbox[1]), 0) / hitBoxes.length;
            const yTol = avgH * 0.5;
            hitBoxes.sort((a, b) => (a.bbox[1] + a.bbox[3]) / 2 - (b.bbox[1] + b.bbox[3]) / 2);

            const rows = [];
            for (const box of hitBoxes) {
                const cy = (box.bbox[1] + box.bbox[3]) / 2;
                let placed = false;
                for (const row of rows) {
                    const refY = (row[0].bbox[1] + row[0].bbox[3]) / 2;
                    if (Math.abs(cy - refY) < yTol) {
                        row.push(box);
                        placed = true;
                        break;
                    }
                }
                if (!placed) rows.push([box]);
            }
            // 每行内按 X 排序
            rows.forEach(row => row.sort((a, b) => a.bbox[0] - b.bbox[0]));
            rows.sort((a, b) => (a[0].bbox[1] + a[0].bbox[3]) / 2 - (b[0].bbox[1] + b[0].bbox[3]) / 2);

            // 清除之前的所有行和当前行，重新来
            // 取消旧行框的高亮
            for (const oldRow of RelationshipManager.tableState.rows) {
                for (const cid of oldRow.cell_ids) {
                    BoxManager.highlightBox(cid, false);
                }
            }
            for (const cid of RelationshipManager.tableState.currentRowCells) {
                BoxManager.highlightBox(cid, false);
            }
            RelationshipManager.tableState.rows = [];
            RelationshipManager.tableState.currentRowCells = [];

            // 逐行添加并自动确认
            let totalRows = 0;
            for (const row of rows) {
                for (const box of row) {
                    RelationshipManager.handleBoxClick(box.id);
                }
                RelationshipManager.confirmTableRow();
                totalRows++;
            }
            App.showModeHint(`拖选了 ${hitBoxes.length} 个框，自动分为 ${totalRows} 行`);
        });

        // 框移动和缩放后同步坐标
        CanvasManager.canvas.on('object:modified', (opt) => {
            const obj = opt.target;
            if (!obj || !obj.boxId) return;
            const box = this.getBox(obj.boxId);
            if (!box) return;

            App.pushUndo();

            // 更新 bbox
            const newBbox = [
                Math.round(obj.left),
                Math.round(obj.top),
                Math.round(obj.left + obj.width * obj.scaleX),
                Math.round(obj.top + obj.height * obj.scaleY),
            ];

            // 重置 scale (fabric.js quirk)
            obj.set({
                width: newBbox[2] - newBbox[0],
                height: newBbox[3] - newBbox[1],
                scaleX: 1,
                scaleY: 1,
            });

            box.bbox = newBbox;
            this.updateBoxVisual(box);
            Sidebar.updateBoxInfo(box);
            App.markDirty();
        });

        // 右键菜单
        CanvasManager.canvas.on('mouse:down', (opt) => {
            if (opt.e.button === 2) {
                opt.e.preventDefault();
                const target = opt.target;
                if (target && target.boxId) {
                    this.selectBox(target.boxId);
                    this.showContextMenu(opt.e.clientX, opt.e.clientY, target.boxId);
                }
            }
        });

        // 阻止默认右键菜单
        document.getElementById('canvas-wrapper').addEventListener('contextmenu', (e) => {
            e.preventDefault();
        });

        // 中键 preventDefault 已移到 canvas.js

        // 点击其他地方关闭右键菜单
        document.addEventListener('click', () => this.hideContextMenu());
    },

    /**
     * 添加一个框
     */
    addBox(bbox, label = 'standalone', text = '', confidence = 1.0, manual = true) {
        const id = `box_${String(this.nextBoxNum).padStart(4, '0')}`;
        this.nextBoxNum++;
        const box = { id, bbox, label, text, confidence, manual };
        this.boxes.push(box);
        this.renderBox(box);
        document.getElementById('status-boxes').textContent = `框数: ${this.boxes.length}`;
        return box;
    },

    /**
     * 导入框（从标注数据或检测结果）
     */
    importBox(boxData) {
        // 更新 nextBoxNum
        const num = parseInt(boxData.id.replace(/\D/g, '')) || 0;
        if (num >= this.nextBoxNum) {
            this.nextBoxNum = num + 1;
        }
        this.boxes.push({ ...boxData });
        this.renderBox(boxData);
    },

    /**
     * 渲染框到画布
     */
    renderBox(box) {
        // 移除旧的
        if (this.boxObjects[box.id]) {
            const old = this.boxObjects[box.id];
            CanvasManager.canvas.remove(old.rect);
            CanvasManager.canvas.remove(old.label);
        }

        const { rect, label } = CanvasManager.createBoxRect(box);

        // 选择模式下允许移动和缩放
        rect.set({
            selectable: App.mode === 'select',
            evented: true,
            hasControls: App.mode === 'select',
            hasBorders: App.mode === 'select',
        });

        CanvasManager.canvas.add(rect);
        CanvasManager.canvas.add(label);

        this.boxObjects[box.id] = { rect, label };
    },

    /**
     * 更新框的视觉样式
     */
    updateBoxVisual(box) {
        this.renderBox(box);
        if (this.selectedBoxId === box.id) {
            this.highlightBox(box.id, true);
        }
    },

    /**
     * 重新渲染所有框
     */
    renderAllBoxes() {
        CanvasManager.removeAllBoxes();
        this.boxObjects = {};
        for (const box of this.boxes) {
            this.renderBox(box);
        }
        document.getElementById('status-boxes').textContent = `框数: ${this.boxes.length}`;
    },

    getBox(id) {
        return this.boxes.find(b => b.id === id);
    },

    /**
     * 选择框
     */
    selectBox(id) {
        this.deselectAll();
        this.selectedBoxId = id;
        this.highlightBox(id, true);
        const box = this.getBox(id);
        if (box) {
            Sidebar.updateBoxInfo(box);
        }
    },

    deselectAll() {
        if (this.selectedBoxId) {
            this.highlightBox(this.selectedBoxId, false);
        }
        this.selectedBoxId = null;
        CanvasManager.canvas.discardActiveObject();
        CanvasManager.canvas.requestRenderAll();
        Sidebar.clearBoxInfo();
    },

    highlightBox(id, highlight) {
        const objs = this.boxObjects[id];
        if (!objs) return;
        const box = this.getBox(id);
        const color = CanvasManager.LABEL_COLORS[box?.label] || '#999';
        if (highlight) {
            objs.rect.set({
                strokeWidth: 3 / CanvasManager.scale,
                stroke: '#fff',
                shadow: new fabric.Shadow({
                    color: color,
                    blur: 8,
                }),
            });
        } else {
            objs.rect.set({
                strokeWidth: 2 / CanvasManager.scale,
                stroke: color,
                shadow: null,
            });
        }
        CanvasManager.canvas.requestRenderAll();
    },

    /**
     * 删除选中的框
     */
    deleteSelected() {
        if (!this.selectedBoxId) return;
        App.pushUndo();
        this.deleteBox(this.selectedBoxId);
        this.selectedBoxId = null;
        Sidebar.clearBoxInfo();
        App.markDirty();
    },

    deleteBox(id) {
        // 清除画布对象
        const objs = this.boxObjects[id];
        if (objs) {
            CanvasManager.canvas.remove(objs.rect);
            CanvasManager.canvas.remove(objs.label);
            delete this.boxObjects[id];
        }
        // 清除数据
        this.boxes = this.boxes.filter(b => b.id !== id);
        // 清除关系引用
        RelationshipManager.cleanupBoxReferences(id);
        document.getElementById('status-boxes').textContent = `框数: ${this.boxes.length}`;
    },

    /**
     * 更新框的标签
     */
    setLabel(id, label) {
        const box = this.getBox(id);
        if (!box) return;
        App.pushUndo();
        box.label = label;
        this.updateBoxVisual(box);
        App.markDirty();
    },

    /**
     * 静默设置标签（不触发 undo/dirty，由调用方统一管理）
     */
    setLabelSilent(id, label) {
        const box = this.getBox(id);
        if (!box) return;
        box.label = label;
        this.updateBoxVisual(box);
    },

    /**
     * 更新框的文本
     */
    setText(id, text) {
        const box = this.getBox(id);
        if (!box) return;
        box.text = text;
        this.updateBoxVisual(box);
        App.markDirty();
    },

    /**
     * 更新框的坐标
     */
    setBbox(id, bbox) {
        const box = this.getBox(id);
        if (!box) return;
        App.pushUndo();
        box.bbox = bbox;
        this.updateBoxVisual(box);
        App.markDirty();
    },

    /**
     * 更新所有框的交互模式
     */
    updateInteractivity() {
        const selectable = App.mode === 'select';
        for (const id in this.boxObjects) {
            const { rect } = this.boxObjects[id];
            rect.set({
                selectable: selectable,
                hasControls: selectable,
                hasBorders: selectable,
            });
        }
        CanvasManager.canvas.requestRenderAll();
    },

    /**
     * 清空所有框
     */
    clear() {
        CanvasManager.removeAllBoxes();
        this.boxes = [];
        this.boxObjects = {};
        this.selectedBoxId = null;
        this.nextBoxNum = 1;
        document.getElementById('status-boxes').textContent = `框数: 0`;
    },

    showContextMenu(x, y, boxId) {
        this.hideContextMenu();
        const menu = document.createElement('div');
        menu.className = 'context-menu';
        menu.id = 'ctx-menu';
        menu.style.left = x + 'px';
        menu.style.top = y + 'px';

        const items = [
            { text: '删除框', action: () => { this.selectBox(boxId); this.deleteSelected(); } },
            { text: '关联到表格组', action: () => RelationshipManager.startNesting(boxId) },
        ];

        items.forEach(item => {
            const div = document.createElement('div');
            div.className = 'context-menu-item';
            div.textContent = item.text;
            div.onclick = (e) => { e.stopPropagation(); item.action(); this.hideContextMenu(); };
            menu.appendChild(div);
        });

        document.body.appendChild(menu);
    },

    hideContextMenu() {
        const old = document.getElementById('ctx-menu');
        if (old) old.remove();
    },
};
