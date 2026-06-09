var ReplayManager = (function() {
    var events = [];
    var sessionDate = '';
    var sessionId = '';
    var playing = false;
    var ended = false;
    var speed = 1.0;
    var currentMs = 0;
    var sessionStartMs = 0;
    var sessionEndMs = 0;
    var sessionDurationMs = 0;
    var currentEventIdx = -1;
    var playRAF = null;
    var lastFrameMs = 0;

    // DOM refs
    var canvasWrap = null;
    var onExitCallback = null;

    // Created DOM elements
    var overlay = null;
    var label = null;
    var controlBar = null;
    var noDataDiv = null;

    // Control bar elements
    var playBtn = null;
    var skipBackBtn = null;
    var skipFwdBtn = null;
    var prevEvtBtn = null;
    var nextEvtBtn = null;
    var timeSlider = null;
    var timeLabel = null;
    var speedSelect = null;
    var exitBtn = null;
    var endLabel = null;

    var SPEEDS = [0.5, 1, 2, 4, 8];
    var wasPlaying = false;

    // US-019: Replay Canvas rendering state
    var agentTimelines = {};      // agentId → { firstMs, lastMs, statuses: [{ms, status, tool}] }
    var replayChars = {};         // agentId → Character
    var fadingOut = {};           // agentId → { char, startTime (real ms) }
    var permEvents = [];          // [{ms, agentId, type, toolName?, toolInput?}]
    var permIcons = {};           // agentId → { element, timer }
    var liveEventBuffer = [];     // buffered live events during replay
    var alertBar = null;          // floating alert bar for live permission requests

    // US-020: Event bubble state
    var eventBubbleMap = {};      // agentId → { text, bgColor, textColor, fadeStartMs, fadeDurationMs, visible }
    var bubbleEventIndex = {};    // agentId → last processed event index for bubbles

    // US-021: Event detail panel state
    var detailPanel = null;
    var eventListEl = null;
    var eventListRows = [];
    var toolMatchMap = {};         // toolStartIdx → { doneIdx, durationMs }
    var showDetailFn = null;
    var hideDetailFn = null;
    var detailContainerEl = null;
    var lastDetailEventIdx = -1;

    // US-022: Floating card state
    var floatingCardEl = null;
    var floatingCardTimer = null;
    var lastFloatingCardEvtIdx = -1;

    // US-022: Diamond markers on slider
    var diamondContainerEl = null;

    // US-022: Mini timeline strip
    var timelineStripEl = null;
    var playbackWhiteLine = null;

    // Callbacks from index.html (set during init)
    var createCharFn = null;
    var removeCharFn = null;
    var updateCharStatusFn = null;
    var getCameraFn = null;
    var getAgentNameFn = null;

    // --- Utility functions ---

    function parseTimestamp(ts) {
        if (!ts) return 0;
        return new Date(ts).getTime();
    }

    function formatTime(msOffset) {
        var totalSec = Math.floor(msOffset / 1000);
        var h = Math.floor(totalSec / 3600);
        var m = Math.floor((totalSec % 3600) / 60);
        var s = totalSec % 60;
        return String(h).padStart(2, '0') + ':' +
            String(m).padStart(2, '0') + ':' +
            String(s).padStart(2, '0');
    }

    function escapeHTML(str) {
        if (!str) return '';
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    // US-019: Map tool_name to agent status
    function mapToolToStatus(toolName) {
        if (!toolName) return 'working';
        var t = toolName.toLowerCase();
        if (t === 'read' || t === 'glob' || t === 'grep') return 'searching';
        if (t === 'write' || t === 'edit') return 'working';
        if (t === 'bash') return 'running_command';
        return 'working';
    }

    // US-020: Bubble color mapping by event type
    var BUBBLE_COLORS = {
        tool_start: { bg: 'rgba(255,255,255,0.92)', text: '#333' },
        tool_done: { bg: 'rgba(144,238,144,0.92)', text: '#1a5c1a' },
        message: { bg: 'rgba(173,216,230,0.92)', text: '#1a3a5c' },
        permission: { bg: 'rgba(255,255,150,0.92)', text: '#5c5c1a' },
        subagent: { bg: 'rgba(200,170,255,0.92)', text: '#3a1a5c' }
    };

    var STRIP_STATUS_COLORS = {
        spawning: '#4ecca3',
        working: '#22c55e',
        typing: '#3b82f6',
        searching: '#f97316',
        reading: '#a855f7',
        running_command: '#e67e22',
        waiting_permission: '#eab308',
        idle: '#6b7280'
    };

    // US-021: Event type icons
    var EVENT_ICONS = {
        tool_start: '\uD83D\uDD27', tool_done: '\u2705',
        message: '\uD83D\uDCAC', permission: '\uD83D\uDD12',
        permission_approved: '\u2705', permission_rejected: '\u274C',
        subagent_start: '\uD83D\uDD17', subagent_done: '\uD83D\uDCE4',
        agent_start: '\uD83D\uDFE2', agent_done: '\uD83D\uDD34'
    };

    // US-020: Format bubble text for an event
    function getBubbleText(evt) {
        var type = evt.event_type;
        var toolName = evt.tool_name || '';
        var toolInput = evt.tool_input || '';
        var text = evt.text || '';

        if (type === 'tool_start') {
            var input = toolInput.length > 60 ? toolInput.substring(0, 60) + '..' : toolInput;
            return toolName + (input ? ': ' + input : '');
        }
        if (type === 'tool_done') {
            var dur = evt.duration_s || evt.duration_ms ? ((evt.duration_ms || 0) / 1000).toFixed(1) : null;
            return toolName + ' \u5B8C\u6210' + (dur ? ' (' + dur + 's)' : '');
        }
        if (type === 'message') {
            var t = text.length > 60 ? text.substring(0, 60) + '..' : text;
            return '\u6536\u5230\u6D88\u606F: ' + t;
        }
        if (type === 'permission') {
            return '\u6743\u9650\u8BF7\u6C42: ' + toolName;
        }
        if (type === 'subagent_start') {
            return '\u5B50\u4EE3\u7406\u542F\u52A8';
        }
        return null;
    }

    // US-020: Get fade-out duration for event type (ms)
    function getBubbleFadeDuration(eventType) {
        if (eventType === 'tool_done') return 2000;
        if (eventType === 'message') return 3000;
        return 2000; // default
    }

    // US-022: Show floating card for key events
    function showFloatingCard(text) {
        if (speed >= 8) return;
        removeFloatingCard();
        if (!text || !canvasWrap) return;
        var el = document.createElement('div');
        el.style.cssText = 'position:absolute;top:25%;left:50%;transform:translateX(-50%);' +
            'background:rgba(0,0,0,0.75);color:#f59e0b;padding:8px 16px;border-radius:6px;' +
            'font-size:12px;font-family:monospace;z-index:15;pointer-events:none;' +
            'white-space:nowrap;max-width:80%;text-align:center;overflow:hidden;text-overflow:ellipsis;';
        el.textContent = text;
        canvasWrap.appendChild(el);
        floatingCardEl = el;
        floatingCardTimer = setTimeout(function() { removeFloatingCard(); }, 2000);
    }

    function removeFloatingCard() {
        if (floatingCardTimer) { clearTimeout(floatingCardTimer); floatingCardTimer = null; }
        if (floatingCardEl) {
            if (floatingCardEl.parentNode) floatingCardEl.parentNode.removeChild(floatingCardEl);
            floatingCardEl = null;
        }
    }

    function checkFloatingCards(oldIdx, newIdx) {
        if (!playing || speed >= 8) return;
        var start = Math.max(lastFloatingCardEvtIdx + 1, oldIdx + 1);
        for (var i = start; i <= newIdx && i < events.length; i++) {
            var type = events[i].event_type;
            if (type === 'tool_start' || type === 'permission' || type === 'message' || type === 'subagent_start') {
                var text = getBubbleText(events[i]);
                if (text) showFloatingCard(text);
                lastFloatingCardEvtIdx = i;
            }
        }
    }

    // US-019: Pre-process events into per-agent timelines
    function buildAgentTimelines() {
        agentTimelines = {};
        permEvents = [];

        for (var i = 0; i < events.length; i++) {
            var evt = events[i];
            var aid = evt.agent_id;
            var evtMs = parseTimestamp(evt.timestamp) - sessionStartMs;

            if (!agentTimelines[aid]) {
                agentTimelines[aid] = {
                    firstMs: evtMs,
                    lastMs: evtMs,
                    statuses: [{ ms: evtMs, status: 'spawning', tool: null }]
                };
            }

            var tl = agentTimelines[aid];
            if (evtMs < tl.firstMs) tl.firstMs = evtMs;
            if (evtMs > tl.lastMs) tl.lastMs = evtMs;

            if (evt.event_type === 'tool_start') {
                var status = mapToolToStatus(evt.tool_name);
                tl.statuses.push({ ms: evtMs, status: status, tool: evt.tool_name || null });
            } else if (evt.event_type === 'tool_done') {
                tl.statuses.push({ ms: evtMs, status: 'idle', tool: null });
            } else if (evt.event_type === 'permission') {
                tl.statuses.push({ ms: evtMs, status: 'waiting_permission', tool: evt.tool_name || null });
                permEvents.push({
                    ms: evtMs,
                    agentId: aid,
                    type: 'request',
                    toolName: evt.tool_name || '',
                    toolInput: evt.tool_input || '',
                    shown: false
                });
            } else if (evt.event_type === 'permission_approved') {
                // Restore previous tool status — find last tool_start before the permission
                var prevStatus = 'idle';
                for (var j = tl.statuses.length - 1; j >= 0; j--) {
                    if (tl.statuses[j].status !== 'waiting_permission' && tl.statuses[j].status !== 'spawning') {
                        prevStatus = tl.statuses[j].status;
                        break;
                    }
                }
                tl.statuses.push({ ms: evtMs, status: prevStatus, tool: null });
                permEvents.push({ ms: evtMs, agentId: aid, type: 'approved', shown: false });
            } else if (evt.event_type === 'permission_rejected') {
                tl.statuses.push({ ms: evtMs, status: 'idle', tool: null });
                permEvents.push({ ms: evtMs, agentId: aid, type: 'rejected', shown: false });
            }
        }
    }

    // US-019: Get agent status at a specific playback ms offset
    function getAgentStatusAt(agentId, msOffset) {
        var tl = agentTimelines[agentId];
        if (!tl) return null;
        var result = tl.statuses[0];
        for (var i = tl.statuses.length - 1; i >= 0; i--) {
            if (tl.statuses[i].ms <= msOffset) {
                result = tl.statuses[i];
                break;
            }
        }
        return result;
    }

    // US-021: Build tool_start → tool_done matching map (O(n))
    function buildToolMatchMap() {
        toolMatchMap = {};
        var pending = {};  // agentId + ":" + toolName → { startIdx, startTime }
        for (var i = 0; i < events.length; i++) {
            var evt = events[i];
            if (evt.event_type === 'tool_start') {
                var key = evt.agent_id + ':' + (evt.tool_name || '');
                pending[key] = { startIdx: i, startTime: parseTimestamp(evt.timestamp) };
            } else if (evt.event_type === 'tool_done') {
                var key2 = evt.agent_id + ':' + (evt.tool_name || '');
                var p = pending[key2];
                if (p) {
                    toolMatchMap[p.startIdx] = {
                        doneIdx: i,
                        durationMs: parseTimestamp(evt.timestamp) - p.startTime
                    };
                    delete pending[key2];
                }
            }
        }
        // Mark unmatched tool_starts
        for (var k in pending) {
            toolMatchMap[pending[k].startIdx] = { doneIdx: null, durationMs: 0 };
        }
    }

    // US-021: Get short summary text for an event (mini event list)
    function getEventSummary(evt) {
        var type = evt.event_type;
        if (type === 'tool_start' || type === 'tool_done') {
            var name = evt.tool_name || '';
            var input = evt.tool_input || '';
            if (input.length > 40) input = input.substring(0, 40) + '..';
            return name + (input ? ': ' + input : '');
        }
        if (type === 'message') {
            var t = evt.text || '';
            if (t.length > 50) t = t.substring(0, 50) + '..';
            return '\u6536\u5230\u6D88\u606F: ' + t;
        }
        if (type === 'permission') return '\u6743\u9650\u8BF7\u6C42: ' + (evt.tool_name || '');
        if (type === 'permission_approved') return '\u6743\u9650\u5DF2\u6279\u51C6';
        if (type === 'permission_rejected') return '\u6743\u9650\u5DF2\u62D2\u7EDD';
        if (type === 'subagent_start') return '\u5B50\u4EE3\u7406\u542F\u52A8';
        if (type === 'subagent_done') return '\u5B50\u4EE3\u7406\u5B8C\u6210';
        if (type === 'agent_start') return 'Agent \u542F\u52A8';
        if (type === 'agent_done') return 'Agent \u5B8C\u6210';
        return type;
    }

    // US-021: Create event detail panel DOM (virtual list)
    var VISIBLE_ROW_COUNT = 60; // render only this many rows around current event
    var ROW_HEIGHT = 26;
    var listScrollHandler = null;

    function createEventDetailPanel() {
        if (!detailContainerEl) return;

        detailPanel = document.createElement('div');
        detailPanel.className = 'replay-detail-panel';

        detailPanel.innerHTML =
            '<div class="replay-detail-header">\u4E8B\u4EF6\u8BE6\u60C5</div>' +
            '<div class="replay-detail-section">' +
            '<div class="replay-detail-row"><span class="replay-detail-label">\u7C7B\u578B</span><span id="replay-dtype" class="replay-detail-value">--</span></div>' +
            '<div class="replay-detail-row"><span class="replay-detail-label">\u5DE5\u5177</span><span id="replay-dtool" class="replay-detail-value">--</span></div>' +
            '<div class="replay-detail-row"><span class="replay-detail-label">Agent</span><span id="replay-dagent" class="replay-detail-value">--</span></div>' +
            '<div class="replay-detail-input-label">\u8F93\u5165\u5185\u5BB9</div>' +
            '<div id="replay-dinput" class="replay-detail-input">--</div>' +
            '<div class="replay-detail-row"><span class="replay-detail-label">\u65F6\u957F</span><span id="replay-dduration" class="replay-detail-value">--</span></div>' +
            '<div class="replay-detail-row"><span class="replay-detail-label">\u72B6\u6001</span><span id="replay-dstatus" class="replay-detail-value">--</span></div>' +
            '</div>' +
            '<div class="replay-detail-header">\u4E8B\u4EF6\u5217\u8868 <span id="replay-evt-count" style="color:#666;font-size:10px;"></span></div>' +
            '<div id="replay-evt-list" class="replay-evt-list"></div>';

        detailContainerEl.appendChild(detailPanel);

        eventListEl = document.getElementById('replay-evt-list');
        eventListRows = [];

        // Virtual rendering: only create DOM rows for visible window
        renderVisibleRows(0);

        var countEl = document.getElementById('replay-evt-count');
        if (countEl) countEl.textContent = '(' + events.length + ')';

        // Re-render visible rows on scroll
        if (listScrollHandler) {
            eventListEl.removeEventListener('scroll', listScrollHandler);
        }
        listScrollHandler = function() {
            var scrollTop = eventListEl.scrollTop;
            var centerIdx = Math.floor(scrollTop / ROW_HEIGHT) + Math.floor(VISIBLE_ROW_COUNT / 2);
            renderVisibleRows(centerIdx);
        };
        eventListEl.addEventListener('scroll', listScrollHandler);
    }

    function renderVisibleRows(centerIdx) {
        if (!eventListEl || events.length === 0) return;

        // Calculate visible window
        var halfVis = Math.floor(VISIBLE_ROW_COUNT / 2);
        var startIdx = Math.max(0, centerIdx - halfVis);
        var endIdx = Math.min(events.length, centerIdx + halfVis);

        // Remove old rows
        while (eventListEl.firstChild) eventListEl.removeChild(eventListEl.firstChild);
        eventListRows = [];

        // Set total height for scrollbar
        var totalHeight = events.length * ROW_HEIGHT;
        var topPadding = startIdx * ROW_HEIGHT;

        if (topPadding > 0) {
            var spacer = document.createElement('div');
            spacer.style.cssText = 'height:' + topPadding + 'px;';
            eventListEl.appendChild(spacer);
        }

        for (var i = startIdx; i < endIdx; i++) {
            var evt = events[i];
            var row = document.createElement('div');
            row.className = 'replay-evt-row';
            row.setAttribute('data-evt-idx', i);

            var evtMs = parseTimestamp(evt.timestamp) - sessionStartMs;
            if (evtMs < 0) evtMs = 0;
            row.innerHTML =
                '<span class="replay-evt-time">' + formatTime(evtMs) + '</span>' +
                '<span class="replay-evt-icon">' + (EVENT_ICONS[evt.event_type] || '\u2022') + '</span>' +
                '<span class="replay-evt-summary">' + escapeHTML(getEventSummary(evt)) + '</span>';

            (function(idx) {
                row.addEventListener('click', function() { seekToEvent(idx); });
            })(i);

            eventListEl.appendChild(row);
            eventListRows.push(row);
        }

        // Bottom spacer
        var bottomPad = totalHeight - (endIdx * ROW_HEIGHT);
        if (bottomPad > 0) {
            var bottomSpacer = document.createElement('div');
            bottomSpacer.style.cssText = 'height:' + bottomPad + 'px;';
            eventListEl.appendChild(bottomSpacer);
        }

        // Highlight current event if visible
        if (currentEventIdx >= startIdx && currentEventIdx < endIdx) {
            var offset = currentEventIdx - startIdx;
            // +1 for top spacer
            var rowEl = eventListEl.children[1 + offset];
            if (rowEl && rowEl.classList) rowEl.classList.add('current');
        }
    }

    // US-021: Remove event detail panel DOM
    function removeEventDetailPanel() {
        if (eventListEl && listScrollHandler) {
            eventListEl.removeEventListener('scroll', listScrollHandler);
            listScrollHandler = null;
        }
        if (detailPanel && detailPanel.parentNode) {
            detailPanel.parentNode.removeChild(detailPanel);
        }
        detailPanel = null;
        eventListEl = null;
        eventListRows = [];
        lastDetailEventIdx = -1;
    }

    // US-021: Update event detail panel with current event
    function updateEventDetailPanel() {
        var evtIdx = currentEventIdx;
        if (evtIdx < 0 || evtIdx >= events.length) return;
        if (evtIdx === lastDetailEventIdx) return;
        lastDetailEventIdx = evtIdx;
        if (!detailPanel) return;

        var evt = events[evtIdx];
        var type = evt.event_type;
        var icon = EVENT_ICONS[type] || '\u2022';

        var typeEl = document.getElementById('replay-dtype');
        var toolEl = document.getElementById('replay-dtool');
        var agentEl = document.getElementById('replay-dagent');
        var inputEl = document.getElementById('replay-dinput');
        var durEl = document.getElementById('replay-dduration');
        var statEl = document.getElementById('replay-dstatus');

        if (typeEl) typeEl.innerHTML = icon + ' ' + escapeHTML(type);
        if (toolEl) toolEl.textContent = evt.tool_name || '--';

        if (agentEl) {
            var agentName = getAgentNameFn ? getAgentNameFn(evt.agent_id) : evt.agent_id;
            agentEl.textContent = agentName || evt.agent_id || '--';
        }

        if (inputEl) inputEl.textContent = evt.tool_input || evt.text || '--';

        if (type === 'tool_start') {
            var match = toolMatchMap[evtIdx];
            if (match && match.doneIdx != null) {
                if (durEl) durEl.textContent = (match.durationMs / 1000).toFixed(1) + 's';
                if (statEl) { statEl.textContent = '\u5DF2\u5B8C\u6210'; statEl.style.color = '#4ecca3'; }
            } else {
                if (durEl) durEl.textContent = '--';
                if (statEl) { statEl.textContent = '\u26A0 \u4E8B\u4EF6\u4E0D\u5B8C\u6574'; statEl.style.color = '#e74c3c'; }
            }
        } else if (type === 'tool_done') {
            var durMs = 0;
            for (var j = evtIdx - 1; j >= 0; j--) {
                if (events[j].agent_id === evt.agent_id && events[j].event_type === 'tool_start' && events[j].tool_name === evt.tool_name) {
                    durMs = parseTimestamp(evt.timestamp) - parseTimestamp(events[j].timestamp);
                    break;
                }
            }
            if (durEl) durEl.textContent = durMs > 0 ? (durMs / 1000).toFixed(1) + 's' : '--';
            if (statEl) { statEl.textContent = '\u5DF2\u5B8C\u6210'; statEl.style.color = '#4ecca3'; }
        } else {
            if (durEl) durEl.textContent = '--';
            if (statEl) { statEl.textContent = '--'; statEl.style.color = '#e0e0e0'; }
        }

        // Re-render visible rows around current event
        renderVisibleRows(evtIdx);

        // Auto-scroll to current event
        if (eventListEl) {
            var targetScrollTop = evtIdx * ROW_HEIGHT - (eventListEl.clientHeight / 2) + (ROW_HEIGHT / 2);
            if (targetScrollTop < 0) targetScrollTop = 0;
            eventListEl.scrollTop = targetScrollTop;
        }
    }

    // US-021: Seek replay to a specific event (for event list clicks)
    function seekToEvent(idx) {
        if (idx < 0 || idx >= events.length) return;
        currentEventIdx = idx;
        var evtTs = parseTimestamp(events[idx].timestamp);
        currentMs = evtTs - sessionStartMs;
        if (currentMs < 0) currentMs = 0;
        if (currentMs > sessionDurationMs) currentMs = sessionDurationMs;
        ended = false;
        if (endLabel) endLabel.style.display = 'none';
        if (playBtn) playBtn.style.opacity = '';
        // Reset bubble tracking for re-scan
        bubbleEventIndex = {};
        for (var aid in eventBubbleMap) {
            eventBubbleMap[aid].visible = false;
        }
        syncReplayState(currentMs);
        updateSlider();
        updateTimelineStripPosition(currentMs);
    }

    // US-020: Synchronise event bubbles with current playback time
    function syncEventBubbles(ms) {
        if (!playing) {
            // Hide all bubbles when paused
            for (var aid in eventBubbleMap) {
                eventBubbleMap[aid].visible = false;
            }
            return;
        }

        // Find events at or before current ms and update bubbles
        for (var i = 0; i < events.length; i++) {
            var evt = events[i];
            var evtMs = parseTimestamp(evt.timestamp) - sessionStartMs;
            if (evtMs > ms) break;

            var aid = evt.agent_id;
            var lastIdx = bubbleEventIndex[aid] || -1;
            if (i <= lastIdx) continue;

            // Only process bubble-relevant events
            var type = evt.event_type;
            if (type !== 'tool_start' && type !== 'tool_done' &&
                type !== 'message' && type !== 'permission' &&
                type !== 'subagent_start') {
                bubbleEventIndex[aid] = i;
                continue;
            }

            // Calculate duration for tool_done
            if (type === 'tool_done') {
                // Find matching tool_start
                var durationMs = 0;
                for (var j = i - 1; j >= 0; j--) {
                    if (events[j].agent_id === aid && events[j].event_type === 'tool_start' &&
                        events[j].tool_name === evt.tool_name) {
                        durationMs = evtMs - (parseTimestamp(events[j].timestamp) - sessionStartMs);
                        break;
                    }
                }
                evt.duration_ms = durationMs;
            }

            var bubbleText = getBubbleText(evt);
            if (!bubbleText) {
                bubbleEventIndex[aid] = i;
                continue;
            }

            var colors = BUBBLE_COLORS[type] || BUBBLE_COLORS.tool_start;
            eventBubbleMap[aid] = {
                text: bubbleText,
                bgColor: colors.bg,
                textColor: colors.text,
                fadeStartMs: evtMs,
                fadeDurationMs: getBubbleFadeDuration(type),
                visible: true
            };
            bubbleEventIndex[aid] = i;
        }
    }

    // US-020: Update bubble fade state, called from updateFade
    function updateBubbleFades(currentTimeMs) {
        if (!playing) return;
        for (var aid in eventBubbleMap) {
            var b = eventBubbleMap[aid];
            if (!b.visible) continue;
            var elapsed = currentTimeMs - b.fadeStartMs;
            if (elapsed >= b.fadeDurationMs) {
                b.visible = false;
            }
        }
    }

    // US-020: Render event bubbles on Canvas for replay characters
    function renderReplayBubbles(ctx, tileSize, time) {
        if (!playing) return;

        var ts = tileSize || 32;
        var camera = getCameraFn ? getCameraFn() : null;
        if (!camera) return;

        for (var aid in eventBubbleMap) {
            var b = eventBubbleMap[aid];
            if (!b.visible) continue;

            var ch = replayChars[aid];
            if (!ch || !ch.visible) continue;

            var elapsed = currentMs - b.fadeStartMs;
            if (elapsed < 0 || elapsed >= b.fadeDurationMs) continue;

            // Calculate opacity: full for 60% of duration, then fade over last 40%
            var fadeRatio = b.fadeDurationMs * 0.6;
            var alpha = 1.0;
            if (elapsed > fadeRatio) {
                alpha = 1.0 - (elapsed - fadeRatio) / (b.fadeDurationMs - fadeRatio);
            }
            if (ch.opacity != null && ch.opacity < 1.0) {
                alpha *= ch.opacity;
            }

            var px = ch.moving ? ch.pixelX : ch.tileX * ts;
            var py = ch.moving ? ch.pixelY : ch.tileY * ts;

            // Position above name label (label ~17px from top of sprite)
            var bubbleY = py - 30;

            // Truncate text for display
            var text = b.text;
            if (text.length > 30) text = text.substring(0, 29) + '..';

            ctx.save();
            ctx.font = '6px monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';

            var metrics = ctx.measureText(text);
            var tw = metrics.width + 10;
            var th = 14;
            var rx = px + ts / 2 - tw / 2;

            // Background rounded rect
            ctx.globalAlpha = alpha;
            ctx.fillStyle = b.bgColor;

            var r = 4;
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
            ctx.fillStyle = b.textColor;
            ctx.fillText(text, px + ts / 2, bubbleY - 2);

            ctx.globalAlpha = 1.0;
            ctx.restore();
        }
    }

    // US-019: Synchronise replay characters with current playback time
    function syncReplayState(ms) {
        if (Object.keys(agentTimelines).length === 0) return;

        for (var agentId in agentTimelines) {
            var tl = agentTimelines[agentId];
            var exists = !!replayChars[agentId];
            var shouldExist = (ms >= tl.firstMs);
            var pastEnd = (ms > tl.lastMs);

            if (shouldExist && !exists && !fadingOut[agentId]) {
                // Create character at first event time
                var ch = createCharFn ? createCharFn(agentId) : null;
                if (ch) {
                    replayChars[agentId] = ch;
                }
            }

            if (exists && pastEnd && !fadingOut[agentId]) {
                // Start 300ms fade-out
                fadingOut[agentId] = { char: replayChars[agentId], startTime: performance.now() };
            }

            // If user jumped backward past agent's last event, cancel fade and ensure visible
            if (fadingOut[agentId] && ms <= tl.lastMs) {
                fadingOut[agentId].char.opacity = 1.0;
                delete fadingOut[agentId];
            }

            // If user jumped backward before agent's first event, remove character
            if (!shouldExist && exists) {
                if (removeCharFn) removeCharFn(agentId, replayChars[agentId]);
                delete replayChars[agentId];
                delete fadingOut[agentId];
            }
        }

        // Update status for visible characters (not fading)
        for (var aid in replayChars) {
            if (fadingOut[aid]) continue;
            var statusInfo = getAgentStatusAt(aid, ms);
            if (statusInfo && updateCharStatusFn) {
                updateCharStatusFn(replayChars[aid], statusInfo.status);
                replayChars[aid].currentTool = statusInfo.tool || null;
            }
        }

        updatePermBubbles(ms);
        syncEventBubbles(ms);
        updateEventDetailPanel();
    }

    // US-019: Update fade-out opacity based on real time
    function updateFade() {
        var now = performance.now();
        var toRemove = [];
        for (var aid in fadingOut) {
            var elapsed = now - fadingOut[aid].startTime;
            if (elapsed >= 300) {
                toRemove.push(aid);
            } else {
                fadingOut[aid].char.opacity = 1.0 - (elapsed / 300);
            }
        }
        for (var i = 0; i < toRemove.length; i++) {
            var aid2 = toRemove[i];
            if (removeCharFn) removeCharFn(aid2, replayChars[aid2]);
            delete replayChars[aid2];
            delete fadingOut[aid2];
        }
        updatePermIconPositions();
        updateBubbleFades(currentMs);
    }

    // US-019: Show permission approval/rejection icon above agent
    function showPermIcon(agentId, approved) {
        if (permIcons[agentId]) {
            clearTimeout(permIcons[agentId].timer);
            permIcons[agentId].element.remove();
        }
        var el = document.createElement('div');
        el.style.cssText = 'position:absolute;pointer-events:none;z-index:15;' +
            'font-size:18px;font-weight:bold;' +
            'color:' + (approved ? '#27ae60' : '#e74c3c') + ';' +
            'text-shadow:0 1px 4px rgba(0,0,0,0.8);transform:translateX(-50%);';
        el.textContent = approved ? '\u2713' : '\u2717';
        if (canvasWrap) canvasWrap.appendChild(el);

        var timer = setTimeout(function() {
            if (el.parentNode) el.parentNode.removeChild(el);
            delete permIcons[agentId];
        }, 1000);

        permIcons[agentId] = { element: el, timer: timer };
        updatePermIconPositions();
    }

    function removePermIcon(agentId) {
        if (permIcons[agentId]) {
            clearTimeout(permIcons[agentId].timer);
            if (permIcons[agentId].element.parentNode) {
                permIcons[agentId].element.parentNode.removeChild(permIcons[agentId].element);
            }
            delete permIcons[agentId];
        }
    }

    function cleanupPermIcons() {
        for (var aid in permIcons) {
            clearTimeout(permIcons[aid].timer);
            if (permIcons[aid].element.parentNode) {
                permIcons[aid].element.parentNode.removeChild(permIcons[aid].element);
            }
        }
        permIcons = {};
    }

    function updatePermIconPositions() {
        var camera = getCameraFn ? getCameraFn() : null;
        if (!camera) return;
        var ts = 32;
        for (var aid in permIcons) {
            var ch = replayChars[aid];
            if (!ch) continue;
            var worldX = ch.moving ? ch.pixelX : ch.tileX * ts;
            var worldY = ch.moving ? ch.pixelY : ch.tileY * ts;
            var screenX = worldX * camera.zoom + camera.offsetX + (ts * camera.zoom) / 2;
            var screenY = worldY * camera.zoom + camera.offsetY - 35 * camera.zoom;
            permIcons[aid].element.style.left = screenX + 'px';
            permIcons[aid].element.style.top = screenY + 'px';
        }
    }

    // US-022: Create diamond markers above replay slider
    function createDiamondMarkers() {
        removeDiamondMarkers();
        if (!controlBar || !timeSlider || events.length === 0 || sessionDurationMs <= 0) return;

        var wrapper = document.createElement('div');
        wrapper.style.cssText = 'display:flex;flex-direction:column;flex:1;min-width:80px;position:relative;';

        var diamondRow = document.createElement('div');
        diamondRow.style.cssText = 'position:relative;height:10px;';

        // Collect key events, cap at 80 markers to avoid DOM overload
        var keyEvents = [];
        for (var i = 0; i < events.length && keyEvents.length < 80; i++) {
            var type = events[i].event_type;
            if (type === 'tool_start' || type === 'permission' || type === 'message' || type === 'subagent_start') {
                keyEvents.push(i);
            }
        }

        for (var ki = 0; ki < keyEvents.length; ki++) {
            var idx = keyEvents[ki];
            var evtMs = parseTimestamp(events[idx].timestamp) - sessionStartMs;
            var ratio = evtMs / sessionDurationMs;
            var diamond = document.createElement('div');
            diamond.style.cssText = 'position:absolute;transform:translateX(-50%);' +
                'color:#f59e0b;font-size:7px;cursor:pointer;z-index:2;line-height:10px;';
            diamond.style.left = (ratio * 100) + '%';
            diamond.textContent = '\u25C6';
            diamond.title = getEventSummary(events[idx]);
            (function(idx2) {
                diamond.addEventListener('click', function(e) {
                    e.stopPropagation();
                    seekToEvent(idx2);
                    updateTimelineStripPosition(currentMs);
                });
            })(idx);
            diamondRow.appendChild(diamond);
        }

        wrapper.appendChild(diamondRow);

        var nextSibling = timeSlider.nextSibling;
        controlBar.removeChild(timeSlider);
        wrapper.appendChild(timeSlider);
        controlBar.insertBefore(wrapper, nextSibling);

        diamondContainerEl = wrapper;
    }

    function removeDiamondMarkers() {
        if (!diamondContainerEl) return;
        var wrapper = diamondContainerEl;
        var slider = wrapper.querySelector('.replay-slider');
        if (slider && controlBar) {
            controlBar.insertBefore(slider, wrapper.nextSibling);
        }
        if (wrapper.parentNode) wrapper.parentNode.removeChild(wrapper);
        diamondContainerEl = null;
    }

    // US-022: Create mini timeline strip above control bar
    function createTimelineStrip() {
        removeTimelineStrip();
        if (!canvasWrap || events.length === 0 || sessionDurationMs <= 0) return;

        timelineStripEl = document.createElement('div');
        timelineStripEl.style.cssText = 'position:absolute;bottom:44px;left:0;right:0;height:60px;' +
            'background:rgba(22,33,62,0.92);border-top:1px solid #f59e0b;z-index:11;overflow-x:auto;overflow-y:hidden;';

        var stripW = Math.max(canvasWrap.clientWidth || 800, 800);
        var inner = document.createElement('div');
        inner.style.cssText = 'position:relative;height:100%;width:' + stripW + 'px;min-width:100%;';

        var agentIds = Object.keys(agentTimelines).sort();
        var rowH = Math.min(20, Math.max(8, Math.floor(56 / Math.max(agentIds.length, 1))));

        // Render status-based blocks for each agent (merge tiny blocks to limit DOM)
        for (var ai = 0; ai < agentIds.length; ai++) {
            var aid = agentIds[ai];
            var tl = agentTimelines[aid];
            var y = ai * rowH + 2;
            var statuses = tl.statuses;
            var blockCount = 0;
            var MAX_BLOCKS = 200;

            for (var si = 0; si < statuses.length && blockCount < MAX_BLOCKS; si++) {
                var startMs = statuses[si].ms;
                var endMs = (si + 1 < statuses.length) ? statuses[si + 1].ms : tl.lastMs;
                if (endMs <= startMs) endMs = startMs + 500;
                var status = statuses[si].status;

                var leftPx = sessionDurationMs > 0 ? (startMs / sessionDurationMs) * stripW : 0;
                var widthPx = sessionDurationMs > 0 ? ((endMs - startMs) / sessionDurationMs) * stripW : 2;
                if (widthPx < 1) widthPx = 1;

                // Skip tiny blocks when too many
                if (blockCount >= MAX_BLOCKS - 1 && widthPx < 3) continue;

                var blockEl = document.createElement('div');
                blockEl.style.cssText = 'position:absolute;top:' + y + 'px;left:' + leftPx + 'px;' +
                    'width:' + widthPx + 'px;height:' + (rowH - 2) + 'px;' +
                    'background:' + (STRIP_STATUS_COLORS[status] || '#6b7280') + ';' +
                    'border-radius:1px;cursor:pointer;opacity:0.85;';

                (function(ms) {
                    blockEl.addEventListener('click', function() {
                        currentMs = Math.max(0, ms);
                        ended = false;
                        if (endLabel) endLabel.style.display = 'none';
                        if (playBtn) playBtn.style.opacity = '';
                        var targetAbs = sessionStartMs + currentMs;
                        currentEventIdx = -1;
                        for (var i = 0; i < events.length; i++) {
                            if (parseTimestamp(events[i].timestamp) <= targetAbs) currentEventIdx = i;
                            else break;
                        }
                        bubbleEventIndex = {};
                        for (var a in eventBubbleMap) eventBubbleMap[a].visible = false;
                        syncReplayState(currentMs);
                        updateSlider();
                        updateTimelineStripPosition(currentMs);
                    });
                })(startMs);

                inner.appendChild(blockEl);
                blockCount++;
            }
        }

        // Diamond markers for key events (cap at 80)
        var diamondCount = 0;
        for (var di = 0; di < events.length && diamondCount < 80; di++) {
            var dtype = events[di].event_type;
            if (dtype !== 'tool_start' && dtype !== 'permission' && dtype !== 'message' && dtype !== 'subagent_start') continue;
            diamondCount++;

            var dms = parseTimestamp(events[di].timestamp) - sessionStartMs;
            var dleft = sessionDurationMs > 0 ? (dms / sessionDurationMs) * stripW : 0;

            var dEl = document.createElement('div');
            dEl.style.cssText = 'position:absolute;top:0;bottom:0;width:6px;transform:translateX(-50%);' +
                'color:#f59e0b;font-size:6px;cursor:pointer;z-index:3;line-height:60px;text-align:center;';
            dEl.style.left = dleft + 'px';
            dEl.textContent = '\u25C6';
            dEl.title = getEventSummary(events[di]);

            (function(idx) {
                dEl.addEventListener('click', function(e) {
                    e.stopPropagation();
                    seekToEvent(idx);
                    updateTimelineStripPosition(currentMs);
                });
            })(di);

            inner.appendChild(dEl);
        }

        // White vertical line for current playback position
        playbackWhiteLine = document.createElement('div');
        playbackWhiteLine.style.cssText = 'position:absolute;top:0;bottom:0;width:2px;background:#fff;z-index:4;left:0;pointer-events:none;';
        inner.appendChild(playbackWhiteLine);

        timelineStripEl.appendChild(inner);
        canvasWrap.appendChild(timelineStripEl);
    }

    function removeTimelineStrip() {
        if (timelineStripEl) {
            if (timelineStripEl.parentNode) timelineStripEl.parentNode.removeChild(timelineStripEl);
            timelineStripEl = null;
            playbackWhiteLine = null;
        }
    }

    function updateTimelineStripPosition(ms) {
        if (!playbackWhiteLine || !timelineStripEl) return;
        var innerEl = timelineStripEl.firstChild;
        if (!innerEl) return;
        var stripW = innerEl.clientWidth || (canvasWrap ? canvasWrap.clientWidth : 800);
        var left = sessionDurationMs > 0 ? (ms / sessionDurationMs) * stripW : 0;
        playbackWhiteLine.style.left = left + 'px';
        // Auto-scroll to keep white line visible
        var scrollEl = timelineStripEl;
        if (scrollEl.scrollLeft + scrollEl.clientWidth < left + 20 || scrollEl.scrollLeft > left - 20) {
            scrollEl.scrollLeft = Math.max(0, left - scrollEl.clientWidth / 2);
        }
    }

    // US-019: Check and show permission approval/rejection icons at correct timestamps
    function updatePermBubbles(ms) {
        for (var i = 0; i < permEvents.length; i++) {
            var pe = permEvents[i];
            if (pe.type === 'request') continue;

            // Reset shown flag if user jumped backward
            if (ms < pe.ms) {
                pe.shown = false;
                continue;
            }

            if (!pe.shown) {
                showPermIcon(pe.agentId, pe.type === 'approved');
                pe.shown = true;
            }
        }
    }

    // US-019: Show alert bar when live permissionRequest arrives during replay
    function showLivePermissionAlert(msg) {
        var agentName = getAgentNameFn ? getAgentNameFn(msg.agentId) : (msg.agentId || 'Agent');

        if (alertBar) {
            alertBar.textContent = '\u26A0 ' + agentName + ' \u6B63\u5728\u8BF7\u6C42\u6743\u9650\u3002\u9000\u51FA\u56DE\u653E\u53EF\u5904\u7406';
            return;
        }

        alertBar = document.createElement('div');
        alertBar.className = 'replay-alert-bar';
        alertBar.style.cssText = 'position:absolute;bottom:52px;left:50%;transform:translateX(-50%);' +
            'background:rgba(180,80,20,0.92);color:#fff;padding:8px 16px;border-radius:6px;' +
            'font-size:12px;font-family:monospace;z-index:20;white-space:nowrap;pointer-events:auto;cursor:pointer;';
        alertBar.textContent = '\u26A0 ' + agentName + ' \u6B63\u5728\u8BF7\u6C42\u6743\u9650\u3002\u9000\u51FA\u56DE\u653E\u53EF\u5904\u7406';
        alertBar.addEventListener('click', function() {
            hideLivePermissionAlert();
            exitReplay();
        });
        if (canvasWrap) canvasWrap.appendChild(alertBar);
    }

    function hideLivePermissionAlert() {
        if (alertBar) {
            if (alertBar.parentNode) alertBar.parentNode.removeChild(alertBar);
            alertBar = null;
        }
    }

    // --- UI creation ---

    function buildTimeline() {
        if (events.length === 0) {
            sessionStartMs = 0;
            sessionEndMs = 0;
            sessionDurationMs = 0;
            return;
        }
        var timestamps = [];
        for (var i = 0; i < events.length; i++) {
            var t = parseTimestamp(events[i].timestamp);
            if (t > 0) timestamps.push(t);
        }
        if (timestamps.length === 0) {
            sessionStartMs = 0;
            sessionEndMs = 0;
            sessionDurationMs = 0;
            return;
        }
        sessionStartMs = Math.min.apply(null, timestamps);
        sessionEndMs = Math.max.apply(null, timestamps);
        sessionDurationMs = sessionEndMs - sessionStartMs;
        if (sessionDurationMs < 1000) sessionDurationMs = 1000;
    }

    function createUI() {
        if (!canvasWrap) return;

        overlay = document.createElement('div');
        overlay.className = 'replay-overlay';
        overlay.style.cssText = 'position:absolute;top:0;left:0;right:0;bottom:0;' +
            'border:2px solid rgba(245,158,11,0.4);pointer-events:none;z-index:10;';

        label = document.createElement('div');
        label.className = 'replay-label';
        label.textContent = '\u25B6 \u56DE\u653E\u6A21\u5F0F \u2014 ' + sessionDate;
        overlay.appendChild(label);
        canvasWrap.appendChild(overlay);

        noDataDiv = document.createElement('div');
        noDataDiv.className = 'replay-no-data';
        noDataDiv.textContent = '\u6B64\u4F1A\u8BDD\u65E0\u5386\u53F2\u6570\u636E';
        noDataDiv.style.display = 'none';
        canvasWrap.appendChild(noDataDiv);

        controlBar = document.createElement('div');
        controlBar.className = 'replay-control-bar';

        playBtn = document.createElement('button');
        playBtn.className = 'replay-btn replay-play-btn';
        playBtn.textContent = '\u25B6';
        playBtn.title = '\u64AD\u653E/\u6BEB\u505C';
        playBtn.addEventListener('click', togglePlay);

        skipBackBtn = document.createElement('button');
        skipBackBtn.className = 'replay-btn';
        skipBackBtn.textContent = '\u23EA';
        skipBackBtn.title = '\u540E\u9000 10\u79D2';
        skipBackBtn.addEventListener('click', function() { skip(-10000); });

        skipFwdBtn = document.createElement('button');
        skipFwdBtn.className = 'replay-btn';
        skipFwdBtn.textContent = '\u23E9';
        skipFwdBtn.title = '\u524D\u8FDB 10\u79D2';
        skipFwdBtn.addEventListener('click', function() { skip(10000); });

        prevEvtBtn = document.createElement('button');
        prevEvtBtn.className = 'replay-btn';
        prevEvtBtn.textContent = '\u2B05';
        prevEvtBtn.title = '\u4E0A\u4E00\u4E2A\u4E8B\u4EF6';
        prevEvtBtn.addEventListener('click', prevEvent);

        nextEvtBtn = document.createElement('button');
        nextEvtBtn.className = 'replay-btn';
        nextEvtBtn.textContent = '\u27A1';
        nextEvtBtn.title = '\u4E0B\u4E00\u4E2A\u4E8B\u4EF6';
        nextEvtBtn.addEventListener('click', nextEvent);

        timeSlider = document.createElement('input');
        timeSlider.type = 'range';
        timeSlider.className = 'replay-slider';
        timeSlider.min = '0';
        timeSlider.max = '1000';
        timeSlider.value = '0';
        timeSlider.addEventListener('input', onSliderInput);
        timeSlider.addEventListener('mousedown', function() { wasPlaying = playing; pause(); });
        timeSlider.addEventListener('mouseup', function() { if (wasPlaying) play(); });

        timeLabel = document.createElement('span');
        timeLabel.className = 'replay-time-label';
        timeLabel.textContent = '00:00:00';

        speedSelect = document.createElement('select');
        speedSelect.className = 'replay-speed-select';
        for (var i = 0; i < SPEEDS.length; i++) {
            var opt = document.createElement('option');
            opt.value = SPEEDS[i];
            opt.textContent = SPEEDS[i] + 'x';
            if (SPEEDS[i] === 1) opt.selected = true;
            speedSelect.appendChild(opt);
        }
        speedSelect.addEventListener('change', function() {
            speed = parseFloat(speedSelect.value);
        });

        endLabel = document.createElement('span');
        endLabel.className = 'replay-end-label';
        endLabel.textContent = '\u56DE\u653E\u7ED3\u675F';
        endLabel.style.display = 'none';

        exitBtn = document.createElement('button');
        exitBtn.className = 'replay-btn replay-exit-btn';
        exitBtn.textContent = '\u2715 \u9000\u51FA\u56DE\u653E';
        exitBtn.addEventListener('click', function() { exitReplay(); });

        controlBar.appendChild(skipBackBtn);
        controlBar.appendChild(prevEvtBtn);
        controlBar.appendChild(playBtn);
        controlBar.appendChild(nextEvtBtn);
        controlBar.appendChild(skipFwdBtn);
        controlBar.appendChild(timeSlider);
        controlBar.appendChild(timeLabel);
        controlBar.appendChild(endLabel);
        controlBar.appendChild(speedSelect);
        controlBar.appendChild(exitBtn);

        canvasWrap.appendChild(controlBar);
    }

    function removeUI() {
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
        if (controlBar && controlBar.parentNode) controlBar.parentNode.removeChild(controlBar);
        if (noDataDiv && noDataDiv.parentNode) noDataDiv.parentNode.removeChild(noDataDiv);
        overlay = null;
        controlBar = null;
        noDataDiv = null;
        label = null;
        playBtn = null;
        skipBackBtn = null;
        skipFwdBtn = null;
        prevEvtBtn = null;
        nextEvtBtn = null;
        timeSlider = null;
        timeLabel = null;
        speedSelect = null;
        exitBtn = null;
        endLabel = null;
    }

    // --- Playback control ---

    function togglePlay() {
        if (ended) {
            currentMs = 0;
            currentEventIdx = -1;
            ended = false;
            if (endLabel) endLabel.style.display = 'none';
            if (playBtn) playBtn.style.opacity = '';
            // Reset perm events shown flags
            for (var i = 0; i < permEvents.length; i++) permEvents[i].shown = false;
            // Remove all replay chars so syncReplayState can re-create them
            cleanupReplayChars();
            syncReplayState(0);
        }
        if (playing) {
            pause();
        } else {
            play();
        }
    }

    function play() {
        if (events.length === 0) return;
        if (ended) return;
        playing = true;
        if (playBtn) playBtn.textContent = '\u23F8';
        lastFrameMs = performance.now();
        playRAF = requestAnimationFrame(playbackTick);
    }

    function pause() {
        playing = false;
        if (playBtn) playBtn.textContent = '\u25B6';
        if (playRAF) {
            cancelAnimationFrame(playRAF);
            playRAF = null;
        }
        // US-020: Hide all event bubbles when paused
        for (var aid in eventBubbleMap) {
            eventBubbleMap[aid].visible = false;
        }
    }

    function playbackTick(now) {
        if (!playing) return;
        var delta = now - lastFrameMs;
        lastFrameMs = now;
        currentMs += delta * speed;

        if (currentMs >= sessionDurationMs) {
            currentMs = sessionDurationMs;
            var prevIdx = currentEventIdx;
            advanceToTime(currentMs);
            checkFloatingCards(prevIdx, currentEventIdx);
            syncReplayState(currentMs);
            updateTimelineStripPosition(currentMs);
            onPlaybackEnd();
            return;
        }

        var prevIdx = currentEventIdx;
        advanceToTime(currentMs);
        checkFloatingCards(prevIdx, currentEventIdx);
        syncReplayState(currentMs);
        updateSlider();
        updateTimelineStripPosition(currentMs);
        playRAF = requestAnimationFrame(playbackTick);
    }

    function advanceToTime(ms) {
        var targetMs = sessionStartMs + ms;
        while (currentEventIdx + 1 < events.length) {
            var nextTs = parseTimestamp(events[currentEventIdx + 1].timestamp);
            if (nextTs <= targetMs) {
                currentEventIdx++;
            } else {
                break;
            }
        }
    }

    function onPlaybackEnd() {
        pause();
        ended = true;
        if (endLabel) endLabel.style.display = '';
        if (playBtn) playBtn.style.opacity = '0.35';
        updateSlider();
    }

    function skip(ms) {
        currentMs = Math.max(0, Math.min(sessionDurationMs, currentMs + ms));
        advanceToTime(currentMs);
        syncReplayState(currentMs);
        updateSlider();
        updateTimelineStripPosition(currentMs);
        if (currentMs >= sessionDurationMs && !ended) {
            onPlaybackEnd();
        }
    }

    function prevEvent() {
        if (events.length === 0) return;
        var idx = currentEventIdx;
        if (idx > 0) {
            idx--;
            while (idx > 0 && events[idx].event_type === 'tool_done') {
                idx--;
            }
        }
        if (idx >= 0) {
            currentEventIdx = idx;
            var evtTs = parseTimestamp(events[idx].timestamp);
            currentMs = evtTs - sessionStartMs;
            if (currentMs < 0) currentMs = 0;
            syncReplayState(currentMs);
            updateSlider();
            updateTimelineStripPosition(currentMs);
        }
    }

    function nextEvent() {
        if (events.length === 0) return;
        var idx = currentEventIdx + 1;
        while (idx < events.length - 1 && events[idx].event_type === 'tool_done') {
            idx++;
        }
        if (idx < events.length) {
            currentEventIdx = idx;
            var evtTs = parseTimestamp(events[idx].timestamp);
            currentMs = evtTs - sessionStartMs;
            if (currentMs > sessionDurationMs) currentMs = sessionDurationMs;
            ended = false;
            if (endLabel) endLabel.style.display = 'none';
            if (playBtn) playBtn.style.opacity = '';
            syncReplayState(currentMs);
            updateSlider();
            updateTimelineStripPosition(currentMs);
        }
    }

    function onSliderInput() {
        var ratio = parseInt(timeSlider.value) / 1000;
        currentMs = ratio * sessionDurationMs;
        var targetMs = sessionStartMs + currentMs;
        currentEventIdx = -1;
        for (var i = 0; i < events.length; i++) {
            if (parseTimestamp(events[i].timestamp) <= targetMs) {
                currentEventIdx = i;
            } else {
                break;
            }
        }
        // US-020: Reset bubble tracking when slider is dragged
        bubbleEventIndex = {};
        for (var aid in eventBubbleMap) {
            eventBubbleMap[aid].visible = false;
        }
        ended = false;
        if (endLabel) endLabel.style.display = 'none';
        if (playBtn) playBtn.style.opacity = '';
        syncReplayState(currentMs);
        updateTimeLabel();
        updateTimelineStripPosition(currentMs);
    }

    function updateSlider() {
        if (!timeSlider || sessionDurationMs <= 0) return;
        var ratio = currentMs / sessionDurationMs;
        timeSlider.value = Math.round(ratio * 1000);
        updateTimeLabel();
    }

    function updateTimeLabel() {
        if (!timeLabel) return;
        timeLabel.textContent = formatTime(currentMs);
    }

    // US-019: Clean up all replay characters
    function cleanupReplayChars() {
        for (var aid in replayChars) {
            if (removeCharFn) removeCharFn(aid, replayChars[aid]);
        }
        replayChars = {};
        fadingOut = {};
        cleanupPermIcons();
        hideLivePermissionAlert();
        eventBubbleMap = {};
        bubbleEventIndex = {};
        lastDetailEventIdx = -1;
        lastFloatingCardEvtIdx = -1;
        removeFloatingCard();
    }

    // --- Public API ---

    return {
        init: function(opts) {
            canvasWrap = opts.canvasWrap || null;
            onExitCallback = opts.onExit || null;
            // US-019: Canvas rendering callbacks
            createCharFn = opts.createChar || null;
            removeCharFn = opts.removeChar || null;
            updateCharStatusFn = opts.updateCharStatus || null;
            getCameraFn = opts.getCamera || null;
            getAgentNameFn = opts.getAgentName || null;
            // US-021: Event detail panel callbacks
            showDetailFn = opts.showDetail || null;
            hideDetailFn = opts.hideDetail || null;
            detailContainerEl = opts.detailContainer || null;
        },

        enterReplay: async function(sId, sDate) {
            if (!canvasWrap) {
                console.error('[Replay] canvasWrap is null, cannot enter replay');
                return false;
            }
            // Cleanup previous replay state without triggering onExit callback
            pause();
            cleanupReplayChars();
            removeUI();
            removeEventDetailPanel();
            removeDiamondMarkers();
            removeTimelineStrip();
            removeFloatingCard();
            if (hideDetailFn) hideDetailFn();
            events = [];
            currentMs = 0;
            currentEventIdx = -1;
            ended = false;
            agentTimelines = {};
            permEvents = {};

            sessionId = sId;
            sessionDate = sDate || '';

            try {
                var resp = await fetch('/api/events?session_id=' + encodeURIComponent(sId));
                if (!resp.ok) {
                    console.warn('[Replay] API returned status', resp.status);
                    events = [];
                } else {
                    events = await resp.json();
                    if (!Array.isArray(events)) events = [];
                }
            } catch (e) {
                console.error('[Replay] Failed to fetch events:', e);
                events = [];
            }

            events.sort(function(a, b) {
                return parseTimestamp(a.timestamp) - parseTimestamp(b.timestamp);
            });

            buildTimeline();
            buildAgentTimelines();
            buildToolMatchMap();
            currentMs = 0;
            currentEventIdx = -1;
            playing = false;
            ended = false;
            speed = 1.0;
            liveEventBuffer = [];
            eventBubbleMap = {};
            bubbleEventIndex = {};
            lastDetailEventIdx = -1;
            lastFloatingCardEvtIdx = -1;

            createUI();

            // US-021: Create event detail panel
            createEventDetailPanel();
            if (showDetailFn) showDetailFn();

            // US-022: Create diamond markers and timeline strip
            createDiamondMarkers();
            createTimelineStrip();

            if (events.length === 0) {
                if (noDataDiv) noDataDiv.style.display = '';
                if (controlBar) controlBar.style.display = 'none';
            } else {
                if (noDataDiv) noDataDiv.style.display = 'none';
                if (controlBar) controlBar.style.display = '';
                syncReplayState(0);
            }
            return true;
        },

        exitReplay: function() {
            pause();
            cleanupReplayChars();
            removeUI();
            removeEventDetailPanel();
            removeDiamondMarkers();
            removeTimelineStrip();
            removeFloatingCard();
            if (hideDetailFn) hideDetailFn();
            events = [];
            sessionId = '';
            sessionDate = '';
            currentMs = 0;
            currentEventIdx = -1;
            ended = false;
            agentTimelines = {};
            permEvents = [];
            if (onExitCallback) onExitCallback();
        },

        isReplaying: function() {
            return overlay !== null;
        },

        getEvents: function() {
            return events;
        },

        getCurrentEventIdx: function() {
            return currentEventIdx;
        },

        getCurrentMs: function() {
            return currentMs;
        },

        getSessionStartMs: function() {
            return sessionStartMs;
        },

        getSessionDurationMs: function() {
            return sessionDurationMs;
        },

        // US-019: Update fade effects (called from render loop)
        updateFade: updateFade,

        // US-019: Buffer a live event during replay
        bufferLiveEvent: function(msg) {
            liveEventBuffer.push(msg);
        },

        // US-019: Return and clear buffered live events
        flushLiveEvents: function() {
            var buffered = liveEventBuffer.slice();
            liveEventBuffer = [];
            return buffered;
        },

        // US-019: Show alert bar for live permission request
        showLivePermissionAlert: showLivePermissionAlert,

        // US-020: Render event bubbles on Canvas (called from render loop)
        renderReplayBubbles: renderReplayBubbles,

        // US-021: Seek to a specific event by index
        seekToEvent: seekToEvent,

        togglePlay: togglePlay
    };
})();
