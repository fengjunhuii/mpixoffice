// degradation.js — Performance degradation manager for high agent/event scenarios
// US-034: Tracks agent count, event rate, and backlog to auto-degrade gracefully

var DegradationManager = (function() {

    var config = {
        maxAgentsBeforeDegraded: 20,
        maxAgentsBeforeIconMode: 50,
        maxEventRatePerSec: 20,
        websocketMaxBacklog: 100
    };

    var state = {
        agentCount: 0,
        eventRate: 0,
        backlogSize: 0,
        level: 0,          // 0=normal, 1=L1, 2=L2, 3=L3
        fpsThrottle: false,
        iconMode: false,
        eventMerge: false,
        backlogDrop: false
    };

    // Event rate tracking
    var _eventTimestamps = [];
    var _messageQueue = [];
    var _lastTick = 0;

    function configure(perfConfig) {
        if (!perfConfig) return;
        config.maxAgentsBeforeDegraded = perfConfig.maxAgentsBeforeDegraded || 20;
        config.maxAgentsBeforeIconMode = perfConfig.maxAgentsBeforeIconMode || 50;
        config.maxEventRatePerSec = perfConfig.maxEventRatePerSec || 20;
        config.websocketMaxBacklog = perfConfig.websocketMaxBacklog || 100;
    }

    function update(agentCount, now) {
        state.agentCount = agentCount;

        // Clean old timestamps (keep last 1 second)
        while (_eventTimestamps.length > 0 && _eventTimestamps[0] < now - 1000) {
            _eventTimestamps.shift();
        }
        state.eventRate = _eventTimestamps.length;
        state.backlogSize = _messageQueue.length;

        // Determine degradation level
        var prevLevel = state.level;
        state.level = 0;
        state.fpsThrottle = false;
        state.iconMode = false;
        state.eventMerge = false;
        state.backlogDrop = false;

        if (agentCount > config.maxAgentsBeforeIconMode) {
            state.level = 2;
            state.iconMode = true;
            state.fpsThrottle = true;
        } else if (agentCount > config.maxAgentsBeforeDegraded) {
            state.level = 1;
            state.fpsThrottle = true;
        }

        if (state.eventRate > config.maxEventRatePerSec) {
            state.eventMerge = true;
            if (state.level < 3) state.level = 3;
        }

        if (state.backlogSize > config.websocketMaxBacklog) {
            state.backlogDrop = true;
            if (state.level < 3) state.level = 3;
        }

        return state.level !== prevLevel;
    }

    function recordEvent(now) {
        _eventTimestamps.push(now);
    }

    // Merge incoming messages within a 200ms window for the same agent
    function mergeOrEnqueue(msg, now) {
        if (!state.eventMerge) {
            return [msg];
        }

        // Non-agent messages pass through
        if (msg.type !== 'agentUpdate') {
            return [msg];
        }

        var agentId = msg.agent ? msg.agent.id : null;
        if (!agentId) return [msg];

        // Check if there's already a queued message for this agent within 200ms
        for (var i = 0; i < _messageQueue.length; i++) {
            var queued = _messageQueue[i];
            if (queued.agentId === agentId && (now - queued.timestamp) < 200) {
                // Replace with newer message
                _messageQueue[i] = { agentId: agentId, msg: msg, timestamp: now };
                return []; // merged, don't emit
            }
        }

        // Add to queue
        _messageQueue.push({ agentId: agentId, msg: msg, timestamp: now });
        return [msg];
    }

    // Flush merged messages that are older than 200ms
    function flushMerged(now) {
        var toEmit = [];
        var remaining = [];
        for (var i = 0; i < _messageQueue.length; i++) {
            var item = _messageQueue[i];
            if (now - item.timestamp >= 200) {
                toEmit.push(item.msg);
            } else {
                remaining.push(item);
            }
        }
        _messageQueue = remaining;
        return toEmit;
    }

    // Filter backlog: drop intermediate tool_done, keep latest state + all permission events
    function filterBacklog(messages) {
        if (!state.backlogDrop) return messages;

        var result = [];
        var latestStatePerAgent = {};

        for (var i = 0; i < messages.length; i++) {
            var m = messages[i];
            if (m.type === 'agentUpdate') {
                var aid = m.agent ? m.agent.id : null;
                if (aid) {
                    latestStatePerAgent[aid] = m;
                    continue; // defer to end
                }
            }
            if (m.type === 'permissionRequest' || m.type === 'permissionResult') {
                result.push(m);
            }
        }

        // Append latest state for each agent
        for (var id in latestStatePerAgent) {
            result.push(latestStatePerAgent[id]);
        }

        return result;
    }

    function getState() {
        return state;
    }

    function getConfig() {
        return config;
    }

    function getTargetFps() {
        if (state.fpsThrottle) return 10;
        return 60;
    }

    function shouldSkipIdleAnimation() {
        return state.fpsThrottle;
    }

    function isIconMode() {
        return state.iconMode;
    }

    function isActive() {
        return state.level > 0;
    }

    function getLevelLabel() {
        switch (state.level) {
            case 1: return 'L1';
            case 2: return 'L2';
            case 3: return 'L3';
            default: return '';
        }
    }

    return {
        configure: configure,
        update: update,
        recordEvent: recordEvent,
        mergeOrEnqueue: mergeOrEnqueue,
        flushMerged: flushMerged,
        filterBacklog: filterBacklog,
        getState: getState,
        getConfig: getConfig,
        getTargetFps: getTargetFps,
        shouldSkipIdleAnimation: shouldSkipIdleAnimation,
        isIconMode: isIconMode,
        isActive: isActive,
        getLevelLabel: getLevelLabel
    };

})();
