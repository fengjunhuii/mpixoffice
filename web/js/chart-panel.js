var ChartPanelManager = (function() {
    var container = null;
    var chartInstance = null;
    var currentSessionId = null;
    var currentAgentId = null;

    function escapeHTML(str) {
        if (!str) return '';
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function formatDuration(ms) {
        if (!ms && ms !== 0) return '--';
        if (ms < 1000) return ms + 'ms';
        return (ms / 1000).toFixed(1) + 's';
    }

    function render(data) {
        if (!container) return;
        container.innerHTML = '';

        var toolUsage = data.tool_usage || [];
        if (toolUsage.length === 0) {
            container.innerHTML = '<div class="chart-empty">无工具使用记录</div>';
            return;
        }

        // Agent filter dropdown
        var filterWrap = document.createElement('div');
        filterWrap.className = 'chart-filter-wrap';

        var filterLabel = document.createElement('label');
        filterLabel.className = 'chart-filter-label';
        filterLabel.textContent = 'Agent:';
        filterLabel.setAttribute('for', 'chart-agent-filter');

        var filterSelect = document.createElement('select');
        filterSelect.id = 'chart-agent-filter';
        filterSelect.className = 'chart-agent-select';
        var allOpt = document.createElement('option');
        allOpt.value = '';
        allOpt.textContent = '全部';
        filterSelect.appendChild(allOpt);

        // Populate agent options from parent scope if available
        if (typeof _chartGetAgents === 'function') {
            var agents = _chartGetAgents();
            for (var i = 0; i < agents.length; i++) {
                var opt = document.createElement('option');
                opt.value = agents[i];
                opt.textContent = agents[i];
                if (agents[i] === currentAgentId) opt.selected = true;
                filterSelect.appendChild(opt);
            }
        }

        filterSelect.addEventListener('change', function() {
            currentAgentId = this.value || null;
            loadStats(currentSessionId, currentAgentId);
        });

        filterWrap.appendChild(filterLabel);
        filterWrap.appendChild(filterSelect);
        container.appendChild(filterWrap);

        // Chart canvas
        var chartWrap = document.createElement('div');
        chartWrap.className = 'chart-canvas-wrap';
        var chartCanvas = document.createElement('canvas');
        chartCanvas.id = 'tool-usage-chart';
        chartWrap.appendChild(chartCanvas);
        container.appendChild(chartWrap);

        // Build chart
        var labels = [];
        var counts = [];
        var totalDurations = [];
        var avgDurations = [];
        var bgColors = [
            'rgba(78, 204, 163, 0.7)',
            'rgba(93, 173, 226, 0.7)',
            'rgba(243, 156, 18, 0.7)',
            'rgba(155, 89, 182, 0.7)',
            'rgba(231, 76, 60, 0.7)',
            'rgba(46, 204, 113, 0.7)',
            'rgba(52, 152, 219, 0.7)',
            'rgba(241, 196, 15, 0.7)',
            'rgba(230, 126, 34, 0.7)',
            'rgba(149, 165, 166, 0.7)'
        ];

        var totalCount = 0;
        for (var i = 0; i < toolUsage.length; i++) {
            var tu = toolUsage[i];
            labels.push(tu.tool_name || 'Unknown');
            counts.push(tu.count || 0);
            totalDurations.push(tu.total_duration_ms || 0);
            avgDurations.push(tu.avg_duration_ms || 0);
            totalCount += (tu.count || 0);
        }

        // Percentage data for horizontal bar
        var percentages = counts.map(function(c) {
            return totalCount > 0 ? Math.round((c / totalCount) * 1000) / 10 : 0;
        });

        if (chartInstance) {
            chartInstance.destroy();
            chartInstance = null;
        }

        var ctx = chartCanvas.getContext('2d');
        chartInstance = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [{
                    label: '调用占比 (%)',
                    data: percentages,
                    backgroundColor: bgColors.slice(0, labels.length),
                    borderColor: bgColors.slice(0, labels.length).map(function(c) {
                        return c.replace('0.7', '1');
                    }),
                    borderWidth: 1
                }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: function(context) {
                                var idx = context.dataIndex;
                                return [
                                    '占比: ' + percentages[idx] + '%',
                                    '次数: ' + counts[idx],
                                    '总时长: ' + formatDuration(totalDurations[idx]),
                                    '平均: ' + formatDuration(avgDurations[idx])
                                ];
                            }
                        }
                    }
                },
                scales: {
                    x: {
                        beginAtZero: true,
                        max: 100,
                        ticks: {
                            color: '#888',
                            font: { family: "'Courier New', monospace", size: 10 },
                            callback: function(value) { return value + '%'; }
                        },
                        grid: { color: 'rgba(15, 52, 96, 0.5)' }
                    },
                    y: {
                        ticks: {
                            color: '#e0e0e0',
                            font: { family: "'Courier New', monospace", size: 11 }
                        },
                        grid: { display: false }
                    }
                }
            }
        });

        // Stats table
        var tableWrap = document.createElement('div');
        tableWrap.className = 'chart-table-wrap';
        var table = document.createElement('table');
        table.className = 'chart-stats-table';

        var thead = document.createElement('thead');
        thead.innerHTML = '<tr>' +
            '<th>工具</th>' +
            '<th>调用次数</th>' +
            '<th>总时长</th>' +
            '<th>平均时长</th>' +
            '</tr>';
        table.appendChild(thead);

        var tbody = document.createElement('tbody');
        for (var i = 0; i < toolUsage.length; i++) {
            var tu = toolUsage[i];
            var tr = document.createElement('tr');
            tr.innerHTML = '<td>' + escapeHTML(tu.tool_name || '-') + '</td>' +
                '<td>' + (tu.count || 0) + '</td>' +
                '<td>' + formatDuration(tu.total_duration_ms) + '</td>' +
                '<td>' + formatDuration(tu.avg_duration_ms) + '</td>';
            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        tableWrap.appendChild(table);
        container.appendChild(tableWrap);
    }

    async function loadStats(sessionId, agentId) {
        if (!container || !sessionId) return;
        currentSessionId = sessionId;

        container.innerHTML = '<div class="chart-loading">加载统计数据...</div>';

        var url = '/api/stats?session_id=' + encodeURIComponent(sessionId);
        if (agentId) {
            url += '&agent_id=' + encodeURIComponent(agentId);
        }

        try {
            var resp = await fetch(url);
            if (!resp.ok) {
                container.innerHTML = '<div class="chart-empty">无工具使用记录</div>';
                return;
            }
            var data = await resp.json();
            render(data);
        } catch (e) {
            container.innerHTML = '<div class="chart-empty">无工具使用记录</div>';
        }
    }

    return {
        init: function(containerEl) {
            container = containerEl;
        },

        loadSession: function(sessionId) {
            currentAgentId = null;
            loadStats(sessionId, null);
        },

        clear: function() {
            currentSessionId = null;
            currentAgentId = null;
            if (chartInstance) {
                chartInstance.destroy();
                chartInstance = null;
            }
            if (container) container.innerHTML = '';
        }
    };
})();

// Callback for agent list — set by index.html integration
var _chartGetAgents = null;
