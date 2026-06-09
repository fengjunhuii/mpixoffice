// OfficeRenderer — Canvas 2D pixel-art office renderer with off-screen caching
// US-002: renders 20x27 tile grid, 4-bit bitmask walls, 8 furniture types

class OfficeRenderer {
    constructor(canvas, camera) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.camera = camera;
        this.layout = null;
        this.tileSize = 32;

        // Off-screen canvas for static layer (floor + walls)
        this.staticCanvas = document.createElement('canvas');
        this.staticCtx = this.staticCanvas.getContext('2d');
        this.staticDirty = true;

        // Tile lookup for bitmask calculations
        this.tileMap = new Map();

        // Characters to render on top of the scene
        this.characters = [];

        // Cached obstacle set for pathfinding (walls + furniture positions)
        this._obstacleCache = null;
        this._obstacleDirty = true;

        // US-020: Seat occupancy tracking
        this.occupiedSeats = new Set();
    }

    setLayout(layout) {
        this.layout = layout;
        this.tileMap.clear();
        if (layout && layout.tiles) {
            for (const tile of layout.tiles) {
                this.tileMap.set(tile.x + ',' + tile.y, tile);
            }
        }
        this.staticDirty = true;
        this._obstacleDirty = true;
    }

    resize(width, height) {
        this.canvas.width = width;
        this.canvas.height = height;
    }

    // --- Tile helpers ---

    _isWall(x, y) {
        const t = this.tileMap.get(x + ',' + y);
        return t != null && t.type === 'wall';
    }

    // Build and cache obstacle set for pathfinding (walls + furniture tiles)
    getObstacles() {
        if (!this._obstacleDirty && this._obstacleCache) return this._obstacleCache;

        const set = new Set();
        // Add wall tiles
        if (this.layout && this.layout.tiles) {
            for (const tile of this.layout.tiles) {
                if (tile.type === 'wall') {
                    set.add(tile.x + ',' + tile.y);
                }
            }
        }
        // Add furniture positions
        if (this.layout && this.layout.furniture) {
            for (const furn of this.layout.furniture) {
                set.add(furn.x + ',' + furn.y);
            }
        }
        this._obstacleCache = set;
        this._obstacleDirty = false;
        return set;
    }

    // US-020: Update seat occupancy for rendering
    updateOccupiedSeats(seatOccupancy, layoutSeats) {
        this.occupiedSeats.clear();
        for (var idx in seatOccupancy) {
            var seat = layoutSeats[parseInt(idx)];
            if (seat) {
                this.occupiedSeats.add(seat.x + ',' + seat.y);
            }
        }
    }

    // 4-bit bitmask: top=8, right=4, bottom=2, left=1
    _wallBitmask(x, y) {
        let m = 0;
        if (this._isWall(x, y - 1)) m |= 8;
        if (this._isWall(x + 1, y)) m |= 4;
        if (this._isWall(x, y + 1)) m |= 2;
        if (this._isWall(x - 1, y)) m |= 1;
        return m;
    }

    // --- Color utilities ---

    _parseHex(hex) {
        return [
            parseInt(hex.slice(1, 3), 16),
            parseInt(hex.slice(3, 5), 16),
            parseInt(hex.slice(5, 7), 16),
        ];
    }

    _toHex(r, g, b) {
        const c = v => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0');
        return '#' + c(r) + c(g) + c(b);
    }

    _lighten(hex, amt) {
        const [r, g, b] = this._parseHex(hex);
        return this._toHex(r + amt, g + amt, b + amt);
    }

    _darken(hex, amt) {
        const [r, g, b] = this._parseHex(hex);
        return this._toHex(r - amt, g - amt, b - amt);
    }

    // --- Static layer (floor + walls) ---

    _renderStatic() {
        if (!this.layout || !this.staticDirty) return;

        const { width, height } = this.layout;
        const ts = this.tileSize;
        this.staticCanvas.width = width * ts;
        this.staticCanvas.height = height * ts;
        const ctx = this.staticCtx;

        // Draw floor for every non-wall tile within the grid
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                if (!this._isWall(x, y)) {
                    var customFloor = this.tileMap.get(x + ',' + y);
                    if (customFloor && customFloor.type === 'floor' && customFloor.color) {
                        this._drawFloor(ctx, x, y, customFloor.color);
                    } else {
                        this._drawFloor(ctx, x, y);
                    }
                }
            }
        }

        // Draw walls with bitmask auto-tiling
        for (const tile of this.layout.tiles) {
            if (tile.type === 'wall') {
                const mask = this._wallBitmask(tile.x, tile.y);
                this._drawWall(ctx, tile.x, tile.y, mask, tile.color || '#5a5a8e');
            }
        }

        this.staticDirty = false;
    }

    _drawFloor(ctx, x, y, customColor) {
        const ts = this.tileSize;
        const px = x * ts;
        const py = y * ts;
        if (customColor) {
            ctx.fillStyle = customColor;
            ctx.fillRect(px, py, ts, ts);
            ctx.strokeStyle = 'rgba(255,255,255,0.05)';
            ctx.lineWidth = 1;
            ctx.strokeRect(px + 0.5, py + 0.5, ts - 1, ts - 1);
        } else {
            const dark = (x + y) % 2 === 0;
            ctx.fillStyle = dark ? '#3a3a5e' : '#3e3e66';
            ctx.fillRect(px, py, ts, ts);
            ctx.strokeStyle = 'rgba(255,255,255,0.03)';
            ctx.lineWidth = 1;
            ctx.strokeRect(px + 0.5, py + 0.5, ts - 1, ts - 1);
        }
    }

    _drawWall(ctx, x, y, mask, base) {
        const ts = this.tileSize;
        const px = x * ts;
        const py = y * ts;
        const s = 2; // pixel scale for detail
        const border = 3 * s; // 6px border

        const light = this._lighten(base, 15);
        const dark = this._darken(base, 25);
        const corner = this._darken(base, 40);

        // Base fill
        ctx.fillStyle = base;
        ctx.fillRect(px, py, ts, ts);

        // Lighter inner face — expand into connected sides
        const ix = px + (!(mask & 1) ? border : 0);
        const iy = py + (!(mask & 8) ? border : 0);
        const iw = ts - (!(mask & 1) ? border : 0) - (!(mask & 4) ? border : 0);
        const ih = ts - (!(mask & 8) ? border : 0) - (!(mask & 2) ? border : 0);
        ctx.fillStyle = light;
        ctx.fillRect(ix, iy, iw, ih);

        // Dark edge on non-connected sides
        ctx.fillStyle = dark;
        if (!(mask & 8)) ctx.fillRect(px, py, ts, border);          // top
        if (!(mask & 2)) ctx.fillRect(px, py + ts - border, ts, border); // bottom
        if (!(mask & 1)) ctx.fillRect(px, py, border, ts);           // left
        if (!(mask & 4)) ctx.fillRect(px + ts - border, py, border, ts); // right

        // Darker corner dots where two non-connected edges meet
        ctx.fillStyle = corner;
        if (!(mask & 8) && !(mask & 1)) ctx.fillRect(px, py, border, border);
        if (!(mask & 8) && !(mask & 4)) ctx.fillRect(px + ts - border, py, border, border);
        if (!(mask & 2) && !(mask & 1)) ctx.fillRect(px, py + ts - border, border, border);
        if (!(mask & 2) && !(mask & 4)) ctx.fillRect(px + ts - border, py + ts - border, border, border);
    }

    // --- Main render ---

    render() {
        if (!this.layout) return;

        this._renderStatic();

        const w = this.canvas.width;
        const h = this.canvas.height;
        const ts = this.tileSize;
        const cam = this.camera;

        // Clear background
        this.ctx.fillStyle = '#1a1a2e';
        this.ctx.fillRect(0, 0, w, h);

        // Apply camera transform (zoom around camera offset)
        this.ctx.save();
        this.ctx.translate(cam.offsetX, cam.offsetY);
        this.ctx.scale(cam.zoom, cam.zoom);

        // Blit cached static layer at origin (0,0) — transform handles positioning
        this.ctx.drawImage(this.staticCanvas, 0, 0);

        // Draw furniture on top (no offset needed — transform handles it)
        for (const furn of (this.layout.furniture || [])) {
            this._drawFurniture(this.ctx, furn, 0, 0);
        }

        // Draw seat indicators
        for (const seat of (this.layout.seats || [])) {
            this._drawSeat(this.ctx, seat, 0, 0);
        }

        // US-034: Icon mode — simplified 8x8 rendering when agent count is very high
        var iconMode = (typeof DegradationManager !== 'undefined') && DegradationManager.isIconMode();

        // Draw characters on top of scene
        if (iconMode) {
            var _now = performance.now();
            for (const char of this.characters) {
                this._drawIconCharacter(this.ctx, ts, char, _now);
            }
        } else {
            for (const char of this.characters) {
                char.render(this.ctx, ts);
            }

            // US-024: Draw name labels above characters
            for (const char of this.characters) {
                char.renderLabel(this.ctx, ts);
            }

            // US-022: Draw status bubbles above labels
            var now = performance.now();
            for (const char of this.characters) {
                char.renderBubble(this.ctx, ts, now);
            }
        }

        // US-020: Draw replay event bubbles
        if (typeof ReplayManager !== 'undefined' && ReplayManager.isReplaying()) {
            ReplayManager.renderReplayBubbles(this.ctx, ts, now);
        }

        // US-023: Draw sub-agent connection lines
        this._drawSubAgentLines(this.ctx);

        // Draw spawn/despawn effects
        if (typeof SpawnEffects !== 'undefined') {
            SpawnEffects.render(this.ctx);
        }

        // Draw edit cursor preview (hover highlight)
        if (typeof editMode !== 'undefined' && editMode && typeof editHoverTile !== 'undefined' && editHoverTile) {
            this._drawEditCursor(this.ctx, editHoverTile.x, editHoverTile.y);
        }

        this.ctx.restore();
    }

    // US-023: Draw dashed lines between parent and child agents
    _drawSubAgentLines(ctx) {
        const ts = this.tileSize;
        const charMap = {};
        for (const char of this.characters) {
            charMap[char.id] = char;
        }

        for (const char of this.characters) {
            if (!char.parentId || !charMap[char.parentId]) continue;
            if (!char.visible) continue;

            const parent = charMap[char.parentId];
            if (!parent.visible) continue;

            const cx = (char.moving ? char.pixelX : char.tileX * ts) + ts / 2;
            const cy = (char.moving ? char.pixelY : char.tileY * ts) + ts / 2;
            const px = (parent.moving ? parent.pixelX : parent.tileX * ts) + ts / 2;
            const py = (parent.moving ? parent.pixelY : parent.tileY * ts) + ts / 2;

            ctx.save();
            ctx.strokeStyle = 'rgba(200, 150, 255, 0.6)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.lineTo(cx, cy);
            ctx.stroke();
            ctx.setLineDash([]);

            // Task name near child — with background for readability
            var taskName = char.lastMessage || 'Sub-agent';
            if (taskName.length > 12) taskName = taskName.substring(0, 11) + '..';
            ctx.font = '6px monospace';
            ctx.textAlign = 'center';
            var tm = ctx.measureText(taskName);
            ctx.fillStyle = 'rgba(0,0,0,0.65)';
            ctx.fillRect(cx - tm.width / 2 - 2, cy + ts + 3, tm.width + 4, 9);
            ctx.fillStyle = 'rgba(200, 160, 255, 0.9)';
            ctx.fillText(taskName, cx, cy + ts + 10);
            ctx.restore();
        }
    }

    // US-034: Icon mode rendering — 8x8 pixel icon + status color ring
    _drawIconCharacter(ctx, ts, char, now) {
        if (!char.visible) return;

        var px = char.moving ? char.pixelX : char.tileX * ts;
        var py = char.moving ? char.pixelY : char.tileY * ts;

        // Center of tile
        var cx = px + ts / 2;
        var cy = py + ts / 2;

        // Status color ring
        var statusColors = {
            working: '#4ecca3',
            typing: '#5dade2',
            searching: '#f39c12',
            reading: '#9b59b6',
            running_command: '#e67e22',
            waiting_permission: '#e74c3c',
            idle: '#888888',
            spawning: '#4ecca3',
            despawning: '#e74c3c'
        };
        var ringColor = statusColors[char.agentStatus] || '#888888';

        // Zombie visual
        if (char.isZombie) {
            ctx.save();
            ctx.globalAlpha = 0.4;
            ctx.fillStyle = '#666666';
            ctx.fillRect(cx - 4, cy - 4, 8, 8);
            ctx.restore();
            return;
        }

        // 8x8 pixel icon body
        ctx.fillStyle = ringColor;
        ctx.fillRect(cx - 4, cy - 4, 8, 8);

        // Status ring (2px border)
        ctx.strokeStyle = ringColor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, 8, 0, Math.PI * 2);
        ctx.stroke();

        // Mini name (first 3 chars)
        var shortName = char.name.substring(0, 3);
        ctx.save();
        ctx.font = '6px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#cccccc';
        ctx.fillText(shortName, cx, cy + 10);
        ctx.restore();
    }

    // --- Furniture rendering ---

    _drawFurniture(ctx, furn, ox, oy) {
        const ts = this.tileSize;
        const fx = ox + furn.x * ts;
        const fy = oy + furn.y * ts;

        ctx.save();
        ctx.translate(fx + ts / 2, fy + ts / 2);
        ctx.rotate((furn.rotation || 0) * Math.PI / 180);
        ctx.translate(-ts / 2, -ts / 2);

        switch (furn.type) {
            case 'desk':      this._drawDesk(ctx, furn); break;
            case 'chair':     this._drawChair(ctx, furn); break;
            case 'pc':        this._drawPC(ctx, furn); break;
            case 'bookshelf': this._drawBookshelf(ctx, furn); break;
            case 'plant':     this._drawPlant(ctx, furn); break;
            case 'lamp':      this._drawLamp(ctx, furn); break;
            case 'whiteboard':this._drawWhiteboard(ctx, furn); break;
            case 'cooler':    this._drawCooler(ctx, furn); break;
        }

        ctx.restore();
    }

    _drawDesk(ctx, furn) {
        const s = 2;
        const c = furn.color || '#aa8855';
        // Table top
        ctx.fillStyle = c;
        ctx.fillRect(4 * s, 8 * s, 24 * s, 4 * s);
        // Highlight
        ctx.fillStyle = this._lighten(c, 20);
        ctx.fillRect(4 * s, 8 * s, 24 * s, s);
        // Legs
        ctx.fillStyle = this._darken(c, 30);
        ctx.fillRect(5 * s, 12 * s, 2 * s, 4 * s);
        ctx.fillRect(25 * s, 12 * s, 2 * s, 4 * s);
        // Cross bar
        ctx.fillRect(6 * s, 14 * s, 20 * s, s);
    }

    _drawChair(ctx, furn) {
        const s = 2;
        const c = furn.color || '#666688';
        // Backrest
        ctx.fillStyle = this._darken(c, 20);
        ctx.fillRect(10 * s, 4 * s, 6 * s, 3 * s);
        // Seat
        ctx.fillStyle = c;
        ctx.fillRect(8 * s, 7 * s, 10 * s, 4 * s);
        ctx.fillStyle = this._lighten(c, 15);
        ctx.fillRect(8 * s, 7 * s, 10 * s, s);
        // Base
        ctx.fillStyle = this._darken(c, 25);
        ctx.fillRect(9 * s, 11 * s, 2 * s, 4 * s);
        ctx.fillRect(15 * s, 11 * s, 2 * s, 4 * s);
        ctx.fillRect(12 * s, 11 * s, 2 * s, 2 * s);
    }

    _drawPC(ctx, furn) {
        const s = 2;
        // Monitor frame
        ctx.fillStyle = '#222222';
        ctx.fillRect(6 * s, 2 * s, 14 * s, 10 * s);
        // Screen
        ctx.fillStyle = '#1a3a5a';
        ctx.fillRect(7 * s, 3 * s, 12 * s, 8 * s);
        // Screen glow
        ctx.fillStyle = '#5588aa';
        ctx.fillRect(8 * s, 4 * s, 10 * s, 2 * s);
        ctx.fillStyle = '#2a5a7a';
        ctx.fillRect(8 * s, 6 * s, 10 * s, 4 * s);
        // Stand
        ctx.fillStyle = '#333333';
        ctx.fillRect(11 * s, 12 * s, 4 * s, 2 * s);
        ctx.fillRect(10 * s, 14 * s, 6 * s, s);
    }

    _drawBookshelf(ctx, furn) {
        const s = 2;
        const c = '#8B4513';
        // Frame
        ctx.fillStyle = c;
        ctx.fillRect(4 * s, 2 * s, 16 * s, 24 * s);
        // Shelves
        ctx.fillStyle = this._darken(c, 20);
        ctx.fillRect(4 * s, 8 * s, 16 * s, s);
        ctx.fillRect(4 * s, 14 * s, 16 * s, s);
        ctx.fillRect(4 * s, 20 * s, 16 * s, s);
        // Row 1 books
        ctx.fillStyle = '#cc3333';
        ctx.fillRect(5 * s, 3 * s, 3 * s, 5 * s);
        ctx.fillStyle = '#3366cc';
        ctx.fillRect(9 * s, 3 * s, 4 * s, 5 * s);
        ctx.fillStyle = '#33cc33';
        ctx.fillRect(14 * s, 3 * s, 5 * s, 5 * s);
        // Row 2 books
        ctx.fillStyle = '#cc9933';
        ctx.fillRect(5 * s, 9 * s, 5 * s, 5 * s);
        ctx.fillStyle = '#9933cc';
        ctx.fillRect(11 * s, 9 * s, 3 * s, 5 * s);
        ctx.fillStyle = '#33cccc';
        ctx.fillRect(15 * s, 9 * s, 4 * s, 5 * s);
        // Row 3 books
        ctx.fillStyle = '#cc6633';
        ctx.fillRect(5 * s, 15 * s, 4 * s, 5 * s);
        ctx.fillStyle = '#6633cc';
        ctx.fillRect(10 * s, 15 * s, 5 * s, 5 * s);
        ctx.fillStyle = '#33cc99';
        ctx.fillRect(16 * s, 15 * s, 3 * s, 5 * s);
    }

    _drawPlant(ctx, furn) {
        const s = 2;
        const green = '#228B22';
        // Pot
        ctx.fillStyle = '#8B4513';
        ctx.fillRect(9 * s, 18 * s, 8 * s, 6 * s);
        ctx.fillRect(8 * s, 17 * s, 10 * s, s);
        // Soil
        ctx.fillStyle = '#3e2723';
        ctx.fillRect(9 * s, 18 * s, 8 * s, 2 * s);
        // Leaves
        ctx.fillStyle = green;
        ctx.fillRect(7 * s, 8 * s, 5 * s, 5 * s);
        ctx.fillRect(14 * s, 8 * s, 5 * s, 5 * s);
        ctx.fillRect(9 * s, 5 * s, 8 * s, 5 * s);
        ctx.fillRect(11 * s, 3 * s, 4 * s, 4 * s);
        // Highlights
        ctx.fillStyle = this._lighten(green, 30);
        ctx.fillRect(8 * s, 9 * s, 3 * s, 3 * s);
        ctx.fillRect(10 * s, 6 * s, 4 * s, 3 * s);
        // Stem
        ctx.fillStyle = '#2E7D32';
        ctx.fillRect(12 * s, 12 * s, 2 * s, 6 * s);
    }

    _drawLamp(ctx, furn) {
        const s = 2;
        const gold = '#FFD700';
        // Base
        ctx.fillStyle = '#444444';
        ctx.fillRect(10 * s, 22 * s, 6 * s, 2 * s);
        // Pole
        ctx.fillStyle = '#666666';
        ctx.fillRect(12 * s, 8 * s, 2 * s, 14 * s);
        // Shade
        ctx.fillStyle = gold;
        ctx.fillRect(7 * s, 4 * s, 12 * s, 4 * s);
        ctx.fillRect(8 * s, 3 * s, 10 * s, s);
        // Light glow
        ctx.fillStyle = 'rgba(255, 255, 200, 0.25)';
        ctx.fillRect(8 * s, 8 * s, 10 * s, 4 * s);
        // Bulb
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(12 * s, 7 * s, 2 * s, s);
    }

    _drawWhiteboard(ctx, furn) {
        const s = 2;
        // Frame
        ctx.fillStyle = '#888888';
        ctx.fillRect(2 * s, 4 * s, 22 * s, 18 * s);
        // Board surface
        ctx.fillStyle = '#dddddd';
        ctx.fillRect(3 * s, 5 * s, 20 * s, 16 * s);
        // Content lines
        ctx.fillStyle = '#333366';
        ctx.fillRect(5 * s, 7 * s, 12 * s, s);
        ctx.fillRect(5 * s, 9 * s, 16 * s, s);
        ctx.fillRect(5 * s, 11 * s, 10 * s, s);
        ctx.fillRect(5 * s, 13 * s, 14 * s, s);
        // Tray
        ctx.fillStyle = '#aaaaaa';
        ctx.fillRect(6 * s, 22 * s, 14 * s, 2 * s);
        // Markers
        ctx.fillStyle = '#cc3333';
        ctx.fillRect(8 * s, 22 * s, 2 * s, s);
        ctx.fillStyle = '#3333cc';
        ctx.fillRect(12 * s, 22 * s, 2 * s, s);
    }

    _drawCooler(ctx, furn) {
        const s = 2;
        // Body
        ctx.fillStyle = '#dddddd';
        ctx.fillRect(8 * s, 4 * s, 10 * s, 18 * s);
        // Top
        ctx.fillStyle = '#bbbbbb';
        ctx.fillRect(7 * s, 3 * s, 12 * s, s);
        // Water window
        ctx.fillStyle = '#aaddff';
        ctx.fillRect(9 * s, 6 * s, 8 * s, 8 * s);
        // Water level
        ctx.fillStyle = '#88ccff';
        ctx.fillRect(9 * s, 10 * s, 8 * s, 4 * s);
        // Dispenser
        ctx.fillStyle = '#888888';
        ctx.fillRect(10 * s, 14 * s, 2 * s, 3 * s);
        ctx.fillRect(14 * s, 14 * s, 2 * s, 3 * s);
        // Tray
        ctx.fillStyle = '#aaaaaa';
        ctx.fillRect(9 * s, 18 * s, 8 * s, 2 * s);
        // Buttons
        ctx.fillStyle = '#cc3333';
        ctx.fillRect(11 * s, 15 * s, 2 * s, s);
        ctx.fillStyle = '#3333cc';
        ctx.fillRect(13 * s, 15 * s, 2 * s, s);
    }

    // --- Seat indicator ---

    _drawEditCursor(ctx, tx, ty) {
        const ts = this.tileSize;
        const px = tx * ts;
        const py = ty * ts;

        // Determine preview color based on selected tool
        var tool = (typeof selectedTool !== 'undefined') ? selectedTool : null;
        var color = 'rgba(255,255,255,0.2)';
        if (tool === 'wall') {
            color = 'rgba(90,90,142,0.5)';
        } else if (tool === 'eraser') {
            color = 'rgba(233,69,96,0.35)';
        } else if (tool === 'floor') {
            color = 'rgba(58,58,94,0.4)';
        }

        ctx.fillStyle = color;
        ctx.fillRect(px, py, ts, ts);

        // Furniture preview: semi-transparent furniture at cursor
        if (tool === 'furniture' && typeof selectedFurniture !== 'undefined' && selectedFurniture) {
            var furnColors = {
                desk: '#aa8855', chair: '#666688', pc: '#334455',
                bookshelf: '#8B4513', plant: '#228B22', lamp: '#FFD700',
                whiteboard: '#dddddd', cooler: '#aaddff'
            };
            var previewFurn = {
                type: selectedFurniture,
                x: tx,
                y: ty,
                rotation: (typeof furnitureRotation !== 'undefined') ? furnitureRotation : 0,
                color: furnColors[selectedFurniture] || '#888888'
            };
            ctx.globalAlpha = 0.5;
            this._drawFurniture(ctx, previewFurn, 0, 0);
            ctx.globalAlpha = 1.0;
        }

        // Border highlight
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 2;
        ctx.strokeRect(px + 1, py + 1, ts - 2, ts - 2);
    }

    _drawSeat(ctx, seat, ox, oy) {
        const ts = this.tileSize;
        const sx = ox + seat.x * ts;
        const sy = oy + seat.y * ts;
        const s = 2;

        var key = seat.x + ',' + seat.y;
        var occupied = this.occupiedSeats.has(key);

        // Background highlight
        ctx.fillStyle = occupied ? 'rgba(78, 204, 163, 0.2)' : 'rgba(78, 204, 163, 0.06)';
        ctx.fillRect(sx + 2, sy + 2, ts - 4, ts - 4);

        // Direction arrow
        ctx.fillStyle = occupied ? 'rgba(78, 204, 163, 0.7)' : 'rgba(78, 204, 163, 0.4)';
        const cx = sx + ts / 2;
        const cy = sy + ts / 2;

        ctx.beginPath();
        switch (seat.facing) {
            case 'up':
                ctx.moveTo(cx, cy - 4 * s);
                ctx.lineTo(cx - 3 * s, cy + 2 * s);
                ctx.lineTo(cx + 3 * s, cy + 2 * s);
                break;
            case 'down':
                ctx.moveTo(cx, cy + 4 * s);
                ctx.lineTo(cx - 3 * s, cy - 2 * s);
                ctx.lineTo(cx + 3 * s, cy - 2 * s);
                break;
            case 'left':
                ctx.moveTo(cx - 4 * s, cy);
                ctx.lineTo(cx + 2 * s, cy - 3 * s);
                ctx.lineTo(cx + 2 * s, cy + 3 * s);
                break;
            case 'right':
                ctx.moveTo(cx + 4 * s, cy);
                ctx.lineTo(cx - 2 * s, cy - 3 * s);
                ctx.lineTo(cx - 2 * s, cy + 3 * s);
                break;
        }
        ctx.closePath();
        ctx.fill();

        // Occupied indicator dot
        if (occupied) {
            ctx.fillStyle = '#4ecca3';
            ctx.beginPath();
            ctx.arc(sx + ts - 5, sy + 5, 3, 0, Math.PI * 2);
            ctx.fill();
        }
    }
}
