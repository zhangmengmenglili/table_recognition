/**
 * 模板提取模块
 * 核心流程：保存模板 → 选 PDF → 分配模板 → 批量提取 → 结果展示 → 导出
 */
const Extraction = {

    _lastResult: null,

    // ==================== 保存模板 ====================

    async saveTemplate() {
        if (!App.currentImage) {
            alert('请先加载一个图片');
            return;
        }
        if (BoxManager.boxes.length === 0) {
            alert('当前没有标注框，请先标注或运行检测');
            return;
        }

        const stem = App.currentImage.replace(/\.[^.]+$/, '');
        const name = prompt('请输入模板名称:', stem);
        if (!name) return;

        try {
            await API.saveTemplate({
                template_name: name,
                image_file: App.currentImage,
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
                    nested_values: RelationshipManager.relationships.nested_values.map(r => ({ ...r })),
                },
            });
            alert(`模板 "${name}" 已保存`);
        } catch (e) {
            alert('保存模板失败: ' + e.message);
        }
    },

    // ==================== 提取弹窗（主流程）====================

    async showExtractionDialog() {
        // 获取模板列表 + 图片列表
        let templates = [];
        let images = [];
        try {
            const [tData, iData] = await Promise.all([
                API.listTemplates(),
                API.listImages(),
            ]);
            templates = tData.templates || [];
            images = iData.images || [];
        } catch (e) {
            alert('获取数据失败: ' + e.message);
            return;
        }
        if (templates.length === 0) {
            alert('没有可用模板，请先标注并保存模板');
            return;
        }
        if (images.length === 0) {
            alert('没有可用图片，请先转换 PDF');
            return;
        }

        // 按 PDF 分组图片：{"xxx.pdf": ["xxx_page_0.png", ...]}
        const pdfGroups = {};
        for (const img of images) {
            // 图片名格式：pdfname_page_N.png
            const match = img.match(/^(.+)_page_\d+\.\w+$/);
            const pdfName = match ? match[1] : '_其他';
            if (!pdfGroups[pdfName]) pdfGroups[pdfName] = [];
            pdfGroups[pdfName].push(img);
        }

        this._removeDialog();

        const overlay = document.createElement('div');
        overlay.id = 'extraction-overlay';
        overlay.className = 'modal-overlay';

        // PDF 选择器 options
        const pdfOptions = Object.keys(pdfGroups)
            .map(p => `<option value="${p}">${p}</option>`)
            .join('');

        const templateOptions = templates
            .map(t => `<option value="${t}">${t}</option>`)
            .join('');

        overlay.innerHTML = `
            <div class="modal-dialog extraction-dialog">
                <div class="modal-header">
                    <h3>模板提取</h3>
                    <button class="modal-close" id="ext-close">&times;</button>
                </div>
                <div class="modal-body">
                    <!-- 第1步：选 PDF -->
                    <div class="ext-step">
                        <div class="step-label">1. 选择要识别的 PDF</div>
                        <select id="ext-pdf-select">
                            <option value="">-- 选择 PDF --</option>
                            ${pdfOptions}
                        </select>
                    </div>

                    <!-- 第2步：页面列表 + 模板分配 -->
                    <div id="ext-pages-section" class="ext-step" style="display:none;">
                        <div class="step-label">2. 为每页分配模板
                            <button id="ext-apply-all-btn" class="small-btn">全部应用</button>
                            <select id="ext-apply-all-tmpl" class="inline-select">
                                ${templateOptions}
                            </select>
                        </div>
                        <div id="ext-page-list" class="page-assign-list"></div>
                    </div>

                    <!-- 第3步：运行 -->
                    <div id="ext-run-section" class="ext-step" style="display:none;">
                        <div class="step-label">3. 运行提取</div>
                        <div class="run-options">
                            <label>IoU 阈值:
                                <input type="number" id="ext-iou" value="0.3" min="0.1" max="0.9" step="0.05">
                            </label>
                        </div>
                        <button id="ext-run-btn" class="primary-btn">开始提取</button>
                        <div id="ext-progress" class="ext-status" style="display:none;"></div>
                    </div>

                    <!-- 结果 -->
                    <div id="ext-result-section" style="display:none;"></div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        // 存储状态
        this._pdfGroups = pdfGroups;
        this._templates = templates;
        this._templateOptions = templateOptions;

        // 事件
        document.getElementById('ext-close').addEventListener('click', () => this._removeDialog());
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) this._removeDialog();
        });

        document.getElementById('ext-pdf-select').addEventListener('change', (e) => {
            this._onPDFSelected(e.target.value);
        });

        document.getElementById('ext-apply-all-btn').addEventListener('click', () => {
            const tmpl = document.getElementById('ext-apply-all-tmpl').value;
            document.querySelectorAll('.page-tmpl-select').forEach(sel => {
                sel.value = tmpl;
            });
        });

        document.getElementById('ext-run-btn').addEventListener('click', () => {
            this._runBatchExtraction();
        });
    },

    _onPDFSelected(pdfName) {
        const pagesSection = document.getElementById('ext-pages-section');
        const runSection = document.getElementById('ext-run-section');
        const resultSection = document.getElementById('ext-result-section');

        if (!pdfName) {
            pagesSection.style.display = 'none';
            runSection.style.display = 'none';
            resultSection.style.display = 'none';
            return;
        }

        const pages = this._pdfGroups[pdfName] || [];
        const list = document.getElementById('ext-page-list');

        list.innerHTML = pages.map((img, i) => `
            <div class="page-assign-row">
                <span class="page-name" title="${img}">第 ${i + 1} 页</span>
                <img class="page-thumb" src="${API.imageURL(img)}" alt="page ${i}">
                <select class="page-tmpl-select" data-image="${img}">
                    <option value="">(跳过)</option>
                    ${this._templateOptions}
                </select>
            </div>
        `).join('');

        // 自动匹配：如果模板名和图片名一致，自动选中
        list.querySelectorAll('.page-tmpl-select').forEach(sel => {
            const imgName = sel.dataset.image.replace(/\.[^.]+$/, '');
            for (const t of this._templates) {
                if (imgName === t || imgName.includes(t) || t.includes(imgName)) {
                    sel.value = t;
                    break;
                }
            }
        });

        pagesSection.style.display = 'block';
        runSection.style.display = 'block';
        resultSection.style.display = 'none';
    },

    async _runBatchExtraction() {
        // 收集页面分配
        const assigns = [];
        document.querySelectorAll('.page-tmpl-select').forEach(sel => {
            if (sel.value) {
                assigns.push({
                    image_file: sel.dataset.image,
                    template_name: sel.value,
                });
            }
        });

        if (assigns.length === 0) {
            alert('请至少为一页分配模板');
            return;
        }

        const btn = document.getElementById('ext-run-btn');
        const progress = document.getElementById('ext-progress');
        btn.disabled = true;
        btn.textContent = '提取中...';
        progress.style.display = 'block';
        progress.textContent = `正在提取 ${assigns.length} 页...`;
        progress.className = 'ext-status running';

        try {
            const result = await API.runExtraction({
                pages: assigns,
                iou_threshold: parseFloat(document.getElementById('ext-iou').value),
            });
            this._lastResult = result;
            this._showBatchResult(result);
            progress.textContent = `提取完成！共 ${result.pages.length} 页`;
            progress.className = 'ext-status done';
        } catch (e) {
            progress.textContent = '提取失败: ' + e.message;
            progress.className = 'ext-status error';
        } finally {
            btn.disabled = false;
            btn.textContent = '开始提取';
        }
    },

    // ==================== 结果展示 ====================

    _showBatchResult(result) {
        const container = document.getElementById('ext-result-section');
        container.style.display = 'block';

        let html = '<div class="result-header"><h4>提取结果</h4></div>';

        for (const page of result.pages) {
            const matchPct = ((page.match_rate || 0) * 100).toFixed(1);
            const badgeClass = (page.match_rate >= 0.8) ? 'good' : (page.match_rate >= 0.5) ? 'ok' : 'bad';

            html += `
                <div class="page-result-block">
                    <div class="page-result-header">
                        <strong>${this._esc(page.image_file || '')}</strong>
                        <span class="tmpl-tag">模板: ${this._esc(page.template_name || '')}</span>
                        <span class="match-badge ${badgeClass}">
                            ${matchPct}% (${page.matched_cells}/${page.total_template_cells})
                        </span>
                    </div>
            `;

            if (page.error) {
                html += `<div class="ext-status error">${this._esc(page.error)}</div>`;
            } else {
                // KV
                const kvEntries = Object.entries(page.key_values || {});
                if (kvEntries.length > 0) {
                    html += `<table class="result-table"><tr><th>Key</th><th>Value</th></tr>`;
                    for (const [k, v] of kvEntries) {
                        const cls = (v || '').includes('[未匹配]') ? 'class="unmatched"' : '';
                        html += `<tr ${cls}><td>${this._esc(k)}</td><td>${this._esc(v)}</td></tr>`;
                    }
                    html += `</table>`;
                }

                // Table Groups
                for (const [groupName, rows] of Object.entries(page.table_groups || {})) {
                    if (!rows || rows.length === 0) continue;
                    const cols = Object.keys(rows[0]);
                    html += `<div class="tg-label">表格: ${this._esc(groupName)}</div>`;
                    html += `<table class="result-table"><tr>`;
                    for (const c of cols) html += `<th>${this._esc(c)}</th>`;
                    html += `</tr>`;
                    for (const row of rows) {
                        html += `<tr>`;
                        for (const c of cols) {
                            const val = row[c] || '';
                            const cls = val.includes('[未匹配]') ? 'class="unmatched"' : '';
                            html += `<td ${cls}>${this._esc(val)}</td>`;
                        }
                        html += `</tr>`;
                    }
                    html += `</table>`;
                }
            }
            html += `</div>`;
        }

        // 导出
        html += `
            <div class="export-buttons">
                <button id="ext-export-json" class="export-btn">导出 JSON</button>
                <button id="ext-export-csv" class="export-btn">导出 CSV</button>
            </div>
        `;

        container.innerHTML = html;

        document.getElementById('ext-export-json').addEventListener('click', () => this._downloadJSON());
        document.getElementById('ext-export-csv').addEventListener('click', () => this._downloadCSV());
    },

    // ==================== 导出 ====================

    _downloadJSON() {
        if (!this._lastResult) return;
        const json = JSON.stringify(this._lastResult, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'extraction_result.json';
        a.click();
        URL.revokeObjectURL(url);
    },

    _downloadCSV() {
        if (!this._lastResult) return;
        let csv = '\uFEFF';  // BOM

        for (const page of this._lastResult.pages) {
            csv += `"${this._csvEsc(page.image_file || '')}","模板: ${this._csvEsc(page.template_name || '')}","匹配率: ${((page.match_rate || 0) * 100).toFixed(1)}%"\n`;

            // KV
            const kvEntries = Object.entries(page.key_values || {});
            if (kvEntries.length > 0) {
                csv += 'Key,Value\n';
                for (const [k, v] of kvEntries) {
                    csv += `"${this._csvEsc(k)}","${this._csvEsc(v)}"\n`;
                }
            }

            // Table Groups
            for (const [name, rows] of Object.entries(page.table_groups || {})) {
                csv += `\n"表格: ${this._csvEsc(name)}"\n`;
                if (rows && rows.length > 0) {
                    const cols = Object.keys(rows[0]);
                    csv += cols.map(c => `"${this._csvEsc(c)}"`).join(',') + '\n';
                    for (const row of rows) {
                        csv += cols.map(c => `"${this._csvEsc(row[c] || '')}"`).join(',') + '\n';
                    }
                }
            }
            csv += '\n---\n';
        }

        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'extraction_result.csv';
        a.click();
        URL.revokeObjectURL(url);
    },

    // ==================== 工具方法 ====================

    _esc(str) {
        const d = document.createElement('div');
        d.textContent = str;
        return d.innerHTML;
    },

    _csvEsc(str) {
        return (str || '').replace(/"/g, '""');
    },

    _removeDialog() {
        const el = document.getElementById('extraction-overlay');
        if (el) el.remove();
    },
};
