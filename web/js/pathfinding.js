// pathfinding.js — A* pathfinding with obstacle avoidance
// US-011: A* algorithm for character navigation around walls and furniture

var PathFinder = (function() {

    // 4-directional neighbors: up, right, down, left
    var DIRS = [
        { dx: 0, dy: -1, dir: 'up' },
        { dx: 1, dy: 0,  dir: 'right' },
        { dx: 0, dy: 1,  dir: 'down' },
        { dx: -1, dy: 0, dir: 'left' }
    ];

    // Simple priority queue using binary heap
    function MinHeap() {
        this.data = [];
    }

    MinHeap.prototype.push = function(item) {
        this.data.push(item);
        this._bubbleUp(this.data.length - 1);
    };

    MinHeap.prototype.pop = function() {
        var top = this.data[0];
        var last = this.data.pop();
        if (this.data.length > 0) {
            this.data[0] = last;
            this._sinkDown(0);
        }
        return top;
    };

    MinHeap.prototype.isEmpty = function() {
        return this.data.length === 0;
    };

    MinHeap.prototype._bubbleUp = function(i) {
        while (i > 0) {
            var parent = (i - 1) >> 1;
            if (this.data[i].f < this.data[parent].f) {
                var tmp = this.data[i];
                this.data[i] = this.data[parent];
                this.data[parent] = tmp;
                i = parent;
            } else {
                break;
            }
        }
    };

    MinHeap.prototype._sinkDown = function(i) {
        var n = this.data.length;
        while (true) {
            var smallest = i;
            var left = 2 * i + 1;
            var right = 2 * i + 2;
            if (left < n && this.data[left].f < this.data[smallest].f) smallest = left;
            if (right < n && this.data[right].f < this.data[smallest].f) smallest = right;
            if (smallest !== i) {
                var tmp = this.data[i];
                this.data[i] = this.data[smallest];
                this.data[smallest] = tmp;
                i = smallest;
            } else {
                break;
            }
        }
    };

    // Manhattan distance heuristic
    function heuristic(x1, y1, x2, y2) {
        return Math.abs(x1 - x2) + Math.abs(y1 - y2);
    }

    function key(x, y) {
        return x + ',' + y;
    }

    /**
     * Find path from (sx,sy) to (gx,gy) avoiding obstacles.
     * @param {number} sx - start tile X
     * @param {number} sy - start tile Y
     * @param {number} gx - goal tile X
     * @param {number} gy - goal tile Y
     * @param {Set} obstacles - Set of "x,y" strings for blocked tiles
     * @param {number} gridW - grid width
     * @param {number} gridH - grid height
     * @returns {Array|null} Array of {x, y, dir} or null if no path
     */
    function findPath(sx, sy, gx, gy, obstacles, gridW, gridH) {
        if (sx === gx && sy === gy) return [];

        var startKey = key(sx, sy);
        var goalKey = key(gx, gy);

        // If goal is blocked, find nearest walkable tile
        if (obstacles.has(goalKey)) {
            var nearest = _findNearestWalkable(gx, gy, obstacles, gridW, gridH);
            if (!nearest) return null;
            gx = nearest.x;
            gy = nearest.y;
            goalKey = key(gx, gy);
            if (sx === gx && sy === gy) return [];
        }

        var open = new MinHeap();
        var closed = {};
        var gScore = {};
        var cameFrom = {};

        gScore[startKey] = 0;
        open.push({ x: sx, y: sy, f: heuristic(sx, sy, gx, gy) });

        while (!open.isEmpty()) {
            var current = open.pop();
            var ck = key(current.x, current.y);

            if (ck === goalKey) {
                return _reconstructPath(cameFrom, ck, sx, sy);
            }

            if (closed[ck]) continue;
            closed[ck] = true;

            for (var i = 0; i < DIRS.length; i++) {
                var d = DIRS[i];
                var nx = current.x + d.dx;
                var ny = current.y + d.dy;
                var nk = key(nx, ny);

                if (nx < 0 || nx >= gridW || ny < 0 || ny >= gridH) continue;
                if (obstacles.has(nk)) continue;
                if (closed[nk]) continue;

                var tentG = (gScore[ck] || 0) + 1;
                if (gScore[nk] == null || tentG < gScore[nk]) {
                    gScore[nk] = tentG;
                    cameFrom[nk] = { key: ck, dir: d.dir };
                    open.push({ x: nx, y: ny, f: tentG + heuristic(nx, ny, gx, gy) });
                }
            }
        }

        // No path found — try nearest reachable tile to goal
        return null;
    }

    function _reconstructPath(cameFrom, goalKey, sx, sy) {
        var path = [];
        var ck = goalKey;
        while (ck !== key(sx, sy)) {
            var entry = cameFrom[ck];
            if (!entry) break;
            var parts = ck.split(',');
            path.unshift({ x: parseInt(parts[0]), y: parseInt(parts[1]), dir: entry.dir });
            ck = entry.key;
        }
        return path;
    }

    // BFS to find nearest walkable tile to a blocked target
    function _findNearestWalkable(tx, ty, obstacles, gridW, gridH) {
        var visited = {};
        var queue = [{ x: tx, y: ty }];
        visited[key(tx, ty)] = true;

        while (queue.length > 0) {
            var cur = queue.shift();
            var ck = key(cur.x, cur.y);
            if (!obstacles.has(ck)) return cur;

            for (var i = 0; i < DIRS.length; i++) {
                var d = DIRS[i];
                var nx = cur.x + d.dx;
                var ny = cur.y + d.dy;
                var nk = key(nx, ny);
                if (nx < 0 || nx >= gridW || ny < 0 || ny >= gridH) continue;
                if (visited[nk]) continue;
                visited[nk] = true;
                queue.push({ x: nx, y: ny });
            }
        }
        return null;
    }

    return {
        findPath: findPath,
        heuristic: heuristic
    };
})();
