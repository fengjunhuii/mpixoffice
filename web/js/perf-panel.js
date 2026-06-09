var PerfPanelManager = (function() {
    var container = null;
    var currentSessionId = null;

    function escapeHTML(str) {
        if (!str) return '';
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function formatDuration(ms) {
        if (!ms && ms !== 0) return '--';
        if (ms < 1000) return Math.round(ms) + 'ms';
        if (ms < 60000) return (ms / 1000).toFixed(1) + 's';
        var mins = Math.floor(ms / 60000);
        var secs = Math.round((ms % 60000) / 1000);
        return mins + 'm ' + secs + 's';
    }

    function formatPercent(val) {
        if (!val && val !== 0) return '--';
        return val.toFixed(1) + '%';
    }

    function estimateTokens(messageCount, toolCallCount) {
        // Rough estimate: ~500 tokens per message, ~200 tokens per tool call round-trip
        var total = (messageCount || 0) * 500 + (toolCallCount || 0) * 200;
        if (total === 0) return '--';
        if (total < 1000) return total + '';
        if (total < 1000000) return (total / 1000).toFixed(1) + 'K';
        return (total / 1000000).toFixed(1) + 'M';
    }

    function render(data) {
        if (!container) return;
        container.innerHTML = '';

        var perf = data.performance;
        var totalEvents = data.total_events || 0;

        if (totalEvents === 0) {
            container.innerHTML = '<div class="perf-empty">无性能数据</div>';
            return;
        }

        // Performance overview header
        var header = document.createElement('div');
        header.className = 'perf-header';
        header.textContent = '性能概览';
        container.appendChild(header);

        // Metrics grid
        var grid = document.createElement('div');
        grid.className = 'perf-metrics-grid';

        var metrics = [
            { label: '总运行时长', value: formatDuration(data.session_duration_ms), icon: '⏱' },
            { label: '工具调用', value: (perf.tool_call_count || '--') + ' 次', icon: '🔧' },
            { label: '平均响应', value: formatDuration(perf.avg_response_ms), icon: '⚡' },
            { label: '权限请求', value: (perf.permission_request_count || '--') + ' 次', icon: '🔒' },
            { label: '平均等待审批', value: formatDuration(perf.avg_permission_wait_ms), icon: '⏳' },
            { label: 'Agent 利用率', value: formatPercent(perf.agent_utilization_pct), icon: '📊' },
            { label: '消息数', value: (perf.message_count || '--') + ' 条', icon: '💬' },
            { label: 'Token 估算', value: estimateTokens(perf.message_count, perf.tool_call_count), icon: '🪙' },
        ];

        for (var i = 0; i < metrics.length; i++) {
            var card = document.createElement('div');
            card.className = 'perf-metric-card';
            card.innerHTML = '<span class="perf-metric-icon">' + metrics[i].icon + '</span>' +
                '<span class="perf-metric-value">' + escapeHTML(String(metrics[i].value)) + '</span>' +
                '<span class="perf-metric-label">' + escapeHTML(metrics[i].label) + '</span>';
            grid.appendChild(card);
        }

        container.appendChild(grid);
    }

    async function loadStats(sessionId) {
        if (!container || !sessionId) return;
        currentSessionId = sessionId;

        container.innerHTML = '<div class="perf-loading">加载性能数据...</div>';

        try {
            var resp = await fetch('/api/stats?session_id=' + encodeURIComponent(sessionId));
            if (!resp.ok) {
                container.innerHTML = '<div class="perf-empty">无性能数据</div>';
                return;
            }
            var data = await resp.json();
            render(data);
        } catch (e) {
            container.innerHTML = '<div class="perf-empty">无性能数据</div>';
        }
    }

    return {
        init: function(containerEl) {
            container = containerEl;
        },

        loadSession: function(sessionId) {
            loadStats(sessionId);
        },

        clear: function() {
            currentSessionId = null;
            if (container) container.innerHTML = '';
        }
    };
})();
