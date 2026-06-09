var TimelineManager = (function() {
    var container = null;
    var events = [];
    var agents = {};
    var sessionStartMs = 0;
    var sessionEndMs = 0;
    var sessionDurationMs = 0;
    var pxPerMs = 0.1;
    var MIN_PX_PER_MS = 0.005;
    var MAX_PX_PER_MS = 1.0;
    var AGGREGATION_THRESHOLD = 10000;
    var AGGREGATION_WINDOW_MS = 30000;
    var AGENT_ROW_HEIGHT = 28;
    var ROW_GAP = 2;
    var HEADER_HEIGHT = 24;
    var SCROLLBAR_PAD = 16;

    var STATUS_COLORS = {
        working: '#22c55e',
        typing: '#3b82f6',
        searching: '#f97316',
        reading: '#a855f7',
        idle: '#6b7280',
        waiting_permission: '#eab308',
        thinking: '#3b82f6',
        tool_start: '#22c55e',
        tool_done: '#22c55e'
    };

    function getStatusColor(status) {
        return STATUS_COLORS[status] || '#6b7280';
    }

    function escapeHTML(str) {
        if (!str) return '';
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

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

    function buildAgentMap(evts) {
        var map = {};
        for (var i = 0; i < evts.length; i++) {
            var a = evts[i].agent_id;
            if (!map[a]) map[a] = { id: a, events: [] };
            map[a].events.push(evts[i]);
        }
        return map;
    }

    function determineStatus(evt) {
        var t = evt.event_type;
        if (t === 'tool_start') return 'working';
        if (t === 'tool_done') return 'idle';
        if (t === 'permission') return 'waiting_permission';
        if (t === 'message') return 'typing';
        if (t === 'agent_start') return 'idle';
        if (t === 'agent_done') return 'idle';
        return 'idle';
    }

    function buildBlocks(agentEvents) {
        var blocks = [];
        if (!agentEvents || agentEvents.length === 0) return blocks;

        var sorted = agentEvents.slice().sort(function(a, b) {
            return parseTimestamp(a.timestamp) - parseTimestamp(b.timestamp);
        });

        var currentBlock = null;
        for (var i = 0; i < sorted.length; i++) {
            var evt = sorted[i];
            var status = determineStatus(evt);
            var ts = parseTimestamp(evt.timestamp);
            if (ts < sessionStartMs) ts = sessionStartMs;

            if (!currentBlock || currentBlock.status !== status) {
                if (currentBlock) {
                    currentBlock.endMs = ts;
                    if (currentBlock.endMs <= currentBlock.startMs) {
                        currentBlock.endMs = currentBlock.startMs + 1000;
                    }
                    blocks.push(currentBlock);
                }
                currentBlock = {
                    startMs: ts,
                    endMs: sessionEndMs || ts + 5000,
                    status: status,
                    events: [evt]
                };
            } else {
                currentBlock.events.push(evt);
            }
        }
        if (currentBlock) {
            if (!currentBlock.endMs || currentBlock.endMs <= currentBlock.startMs) {
                currentBlock.endMs = currentBlock.startMs + 5000;
            }
            blocks.push(currentBlock);
        }
        return blocks;
    }

    function aggregateBlocks(blocks) {
        if (blocks.length <= 1) return blocks;
        var aggregated = [];
        var windowStart = blocks[0].startMs;
        var windowEnd = windowStart + AGGREGATION_WINDOW_MS;
        var windowBlocks = [];
        for (var i = 0; i < blocks.length; i++) {
            var b = blocks[i];
            if (b.startMs >= windowEnd) {
                if (windowBlocks.length > 0) {
                    aggregated.push(mergeWindow(windowBlocks));
                }
                windowStart = b.startMs;
                windowEnd = windowStart + AGGREGATION_WINDOW_MS;
                windowBlocks = [b];
            } else {
                windowBlocks.push(b);
            }
        }
        if (windowBlocks.length > 0) {
            aggregated.push(mergeWindow(windowBlocks));
        }
        return aggregated;
    }

    function mergeWindow(windowBlocks) {
        var counts = {};
        var allEvents = [];
        for (var i = 0; i < windowBlocks.length; i++) {
            var b = windowBlocks[i];
            counts[b.status] = (counts[b.status] || 0) + 1;
            allEvents = allEvents.concat(b.events);
        }
        var dominant = 'idle';
        var maxCount = 0;
        for (var k in counts) {
            if (counts[k] > maxCount) {
                maxCount = counts[k];
                dominant = k;
            }
        }
        return {
            startMs: windowBlocks[0].startMs,
            endMs: windowBlocks[windowBlocks.length - 1].endMs,
            status: dominant,
            events: allEvents,
            aggregated: true
        };
    }

    function render() {
        if (!container) return;
        container.innerHTML = '';

        if (events.length === 0) {
            container.innerHTML = '<div class="timeline-empty">该日期暂无活动记录</div>';
            return;
        }

        var agentIds = Object.keys(agents).sort();
        var numAgents = agentIds.length;
        var contentHeight = HEADER_HEIGHT + numAgents * (AGENT_ROW_HEIGHT + ROW_GAP) + SCROLLBAR_PAD;
        var totalWidth = Math.max(sessionDurationMs * pxPerMs, container.clientWidth);

        var wrapper = document.createElement('div');
        wrapper.className = 'timeline-scroll-wrapper';
        wrapper.style.overflowX = 'auto';
        wrapper.style.overflowY = 'auto';
        wrapper.style.maxHeight = '400px';
        wrapper.style.position = 'relative';

        var canvas = document.createElement('div');
        canvas.className = 'timeline-canvas';
        canvas.style.width = totalWidth + 'px';
        canvas.style.minHeight = contentHeight + 'px';
        canvas.style.position = 'relative';

        var isAggregated = events.length > AGGREGATION_THRESHOLD;

        if (isAggregated) {
            var notice = document.createElement('div');
            notice.className = 'timeline-notice';
            notice.textContent = '事件数量超过 10000，已自动聚合为 30 秒窗口';
            wrapper.appendChild(notice);
        }

        var timeHeader = document.createElement('div');
        timeHeader.className = 'timeline-time-header';
        timeHeader.style.height = HEADER_HEIGHT + 'px';
        timeHeader.style.position = 'sticky';
        timeHeader.style.top = '0';
        timeHeader.style.zIndex = '2';
        timeHeader.style.background = '#16213e';
        timeHeader.style.borderBottom = '1px solid #0f3460';

        var tickInterval = computeTickInterval(sessionDurationMs, totalWidth);
        for (var ms = 0; ms <= sessionDurationMs; ms += tickInterval) {
            var tick = document.createElement('div');
            tick.className = 'timeline-tick';
            tick.style.position = 'absolute';
            tick.style.left = (ms * pxPerMs) + 'px';
            tick.style.top = '0';
            tick.style.fontSize = '10px';
            tick.style.color = '#888';
            tick.style.fontFamily = "'Courier New', monospace";
            tick.textContent = formatTime(ms);
            timeHeader.appendChild(tick);
        }
        canvas.appendChild(timeHeader);

        for (var ai = 0; ai < agentIds.length; ai++) {
            var agentId = agentIds[ai];
            var agentData = agents[agentId];
            var y = HEADER_HEIGHT + ai * (AGENT_ROW_HEIGHT + ROW_GAP);

            var rowLabel = document.createElement('div');
            rowLabel.className = 'timeline-row-label';
            rowLabel.style.position = 'absolute';
            rowLabel.style.left = '0';
            rowLabel.style.top = y + 'px';
            rowLabel.style.width = '120px';
            rowLabel.style.height = AGENT_ROW_HEIGHT + 'px';
            rowLabel.style.lineHeight = AGENT_ROW_HEIGHT + 'px';
            rowLabel.style.fontSize = '11px';
            rowLabel.style.color = '#ccc';
            rowLabel.style.fontFamily = "'Courier New', monospace";
            rowLabel.style.overflow = 'hidden';
            rowLabel.style.textOverflow = 'ellipsis';
            rowLabel.style.whiteSpace = 'nowrap';
            rowLabel.style.zIndex = '1';
            rowLabel.style.background = '#16213e';
            rowLabel.textContent = agentId;
            canvas.appendChild(rowLabel);

            var blocks = buildBlocks(agentData.events);
            if (isAggregated) {
                blocks = aggregateBlocks(blocks);
            }

            for (var bi = 0; bi < blocks.length; bi++) {
                var block = blocks[bi];
                var leftMs = block.startMs - sessionStartMs;
                var widthMs = block.endMs - block.startMs;
                var leftPx = leftMs * pxPerMs + 120;
                var widthPx = Math.max(widthMs * pxPerMs, 2);

                var blockEl = document.createElement('div');
                blockEl.className = 'timeline-block';
                blockEl.style.position = 'absolute';
                blockEl.style.left = leftPx + 'px';
                blockEl.style.top = (y + 4) + 'px';
                blockEl.style.width = widthPx + 'px';
                blockEl.style.height = (AGENT_ROW_HEIGHT - 8) + 'px';
                blockEl.style.backgroundColor = getStatusColor(block.status);
                blockEl.style.borderRadius = '3px';
                blockEl.style.cursor = 'pointer';
                blockEl.style.opacity = '0.85';
                blockEl.style.minWidth = '2px';

                if (block.events.length > 0) {
                    var firstEvt = block.events[0];
                    var toolName = firstEvt.tool_name || '';
                    var toolInput = firstEvt.tool_input || '';
                    var durationSec = widthMs > 0 ? (widthMs / 1000).toFixed(1) : '?';
                    var inputSummary = toolInput.length > 60 ? toolInput.substring(0, 60) + '...' : toolInput;
                    blockEl.title = toolName + (inputSummary ? ': ' + inputSummary : '') + ' (' + durationSec + 's)';
                }

                blockEl.addEventListener('mouseenter', function(evt) {
                    this.style.opacity = '1';
                    this.style.zIndex = '5';
                });
                blockEl.addEventListener('mouseleave', function(evt) {
                    this.style.opacity = '0.85';
                    this.style.zIndex = '';
                });

                canvas.appendChild(blockEl);
            }
        }

        wrapper.appendChild(canvas);
        container.appendChild(wrapper);

        wrapper.addEventListener('wheel', function(e) {
            if (e.shiftKey) {
                e.preventDefault();
                var delta = e.deltaY > 0 ? -0.02 : 0.02;
                pxPerMs = Math.min(MAX_PX_PER_MS, Math.max(MIN_PX_PER_MS, pxPerMs + delta * pxPerMs));
                render();
            }
        }, { passive: false });
    }

    function computeTickInterval(durationMs, totalWidthPx) {
        var intervals = [
            5000, 10000, 15000, 30000, 600_000,
            120_000, 300_000, 600_000, 1800_000, 3600_000
        ];
        var minTickPx = 60;
        for (var i = 0; i < intervals.length; i++) {
            var px = intervals[i] * pxPerMs;
            if (px >= minTickPx) return intervals[i];
        }
        return 3600000;
    }

    return {
        init: function(containerEl) {
            container = containerEl;
        },

        loadSession: async function(sessionId) {
            if (!container || !sessionId) return;
            container.innerHTML = '<div class="timeline-loading">加载时间线...</div>';
            try {
                var resp = await fetch('/api/events?session_id=' + encodeURIComponent(sessionId));
                if (!resp.ok) {
                    container.innerHTML = '<div class="timeline-empty">该日期暂无活动记录</div>';
                    return;
                }
                events = await resp.json();
                if (!events || events.length === 0) {
                    container.innerHTML = '<div class="timeline-empty">该日期暂无活动记录</div>';
                    return;
                }

                var timestamps = events.map(function(e) { return parseTimestamp(e.timestamp); }).filter(function(t) { return t > 0; });
                if (timestamps.length === 0) {
                    container.innerHTML = '<div class="timeline-empty">该日期暂无活动记录</div>';
                    return;
                }
                sessionStartMs = Math.min.apply(null, timestamps);
                sessionEndMs = Math.max.apply(null, timestamps);
                sessionDurationMs = sessionEndMs - sessionStartMs;
                if (sessionDurationMs < 1000) sessionDurationMs = 1000;

                agents = buildAgentMap(events);

                var visibleDuration = Math.max(sessionDurationMs, 60000);
                pxPerMs = (container.clientWidth - 120 - 40) / visibleDuration;
                pxPerMs = Math.min(MAX_PX_PER_MS, Math.max(MIN_PX_PER_MS, pxPerMs));

                render();
            } catch (e) {
                container.innerHTML = '<div class="timeline-empty">该日期暂无活动记录</div>';
            }
        },

        clear: function() {
            events = [];
            agents = {};
            if (container) container.innerHTML = '';
        }
    };
})();
