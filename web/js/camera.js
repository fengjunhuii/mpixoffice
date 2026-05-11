// Camera — viewport management for zoom & pan
// US-003: Ctrl+scroll zoom (1x~10x), middle-click pan, boundary limits

class Camera {
    constructor(canvas) {
        this.canvas = canvas;
        this.offsetX = 0;
        this.offsetY = 0;
        this.zoom = 1;

        this.MIN_ZOOM = 0.3;
        this.MAX_ZOOM = 10;
        this.ZOOM_STEP = 0.15;

        this._panning = false;
        this._panStartX = 0;
        this._panStartY = 0;
        this._panOffsetStartX = 0;
        this._panOffsetStartY = 0;

        this._bound = {};
    }

    attach() {
        const b = this._bound;
        b.wheel = (e) => this._onWheel(e);
        b.mouseDown = (e) => this._onMouseDown(e);
        b.mouseMove = (e) => this._onMouseMove(e);
        b.mouseUp = (e) => this._onMouseUp(e);
        b.contextMenu = (e) => e.preventDefault();

        this.canvas.addEventListener('wheel', b.wheel, { passive: false });
        this.canvas.addEventListener('mousedown', b.mouseDown);
        this.canvas.addEventListener('mousemove', b.mouseMove);
        window.addEventListener('mouseup', b.mouseUp);
        this.canvas.addEventListener('contextmenu', b.contextMenu);
    }

    detach() {
        const b = this._bound;
        this.canvas.removeEventListener('wheel', b.wheel);
        this.canvas.removeEventListener('mousedown', b.mouseDown);
        this.canvas.removeEventListener('mousemove', b.mouseMove);
        window.removeEventListener('mouseup', b.mouseUp);
        this.canvas.removeEventListener('contextmenu', b.contextMenu);
    }

    // Center the layout in the viewport
    center(layoutWidth, layoutHeight, tileSize) {
        const cw = this.canvas.width;
        const ch = this.canvas.height;
        const lw = layoutWidth * tileSize;
        const lh = layoutHeight * tileSize;
        this.offsetX = Math.floor((cw - lw * this.zoom) / 2);
        this.offsetY = Math.floor((ch - lh * this.zoom) / 2);
    }

    zoomIn(mouseX, mouseY) {
        this._zoomAt(mouseX, mouseY, this.zoom + this.ZOOM_STEP);
    }

    zoomOut(mouseX, mouseY) {
        this._zoomAt(mouseX, mouseY, this.zoom - this.ZOOM_STEP);
    }

    get atMinZoom() {
        return this.zoom <= this.MIN_ZOOM;
    }

    get atMaxZoom() {
        return this.zoom >= this.MAX_ZOOM;
    }

    _zoomAt(mx, my, newZoom) {
        newZoom = Math.max(this.MIN_ZOOM, Math.min(this.MAX_ZOOM, newZoom));
        if (newZoom === this.zoom) return;

        const ratio = newZoom / this.zoom;
        this.offsetX = mx - (mx - this.offsetX) * ratio;
        this.offsetY = my - (my - this.offsetY) * ratio;
        this.zoom = newZoom;
    }

    _onWheel(e) {
        if (!e.ctrlKey) return;
        e.preventDefault();

        const rect = this.canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;

        const delta = -e.deltaY * 0.005;
        const newZoom = this.zoom + delta * this.zoom;
        this._zoomAt(mx, my, newZoom);
    }

    _onMouseDown(e) {
        if (e.button === 1) { // middle button
            e.preventDefault();
            this._panning = true;
            this._panStartX = e.clientX;
            this._panStartY = e.clientY;
            this._panOffsetStartX = this.offsetX;
            this._panOffsetStartY = this.offsetY;
            this.canvas.style.cursor = 'grabbing';
        }
    }

    _onMouseMove(e) {
        if (!this._panning) return;
        this.offsetX = this._panOffsetStartX + (e.clientX - this._panStartX);
        this.offsetY = this._panOffsetStartY + (e.clientY - this._panStartY);
    }

    _onMouseUp(e) {
        if (e.button === 1 && this._panning) {
            this._panning = false;
            this.canvas.style.cursor = '';
        }
    }
}
