/**
 * 关系管理 - KV配对、表格分组、嵌套
 */
const RelationshipManager = {
    relationships: {
        key_value_pairs: [],
        table_groups: [],
        nested_values: [],
    },

    // 配对模式状态
    kvState: null,     // { keyBoxId }
    tableState: null,  // { phase, headerBoxId, headerCellIds, rows, currentRowCells }
    nestState: null,   // { keyBoxId }

    nextKVNum: 1,
    nextTGNum: 1,
    nextNVNum: 1,

    init() {},

    /**
     * 处理框点击（在配对/分组模式下）
     */
    handleBoxClick(boxId) {
        if (App.mode === 'kv') {
            this.handleKVClick(boxId);
        } else if (App.mode === 'table') {
            this.handleTableClick(boxId);
        } else if (App.mode === 'nest') {
            this.handleNestClick(boxId);
        }
    },

    // ========== KV 配对 ==========
    handleKVClick(boxId) {
        if (!this.kvState) {
            // 第一次点击 = 选择 key
            this.kvState = { keyBoxId: boxId };
            BoxManager.selectBox(boxId);
            App.showModeHint('已选择 Key 框，请点击 Value 框 (Esc 取消)');
        } else {
            // 第二次点击 = 选择 value
            if (boxId === this.kvState.keyBoxId) return;

            App.pushUndo();

            // 查找是否已有该 key 的配对
            const existing = this.relationships.key_value_pairs.find(
                kv => kv.key_box_id === this.kvState.keyBoxId
            );

            if (existing) {
                if (!existing.value_box_ids.includes(boxId)) {
                    existing.value_box_ids.push(boxId);
                }
            } else {
                const id = `kv_${String(this.nextKVNum).padStart(3, '0')}`;
                this.nextKVNum++;
                this.relationships.key_value_pairs.push({
                    id,
                    key_box_id: this.kvState.keyBoxId,
                    value_box_ids: [boxId],
                });
            }

            // 自动设置标签
            BoxManager.setLabelSilent(this.kvState.keyBoxId, 'key');
            BoxManager.setLabelSilent(boxId, 'value');

            this.kvState = null;
            App.showModeHint('KV 配对已添加');
            App.markDirty();
            this.renderRelationLines();
            Sidebar.updateRelationshipTree();
        }
    },

    // ========== 表格分组 ==========
    handleTableClick(boxId) {
        if (!this.tableState) {
            // 直接进入列头选择阶段
            this.tableState = {
                phase: 'header_cells',
                headerCellIds: [boxId],
                rows: [],
                currentRowCells: [],
            };
            BoxManager.highlightBox(boxId, true);
            App.showModeHint('已选 1 个列头，继续点击列头 (Enter 确认开始选行，Esc 取消)');
        } else if (this.tableState.phase === 'header_cells') {
            if (this.tableState.headerCellIds.includes(boxId)) return;
            this.tableState.headerCellIds.push(boxId);
            BoxManager.highlightBox(boxId, true);
            App.showModeHint(`已选 ${this.tableState.headerCellIds.length} 个列头 (Enter 确认开始选行)`);
        } else if (this.tableState.phase === 'rows') {
            // 跳过已在已确认行或当前行中的框
            const alreadyUsed = this._getTableUsedBoxIds();
            if (alreadyUsed.has(boxId)) return;
            this.tableState.currentRowCells.push(boxId);
            BoxManager.highlightBox(boxId, true);
            const expected = this.tableState.headerCellIds.length;
            App.showModeHint(`当前行: ${this.tableState.currentRowCells.length}/${expected} (Enter 确认行, Shift+Enter 完成表格)`);
        }
    },

    /**
     * 获取表格分组中已使用的所有 box ID（列头 + 已确认行 + 当前行）
     */
    _getTableUsedBoxIds() {
        const ids = new Set();
        if (!this.tableState) return ids;
        for (const hcid of this.tableState.headerCellIds) ids.add(hcid);
        for (const row of this.tableState.rows) {
            for (const cid of row.cell_ids) ids.add(cid);
        }
        for (const cid of this.tableState.currentRowCells) ids.add(cid);
        return ids;
    },

    confirmTableHeaderCells() {
        if (!this.tableState || this.tableState.phase !== 'header_cells') return;
        if (this.tableState.headerCellIds.length === 0) {
            App.showModeHint('请至少选择一个列头');
            return;
        }
        this.tableState.phase = 'rows';
        App.showModeHint('列头已确认，开始选择数据行 (点击每行的单元格)');
    },

    confirmTableRow() {
        if (!this.tableState || this.tableState.phase !== 'rows') return;
        if (this.tableState.currentRowCells.length === 0) return;

        this.tableState.rows.push({
            row_index: this.tableState.rows.length,
            cell_ids: [...this.tableState.currentRowCells],
        });
        this.tableState.currentRowCells = [];
        App.showModeHint(`第 ${this.tableState.rows.length} 行已确认，继续选行或 Shift+Enter 完成`);
    },

    finishTableGroup() {
        if (!this.tableState) return;
        // 如果还在选列头阶段就回车了，先确认列头
        if (this.tableState.phase === 'header_cells') {
            this.confirmTableHeaderCells();
            return;
        }

        // 如果当前行有选择的 cells，先确认当前行
        if (this.tableState.currentRowCells.length > 0) {
            this.confirmTableRow();
        }

        App.pushUndo();

        const id = `tg_${String(this.nextTGNum).padStart(3, '0')}`;
        this.nextTGNum++;
        this.relationships.table_groups.push({
            id,
            header_cell_ids: this.tableState.headerCellIds,
            rows: this.tableState.rows,
        });

        // 自动设置标签
        for (const hcid of this.tableState.headerCellIds) {
            BoxManager.setLabelSilent(hcid, 'header_cell');
        }
        for (const row of this.tableState.rows) {
            for (const cid of row.cell_ids) {
                BoxManager.setLabelSilent(cid, 'row_value');
            }
        }

        this.tableState = null;
        App.showModeHint('表格分组已创建');
        App.markDirty();
        this.renderRelationLines();
        Sidebar.updateRelationshipTree();
    },

    // ========== 嵌套 ==========
    startNesting(keyBoxId) {
        this.nestState = {
            keyBoxId: keyBoxId,
            selectedBoxIds: [],
            includedKVIds: [],
            includedTGIds: [],
        };
        App.setMode('nest');
        BoxManager.selectBox(keyBoxId);
        App.showModeHint('已选嵌套 Key，点击 cell 选取关联内容 (Shift+Enter 完成, Esc 取消)');
    },

    handleNestClick(boxId) {
        if (!this.nestState) {
            // 第一步：选择嵌套 key 框
            this.nestState = {
                keyBoxId: boxId,
                selectedBoxIds: [],
                includedKVIds: [],
                includedTGIds: [],
            };
            BoxManager.selectBox(boxId);
            App.showModeHint('已选嵌套 Key，点击 cell 选取关联内容 (Shift+Enter 完成, Esc 取消)');
            return;
        }

        // 不能选自己
        if (boxId === this.nestState.keyBoxId) return;

        // 反选支持：如果已选中则取消
        if (this.nestState.selectedBoxIds.includes(boxId)) {
            this._nestDeselectWithRelated(boxId);
            this._updateNestHighlights();
            App.showModeHint(`已选 ${this.nestState.selectedBoxIds.length} 个 cell (Shift+Enter 完成)`);
            return;
        }

        // 查找关联 cell 并展开选中
        const { cellIds, kvIds, tgIds } = this._findRelatedCells(boxId);
        for (const cid of cellIds) {
            if (!this.nestState.selectedBoxIds.includes(cid) && cid !== this.nestState.keyBoxId) {
                this.nestState.selectedBoxIds.push(cid);
            }
        }
        for (const kid of kvIds) {
            if (!this.nestState.includedKVIds.includes(kid)) {
                this.nestState.includedKVIds.push(kid);
            }
        }
        for (const tid of tgIds) {
            if (!this.nestState.includedTGIds.includes(tid)) {
                this.nestState.includedTGIds.push(tid);
            }
        }

        this._updateNestHighlights();
        App.showModeHint(`已选 ${this.nestState.selectedBoxIds.length} 个 cell (Shift+Enter 完成)`);
    },

    /**
     * 查找与某 cell 有关系的所有 cell（含自身）
     */
    _findRelatedCells(boxId) {
        const cellIds = [boxId];
        const kvIds = [];
        const tgIds = [];

        // 检查 KV 配对
        for (const kv of this.relationships.key_value_pairs) {
            if (kv.key_box_id === boxId) {
                // 点的是 KV 的 key → 自动带上 value
                for (const vid of kv.value_box_ids) {
                    if (!cellIds.includes(vid)) cellIds.push(vid);
                }
                if (!kvIds.includes(kv.id)) kvIds.push(kv.id);
            } else if (kv.value_box_ids.includes(boxId)) {
                // 点的是 KV 的 value → 自动带上 key
                if (!cellIds.includes(kv.key_box_id)) cellIds.push(kv.key_box_id);
                if (!kvIds.includes(kv.id)) kvIds.push(kv.id);
            }
        }

        // 检查表格分组
        for (const tg of this.relationships.table_groups) {
            const allTGCells = this._getAllTableGroupCells(tg);
            const isInTG = allTGCells.includes(boxId);
            if (isInTG) {
                // 点的 cell 属于表格组 → 选上全部 cell
                for (const cid of allTGCells) {
                    if (!cellIds.includes(cid)) cellIds.push(cid);
                }
                if (!tgIds.includes(tg.id)) tgIds.push(tg.id);
            }
        }

        return { cellIds, kvIds, tgIds };
    },

    /**
     * 获取表格组的所有 cell ID
     */
    _getAllTableGroupCells(tg) {
        const cells = [];
        for (const hcid of tg.header_cell_ids) {
            if (!cells.includes(hcid)) cells.push(hcid);
        }
        for (const row of tg.rows) {
            for (const cid of row.cell_ids) {
                if (!cells.includes(cid)) cells.push(cid);
            }
        }
        return cells;
    },

    /**
     * 取消选中某 cell 及其关联 cell
     */
    _nestDeselectWithRelated(boxId) {
        const { cellIds, kvIds, tgIds } = this._findRelatedCells(boxId);
        this.nestState.selectedBoxIds = this.nestState.selectedBoxIds.filter(
            id => !cellIds.includes(id)
        );
        this.nestState.includedKVIds = this.nestState.includedKVIds.filter(
            id => !kvIds.includes(id)
        );
        this.nestState.includedTGIds = this.nestState.includedTGIds.filter(
            id => !tgIds.includes(id)
        );
    },

    /**
     * 更新嵌套模式下的高亮显示
     */
    _updateNestHighlights() {
        // 先清除所有高亮
        for (const box of BoxManager.boxes) {
            BoxManager.highlightBox(box.id, false);
        }
        // 高亮 key
        if (this.nestState) {
            BoxManager.highlightBox(this.nestState.keyBoxId, true);
            // 高亮已选 cell
            for (const cid of this.nestState.selectedBoxIds) {
                BoxManager.highlightBox(cid, true);
            }
        }
    },

    /**
     * 完成嵌套 (Shift+Enter)
     */
    finishNesting() {
        if (!this.nestState) return;
        if (this.nestState.selectedBoxIds.length === 0) {
            App.showModeHint('请至少选择一个 cell');
            return;
        }

        App.pushUndo();

        const id = `nv_${String(this.nextNVNum).padStart(3, '0')}`;
        this.nextNVNum++;
        this.relationships.nested_values.push({
            id,
            key_box_id: this.nestState.keyBoxId,
            selected_box_ids: [...this.nestState.selectedBoxIds],
            included_kv_ids: [...this.nestState.includedKVIds],
            included_tg_ids: [...this.nestState.includedTGIds],
        });

        // 自动设置 key 标签
        BoxManager.setLabelSilent(this.nestState.keyBoxId, 'key');

        // 清除高亮
        this._updateNestHighlightsOff();

        this.nestState = null;
        App.showModeHint('嵌套关系已创建（旧 KV/TG 关系已清除）');
        App.markDirty();
        this.renderRelationLines();
        Sidebar.updateRelationshipTree();
    },

    _updateNestHighlightsOff() {
        for (const box of BoxManager.boxes) {
            BoxManager.highlightBox(box.id, false);
        }
    },

    /**
     * 取消当前操作
     */
    cancelOperation() {
        if (this.nestState) {
            this._updateNestHighlightsOff();
        }
        this.kvState = null;
        this.tableState = null;
        this.nestState = null;
        BoxManager.deselectAll();
        App.showModeHint('');
    },

    /**
     * 删除框引用的清理
     */
    cleanupBoxReferences(boxId) {
        // KV pairs
        this.relationships.key_value_pairs = this.relationships.key_value_pairs.filter(kv => {
            if (kv.key_box_id === boxId) return false;
            kv.value_box_ids = kv.value_box_ids.filter(id => id !== boxId);
            return kv.value_box_ids.length > 0;
        });

        // Table groups
        this.relationships.table_groups = this.relationships.table_groups.filter(tg => {
            tg.header_cell_ids = tg.header_cell_ids.filter(id => id !== boxId);
            tg.rows.forEach(row => {
                row.cell_ids = row.cell_ids.filter(id => id !== boxId);
            });
            return tg.header_cell_ids.length > 0;
        });

        // Nested values
        this.relationships.nested_values = this.relationships.nested_values.filter(nv => {
            if (nv.key_box_id === boxId) return false;
            if (nv.selected_box_ids) {
                nv.selected_box_ids = nv.selected_box_ids.filter(id => id !== boxId);
            }
            return true;
        });

        this.renderRelationLines();
        Sidebar.updateRelationshipTree();
    },

    /**
     * 删除关系
     */
    deleteRelation(type, id) {
        App.pushUndo();
        if (type === 'kv') {
            this.relationships.key_value_pairs = this.relationships.key_value_pairs.filter(r => r.id !== id);
        } else if (type === 'tg') {
            // 同时从嵌套关系中移除引用该 tg 的条目
            for (const nv of this.relationships.nested_values) {
                if (nv.included_tg_ids) {
                    nv.included_tg_ids = nv.included_tg_ids.filter(tid => tid !== id);
                }
            }
            // 兼容旧格式
            this.relationships.nested_values = this.relationships.nested_values.filter(
                nv => nv.value_ref_id !== id
            );
            this.relationships.table_groups = this.relationships.table_groups.filter(r => r.id !== id);
        } else if (type === 'nv') {
            this.relationships.nested_values = this.relationships.nested_values.filter(r => r.id !== id);
        }
        App.markDirty();
        this.renderRelationLines();
        Sidebar.updateRelationshipTree();
    },

    /**
     * 渲染关系连线
     */
    renderRelationLines() {
        CanvasManager.clearRelationLines();

        // KV 配对
        for (const kv of this.relationships.key_value_pairs) {
            const keyBox = BoxManager.getBox(kv.key_box_id);
            if (!keyBox) continue;
            for (const vid of kv.value_box_ids) {
                const valBox = BoxManager.getBox(vid);
                if (valBox) {
                    CanvasManager.drawRelationLine(keyBox, valBox, '#e74c3c', false);
                }
            }
        }

        // 表格分组：第一个列头 → 其余列头用绿色虚线
        for (const tg of this.relationships.table_groups) {
            if (tg.header_cell_ids.length === 0) continue;
            const firstBox = BoxManager.getBox(tg.header_cell_ids[0]);
            if (!firstBox) continue;
            for (let i = 1; i < tg.header_cell_ids.length; i++) {
                const cellBox = BoxManager.getBox(tg.header_cell_ids[i]);
                if (cellBox) {
                    CanvasManager.drawRelationLine(firstBox, cellBox, '#2ecc71', true);
                }
            }
        }

        // 嵌套
        for (const nv of this.relationships.nested_values) {
            const keyBox = BoxManager.getBox(nv.key_box_id);
            if (!keyBox) continue;

            // 新格式：selected_box_ids
            if (nv.selected_box_ids) {
                for (const sid of nv.selected_box_ids) {
                    const selBox = BoxManager.getBox(sid);
                    if (selBox) {
                        CanvasManager.drawRelationLine(keyBox, selBox, '#9b59b6', true);
                    }
                }
            }
            // 兼容旧格式：value_ref_id
            else if (nv.value_ref_id) {
                const tg = this.relationships.table_groups.find(g => g.id === nv.value_ref_id);
                if (tg && tg.header_cell_ids.length > 0) {
                    const firstCell = BoxManager.getBox(tg.header_cell_ids[0]);
                    if (firstCell) {
                        CanvasManager.drawRelationLine(keyBox, firstCell, '#9b59b6', true);
                    }
                }
            }
        }
    },

    /**
     * 加载关系数据
     */
    loadRelationships(data) {
        this.relationships = {
            key_value_pairs: data.key_value_pairs || [],
            table_groups: data.table_groups || [],
            nested_values: data.nested_values || [],
        };

        // 更新计数器
        for (const kv of this.relationships.key_value_pairs) {
            const n = parseInt(kv.id.replace(/\D/g, '')) || 0;
            if (n >= this.nextKVNum) this.nextKVNum = n + 1;
        }
        for (const tg of this.relationships.table_groups) {
            const n = parseInt(tg.id.replace(/\D/g, '')) || 0;
            if (n >= this.nextTGNum) this.nextTGNum = n + 1;
        }
        for (const nv of this.relationships.nested_values) {
            const n = parseInt(nv.id.replace(/\D/g, '')) || 0;
            if (n >= this.nextNVNum) this.nextNVNum = n + 1;
        }

        this.renderRelationLines();
        Sidebar.updateRelationshipTree();
    },

    clear() {
        this.relationships = { key_value_pairs: [], table_groups: [], nested_values: [] };
        this.kvState = null;
        this.tableState = null;
        this.nestState = null;
        this.nextKVNum = 1;
        this.nextTGNum = 1;
        this.nextNVNum = 1;
    },
};
