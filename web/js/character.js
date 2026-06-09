// character.js — Character animation state machine with frame timers
// US-010: manages animation type, direction, frame timing, palette, and rendering
// US-011: adds pixel-level smooth movement along A* paths

var Character = (function() {

    // Animation speeds in milliseconds per frame
    var ANIM_SPEEDS = {
        idle: 0,         // single frame, no timer needed
        walk_down: 167,  // 6fps → 1000/6 ≈ 167ms
        walk_up: 167,
        walk_left: 167,
        walk_right: 167,
        typing: 250,     // 4fps → 1000/4 = 250ms
        reading: 333     // 3fps → 1000/3 ≈ 333ms
    };

    // Movement speed: tiles per second
    var MOVE_SPEED = 4.0; // 4 tiles/sec → smooth but visible

    function Character(id, name, tileX, tileY, paletteIdx) {
        this.id = id;
        this.name = name || ('Agent ' + id);
        this.tileX = tileX || 0;
        this.tileY = tileY || 0;
        this.paletteIdx = (paletteIdx != null) ? paletteIdx : Math.floor(Math.random() * SpriteCache.getPaletteCount());

        this.animation = 'idle';
        this.direction = 'down';
        this.frameIdx = 0;
        this.frameTimer = 0;

        // US-011: Movement state
        this.path = [];           // Array of {x, y, dir} from pathfinder
        this.pathIndex = 0;
        this.pixelX = tileX * 32; // Sub-tile pixel position for smooth rendering
        this.pixelY = tileY * 32;
        this.moving = false;
        this.prevAnimation = 'idle'; // Animation to restore after movement

        // US-012: Agent status mapping
        this.agentStatus = 'spawning';
        this.seatX = tileX || 0;
        this.seatY = tileY || 0;

        this.visible = true;
        this.opacity = 1.0;

        // US-022: Bubble data
        this.currentTool = null;
        this.lastMessage = '';
        // US-023: Sub-agent parent
        this.parentId = null;
    }

    Character.prototype.setAnimation = function(animType, dir) {
        if (animType) this.animation = animType;
        if (dir) this.direction = dir;

        // Reset frame when animation changes
        this.frameIdx = 0;
        this.frameTimer = 0;
    };

    Character.prototype.setDirection = function(dir) {
        this.direction = dir;
    };

    Character.prototype.setPosition = function(tileX, tileY) {
        this.tileX = tileX;
        this.tileY = tileY;
        this.pixelX = tileX * 32;
        this.pixelY = tileY * 32;
        this.path = [];
        this.pathIndex = 0;
        this.moving = false;
    };

    Character.prototype.setPalette = function(idx) {
        this.paletteIdx = idx % SpriteCache.getPaletteCount();
    };

    /**
     * Move to a target tile using A* pathfinding.
     * @param {number} goalX - target tile X
     * @param {number} goalY - target tile Y
     * @param {function} getObstacles - function returning Set of "x,y" blocked tiles
     * @param {number} gridW - grid width
     * @param {number} gridH - grid height
     */
    Character.prototype.moveTo = function(goalX, goalY, getObstacles, gridW, gridH) {
        var obstacles = getObstacles();
        var path = PathFinder.findPath(this.tileX, this.tileY, goalX, goalY, obstacles, gridW, gridH);
        if (path && path.length > 0) {
            this.path = path;
            this.pathIndex = 0;
            this.moving = true;
            this.prevAnimation = (this.animation === 'walk') ? 'idle' : this.animation;
            this.animation = 'walk';
        }
    };

    Character.prototype.update = function(dt) {
        // Handle movement along path
        if (this.moving && this.path.length > 0 && this.pathIndex < this.path.length) {
            var target = this.path[this.pathIndex];
            var targetPX = target.x * 32;
            var targetPY = target.y * 32;

            var dx = targetPX - this.pixelX;
            var dy = targetPY - this.pixelY;
            var dist = Math.sqrt(dx * dx + dy * dy);

            var step = MOVE_SPEED * 32 * (dt / 1000); // pixels per frame

            if (dist <= step) {
                // Reached this waypoint
                this.pixelX = targetPX;
                this.pixelY = targetPY;
                this.tileX = target.x;
                this.tileY = target.y;
                this.direction = target.dir;
                this.pathIndex++;

                if (this.pathIndex >= this.path.length) {
                    // Path complete
                    this.moving = false;
                    this.path = [];
                    this.pathIndex = 0;
                    this._applyStatusAnimation();
                }
            } else {
                // Move toward waypoint
                this.pixelX += (dx / dist) * step;
                this.pixelY += (dy / dist) * step;
                this.direction = target.dir;
            }
        }

        // Frame animation update
        var animName = this._resolveAnimName();
        var speed = ANIM_SPEEDS[animName];
        if (!speed || speed === 0) return;

        this.frameTimer += dt;
        if (this.frameTimer >= speed) {
            this.frameTimer -= speed;
            var frameCount = SpriteCache.getFrameCount(animName);
            this.frameIdx = (this.frameIdx + 1) % frameCount;
        }
    };

    Character.prototype.render = function(ctx, tileSize) {
        if (!this.visible) return;
        var animName = this._resolveAnimName();
        var cachedFrame = SpriteCache.getFrame(animName, this.frameIdx, this.paletteIdx);
        if (!cachedFrame) return;

        var ts = tileSize || 32;

        // Use pixel position for smooth movement (US-011)
        var px, py;
        if (this.moving) {
            px = this.pixelX;
            py = this.pixelY;
        } else {
            px = this.tileX * ts;
            py = this.tileY * ts;
        }

        ctx.save();
        if (this.opacity != null && this.opacity < 1.0) {
            ctx.globalAlpha = this.opacity;
        }
        // US-031: Zombie visual — gray + semi-transparent
        if (this.isZombie) {
            ctx.globalAlpha = 0.4;
            ctx.filter = 'grayscale(1)';
        }
        ctx.drawImage(cachedFrame, px, py, ts, ts);
        ctx.restore();
    };

    // US-024: Render name label above character sprite
    Character.prototype.renderLabel = function(ctx, tileSize) {
        if (!this.visible) return;
        var ts = tileSize || 32;
        var px = this.moving ? this.pixelX : this.tileX * ts;
        var py = this.moving ? this.pixelY : this.tileY * ts;

        // Use short name for readability
        var text = this.name;
        if (text.length > 8) {
            // Truncate UUID-style names: show first 6 chars + '..'
            text = text.substring(0, 6) + '..';
        }

        ctx.save();
        if (this.opacity != null && this.opacity < 1.0) ctx.globalAlpha = this.opacity;
        ctx.font = '7px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';

        var metrics = ctx.measureText(text);
        var tw = metrics.width + 4;
        var th = 10;
        var labelY = py - 3;

        // US-031: Zombie label above name
        if (this.isZombie) {
            var zText = '\uD83D\uDC80 \u65E0\u54CD\u5E94'; // 💀 无响应
            var zMetrics = ctx.measureText(zText);
            var zw = zMetrics.width + 4;
            var zh = 10;
            var zy = py - 3 - th - 1;
            ctx.fillStyle = 'rgba(180,0,0,0.8)';
            ctx.fillRect(px + ts / 2 - zw / 2, zy - zh, zw, zh);
            ctx.fillStyle = '#ff4444';
            ctx.fillText(zText, px + ts / 2, zy);
            labelY = zy - 1;
        }

        // Background pill — high opacity to handle overlap
        ctx.fillStyle = 'rgba(0,0,0,0.75)';
        ctx.fillRect(px + ts / 2 - tw / 2, labelY - th, tw, th);

        // Text
        ctx.fillStyle = '#e0e0e0';
        ctx.fillText(text, px + ts / 2, labelY);
        ctx.restore();
    };

    // US-022: Get bubble data based on agent status
    Character.prototype.getBubbleData = function() {
        switch (this.agentStatus) {
            case 'typing':
            case 'working':
            case 'reading':
            case 'searching':
            case 'running_command':
                if (this.currentTool) {
                    return { color: '#5dade2', text: this.currentTool, pulse: false };
                }
                return null;
            case 'waiting_permission':
                return { color: '#f1c40f', text: 'Permission', pulse: true };
            default:
                return null;
        }
    };

    // US-022: Render status bubble above character
    Character.prototype.renderBubble = function(ctx, tileSize, time) {
        var bubble = this.getBubbleData();
        if (!bubble) return;
        if (!this.visible) return;

        var ts = tileSize || 32;
        var px = this.moving ? this.pixelX : this.tileX * ts;
        var py = this.moving ? this.pixelY : this.tileY * ts;

        // Position above name label (label is ~13px tall: 10px bg + 3px gap)
        var bubbleY = py - 17;

        var text = bubble.text;
        if (text.length > 10) text = text.substring(0, 9) + '..';

        ctx.save();
        ctx.font = '6px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';

        var alpha = 0.85;
        if (bubble.pulse) {
            alpha = 0.5 + 0.35 * Math.sin(time / 400);
        }
        if (this.opacity != null && this.opacity < 1.0) {
            alpha *= this.opacity;
        }

        // Background rounded rect
        var metrics = ctx.measureText(text);
        var tw = metrics.width + 8;
        var th = 12;
        var rx = px + ts / 2 - tw / 2;

        ctx.globalAlpha = alpha;
        ctx.fillStyle = bubble.color;

        var r = 3;
        ctx.beginPath();
        ctx.moveTo(rx + r, bubbleY - th);
        ctx.lineTo(rx + tw - r, bubbleY - th);
        ctx.quadraticCurveTo(rx + tw, bubbleY - th, rx + tw, bubbleY - th + r);
        ctx.lineTo(rx + tw, bubbleY - r);
        ctx.quadraticCurveTo(rx + tw, bubbleY, rx + tw - r, bubbleY);
        ctx.lineTo(rx + r, bubbleY);
        ctx.quadraticCurveTo(rx, bubbleY, rx, bubbleY - r);
        ctx.lineTo(rx, bubbleY - th + r);
        ctx.quadraticCurveTo(rx, bubbleY - th, rx + r, bubbleY - th);
        ctx.closePath();
        ctx.fill();

        // Pointer triangle
        var tipX = px + ts / 2;
        ctx.beginPath();
        ctx.moveTo(tipX - 3, bubbleY);
        ctx.lineTo(tipX + 3, bubbleY);
        ctx.lineTo(tipX, bubbleY + 4);
        ctx.closePath();
        ctx.fill();

        // Text
        ctx.fillStyle = '#ffffff';
        ctx.fillText(text, px + ts / 2, bubbleY - 1);
        ctx.globalAlpha = 1.0;
        ctx.restore();
    };

    // Hit test: check if a world-coordinate point is inside this character's tile
    Character.prototype.hitTest = function(worldX, worldY) {
        var ts = 32;
        var px = this.moving ? this.pixelX : this.tileX * ts;
        var py = this.moving ? this.pixelY : this.tileY * ts;
        return worldX >= px && worldX < px + ts && worldY >= py && worldY < py + ts;
    };

    // Resolve the animation name from type + direction
    Character.prototype._resolveAnimName = function() {
        if (this.animation === 'idle') return 'idle';
        if (this.animation === 'typing') return 'typing';
        if (this.animation === 'reading') return 'reading';
        // Walk animations are directional
        var dir = this.direction || 'down';
        return 'walk_' + dir;
    };

    // Get current animation info for debugging/UI
    Character.prototype.getAnimInfo = function() {
        return {
            animation: this.animation,
            direction: this.direction,
            frame: this.frameIdx,
            palette: this.paletteIdx,
            moving: this.moving,
            pathRemaining: this.path.length - this.pathIndex
        };
    };

    // US-012: Map agent status to character animation
    Character.prototype.setAgentStatus = function(status, getObstacles, gridW, gridH) {
        this.agentStatus = status;

        if (status === 'idle') return; // wander handled by idle timer

        if (status === 'spawning' || status === 'despawning') {
            this.setAnimation('idle');
            return;
        }

        // Stop current wander movement
        if (this.moving) {
            this.moving = false;
            this.path = [];
            this.pathIndex = 0;
            this.tileX = Math.round(this.pixelX / 32);
            this.tileY = Math.round(this.pixelY / 32);
            this.pixelX = this.tileX * 32;
            this.pixelY = this.tileY * 32;
        }

        // Move to seat if not already there
        if (this.tileX !== this.seatX || this.tileY !== this.seatY) {
            if (getObstacles && gridW && gridH) {
                this.moveTo(this.seatX, this.seatY, getObstacles, gridW, gridH);
                if (!this.moving) {
                    this._applyStatusAnimation(); // pathfinding failed
                }
            } else {
                this._applyStatusAnimation();
            }
        } else {
            this._applyStatusAnimation();
        }
    };

    // US-012: Apply animation based on current agent status
    Character.prototype._applyStatusAnimation = function() {
        switch (this.agentStatus) {
            case 'typing':
            case 'working':
                this.setAnimation('typing', 'down');
                break;
            case 'reading':
                this.setAnimation('reading', 'down');
                break;
            default:
                this.setAnimation('idle'); // preserve direction
                break;
        }
    };

    return Character;
})();
