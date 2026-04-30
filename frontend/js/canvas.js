/**
 * Canvas 管理 - Fabric.js 画布、缩放、平移、框渲染
 */
const CanvasManager = {
    /** @type {fabric.Canvas} */
    canvas: null,
    /** @type {fabric.Image} */
    bgImage: null,
    imageWidth: 0,
    imageHeight: 0,
    scale: 1.0,
    isPanning: false,
    lastPanPoint: null,

    LABEL_COLORS: {
        key: '#e74c3c',
        value: '#3498db',
        header_cell: '#e67e22',
        row_value: '#9b59b6',
        standalone: '#95a5a6',
    },

    init() {
        const wrapper = document.getElementById('canvas-wrapper');
        this.canvas = new fabric.Canvas('annotation-canvas', {
            selection: false,
            preserveObjectStacking: true,
        });

        // 初始大小
        this.resizeCanvas();
        window.addEventListener('resize', () => this.resizeCanvas());

        // 鼠标滚轮缩放
        this.canvas.on('mouse:wheel', (opt) => {
            const delta = opt.e.deltaY;
            let newScale = this.scale + (delta > 0 ? -0.1 : 0.1);
            newScale = Math.max(0.1, Math.min(5.0, newScale));
            this.setZoom(newScale);
            opt.e.preventDefault();
            opt.e.stopPropagation();
        });

        // 中键平移 — 用原生 DOM 事件，避免 Fabric.js / 浏览器吃掉中键
        wrapper.addEventListener('mousedown', (e) => {
            if (e.button === 1) {
                e.preventDefault();
                this.isPanning = true;
                this.lastPanPoint = { x: e.clientX, y: e.clientY };
            }
        });

        wrapper.addEventListener('mousemove', (e) => {
            if (this.isPanning && this.lastPanPoint) {
                const dx = e.clientX - this.lastPanPoint.x;
                const dy = e.clientY - this.lastPanPoint.y;
                const vpt = this.canvas.viewportTransform;
                vpt[4] += dx;
                vpt[5] += dy;
                this.canvas.requestRenderAll();
                this.lastPanPoint = { x: e.clientX, y: e.clientY };
            }
        });

        wrapper.addEventListener('mouseup', (e) => {
            if (e.button === 1) {
                this.isPanning = false;
                this.lastPanPoint = null;
            }
        });

        // 阻止中键默认自动滚动
        wrapper.addEventListener('auxclick', (e) => {
            if (e.button === 1) e.preventDefault();
        });

        // 更新状态栏坐标
        this.canvas.on('mouse:move', (opt) => {
            const pointer = this.canvas.getPointer(opt.e);
            const imgX = Math.round(pointer.x / this.scale);
            const imgY = Math.round(pointer.y / this.scale);
            document.getElementById('status-cursor').textContent = `坐标: ${imgX}, ${imgY}`;
        });

        // 光标坐标
        this.canvas.on('mouse:out', () => {
            document.getElementById('status-cursor').textContent = '坐标: -, -';
        });
    },

    resizeCanvas() {
        const wrapper = document.getElementById('canvas-wrapper');
        this.canvas.setWidth(wrapper.clientWidth);
        this.canvas.setHeight(wrapper.clientHeight);
        this.canvas.requestRenderAll();
    },

    async loadImage(url) {
        return new Promise((resolve, reject) => {
            fabric.Image.fromURL(url, (img) => {
                if (!img) {
                    reject(new Error('Failed to load image'));
                    return;
                }
                // 移除旧背景
                if (this.bgImage) {
                    this.canvas.remove(this.bgImage);
                }
                this.bgImage = img;
                this.imageWidth = img.width;
                this.imageHeight = img.height;

                img.set({
                    selectable: false,
                    evented: false,
                    originX: 'left',
                    originY: 'top',
                });

                this.canvas.add(img);
                this.canvas.sendToBack(img);

                // 适应窗口
                this.zoomToFit();
                resolve({ width: img.width, height: img.height });
            }, { crossOrigin: 'anonymous' });
        });
    },

    setZoom(newScale) {
        this.scale = newScale;
        const vpt = this.canvas.viewportTransform;
        // 保持当前中心点
        const center = this.canvas.getCenter();
        this.canvas.zoomToPoint(new fabric.Point(center.left, center.top), this.scale);
        this.canvas.requestRenderAll();
        document.getElementById('zoom-level').textContent = Math.round(this.scale * 100) + '%';
    },

    zoomToFit() {
        if (!this.bgImage) return;
        const wrapper = document.getElementById('canvas-wrapper');
        const ww = wrapper.clientWidth;
        const wh = wrapper.clientHeight;
        const scaleX = ww / this.imageWidth;
        const scaleY = wh / this.imageHeight;
        this.scale = Math.min(scaleX, scaleY) * 0.95;

        // 重置 viewport
        this.canvas.setViewportTransform([1, 0, 0, 1, 0, 0]);
        this.canvas.zoomToPoint(new fabric.Point(0, 0), this.scale);

        // 居中
        const scaledW = this.imageWidth * this.scale;
        const scaledH = this.imageHeight * this.scale;
        const offsetX = (ww - scaledW) / 2;
        const offsetY = (wh - scaledH) / 2;
        const vpt = this.canvas.viewportTransform;
        vpt[4] = offsetX;
        vpt[5] = offsetY;

        this.canvas.requestRenderAll();
        document.getElementById('zoom-level').textContent = Math.round(this.scale * 100) + '%';
    },

    /**
     * 创建 Fabric 矩形表示一个框
     */
    createBoxRect(boxData) {
        const color = this.LABEL_COLORS[boxData.label] || '#999';
        const [x1, y1, x2, y2] = boxData.bbox;
        const rect = new fabric.Rect({
            left: x1,
            top: y1,
            width: x2 - x1,
            height: y2 - y1,
            fill: color + '22',
            stroke: color,
            strokeWidth: 2 / this.scale,
            cornerSize: 8 / this.scale,
            cornerColor: color,
            transparentCorners: false,
            hasRotatingPoint: false,
            lockRotation: true,
            boxId: boxData.id,
            boxLabel: boxData.label,
        });

        // 标签文字
        const label = new fabric.Text(boxData.label + (boxData.text ? ': ' + boxData.text.substring(0, 10) : ''), {
            left: x1 + 2,
            top: y1 - 14 / this.scale,
            fontSize: 12 / this.scale,
            fill: color,
            fontFamily: 'sans-serif',
            selectable: false,
            evented: false,
            boxId: boxData.id,
            isLabel: true,
        });

        return { rect, label };
    },

    /**
     * 绘制带箭头的关系连线
     */
    drawRelationLine(fromBox, toBox, color = '#ff6600', dashed = false) {
        const [fx1, fy1, fx2, fy2] = fromBox.bbox;
        const [tx1, ty1, tx2, ty2] = toBox.bbox;

        // 从 from 框中心出发，到 to 框中心
        const startX = (fx1 + fx2) / 2;
        const startY = (fy1 + fy2) / 2;
        const endX = (tx1 + tx2) / 2;
        const endY = (ty1 + ty2) / 2;

        const sw = 1.5 / this.scale;
        const arrowSize = 8 / this.scale;

        // 计算箭头角度
        const angle = Math.atan2(endY - startY, endX - startX);

        // 箭头两翼的点
        const ax1 = endX - arrowSize * Math.cos(angle - Math.PI / 6);
        const ay1 = endY - arrowSize * Math.sin(angle - Math.PI / 6);
        const ax2 = endX - arrowSize * Math.cos(angle + Math.PI / 6);
        const ay2 = endY - arrowSize * Math.sin(angle + Math.PI / 6);

        // 线段
        const line = new fabric.Line([startX, startY, endX, endY], {
            stroke: color,
            strokeWidth: sw,
            strokeDashArray: dashed ? [5 / this.scale, 3 / this.scale] : null,
            selectable: false,
            evented: false,
            isRelationLine: true,
        });

        // 箭头
        const arrow = new fabric.Polygon(
            [{ x: endX, y: endY }, { x: ax1, y: ay1 }, { x: ax2, y: ay2 }],
            {
                fill: color,
                stroke: color,
                strokeWidth: sw,
                selectable: false,
                evented: false,
                isRelationLine: true,
            }
        );

        this.canvas.add(line);
        this.canvas.add(arrow);
        this.canvas.sendToBack(arrow);
        this.canvas.sendToBack(line);
        if (this.bgImage) {
            this.canvas.sendToBack(this.bgImage);
        }
    },

    clearRelationLines() {
        const lines = this.canvas.getObjects().filter(o => o.isRelationLine);
        lines.forEach(l => this.canvas.remove(l));
    },

    removeAllBoxes() {
        const toRemove = this.canvas.getObjects().filter(o => o.boxId || o.isRelationLine);
        toRemove.forEach(o => this.canvas.remove(o));
    },
};
