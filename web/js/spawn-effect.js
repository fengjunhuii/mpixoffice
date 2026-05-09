// spawn-effect.js — Matrix digital rain spawn/despawn effects (US-014)
var SpawnEffects = (function() {
    var CHARS = '0123456789ABCDEFabcdef@#$%<>{}[]|';
    var DURATION = 1000; // 1 second
    var effects = [];

    function _randChars(n) {
        var s = '';
        for (var i = 0; i < n; i++) s += CHARS[Math.floor(Math.random() * CHARS.length)];
        return s;
    }

    function RainEffect(type, px, py, tileSize, onComplete) {
        this.type = type;
        this.px = px;
        this.py = py;
        this.ts = tileSize;
        this.elapsed = 0;
        this.done = false;
        this.onComplete = onComplete;

        this.columns = [];
        var numCols = 5;
        for (var c = 0; c < numCols; c++) {
            this.columns.push({
                chars: _randChars(14),
                speed: 5 + Math.random() * 4,
                offset: Math.random() * 8,
                x: (c - numCols / 2 + 0.5) * 7
            });
        }
    }

    RainEffect.prototype.update = function(dt) {
        if (this.done) return;
        this.elapsed += dt;
        if (this.elapsed >= DURATION) {
            this.done = true;
            if (this.onComplete) this.onComplete();
        }
    };

    RainEffect.prototype.render = function(ctx) {
        if (this.done) return;

        var progress = this.elapsed / DURATION;
        var cx = this.px + this.ts / 2;
        var cy = this.py + this.ts / 2;
        var ts = this.ts;

        ctx.save();

        // Alpha envelope
        var alpha;
        if (this.type === 'spawn') {
            alpha = progress < 0.6 ? Math.min(0.85, progress / 0.25) : 0.85 * (1 - (progress - 0.6) / 0.4);
        } else {
            alpha = 0.85 * (1 - progress);
        }
        ctx.globalAlpha = Math.max(0, alpha);

        // Green glow background
        var glowAlpha = this.type === 'spawn'
            ? Math.min(0.2, progress * 0.5) * (progress < 0.6 ? 1 : (1 - (progress - 0.6) / 0.4))
            : 0.2 * (1 - progress);
        ctx.fillStyle = 'rgba(0,255,0,' + Math.max(0, glowAlpha).toFixed(3) + ')';
        ctx.fillRect(this.px - 4, this.py - 4, ts + 8, ts + 8);

        // Rain characters
        ctx.font = '7px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';

        var maxRows = 7;
        var visibleRows = this.type === 'spawn'
            ? Math.min(maxRows, Math.floor(progress / 0.12) + 1)
            : maxRows;

        for (var c = 0; c < this.columns.length; c++) {
            var col = this.columns[c];
            var colX = cx + col.x;

            for (var r = 0; r < visibleRows; r++) {
                var charPos = Math.floor((this.elapsed / 1000 * col.speed + r + col.offset));
                var charIdx = ((charPos % col.chars.length) + col.chars.length) % col.chars.length;

                var isHead = (this.type === 'spawn' && r === visibleRows - 1)
                          || (this.type === 'despawn' && r === 0);

                if (isHead) {
                    ctx.fillStyle = '#ffffff';
                } else {
                    var t = this.type === 'spawn' ? r / visibleRows : (visibleRows - 1 - r) / visibleRows;
                    var g = Math.floor(60 + t * 195);
                    ctx.fillStyle = 'rgb(0,' + g + ',0)';
                }

                var rowY = cy - (maxRows * 6) / 2 + r * 6;
                ctx.fillText(col.chars[charIdx], colX, rowY);
            }
        }

        ctx.restore();
    };

    return {
        addSpawn: function(tileX, tileY, tileSize, onComplete) {
            var e = new RainEffect('spawn', tileX * tileSize, tileY * tileSize, tileSize, onComplete);
            effects.push(e);
            return e;
        },

        addDespawn: function(px, py, tileSize, onComplete) {
            var e = new RainEffect('despawn', px, py, tileSize, onComplete);
            effects.push(e);
            return e;
        },

        update: function(dt) {
            for (var i = effects.length - 1; i >= 0; i--) {
                effects[i].update(dt);
                if (effects[i].done) effects.splice(i, 1);
            }
        },

        render: function(ctx) {
            for (var i = 0; i < effects.length; i++) {
                effects[i].render(ctx);
            }
        },

        clear: function() { effects = []; }
    };
})();
