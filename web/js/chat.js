var ChatManager = (function() {
    var _sendWs = null;
    var _getNickname = null;
    var _container = null;
    var _messages = [];
    var _expanded = false;
    var MAX_MESSAGES = 100;
    var MAX_TEXT = 200;

    function escapeHTML(str) {
        var d = document.createElement('div');
        d.textContent = str;
        return d.innerHTML;
    }

    function formatTimestamp(ts) {
        if (!ts) return '';
        var parts = ts.match(/(\d{2}):(\d{2})/);
        return parts ? parts[1] + ':' + parts[2] : '';
    }

    function buildUI() {
        _container = document.createElement('div');
        _container.id = 'chat-bar';
        _container.className = 'chat-bar chat-bar-collapsed';

        var toggleBtn = document.createElement('button');
        toggleBtn.id = 'chat-toggle';
        toggleBtn.className = 'chat-toggle-btn';
        toggleBtn.textContent = '\uD83D\uDCAC 聊天';
        toggleBtn.addEventListener('click', function() { toggle(); });

        var panel = document.createElement('div');
        panel.id = 'chat-panel';
        panel.className = 'chat-panel';

        var msgArea = document.createElement('div');
        msgArea.id = 'chat-messages';
        msgArea.className = 'chat-messages';

        var emptyDiv = document.createElement('div');
        emptyDiv.className = 'chat-empty';
        emptyDiv.textContent = '和大家聊聊吧';
        msgArea.appendChild(emptyDiv);

        var inputRow = document.createElement('div');
        inputRow.className = 'chat-input-row';

        var input = document.createElement('input');
        input.id = 'chat-input';
        input.type = 'text';
        input.className = 'chat-input';
        input.placeholder = '和大家说点什么...';
        input.maxLength = MAX_TEXT;
        input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
            }
        });

        var sendBtn = document.createElement('button');
        sendBtn.id = 'chat-send';
        sendBtn.className = 'chat-send-btn';
        sendBtn.textContent = '发送';
        sendBtn.addEventListener('click', function() { sendMessage(); });

        inputRow.appendChild(input);
        inputRow.appendChild(sendBtn);
        panel.appendChild(msgArea);
        panel.appendChild(inputRow);

        _container.appendChild(panel);
        _container.appendChild(toggleBtn);

        var canvasWrap = document.getElementById('canvas-wrap');
        if (canvasWrap) {
            canvasWrap.appendChild(_container);
        }
    }

    function toggle() {
        _expanded = !_expanded;
        _container.className = _expanded ? 'chat-bar chat-bar-expanded' : 'chat-bar chat-bar-collapsed';
        if (_expanded) {
            var input = document.getElementById('chat-input');
            if (input) input.focus();
            scrollToBottom();
        }
    }

    function sendMessage() {
        var input = document.getElementById('chat-input');
        if (!input) return;
        var text = input.value.trim();
        if (!text) return;
        if (text.length > MAX_TEXT) text = text.substring(0, MAX_TEXT);
        if (_sendWs) {
            _sendWs({ type: 'chatMessage', text: text });
        }
        input.value = '';
        input.focus();
    }

    function receiveMessage(nickname, text, timestamp) {
        if (!nickname) nickname = '匿名';
        _messages.push({ nickname: nickname, text: text, timestamp: timestamp });
        if (_messages.length > MAX_MESSAGES) {
            _messages.shift();
        }
        renderBubble(nickname, text, timestamp);
    }

    function renderBubble(nickname, text, timestamp) {
        var msgArea = document.getElementById('chat-messages');
        if (!msgArea) return;

        var empty = msgArea.querySelector('.chat-empty');
        if (empty) empty.remove();

        var bubble = document.createElement('div');
        bubble.className = 'chat-bubble';

        var header = document.createElement('div');
        header.className = 'chat-bubble-header';

        var nameSpan = document.createElement('span');
        nameSpan.className = 'chat-bubble-name';
        nameSpan.textContent = nickname;

        var timeSpan = document.createElement('span');
        timeSpan.className = 'chat-bubble-time';
        timeSpan.textContent = formatTimestamp(timestamp);

        header.appendChild(nameSpan);
        header.appendChild(timeSpan);

        var body = document.createElement('div');
        body.className = 'chat-bubble-text';
        body.textContent = text;

        bubble.appendChild(header);
        bubble.appendChild(body);
        msgArea.appendChild(bubble);

        scrollToBottom();
    }

    function scrollToBottom() {
        var msgArea = document.getElementById('chat-messages');
        if (msgArea) {
            msgArea.scrollTop = msgArea.scrollHeight;
        }
    }

    function init(opts) {
        _sendWs = opts.sendWs || null;
        _getNickname = opts.getNickname || function() { return ''; };
        buildUI();
    }

    return {
        init: init,
        receiveMessage: receiveMessage
    };
})();
