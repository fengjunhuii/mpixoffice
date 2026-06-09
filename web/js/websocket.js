/**
 * Pixel Office WebSocket client with auto-reconnect and exponential backoff.
 */
class PixelOfficeWS {
    static RECONNECT_INITIAL_DELAY = 1000;
    static RECONNECT_MAX_DELAY = 30000;
    static HEARTBEAT_TIMEOUT_MS = 45000;

    constructor(url, handlers) {
        this.url = url;
        this.handlers = handlers || {};
        this.ws = null;
        this._reconnectTimer = null;
        this._connected = false;
        this._reconnectAttempt = 0;
        this._heartbeatTimer = null;
        this._lastMessageTime = 0;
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
            this._reconnectAttempt = 0;
            this._clearReconnect();
            this._startHeartbeatMonitor();
            if (this.handlers.onOpen) this.handlers.onOpen();
        };

        this.ws.onmessage = (event) => {
            this._lastMessageTime = Date.now();
            try {
                const msg = JSON.parse(event.data);
                if (this.handlers.onMessage) this.handlers.onMessage(msg);
            } catch (_) { /* ignore parse errors */ }
        };

        this.ws.onclose = () => {
            var wasConnected = this._connected;
            this._connected = false;
            this._stopHeartbeatMonitor();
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
        this._stopHeartbeatMonitor();
        if (this.ws) {
            this.ws.onclose = null;
            this.ws.close();
            this.ws = null;
        }
        this._connected = false;
    }

    _scheduleReconnect() {
        if (this._reconnectTimer) return;

        var delay = Math.min(
            PixelOfficeWS.RECONNECT_INITIAL_DELAY * Math.pow(2, this._reconnectAttempt),
            PixelOfficeWS.RECONNECT_MAX_DELAY
        );
        this._reconnectAttempt++;

        this._reconnectTimer = setTimeout(() => {
            this._reconnectTimer = null;
            this.connect();
        }, delay);
    }

    _clearReconnect() {
        if (this._reconnectTimer) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = null;
        }
    }

    _startHeartbeatMonitor() {
        this._lastMessageTime = Date.now();
        this._stopHeartbeatMonitor();
        this._heartbeatTimer = setInterval(() => {
            if (Date.now() - this._lastMessageTime > PixelOfficeWS.HEARTBEAT_TIMEOUT_MS) {
                this._stopHeartbeatMonitor();
                if (this.ws) {
                    this.ws.close();
                }
            }
        }, 5000);
    }

    _stopHeartbeatMonitor() {
        if (this._heartbeatTimer) {
            clearInterval(this._heartbeatTimer);
            this._heartbeatTimer = null;
        }
    }
}
