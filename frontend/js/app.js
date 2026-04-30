/**
 * 主控制器 - 状态管理、初始化、快捷键
 */
const App = {
    mode: 'select',          // select|draw|kv|table|nest
    currentImage: null,      // 当前图片文件名
    currentPageIndex: 0,
    imageList: [],
    isDirty: false,
    saveTimer: null,

    // Undo/Redo
    undoStack: [],
    redoStack: [],
    maxUndoLevels: 20,

    // 模式提示
    _hintTimer: null,

    async init() {
        // 初始化各模块
        CanvasManager.init();
        BoxManager.init();
        RelationshipManager.init();
        Sidebar.init();
        Toolbar.init();

        // 快捷键
        document.addEventListener('keydown', (e) => this.handleKeydown(e));

        // 加载图片列表
        await this.loadImageList();

        // 如果有图片，加载第一张
        if (this.imageList.length > 0) {
            this.loadCurrentPage();
        }
    },

    handleKeydown(e) {
        // 忽略输入框中的按键
        const tag = e.target.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

        // Ctrl+S 保存
        if (e.ctrlKey && e.key === 's') {
            e.preventDefault();
            this.save();
            return;
        }

        // Ctrl+Z 撤销
        if (e.ctrlKey && !e.shiftKey && e.key === 'z') {
            e.preventDefault();
            this.undo();
            return;
        }

        // Ctrl+Shift+Z 重做
        if (e.ctrlKey && e.shiftKey && e.key === 'Z') {
            e.preventDefault();
            this.redo();
            return;
        }

        // Delete 删除选中框
        if (e.key === 'Delete' || e.key === 'Backspace') {
            if (BoxManager.selectedBoxId) {
                e.preventDefault();
                BoxManager.deleteSelected();
            }
            return;
        }

        // Escape 取消操作/回到选择模式
        if (e.key === 'Escape') {
            RelationshipManager.cancelOperation();
            this.setMode('select');
            return;
        }

        // Enter 确认（表格分组 / 嵌套）
        if (e.key === 'Enter') {
            if (this.mode === 'nest' && RelationshipManager.nestState && e.shiftKey) {
                e.preventDefault();
                RelationshipManager.finishNesting();
                return;
            }
            if (this.mode === 'table' && RelationshipManager.tableState) {
                e.preventDefault();
                if (e.shiftKey) {
                    RelationshipManager.finishTableGroup();
                } else if (RelationshipManager.tableState.phase === 'header_cells') {
                    RelationshipManager.confirmTableHeaderCells();
                } else if (RelationshipManager.tableState.phase === 'rows') {
                    RelationshipManager.confirmTableRow();
                }
            }
            return;
        }

        // 模式快捷键
        if (e.key === 'v' || e.key === 'V') { this.setMode('select'); return; }
        if (e.key === 'd' || e.key === 'D') { this.setMode('draw'); return; }
        if (e.key === 'k' || e.key === 'K') { this.setMode('kv'); return; }
        if (e.key === 't' || e.key === 'T') { this.setMode('table'); return; }
        if (e.key === 'n' || e.key === 'N') { this.setMode('nest'); return; }

        // 数字键标签
        const labelMap = { '1': 'key', '2': 'value', '3': 'header_cell', '4': 'row_value', '5': 'standalone' };
        if (labelMap[e.key] && BoxManager.selectedBoxId) {
            BoxManager.setLabel(BoxManager.selectedBoxId, labelMap[e.key]);
            Sidebar.updateLabelButtons(labelMap[e.key]);
            return;
        }

        // 翻页
        if (e.key === 'ArrowLeft' && e.altKey) { this.prevPage(); return; }
        if (e.key === 'ArrowRight' && e.altKey) { this.nextPage(); return; }
    },

    setMode(mode) {
        this.mode = mode;

        // 更新按钮样式
        document.querySelectorAll('.mode-btn').forEach(btn => btn.classList.remove('active'));
        const btnMap = {
            select: 'btn-mode-select',
            draw: 'btn-mode-draw',
            kv: 'btn-mode-kv',
            table: 'btn-mode-table',
            nest: 'btn-mode-nest',
        };
        const activeBtn = document.getElementById(btnMap[mode]);
        if (activeBtn) activeBtn.classList.add('active');

        // 更新状态栏
        const modeNames = {
            select: '选择', draw: '绘制', kv: 'KV配对',
            table: '表格分组', nest: '嵌套',
        };
        document.getElementById('status-mode').textContent = `模式: ${modeNames[mode] || mode}`;

        // 更新框交互性
        BoxManager.updateInteractivity();

        // Canvas 光标
        const wrapper = document.getElementById('canvas-wrapper');
        wrapper.style.cursor = mode === 'draw' ? 'crosshair' : 'default';

        // 取消进行中的操作
        if (mode !== 'kv') RelationshipManager.kvState = null;
        if (mode !== 'table') RelationshipManager.tableState = null;
        if (mode !== 'nest') RelationshipManager.nestState = null;

        // 提示
        const hints = {
            select: '',
            draw: '绘制模式: 拖拽画框',
            kv: 'KV配对: 先点 Key 框，再点 Value 框',
            table: '表格分组: 点列头(Enter确认) → 点数据行(Enter换行, Shift+Enter完成)',
            nest: '嵌套: 先点 Key 框，再点选 cell（自动关联），Shift+Enter 完成',
        };
        this.showModeHint(hints[mode]);
    },

    showModeHint(text) {
        let hint = document.getElementById('mode-hint');
        if (!hint) {
            hint = document.createElement('div');
            hint.id = 'mode-hint';
            hint.className = 'mode-hint';
            document.body.appendChild(hint);
        }
        hint.textContent = text;
        if (text) {
            hint.classList.add('visible');
            clearTimeout(this._hintTimer);
            this._hintTimer = setTimeout(() => hint.classList.remove('visible'), 3000);
        } else {
            hint.classList.remove('visible');
        }
    },

    // ========== 页面导航 ==========
    async loadImageList() {
        try {
            const data = await API.listImages();
            this.imageList = data.images || [];
            Toolbar.updatePageInfo();
        } catch (e) {
            console.error('Failed to load images:', e);
        }
    },

    async loadCurrentPage() {
        if (this.imageList.length === 0) return;
        if (this.currentPageIndex < 0 || this.currentPageIndex >= this.imageList.length) return;

        // 先保存当前页
        if (this.isDirty && this.currentImage) {
            await this.save();
        }

        const imageName = this.imageList[this.currentPageIndex];
        this.currentImage = imageName;

        // 清空当前状态
        BoxManager.clear();
        RelationshipManager.clear();
        this.undoStack = [];
        this.redoStack = [];

        // 加载图片
        const url = API.imageURL(imageName);
        try {
            const imgInfo = await CanvasManager.loadImage(url);

            // 加载标注
            const annData = await API.loadAnnotation(imageName);
            if (annData.boxes && annData.boxes.length > 0) {
                annData.boxes.forEach(box => BoxManager.importBox(box));
            }
            if (annData.relationships) {
                RelationshipManager.loadRelationships(annData.relationships);
            }
        } catch (e) {
            console.error('Failed to load page:', e);
        }

        Toolbar.updatePageInfo();
        this.isDirty = false;
        this.updateSaveStatus();
    },

    prevPage() {
        if (this.currentPageIndex > 0) {
            this.currentPageIndex--;
            this.loadCurrentPage();
        }
    },

    nextPage() {
        if (this.currentPageIndex < this.imageList.length - 1) {
            this.currentPageIndex++;
            this.loadCurrentPage();
        }
    },

    // ========== 保存 ==========
    markDirty() {
        this.isDirty = true;
        this.updateSaveStatus();
        // 自动保存 (2秒防抖)
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => this.save(), 2000);
    },

    updateSaveStatus() {
        const el = document.getElementById('status-save');
        if (this.isDirty) {
            el.textContent = '未保存';
            el.className = 'unsaved';
        } else {
            el.textContent = '已保存';
            el.className = 'saved';
        }
    },

    async save() {
        if (!this.currentImage) return;

        const data = {
            version: '1.0',
            source_file: '',
            page_index: this.currentPageIndex,
            image_file: this.currentImage,
            image_width: CanvasManager.imageWidth,
            image_height: CanvasManager.imageHeight,
            boxes: BoxManager.boxes.map(b => ({ ...b })),
            relationships: {
                key_value_pairs: RelationshipManager.relationships.key_value_pairs.map(r => ({ ...r })),
                table_groups: RelationshipManager.relationships.table_groups.map(r => ({
                    ...r,
                    rows: r.rows.map(row => ({ ...row, cell_ids: [...row.cell_ids] })),
                    header_cell_ids: [...r.header_cell_ids],
                })),
                nested_values: RelationshipManager.relationships.nested_values.map(r => ({
                    ...r,
                    selected_box_ids: r.selected_box_ids ? [...r.selected_box_ids] : [],
                    included_kv_ids: r.included_kv_ids ? [...r.included_kv_ids] : [],
                    included_tg_ids: r.included_tg_ids ? [...r.included_tg_ids] : [],
                })),
            },
            metadata: {
                created_at: '',
                updated_at: '',
                status: 'in_progress',
            },
        };

        try {
            await API.saveAnnotation(this.currentImage, data);
            this.isDirty = false;
            this.updateSaveStatus();
        } catch (e) {
            console.error('Save failed:', e);
        }
    },

    // ========== Undo/Redo ==========
    pushUndo() {
        const snapshot = this._createSnapshot();
        this.undoStack.push(snapshot);
        if (this.undoStack.length > this.maxUndoLevels) {
            this.undoStack.shift();
        }
        this.redoStack = [];
    },

    undo() {
        if (this.undoStack.length === 0) return;
        const currentSnapshot = this._createSnapshot();
        this.redoStack.push(currentSnapshot);
        const snapshot = this.undoStack.pop();
        this._restoreSnapshot(snapshot);
        this.markDirty();
    },

    redo() {
        if (this.redoStack.length === 0) return;
        const currentSnapshot = this._createSnapshot();
        this.undoStack.push(currentSnapshot);
        const snapshot = this.redoStack.pop();
        this._restoreSnapshot(snapshot);
        this.markDirty();
    },

    _createSnapshot() {
        return {
            boxes: JSON.parse(JSON.stringify(BoxManager.boxes)),
            relationships: JSON.parse(JSON.stringify(RelationshipManager.relationships)),
        };
    },

    _restoreSnapshot(snapshot) {
        // 清空并重新渲染
        BoxManager.clear();
        RelationshipManager.clear();

        snapshot.boxes.forEach(box => BoxManager.importBox(box));
        RelationshipManager.loadRelationships(snapshot.relationships);
    },
};

// 启动
document.addEventListener('DOMContentLoaded', () => {
    App.init();
});
