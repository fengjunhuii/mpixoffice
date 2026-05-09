// sound.js — Web Audio API synthesized sound effects
// US-025: optional audio cues for agent events, default off

var SoundManager = (function() {
    var audioCtx = null;
    var enabled = false;

    function _ensureContext() {
        if (!audioCtx) {
            audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
        return audioCtx;
    }

    function _playTone(freq, duration, type, volume) {
        if (!enabled) return;
        var ctx = _ensureContext();
        if (ctx.state === 'suspended') ctx.resume();

        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = type || 'sine';
        osc.frequency.setValueAtTime(freq, ctx.currentTime);
        gain.gain.setValueAtTime(volume || 0.15, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime);
        osc.stop(ctx.currentTime + duration);
    }

    // Agent create: ascending two-tone
    function playSpawn() {
        if (!enabled) return;
        _playTone(440, 0.15, 'sine', 0.12);
        setTimeout(function() { _playTone(660, 0.2, 'sine', 0.12); }, 100);
    }

    // Permission request: gentle alert
    function playPermission() {
        if (!enabled) return;
        _playTone(520, 0.1, 'triangle', 0.1);
        setTimeout(function() { _playTone(520, 0.1, 'triangle', 0.1); }, 150);
    }

    function toggle() {
        enabled = !enabled;
        if (enabled) _ensureContext();
        return enabled;
    }

    function isEnabled() {
        return enabled;
    }

    function setEnabled(val) {
        enabled = !!val;
    }

    return {
        playSpawn: playSpawn,
        playPermission: playPermission,
        toggle: toggle,
        isEnabled: isEnabled,
        setEnabled: setEnabled
    };
})();
