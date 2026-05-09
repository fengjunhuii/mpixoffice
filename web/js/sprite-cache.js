// sprite-cache.js — Off-screen Canvas pre-rendering for all sprite x palette combos
// US-010: pre-renders every animation frame in every palette for fast drawImage at runtime

var SpriteCache = (function() {
    var SPRITE_SIZE = 16;
    var cache = {};        // key: "animName_frameIdx_paletteIdx" → HTMLCanvasElement
    var initialized = false;

    function _cacheKey(anim, frame, palette) {
        return anim + '_' + frame + '_' + palette;
    }

    // Parse a hex-char sprite row string into array of color indices
    function _parseRow(hexStr) {
        var row = [];
        for (var i = 0; i < hexStr.length; i++) {
            row.push(parseInt(hexStr[i], 16));
        }
        return row;
    }

    // Render one sprite frame into an off-screen canvas with the given palette
    function _renderFrame(frameData, paletteColors) {
        var cvs = document.createElement('canvas');
        cvs.width = SPRITE_SIZE;
        cvs.height = SPRITE_SIZE;
        var ctx = cvs.getContext('2d');

        for (var y = 0; y < frameData.length; y++) {
            var row = _parseRow(frameData[y]);
            for (var x = 0; x < row.length; x++) {
                var colorIdx = row[x];
                if (colorIdx === 0) continue; // transparent
                var color = paletteColors[colorIdx];
                if (!color) continue;
                ctx.fillStyle = color;
                ctx.fillRect(x, y, 1, 1);
            }
        }

        return cvs;
    }

    // Pre-render all sprite frames x all palettes
    function init() {
        if (initialized) return;
        cache = {};

        var animNames = Object.keys(SPRITE_DATA);
        for (var p = 0; p < PALETTES.length; p++) {
            var colors = PALETTES[p].colors;
            for (var a = 0; a < animNames.length; a++) {
                var anim = animNames[a];
                var frames = SPRITE_DATA[anim];
                for (var f = 0; f < frames.length; f++) {
                    var key = _cacheKey(anim, f, p);
                    cache[key] = _renderFrame(frames[f], colors);
                }
            }
        }

        initialized = true;
    }

    // Get cached canvas for a specific animation frame + palette
    function getFrame(animName, frameIdx, paletteIdx) {
        if (!initialized) init();
        var key = _cacheKey(animName, frameIdx, paletteIdx);
        return cache[key] || null;
    }

    // Get the number of frames for a given animation
    function getFrameCount(animName) {
        if (!SPRITE_DATA[animName]) return 1;
        return SPRITE_DATA[animName].length;
    }

    // Get palette count
    function getPaletteCount() {
        return PALETTES.length;
    }

    return {
        init: init,
        getFrame: getFrame,
        getFrameCount: getFrameCount,
        getPaletteCount: getPaletteCount,
        SPRITE_SIZE: SPRITE_SIZE
    };
})();
