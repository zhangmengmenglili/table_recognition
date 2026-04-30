/**
 * 侧边栏 - 框信息、标签选择、关系编辑
 */
const Sidebar = {
    init() {
        // 标签按钮点击
        document.querySelectorAll('.label-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const label = btn.dataset.label;
                if (BoxManager.selectedBoxId) {
                    BoxManager.setLabel(BoxManager.selectedBoxId, label);
                    this.updateLabelButtons(label);
                }
            });
        });

        // 文本输入
        const textArea = document.getElementById('box-text');
        textArea.addEventListener('input', () => {
            if (BoxManager.selectedBoxId) {
                BoxManager.setText(BoxManager.selectedBoxId, textArea.value);
            }
        });

        // 坐标输入
        ['x1', 'y1', 'x2', 'y2'].forEach(coord => {
            const input = document.getElementById(`coord-${coord}`);
            input.addEventListener('change', () => {
                if (!BoxManager.selectedBoxId) return;
                const box = BoxManager.getBox(BoxManager.selectedBoxId);
                if (!box) return;
                const bbox = [...box.bbox];
                const idx = { x1: 0, y1: 1, x2: 2, y2: 3 }[coord];
                bbox[idx] = parseInt(input.value) || 0;
                BoxManager.setBbox(BoxManager.selectedBoxId, bbox);
            });
        });
    },

    /**
     * 显示选中框的信息
     */
    updateBoxInfo(box) {
        const infoEl = document.getElementById('box-info');
        infoEl.innerHTML = `
            <div class="info-row"><span class="info-label">ID:</span> ${box.id}</div>
            <div class="info-row"><span class="info-label">标签:</span> ${box.label}</div>
            <div class="info-row"><span class="info-label">置信度:</span> ${box.confidence.toFixed(2)}</div>
            <div class="info-row"><span class="info-label">来源:</span> ${box.manual ? '手动' : '检测'}</div>
        `;

        // 启用输入
        document.getElementById('box-text').disabled = false;
        document.getElementById('box-text').value = box.text;

        document.getElementById('coord-x1').disabled = false;
        document.getElementById('coord-y1').disabled = false;
        document.getElementById('coord-x2').disabled = false;
        document.getElementById('coord-y2').disabled = false;
        document.getElementById('coord-x1').value = Math.round(box.bbox[0]);
        document.getElementById('coord-y1').value = Math.round(box.bbox[1]);
        document.getElementById('coord-x2').value = Math.round(box.bbox[2]);
        document.getElementById('coord-y2').value = Math.round(box.bbox[3]);

        this.updateLabelButtons(box.label);
        this.updateRelationshipInfo(box.id);
    },

    clearBoxInfo() {
        document.getElementById('box-info').innerHTML = '<p class="hint">选择一个框查看详情</p>';
        document.getElementById('box-text').disabled = true;
        document.getElementById('box-text').value = '';
        ['x1', 'y1', 'x2', 'y2'].forEach(coord => {
            const input = document.getElementById(`coord-${coord}`);
            input.disabled = true;
            input.value = '';
        });
        document.querySelectorAll('.label-btn').forEach(b => b.classList.remove('active'));
        document.getElementById('relationship-info').innerHTML = '<p class="hint">选择配对/分组模式建立关系</p>';
    },

    updateLabelButtons(activeLabel) {
        document.querySelectorAll('.label-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.label === activeLabel);
        });
    },

    /**
     * 显示选中框的关系信息
     */
    updateRelationshipInfo(boxId) {
        const el = document.getElementById('relationship-info');
        const parts = [];

        // 作为 key 的 KV 对
        const kvAsKey = RelationshipManager.relationships.key_value_pairs.filter(kv => kv.key_box_id === boxId);
        kvAsKey.forEach(kv => {
            const valTexts = kv.value_box_ids.map(vid => {
                const b = BoxManager.getBox(vid);
                return b ? (b.text || b.id) : vid;
            }).join(', ');
            parts.push(`<div class="rel-item">Key → [${valTexts}]</div>`);
        });

        // 作为 value 的 KV 对
        const kvAsVal = RelationshipManager.relationships.key_value_pairs.filter(
            kv => kv.value_box_ids.includes(boxId)
        );
        kvAsVal.forEach(kv => {
            const keyBox = BoxManager.getBox(kv.key_box_id);
            parts.push(`<div class="rel-item">Value ← ${keyBox ? (keyBox.text || keyBox.id) : kv.key_box_id}</div>`);
        });

        // 作为列头的表格组
        const tgAsHC = RelationshipManager.relationships.table_groups.filter(tg => tg.header_cell_ids.includes(boxId));
        tgAsHC.forEach(tg => {
            parts.push(`<div class="rel-item">表格列头 (${tg.id}): ${tg.rows.length} 行</div>`);
        });

        // 嵌套
        const nvAsKey = RelationshipManager.relationships.nested_values.filter(nv => nv.key_box_id === boxId);
        nvAsKey.forEach(nv => {
            const count = nv.selected_box_ids ? nv.selected_box_ids.length : 0;
            parts.push(`<div class="rel-item">嵌套 Key (${nv.id}): ${count} 个 cell</div>`);
        });

        if (parts.length === 0) {
            el.innerHTML = '<p class="hint">无关系</p>';
        } else {
            el.innerHTML = parts.join('');
        }
    },

    /**
     * 更新关系树视图
     */
    updateRelationshipTree() {
        const el = document.getElementById('relationship-tree');
        const parts = [];

        // KV 对
        const kvPairs = RelationshipManager.relationships.key_value_pairs;
        if (kvPairs.length > 0) {
            parts.push('<div class="tree-group-header">KV 配对</div>');
            kvPairs.forEach(kv => {
                const keyBox = BoxManager.getBox(kv.key_box_id);
                const keyText = keyBox ? (keyBox.text || keyBox.id) : kv.key_box_id;
                const valTexts = kv.value_box_ids.map(vid => {
                    const b = BoxManager.getBox(vid);
                    return b ? (b.text || b.id) : vid;
                }).join(', ');
                parts.push(`<div class="tree-item kv" data-rel-type="kv" data-rel-id="${kv.id}">
                    ${keyText} → ${valTexts}
                    <span class="tree-delete-btn" data-rel-type="kv" data-rel-id="${kv.id}">&times;</span>
                </div>`);
            });
        }

        // 表格分组
        const tableGroups = RelationshipManager.relationships.table_groups;
        if (tableGroups.length > 0) {
            parts.push('<div class="tree-group-header">表格分组</div>');
            tableGroups.forEach(tg => {
                const colNames = tg.header_cell_ids.map(hcid => {
                    const b = BoxManager.getBox(hcid);
                    return b ? (b.text || b.id) : hcid;
                }).join(', ');
                parts.push(`<div class="tree-item tg" data-rel-type="tg" data-rel-id="${tg.id}">
                    ${tg.id}: [${colNames}] (${tg.rows.length} 行)
                    <span class="tree-delete-btn" data-rel-type="tg" data-rel-id="${tg.id}">&times;</span>
                </div>`);
            });
        }

        // 嵌套
        const nestedValues = RelationshipManager.relationships.nested_values;
        if (nestedValues.length > 0) {
            parts.push('<div class="tree-group-header">嵌套关系</div>');
            nestedValues.forEach(nv => {
                const keyBox = BoxManager.getBox(nv.key_box_id);
                const keyText = keyBox ? (keyBox.text || keyBox.id) : nv.key_box_id;
                const count = nv.selected_box_ids ? nv.selected_box_ids.length : 0;
                const kvCount = nv.included_kv_ids ? nv.included_kv_ids.length : 0;
                const tgCount = nv.included_tg_ids ? nv.included_tg_ids.length : 0;
                let detail = `${count} cell`;
                if (kvCount) detail += `, ${kvCount} KV`;
                if (tgCount) detail += `, ${tgCount} TG`;
                parts.push(`<div class="tree-item nv" data-rel-type="nv" data-rel-id="${nv.id}">
                    ${keyText} → [${detail}]
                    <span class="tree-delete-btn" data-rel-type="nv" data-rel-id="${nv.id}">&times;</span>
                </div>`);
            });
        }

        if (parts.length === 0) {
            el.innerHTML = '<p class="hint">暂无关系</p>';
        } else {
            el.innerHTML = parts.join('');
        }

        // 绑定删除事件
        el.querySelectorAll('.tree-delete-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const type = btn.dataset.relType;
                const id = btn.dataset.relId;
                RelationshipManager.deleteRelation(type, id);
            });
        });

        // 绑定点击选中关联的框
        el.querySelectorAll('.tree-item').forEach(item => {
            item.addEventListener('click', (e) => {
                if (e.target.classList.contains('tree-delete-btn')) return;
                const type = item.dataset.relType;
                const id = item.dataset.relId;
                this.highlightRelation(type, id);
            });
        });
    },

    /**
     * 高亮关系涉及的框
     */
    highlightRelation(type, id) {
        BoxManager.deselectAll();
        let boxIds = [];

        if (type === 'kv') {
            const kv = RelationshipManager.relationships.key_value_pairs.find(r => r.id === id);
            if (kv) boxIds = [kv.key_box_id, ...kv.value_box_ids];
        } else if (type === 'tg') {
            const tg = RelationshipManager.relationships.table_groups.find(r => r.id === id);
            if (tg) {
                boxIds = [...tg.header_cell_ids];
                tg.rows.forEach(row => boxIds.push(...row.cell_ids));
            }
        } else if (type === 'nv') {
            const nv = RelationshipManager.relationships.nested_values.find(r => r.id === id);
            if (nv) {
                boxIds = [nv.key_box_id];
                if (nv.selected_box_ids) boxIds.push(...nv.selected_box_ids);
            }
        }

        boxIds.forEach(bid => BoxManager.highlightBox(bid, true));
    },
};
