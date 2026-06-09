// identity.js — US-025: Lightweight nickname identity system
// US-028: Pixel avatar palette picker
var IdentityManager = (function() {
    var LS_KEY = 'pixoffice_nickname';
    var LS_PALETTE = 'pixoffice_palette_id';
    var VALID_RE = /^[\u4e00-\u9fff\w]{2,12}$/; // Chinese letters, a-zA-Z0-9_, 2-12 chars

    var _sendWs = null;
    var _dropdownEl = null;
    var _dropdownBtn = null;
    var _dropdownMenu = null;
    var _nameSpan = null;
    var _onlineEl = null;
    var _onPaletteChange = null; // US-028: callback(paletteId, nickname) when user changes palette

    function escapeHTML(s) {
        var d = document.createElement('div');
        d.appendChild(document.createTextNode(s));
        return d.innerHTML;
    }

    function validateNickname(nick) {
        return VALID_RE.test(nick);
    }

    function getNickname() {
        return localStorage.getItem(LS_KEY) || '';
    }

    function getPaletteId() {
        var v = localStorage.getItem(LS_PALETTE);
        return v !== null ? parseInt(v, 10) : 0;
    }

    function setNickname(nick, paletteId) {
        var safe = escapeHTML(nick);
        localStorage.setItem(LS_KEY, nick);
        if (_nameSpan) _nameSpan.textContent = safe;
        if (_sendWs) {
            _sendWs({
                type: 'setNickname',
                nickname: safe,
                paletteId: paletteId !== undefined ? paletteId : getPaletteId()
            });
        }
    }

    function generateDefault() {
        var digits = '';
        for (var i = 0; i < 4; i++) digits += Math.floor(Math.random() * 10);
        return '\u8BBF\u5BA2 ' + digits; // "访客 XXXX"
    }

    function createModal() {
        var overlay = document.createElement('div');
        overlay.id = 'nickname-modal-overlay';
        overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;' +
            'background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;' +
            'z-index:10000;';

        var box = document.createElement('div');
        box.style.cssText = 'background:#1a1a2e;border:1px solid #e2b714;border-radius:12px;' +
            'padding:28px 32px;width:360px;color:#e0e0e0;font-family:inherit;';

        var title = document.createElement('h3');
        title.textContent = '\u7ED9\u81EA\u5DF1\u53D6\u4E2A\u540D\u5B57\u5427'; // "给自己取个名字吧"
        title.style.cssText = 'margin:0 0 16px 0;color:#e2b714;font-size:18px;text-align:center;';

        var input = document.createElement('input');
        input.type = 'text';
        input.placeholder = '\u8F93\u5165\u6635\u79F0...'; // "输入昵称..."
        input.maxLength = 12;
        input.style.cssText = 'width:100%;padding:10px 12px;border:1px solid #333;border-radius:6px;' +
            'background:#16213e;color:#e0e0e0;font-size:15px;box-sizing:border-box;outline:none;';
        input.addEventListener('focus', function() { input.style.borderColor = '#e2b714'; });
        input.addEventListener('blur', function() { input.style.borderColor = '#333'; });

        var error = document.createElement('div');
        error.style.cssText = 'color:#e74c3c;font-size:12px;margin-top:6px;min-height:16px;';

        var btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-top:18px;';

        var confirmBtn = document.createElement('button');
        confirmBtn.textContent = '\u786E\u8BA4'; // "确认"
        confirmBtn.style.cssText = 'padding:8px 28px;background:#e2b714;color:#1a1a2e;border:none;' +
            'border-radius:6px;font-size:14px;cursor:pointer;font-weight:bold;';

        var skipLink = document.createElement('a');
        skipLink.href = '#';
        skipLink.textContent = '\u4F7F\u7528\u9ED8\u8BA4\u540D'; // "使用默认名"
        skipLink.style.cssText = 'color:#888;font-size:13px;text-decoration:none;';
        skipLink.addEventListener('mouseenter', function() { skipLink.style.color = '#e2b714'; });
        skipLink.addEventListener('mouseleave', function() { skipLink.style.color = '#888'; });

        btnRow.appendChild(skipLink);
        btnRow.appendChild(confirmBtn);

        box.appendChild(title);
        box.appendChild(input);
        box.appendChild(error);
        box.appendChild(btnRow);
        overlay.appendChild(box);

        function closeModal() {
            if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        }

        confirmBtn.addEventListener('click', function() {
            var nick = input.value.trim();
            if (!validateNickname(nick)) {
                error.textContent = '\u6635\u79F0\u4EC5\u652F\u6301\u4E2D\u82F1\u6587\u3001\u6570\u5B57\u3001\u4E0B\u5212\u7EBF\uFF0C2-12\u4E2A\u5B57\u7B26';
                return;
            }
            setNickname(nick);
            closeModal();
        });

        input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') confirmBtn.click();
        });

        skipLink.addEventListener('click', function(e) {
            e.preventDefault();
            var def = generateDefault();
            setNickname(def);
            closeModal();
        });

        document.body.appendChild(overlay);
        input.focus();
    }

    // US-028: Show palette picker modal with 6 color swatches
    function showPalettePicker() {
        // Close dropdown menu if open
        closeDropdownMenu();

        var overlay = document.createElement('div');
        overlay.id = 'palette-picker-overlay';
        overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;' +
            'background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;' +
            'z-index:10000;';

        var box = document.createElement('div');
        box.style.cssText = 'background:#1a1a2e;border:1px solid #e2b714;border-radius:12px;' +
            'padding:24px 28px;width:340px;color:#e0e0e0;font-family:inherit;';

        var title = document.createElement('h3');
        title.textContent = '\u9009\u62E9\u5916\u89C2'; // "选择外观"
        title.style.cssText = 'margin:0 0 18px 0;color:#e2b714;font-size:16px;text-align:center;';

        var grid = document.createElement('div');
        grid.style.cssText = 'display:grid;grid-template-columns:repeat(3,1fr);gap:12px;';

        var currentPalette = getPaletteId();

        for (var i = 0; i < PALETTES.length; i++) {
            (function(idx) {
                var pal = PALETTES[idx];
                var card = document.createElement('div');
                card.style.cssText = 'display:flex;flex-direction:column;align-items:center;' +
                    'padding:8px;border-radius:8px;cursor:pointer;border:2px solid transparent;' +
                    'transition:border-color 0.2s,transform 0.15s;background:#16213e;';
                if (idx === currentPalette) {
                    card.style.borderColor = '#e2b714';
                }
                card.addEventListener('mouseenter', function() {
                    if (idx !== currentPalette) card.style.borderColor = '#4a6fa5';
                    card.style.transform = 'scale(1.05)';
                });
                card.addEventListener('mouseleave', function() {
                    if (idx !== currentPalette) card.style.borderColor = 'transparent';
                    card.style.transform = 'scale(1)';
                });

                // Color swatch using shirt color (index 4) as main identifier
                var swatch = document.createElement('div');
                var shirtColor = pal.colors[4] || '#4a6fa5';
                var hairColor = pal.colors[3] || '#6b4226';
                var skinColor = pal.colors[2] || '#f5c6a0';
                swatch.style.cssText = 'width:40px;height:40px;border-radius:50%;' +
                    'background:' + shirtColor + ';border:3px solid ' + hairColor + ';' +
                    'box-shadow: inset 0 -8px 0 ' + skinColor + ';';

                var label = document.createElement('span');
                label.textContent = pal.name || ('Palette ' + idx);
                label.style.cssText = 'font-size:10px;margin-top:6px;color:#aaa;text-align:center;';

                card.appendChild(swatch);
                card.appendChild(label);

                card.addEventListener('click', function() {
                    localStorage.setItem(LS_PALETTE, idx);
                    setNickname(getNickname(), idx);
                    if (_onPaletteChange) _onPaletteChange(idx, getNickname());
                    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
                });

                grid.appendChild(card);
            })(i);
        }

        var closeBtn = document.createElement('button');
        closeBtn.textContent = '\u5173\u95ED'; // "关闭"
        closeBtn.style.cssText = 'display:block;margin:16px auto 0;padding:6px 24px;' +
            'background:#333;color:#e0e0e0;border:1px solid #555;border-radius:6px;' +
            'font-size:13px;cursor:pointer;';
        closeBtn.addEventListener('click', function() {
            if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        });

        box.appendChild(title);
        box.appendChild(grid);
        box.appendChild(closeBtn);
        overlay.appendChild(box);

        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) {
                if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
            }
        });

        document.body.appendChild(overlay);
    }

    // US-028: Close dropdown menu
    function closeDropdownMenu() {
        if (_dropdownMenu && _dropdownMenu.parentNode) {
            _dropdownMenu.style.display = 'none';
        }
    }

    function createDropdown(toolbar) {
        var rightGroup = toolbar.querySelector('#sound-toggle-btn');
        if (!rightGroup) return;

        var wrapper = document.createElement('div');
        wrapper.style.cssText = 'position:relative;display:flex;align-items:center;';

        var btn = document.createElement('button');
        btn.id = 'user-dropdown-btn';
        btn.title = '\u7528\u6237';
        btn.style.cssText = 'background:#0f3460;border:1px solid #1a4a7a;color:#e0e0e0;' +
            'font-size:12px;height:26px;border-radius:4px;cursor:pointer;display:flex;' +
            'align-items:center;gap:4px;padding:0 8px;';

        var icon = document.createElement('span');
        icon.textContent = '\uD83D\uDC64'; // 👤

        _nameSpan = document.createElement('span');
        _nameSpan.id = 'user-nickname-display';
        _nameSpan.style.cssText = 'max-width:80px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        _nameSpan.textContent = '\u672A\u8BBE\u7F6E'; // "未设置"

        btn.appendChild(icon);
        btn.appendChild(_nameSpan);

        // US-028: Dropdown menu
        var menu = document.createElement('div');
        menu.style.cssText = 'position:absolute;top:100%;right:0;margin-top:4px;' +
            'background:#1a1a2e;border:1px solid #333;border-radius:6px;padding:4px 0;' +
            'min-width:140px;display:none;z-index:9999;box-shadow:0 4px 12px rgba(0,0,0,0.5);';
        _dropdownMenu = menu;

        var appearanceItem = document.createElement('div');
        appearanceItem.style.cssText = 'padding:8px 14px;font-size:12px;color:#e0e0e0;cursor:pointer;' +
            'display:flex;align-items:center;gap:6px;';
        appearanceItem.addEventListener('mouseenter', function() { appearanceItem.style.background = '#16213e'; });
        appearanceItem.addEventListener('mouseleave', function() { appearanceItem.style.background = 'transparent'; });

        // Blue dot indicator when using default palette
        var dot = document.createElement('span');
        dot.id = 'palette-default-dot';
        dot.style.cssText = 'width:6px;height:6px;border-radius:50%;background:#4a6fa5;display:inline-block;';
        dot.style.display = getPaletteId() === 0 ? 'inline-block' : 'none';

        var itemText = document.createElement('span');
        itemText.textContent = '\u9009\u62E9\u5916\u89C2'; // "选择外观"

        appearanceItem.appendChild(dot);
        appearanceItem.appendChild(itemText);
        appearanceItem.addEventListener('click', function(e) {
            e.stopPropagation();
            showPalettePicker();
        });

        menu.appendChild(appearanceItem);

        wrapper.appendChild(btn);
        wrapper.appendChild(menu);

        // Toggle dropdown on click
        btn.addEventListener('click', function(e) {
            e.stopPropagation();
            var isOpen = menu.style.display === 'block';
            menu.style.display = isOpen ? 'none' : 'block';
        });

        rightGroup.parentNode.insertBefore(wrapper, rightGroup);
        _dropdownEl = wrapper;
        _dropdownBtn = btn;
    }

    function updateOnlineUsers(nicknames, users) {
        if (!_onlineEl) return;
        var n = nicknames ? nicknames.length : 0;
        _onlineEl.textContent = '\u5728\u7EBF: ' + n + ' \u4EBA';
        if (users && users.length > 0) {
            var parts = [];
            for (var i = 0; i < users.length; i++) {
                var u = users[i];
                var label = u.nickname || '';
                if (u.isReplaying) label += ' \u23EA \u56DE\u653E\u4E2D'; // ⏪ 回放中
                if (label) parts.push(label);
            }
            _onlineEl.title = parts.join(', ');
        } else if (nicknames && nicknames.length > 0) {
            _onlineEl.title = nicknames.join(', ');
        } else {
            _onlineEl.title = '';
        }
    }

    function init(opts) {
        _sendWs = opts.sendWs || null;
        _onPaletteChange = opts.onPaletteChange || null;
        var toolbar = document.getElementById('toolbar');
        if (!toolbar) return;

        // Create online users display before the user dropdown
        var rightGroup = toolbar.querySelector('#sound-toggle-btn');
        if (rightGroup) {
            _onlineEl = document.createElement('span');
            _onlineEl.id = 'online-users';
            _onlineEl.style.cssText = 'color:#888;font-size:12px;white-space:nowrap;overflow:hidden;' +
                'text-overflow:ellipsis;max-width:200px;cursor:default;';
            _onlineEl.textContent = '\u5728\u7EBF: 0 \u4EBA';
            rightGroup.parentNode.insertBefore(_onlineEl, rightGroup);
        }

        createDropdown(toolbar);

        // Close dropdown when clicking outside
        document.addEventListener('click', function() {
            closeDropdownMenu();
        });

        var saved = getNickname();
        if (saved) {
            _nameSpan.textContent = escapeHTML(saved);
            if (_sendWs) {
                _sendWs({
                    type: 'setNickname',
                    nickname: escapeHTML(saved),
                    paletteId: getPaletteId()
                });
            }
        } else {
            createModal();
        }
    }

    return {
        init: init,
        getNickname: getNickname,
        getPaletteId: getPaletteId,
        escapeHTML: escapeHTML,
        updateOnlineUsers: updateOnlineUsers,
        showPalettePicker: showPalettePicker // US-028: public API for palette picker
    };
})();
