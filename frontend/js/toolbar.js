/**
 * 工具栏 - 导航、缩放、模式切换
 */
const Toolbar = {
    init() {
        // PDF 选择和转换
        document.getElementById('btn-convert').addEventListener('click', () => this.convertPDF());

        // 翻页
        document.getElementById('btn-prev-page').addEventListener('click', () => App.prevPage());
        document.getElementById('btn-next-page').addEventListener('click', () => App.nextPage());

        // 模式切换
        document.getElementById('btn-mode-select').addEventListener('click', () => App.setMode('select'));
        document.getElementById('btn-mode-draw').addEventListener('click', () => App.setMode('draw'));
        document.getElementById('btn-mode-kv').addEventListener('click', () => App.setMode('kv'));
        document.getElementById('btn-mode-table').addEventListener('click', () => App.setMode('table'));
        document.getElementById('btn-mode-nest').addEventListener('click', () => App.setMode('nest'));

        // 缩放
        document.getElementById('btn-zoom-in').addEventListener('click', () => {
            CanvasManager.setZoom(Math.min(5.0, CanvasManager.scale + 0.1));
        });
        document.getElementById('btn-zoom-out').addEventListener('click', () => {
            CanvasManager.setZoom(Math.max(0.1, CanvasManager.scale - 0.1));
        });
        document.getElementById('btn-zoom-fit').addEventListener('click', () => {
            CanvasManager.zoomToFit();
        });

        // 检测
        document.getElementById('btn-detect').addEventListener('click', () => this.runDetection());

        // 保存
        document.getElementById('btn-save').addEventListener('click', () => App.save());

        // 撤销/重做
        document.getElementById('btn-undo').addEventListener('click', () => App.undo());
        document.getElementById('btn-redo').addEventListener('click', () => App.redo());

        // 模板
        document.getElementById('btn-save-template').addEventListener('click', () => Extraction.saveTemplate());

        // 加载 PDF 列表
        this.loadPDFList();
    },

    async loadPDFList() {
        try {
            const data = await API.listPDFs();
            const select = document.getElementById('pdf-select');
            select.innerHTML = '<option value="">-- 选择 PDF --</option>';
            data.pdfs.forEach(name => {
                const opt = document.createElement('option');
                opt.value = name;
                opt.textContent = name;
                select.appendChild(opt);
            });
        } catch (e) {
            console.error('Failed to load PDFs:', e);
        }
    },

    async convertPDF() {
        const select = document.getElementById('pdf-select');
        const filename = select.value;
        if (!filename) {
            alert('请先选择一个 PDF 文件');
            return;
        }

        const btn = document.getElementById('btn-convert');
        btn.disabled = true;
        btn.textContent = '转换中...';

        try {
            const result = await API.convertPDF(filename);
            alert(`转换完成: ${result.pages.length} 页`);
            // 刷新图片列表并加载第一页
            await App.loadImageList();
            // 自动选中该 PDF 的第一页
            const firstPage = result.pages[0];
            if (firstPage) {
                const idx = App.imageList.indexOf(firstPage.image_file);
                if (idx >= 0) {
                    App.currentPageIndex = idx;
                    App.loadCurrentPage();
                }
            }
        } catch (e) {
            alert('转换失败: ' + e.message);
        } finally {
            btn.disabled = false;
            btn.textContent = '转换PDF';
        }
    },

    async runDetection() {
        if (!App.currentImage) {
            alert('请先加载一个图片');
            return;
        }

        const btn = document.getElementById('btn-detect');
        btn.disabled = true;
        btn.textContent = '检测中...';

        try {
            const result = await API.runDetection(App.currentImage);
            if (result.boxes && result.boxes.length > 0) {
                App.pushUndo();

                // 保留旧的嵌套关系
                const savedNested = [...RelationshipManager.relationships.nested_values];
                const savedNVNum = RelationshipManager.nextNVNum;

                // 清除旧框和关系
                BoxManager.clear();
                RelationshipManager.clear();

                // 导入新框
                result.boxes.forEach(boxData => {
                    BoxManager.importBox(boxData);
                });

                // 导入新关系（检测结果本身无关系，但保持接口兼容）
                if (result.relationships) {
                    RelationshipManager.loadRelationships(result.relationships);
                }

                // 恢复嵌套关系
                if (savedNested.length > 0) {
                    RelationshipManager.relationships.nested_values = savedNested;
                    RelationshipManager.nextNVNum = savedNVNum;
                    RelationshipManager.renderRelationLines();
                    Sidebar.updateRelationshipTree();
                }

                App.markDirty();
                document.getElementById('status-boxes').textContent = `框数: ${BoxManager.boxes.length}`;
                alert(`检测到 ${result.boxes.length} 个框`);
            } else {
                alert('未检测到任何框');
            }
        } catch (e) {
            alert('检测失败: ' + e.message);
        } finally {
            btn.disabled = false;
            btn.textContent = '运行检测';
        }
    },

    updatePageInfo() {
        const total = App.imageList.length;
        const current = total > 0 ? App.currentPageIndex + 1 : 0;
        document.getElementById('page-info').textContent = `第 ${current}/${total} 页`;
    },
};
