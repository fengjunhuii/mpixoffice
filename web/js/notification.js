/**
 * US-013: Notification system — bell icon, notification cards, dropdown list.
 */
var NotificationManager = (function () {
    var MAX_NOTIFICATIONS = 20;
    var AUTO_DISMISS_MS = 10000;
    var IDLE_WARN_MS = 5 * 60 * 1000; // 5 minutes

    var notifications = [];     // {id, text, timestamp, read}
    var unreadCount = 0;
    var bellBtn = null;
    var badge = null;
    var dropdown = null;
    var container = null;       // notification cards container
    var nextId = 0;

    // Idle tracking: agentId → {status, idleSince}
    var idleTimers = {};

    // Externals
    var _getAgentData = function () { return {}; };

    function init(opts) {
        _getAgentData = opts.getAgentData || _getAgentData;

        // Create bell button
        bellBtn = document.createElement('button');
        bellBtn.id = 'notification-bell';
        bellBtn.title = '通知';
        bellBtn.innerHTML = '&#x1F514;';
        bellBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            toggleDropdown();
        });
        document.addEventListener('click', function (e) {
            if (dropdown && !dropdown.contains(e.target) && e.target !== bellBtn) {
                hideDropdown();
            }
        });

        // Create badge
        badge = document.createElement('span');
        badge.id = 'notification-badge';
        badge.style.display = 'none';
        bellBtn.appendChild(badge);

        // Insert before sound toggle in toolbar
        var soundBtn = document.getElementById('sound-toggle-btn');
        if (soundBtn && soundBtn.parentNode) {
            soundBtn.parentNode.insertBefore(bellBtn, soundBtn);
        }

        // Create dropdown
        dropdown = document.createElement('div');
        dropdown.id = 'notification-dropdown';
        dropdown.style.display = 'none';
        document.body.appendChild(dropdown);

        // Create floating notification cards container
        container = document.createElement('div');
        container.id = 'notification-cards';
        document.body.appendChild(container);

        // Inject CSS
        injectCSS();
    }

    function injectCSS() {
        var style = document.createElement('style');
        style.textContent =
            '#notification-bell {' +
            '  position:relative;background:#0f3460;border:1px solid #1a4a7a;color:#888;' +
            '  font-size:14px;width:26px;height:26px;border-radius:4px;cursor:pointer;' +
            '  display:flex;align-items:center;justify-content:center;line-height:1;padding:0;' +
            '}' +
            '#notification-bell:hover { background:#1a4a7a; color:#e0e0e0; }' +
            '#notification-badge {' +
            '  position:absolute;top:-2px;right:-2px;width:8px;height:8px;border-radius:50%;' +
            '  background:#e74c3c;display:none;' +
            '}' +
            '#notification-badge.show { display:block; }' +
            '#notification-dropdown {' +
            '  position:absolute;top:44px;right:16px;width:300px;max-height:400px;' +
            '  background:#16213e;border:1px solid #0f3460;border-radius:6px;z-index:10001;' +
            '  overflow-y:auto;box-shadow:0 4px 16px rgba(0,0,0,0.5);' +
            '}' +
            '.notif-empty { color:#666;font-size:12px;padding:20px;text-align:center; }' +
            '.notif-item {' +
            '  padding:8px 12px;border-bottom:1px solid rgba(15,52,96,0.5);font-size:12px;' +
            '  color:#ccc;cursor:default;' +
            '}' +
            '.notif-item:hover { background:rgba(15,52,96,0.3); }' +
            '.notif-item-time { color:#555;font-size:10px;margin-top:2px; }' +
            '#notification-cards {' +
            '  position:fixed;top:48px;right:16px;width:320px;z-index:10000;' +
            '  display:flex;flex-direction:column;gap:8px;pointer-events:none;' +
            '}' +
            '.notif-card {' +
            '  background:#1a4a7a;border:1px solid #2a6ab0;border-radius:6px;padding:10px 14px;' +
            '  font-size:12px;color:#e0e0e0;pointer-events:auto;transform:translateX(120%);' +
            '  transition:transform 0.3s ease;box-shadow:0 2px 8px rgba(0,0,0,0.4);' +
            '}' +
            '.notif-card.show { transform:translateX(0); }' +
            '.notif-card.removing { transform:translateX(120%); }' +
            '.notif-card-warning { background:#7a5a1a;border-color:#b08a2a; }' +
            '.notif-card-error { background:#7a1a1a;border-color:#b02a2a; }' +
            '';
        document.head.appendChild(style);
    }

    function addNotification(text, type) {
        type = type || 'info';
        var n = {
            id: nextId++,
            text: text,
            timestamp: new Date(),
            read: false,
            type: type
        };
        notifications.unshift(n);
        if (notifications.length > MAX_NOTIFICATIONS) {
            notifications.pop();
        }
        unreadCount++;
        updateBadge();
        showCard(n);
        refreshDropdown();
    }

    function updateBadge() {
        if (!badge) return;
        if (unreadCount > 0) {
            badge.classList.add('show');
        } else {
            badge.classList.remove('show');
        }
    }

    function showCard(n) {
        if (!container) return;
        var card = document.createElement('div');
        card.className = 'notif-card' + (n.type === 'warning' ? ' notif-card-warning' : '') +
            (n.type === 'error' ? ' notif-card-error' : '');
        card.textContent = n.text;

        var dismissTimer = setTimeout(function () {
            removeCard(card);
        }, AUTO_DISMISS_MS);

        card.addEventListener('mouseenter', function () {
            clearTimeout(dismissTimer);
        });
        card.addEventListener('mouseleave', function () {
            dismissTimer = setTimeout(function () {
                removeCard(card);
            }, 3000);
        });

        container.appendChild(card);
        requestAnimationFrame(function () { card.classList.add('show'); });
    }

    function removeCard(card) {
        card.classList.remove('show');
        card.classList.add('removing');
        setTimeout(function () { card.remove(); }, 300);
    }

    function toggleDropdown() {
        if (dropdown.style.display === 'none') {
            showDropdown();
        } else {
            hideDropdown();
        }
    }

    function showDropdown() {
        markAllRead();
        refreshDropdown();
        dropdown.style.display = 'block';
    }

    function hideDropdown() {
        dropdown.style.display = 'none';
    }

    function markAllRead() {
        unreadCount = 0;
        updateBadge();
        for (var i = 0; i < notifications.length; i++) {
            notifications[i].read = true;
        }
    }

    function refreshDropdown() {
        if (!dropdown) return;
        if (notifications.length === 0) {
            dropdown.innerHTML = '<div class="notif-empty">暂无通知</div>';
            return;
        }
        var html = '';
        for (var i = 0; i < notifications.length; i++) {
            var n = notifications[i];
            var t = n.timestamp;
            var ts = t.getHours().toString().padStart(2, '0') + ':' +
                t.getMinutes().toString().padStart(2, '0');
            html += '<div class="notif-item">' +
                '<div>' + escapeHTML(n.text) + '</div>' +
                '<div class="notif-item-time">' + ts + '</div>' +
                '</div>';
        }
        dropdown.innerHTML = html;
    }

    function escapeHTML(str) {
        var d = document.createElement('div');
        d.textContent = str;
        return d.innerHTML;
    }

    // --- Agent idle tracking ---
    function trackAgentStatus(agentId, status) {
        if (status === 'idle') {
            idleTimers[agentId] = {
                status: 'idle',
                idleSince: Date.now(),
                timer: setTimeout(function () {
                    var agents = _getAgentData();
                    var agent = agents[agentId];
                    if (agent && (agent.status === 'idle' || agent.status === undefined)) {
                        var name = agent.name || agentId;
                        addNotification('Agent ' + name + ' 已空闲超过 5 分钟', 'warning');
                    }
                    delete idleTimers[agentId];
                }, IDLE_WARN_MS)
            };
        } else {
            if (idleTimers[agentId]) {
                clearTimeout(idleTimers[agentId].timer);
                delete idleTimers[agentId];
            }
        }
    }

    function cleanupAgent(agentId) {
        if (idleTimers[agentId]) {
            clearTimeout(idleTimers[agentId].timer);
            delete idleTimers[agentId];
        }
    }

    return {
        init: init,
        addNotification: addNotification,
        trackAgentStatus: trackAgentStatus,
        cleanupAgent: cleanupAgent
    };
})();
