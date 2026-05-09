/**
 * Pixel Office WebSocket client with auto-reconnect.
 */
class PixelOfficeWS {
    static RECONNECT_DELAY = 2000;

    constructor(url, handlers) {
        this.url = url;
        this.handlers = handlers || {};
        this.ws = null;
        this._reconnectTimer = null;
        this._connected = false;
    }

    get connected() {
        return this._connected;
    }

    connect() {
        if (this.ws && (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN)) {
            return;
        }

        this.ws = new WebSocket(this.url);

        this.ws.onopen = () => {
            this._connected = true;
            this._clearReconnect();
            if (this.handlers.onOpen) this.handlers.onOpen();
        };

        this.ws.onmessage = (event) => {
            try {
                const msg = JSON.parse(event.data);
                if (this.handlers.onMessage) this.handlers.onMessage(msg);
            } catch (_) { /* ignore parse errors */ }
        };

        this.ws.onclose = () => {
            this._connected = false;
            if (this.handlers.onClose) this.handlers.onClose();
            this._scheduleReconnect();
        };

        this.ws.onerror = () => {
            this.ws.close();
        };
    }

    send(data) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(data));
        }
    }

    requestSync() {
        this.send({ type: 'sync' });
    }

    disconnect() {
        this._clearReconnect();
        if (this.ws) {
            this.ws.onclose = null;
            this.ws.close();
            this.ws = null;
        }
        this._connected = false;
    }

    _scheduleReconnect() {
        if (!this._reconnectTimer) {
            this._reconnectTimer = setTimeout(() => {
                this._reconnectTimer = null;
                this.connect();
            }, PixelOfficeWS.RECONNECT_DELAY);
        }
    }

    _clearReconnect() {
        if (this._reconnectTimer) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = null;
        }
    }
}
