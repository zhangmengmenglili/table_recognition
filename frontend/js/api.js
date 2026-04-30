/**
 * API 调用封装
 */
const API = {
    async listPDFs() {
        const resp = await fetch('/api/pdfs');
        return resp.json();
    },

    async convertPDF(filename) {
        const resp = await fetch('/api/pdf/convert', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename }),
        });
        if (!resp.ok) {
            const err = await resp.json();
            throw new Error(err.detail || 'PDF转换失败');
        }
        return resp.json();
    },

    async listImages() {
        const resp = await fetch('/api/images');
        return resp.json();
    },

    imageURL(filename) {
        return `/api/images/${encodeURIComponent(filename)}`;
    },

    async loadAnnotation(imageName) {
        const resp = await fetch(`/api/annotations/${encodeURIComponent(imageName)}`);
        return resp.json();
    },

    async saveAnnotation(imageName, data) {
        const resp = await fetch(`/api/annotations/${encodeURIComponent(imageName)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        });
        if (!resp.ok) {
            const err = await resp.json();
            throw new Error(err.detail || '保存失败');
        }
        return resp.json();
    },

    async runDetection(imageFile) {
        const resp = await fetch('/api/detection/run', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image_file: imageFile }),
        });
        if (!resp.ok) {
            const err = await resp.json();
            throw new Error(err.detail || '检测失败');
        }
        return resp.json();
    },

    // ========== 模板 & 提取 ==========

    async saveTemplate(data) {
        const resp = await fetch('/api/templates/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        });
        if (!resp.ok) {
            const err = await resp.json();
            throw new Error(err.detail || '保存模板失败');
        }
        return resp.json();
    },

    async listTemplates() {
        const resp = await fetch('/api/templates');
        return resp.json();
    },

    async getTemplate(name) {
        const resp = await fetch(`/api/templates/${encodeURIComponent(name)}`);
        if (!resp.ok) throw new Error('模板不存在');
        return resp.json();
    },

    async deleteTemplate(name) {
        const resp = await fetch(`/api/templates/${encodeURIComponent(name)}`, {
            method: 'DELETE',
        });
        return resp.json();
    },

    async runExtraction(data) {
        // 批量提取（多页）
        const resp = await fetch('/api/extraction/batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        });
        if (!resp.ok) {
            const err = await resp.json();
            throw new Error(err.detail || '提取失败');
        }
        return resp.json();
    },
};
