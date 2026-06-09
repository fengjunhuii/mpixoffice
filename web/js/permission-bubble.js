// permission-bubble.js — US-009: Interactive permission approval bubble above agents
// Renders DOM elements over the canvas for hover/click interaction

var PermissionBubbleManager = (function() {

    // State: agentId → { requestId, toolName, toolInput, timestamp, element, expanded }
    var pendingBubbles = {};

    // DOM references set during init
    var overlayEl = null;
    var canvasWrapEl = null;

    // External references (set during init)
    var getAgentCharsFn = null;
    var getCameraFn = null;
    var sendWsFn = null;

    var UPDATE_INTERVAL = 100; // ms between position updates
    var RED_FLASH_TIMEOUT = 60000; // 60 seconds
    var RESULT_DISPLAY_DURATION = 1000; // 1 second
    var HOVER_COLLAPSE_DELAY = 250; // ms before collapsing after mouse leaves

    var updateTimer = null;

    // Per-agent collapse timer for hover behavior
    var collapseTimers = {};

    /**
     * Initialize the manager.
     * @param {object} opts - { canvasWrapId, getAgentChars, getCamera, sendWs }
     */
    function init(opts) {
        getAgentCharsFn = opts.getAgentChars || function() { return {}; };
        getCameraFn = opts.getCamera || function() { return { offsetX: 0, offsetY: 0, zoom: 1 }; };
        sendWsFn = opts.sendWs || function() {};

        canvasWrapEl = document.getElementById(opts.canvasWrapId || 'canvas-wrap');

        // Create overlay div positioned over the canvas
        overlayEl = document.createElement('div');
        overlayEl.id = 'permission-bubble-overlay';
        overlayEl.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;overflow:hidden;z-index:10;';
        canvasWrapEl.style.position = 'relative';
        canvasWrapEl.appendChild(overlayEl);

        // Start position update loop
        updateTimer = setInterval(updatePositions, UPDATE_INTERVAL);
    }

    /**
     * Handle incoming permissionRequest message.
     * @param {object} data - { requestId, agentId, toolName, toolInput, timestamp }
     */
    function onPermissionRequest(data) {
        if (!data || !data.agentId) return;

        // Remove existing bubble for same agent if any
        removeBubble(data.agentId);

        var bubble = document.createElement('div');
        bubble.className = 'perm-bubble perm-bubble-yellow';
        bubble.setAttribute('data-agent-id', data.agentId);
        bubble.style.cssText = 'position:absolute;pointer-events:auto;cursor:pointer;' +
            'padding:4px 10px;border-radius:12px;font-size:11px;font-family:monospace;' +
            'background:#f1c40f;color:#333;white-space:nowrap;transform:translateX(-50%);' +
            'animation:perm-pulse 1.2s ease-in-out infinite;transition:opacity 0.3s;' +
            'box-shadow:0 2px 8px rgba(241,196,15,0.4);user-select:none;';

        var toolLabel = data.toolName || 'Permission';
        var displayText = toolLabel.length > 12 ? toolLabel.substring(0, 11) + '..' : toolLabel;
        bubble.textContent = displayText;

        // Hover to expand, click to toggle
        bubble.addEventListener('mouseenter', function() {
            _clearCollapseTimer(data.agentId);
            expandDetail(data.agentId);
        });
        bubble.addEventListener('mouseleave', function() {
            _scheduleCollapse(data.agentId);
        });
        bubble.addEventListener('click', function(e) {
            e.stopPropagation();
            toggleExpand(data.agentId);
        });

        overlayEl.appendChild(bubble);

        pendingBubbles[data.agentId] = {
            requestId: data.requestId,
            agentId: data.agentId,
            toolName: data.toolName || '',
            toolInput: data.toolInput || '',
            timestamp: data.timestamp || new Date().toISOString(),
            element: bubble,
            expanded: false,
            detailEl: null
        };

        // Start red-flash timer
        startRedFlashTimer(data.agentId);
    }

    /**
     * Handle permissionResult message.
     * @param {object} data - { requestId, agentId, status }
     */
    function onPermissionResult(data) {
        if (!data || !data.agentId) return;
        var info = pendingBubbles[data.agentId];
        if (!info) return;

        // Collapse detail if open
        collapseDetail(data.agentId);

        var el = info.element;
        if (!el) return;

        // Clear red flash timer
        if (info.redFlashTimer) {
            clearTimeout(info.redFlashTimer);
            info.redFlashTimer = null;
        }

        // Show result icon
        if (data.status === 'approved') {
            showResultIcon(el, true);
        } else {
            showResultIcon(el, false);
        }

        // Remove after 1 second
        setTimeout(function() {
            removeBubble(data.agentId);
        }, RESULT_DISPLAY_DURATION);
    }

    /**
     * Handle permissionExpired — remove bubble.
     */
    function onPermissionExpired(data) {
        if (!data || !data.agentId) return;
        removeBubble(data.agentId);
    }

    function showResultIcon(el, approved) {
        // Stop pulsing
        el.style.animation = 'none';
        el.style.background = approved ? '#27ae60' : '#e74c3c';
        el.style.color = '#fff';
        el.style.boxShadow = approved ? '0 2px 8px rgba(39,174,96,0.4)' : '0 2px 8px rgba(231,76,60,0.4)';
        el.textContent = approved ? '\u2713' : '\u2717';
        el.style.pointerEvents = 'none';
    }

    function startRedFlashTimer(agentId) {
        var info = pendingBubbles[agentId];
        if (!info) return;

        info.redFlashTimer = setTimeout(function() {
            if (info.element && pendingBubbles[agentId]) {
                info.element.className = 'perm-bubble perm-bubble-red';
                info.element.style.background = '';
                info.element.style.animation = 'perm-red-flash 0.6s ease-in-out infinite';
                info.element.style.boxShadow = '0 2px 8px rgba(231,76,60,0.5)';
            }
        }, RED_FLASH_TIMEOUT);
    }

    function toggleExpand(agentId) {
        var info = pendingBubbles[agentId];
        if (!info) return;

        if (info.expanded) {
            collapseDetail(agentId);
        } else {
            expandDetail(agentId);
        }
    }

    function expandDetail(agentId) {
        var info = pendingBubbles[agentId];
        if (!info || !info.element) return;

        // Close any other expanded bubble
        for (var id in pendingBubbles) {
            if (id !== agentId && pendingBubbles[id].expanded) {
                collapseDetail(id);
            }
        }

        info.expanded = true;
        info.element.style.animation = 'none';

        var detail = document.createElement('div');
        detail.className = 'perm-detail-card';
        detail.style.cssText = 'position:absolute;pointer-events:auto;' +
            'background:#1a1a2e;border:1px solid #f1c40f;border-radius:8px;' +
            'padding:10px;width:220px;font-family:monospace;color:#e0e0e0;font-size:11px;' +
            'box-shadow:0 4px 16px rgba(0,0,0,0.6);z-index:20;';

        // Tool name
        var toolHtml = '<div style="color:#f1c40f;margin-bottom:6px;font-weight:bold;">' +
            escapeHTML(info.toolName || '(unknown)') + '</div>';

        // Tool input (truncated 200 chars)
        var inputText = info.toolInput || '';
        var inputDisplay = inputText.length > 200 ? inputText.substring(0, 200) + '...' : inputText;
        if (!inputText) inputDisplay = '(无详情)';
        var inputHtml = '<div style="color:#aaa;margin-bottom:10px;word-break:break-all;max-height:80px;overflow-y:auto;">' +
            escapeHTML(inputDisplay) + '</div>';

        // Buttons
        var buttonsHtml = '<div style="display:flex;gap:8px;">' +
            '<button class="perm-approve-btn" style="flex:1;padding:6px 0;border:none;border-radius:4px;cursor:pointer;' +
            'background:#27ae60;color:#fff;font-size:12px;font-family:monospace;">允许</button>' +
            '<button class="perm-reject-btn" style="flex:1;padding:6px 0;border:none;border-radius:4px;cursor:pointer;' +
            'background:#e74c3c;color:#fff;font-size:12px;font-family:monospace;">拒绝</button>' +
            '</div>';

        detail.innerHTML = toolHtml + inputHtml + buttonsHtml;

        // Button event listeners
        detail.querySelector('.perm-approve-btn').addEventListener('click', function(e) {
            e.stopPropagation();
            sendWsFn({
                type: 'approvePermission',
                requestId: info.requestId,
                agentId: info.agentId
            });
        });

        detail.querySelector('.perm-reject-btn').addEventListener('click', function(e) {
            e.stopPropagation();
            sendWsFn({
                type: 'rejectPermission',
                requestId: info.requestId,
                agentId: info.agentId
            });
        });

        overlayEl.appendChild(detail);
        info.detailEl = detail;

        // Hover keep-alive: cancel collapse when mouse enters detail card
        detail.addEventListener('mouseenter', function() {
            _clearCollapseTimer(agentId);
        });
        detail.addEventListener('mouseleave', function() {
            _scheduleCollapse(agentId);
        });
    }

    function collapseDetail(agentId) {
        var info = pendingBubbles[agentId];
        if (!info) return;
        info.expanded = false;
        if (info.detailEl) {
            info.detailEl.remove();
            info.detailEl = null;
        }
        // Re-enable pulse animation if still yellow
        if (info.element) {
            info.element.style.animation = 'perm-pulse 1.2s ease-in-out infinite';
        }
    }

    function _scheduleCollapse(agentId) {
        _clearCollapseTimer(agentId);
        collapseTimers[agentId] = setTimeout(function() {
            delete collapseTimers[agentId];
            var info = pendingBubbles[agentId];
            if (info && info.expanded) {
                collapseDetail(agentId);
            }
        }, HOVER_COLLAPSE_DELAY);
    }

    function _clearCollapseTimer(agentId) {
        if (collapseTimers[agentId]) {
            clearTimeout(collapseTimers[agentId]);
            delete collapseTimers[agentId];
        }
    }

    function removeBubble(agentId) {
        _clearCollapseTimer(agentId);
        var info = pendingBubbles[agentId];
        if (!info) return;

        if (info.redFlashTimer) {
            clearTimeout(info.redFlashTimer);
        }
        if (info.detailEl) {
            info.detailEl.remove();
        }
        if (info.element) {
            info.element.remove();
        }
        delete pendingBubbles[agentId];
    }

    function updatePositions() {
        var agentChars = getAgentCharsFn();
        var camera = getCameraFn();
        var ts = 32;

        for (var agentId in pendingBubbles) {
            var info = pendingBubbles[agentId];
            var ch = agentChars[agentId];
            if (!ch || !info.element) continue;

            // Convert world position to screen position
            var worldX = ch.moving ? ch.pixelX : ch.tileX * ts;
            var worldY = ch.moving ? ch.pixelY : ch.tileY * ts;
            var screenX = worldX * camera.zoom + camera.offsetX + (ts * camera.zoom) / 2;
            var screenY = worldY * camera.zoom + camera.offsetY;

            // Position bubble above character (above name label area)
            info.element.style.left = screenX + 'px';
            info.element.style.top = (screenY - 30 * camera.zoom) + 'px';

            // Position detail card below the bubble
            if (info.expanded && info.detailEl) {
                info.detailEl.style.left = (screenX - 110) + 'px';
                info.detailEl.style.top = (screenY - 25 * camera.zoom) + 'px';
            }
        }
    }

    function escapeHTML(str) {
        var d = document.createElement('div');
        d.textContent = str;
        return d.innerHTML;
    }

    function destroy() {
        if (updateTimer) {
            clearInterval(updateTimer);
            updateTimer = null;
        }
        for (var agentId in pendingBubbles) {
            removeBubble(agentId);
        }
        if (overlayEl && overlayEl.parentNode) {
            overlayEl.parentNode.removeChild(overlayEl);
        }
    }

    return {
        init: init,
        onPermissionRequest: onPermissionRequest,
        onPermissionResult: onPermissionResult,
        onPermissionExpired: onPermissionExpired,
        destroy: destroy
    };

})();
