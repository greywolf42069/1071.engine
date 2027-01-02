// SPDX-License-Identifier: MIT
// 1071.engine 0.8.0-dev — bots / nav (SDK module, zero dependencies)
// Navigation grid + A* pathfinding and a deterministic bot brain that
// emits the same plain-object input commands a human controller emits
// ({seq,tick,subTick,moveX,moveZ,yaw,pitch,buttons,viewTick}), so bots
// run through tick-core sanitizeInput / stepWorld exactly like players
// and the host owns the world, transport and rendering. The visibility
// module is an optional injected dependency (perception.visibility):
// with it, acquisition and path smoothing respect line-of-sight;
// without it, acquisition falls back to distance + FOV cone only and
// paths are unsmoothed (documented, never silently wall-aware).
// Deterministic: no Math.random, no wall clock. All randomness comes
// from a seeded mulberry32 stream stored in bot state, timers are
// tick-based, and every tie-break is explicit (score, then id / cell
// coordinates), so same seed + same perception script = same commands
// on client and server. Yaw convention matches tick-core/visibility:
// yaw 0 faces -Z, forward is (-sin yaw, -cos yaw), pitch + is up.
// Boxes are [minX,minY,minZ,maxX,maxY,maxZ]. Classic script
// (Engine1071Bots) + CJS.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine1071Bots = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = '0.8.0-dev';
  var EPS = 1e-9;

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt, lo, hi) {
    return isNum(v) ? clamp(v, lo == null ? -1e9 : lo, hi == null ? 1e9 : hi) : dflt;
  }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function wrapYaw(y) {
    y = y % (Math.PI * 2);
    if (y > Math.PI) y -= Math.PI * 2;
    if (y <= -Math.PI) y += Math.PI * 2;
    return y;
  }
  // Points accepted as {x,y,z} or [x,y,z] (y optional for planar work).
  function px(p) { return Array.isArray(p) ? p[0] : p && p.x; }
  function py(p) { return Array.isArray(p) ? p[1] : p && p.y; }
  function pz(p) { return Array.isArray(p) ? p[2] : p && p.z; }
  function validXZ(p) { return !!p && isNum(px(p)) && isNum(pz(p)); }
  function idLess(a, b) {
    var sa = String(a), sb = String(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }
  // Yaw that faces from -> to (tick-core convention, 0 = -Z).
  function bearingTo(from, to) {
    return Math.atan2(-(px(to) - px(from)), -(pz(to) - pz(from)));
  }

  // Seeded RNG (mulberry32, same stream as tick-core). State is a plain
  // uint32 on the bot so snapshots/replays reproduce it exactly.
  function rngNext(bot) {
    bot.rng = (bot.rng + 0x6D2B79F5) >>> 0;
    var t = bot.rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function hashSeed(seed, id) {
    var s = String(seed == null ? 1071 : seed) + '|' + String(id == null ? '' : id);
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  // ====================================================================
  // Nav grid
  // ====================================================================
  // buildNavGrid({ bounds, cellSize, boxes, radius|clearance, floorY,
  //                stepHeight, agentHeight })
  // bounds: [minX,minZ,maxX,maxZ], [minX,minY,minZ,maxX,maxY,maxZ], or
  // {minX,maxX,minZ,maxZ}. A cell is blocked when its rectangle
  // intersects a box footprint inflated by radius (agent clearance),
  // for boxes that actually obstruct an agent standing at floorY:
  // top above floorY+stepHeight (default 0.5, so low steps are
  // walkable) and underside below floorY+agentHeight (default 1.8, so
  // lintels/bridges overhead do not block). Conservative rasterization
  // means cellSize should be <= the narrowest doorway minus 2*radius
  // the host wants bots to use. The grid is plain JSON (walkable is a
  // 0/1 array, row-major cz*cols+cx) so it can ship in a snapshot.
  function parseBounds(b) {
    if (Array.isArray(b) && b.length === 4 && b.every(isNum))
      return [b[0], b[1], b[2], b[3]];
    if (Array.isArray(b) && b.length >= 6 && b.slice(0, 6).every(isNum))
      return [b[0], b[2], b[3], b[5]];
    if (b && isNum(b.minX) && isNum(b.maxX) && isNum(b.minZ) && isNum(b.maxZ))
      return [b.minX, b.minZ, b.maxX, b.maxZ];
    return null;
  }
  function boxOf(item) {
    var box = Array.isArray(item) ? item : item && item.box;
    if (!Array.isArray(box) || box.length < 6) return null;
    for (var i = 0; i < 6; i++) if (!isNum(box[i])) return null;
    return box;
  }

  function buildNavGrid(opts) {
    opts = opts || {};
    var bounds = parseBounds(opts.bounds);
    if (!bounds || !(bounds[2] > bounds[0]) || !(bounds[3] > bounds[1]))
      throw new TypeError('buildNavGrid requires bounds with max > min');
    var cellSize = num(opts.cellSize, 1, 0.05, 50);
    var radius = num(opts.radius != null ? opts.radius : opts.clearance, 0.35, 0, 5);
    var floorY = num(opts.floorY != null ? opts.floorY : opts.y, 0);
    var stepHeight = num(opts.stepHeight, 0.5, 0, 5);
    var agentHeight = num(opts.agentHeight, 1.8, 0.1, 10);
    var cols = Math.max(1, Math.ceil((bounds[2] - bounds[0]) / cellSize));
    var rows = Math.max(1, Math.ceil((bounds[3] - bounds[1]) / cellSize));
    if (cols * rows > 1000000)
      throw new RangeError('nav grid too large: ' + cols + 'x' + rows);
    var walkable = new Array(cols * rows);
    for (var i = 0; i < walkable.length; i++) walkable[i] = 1;
    var boxes = opts.boxes || [];
    for (var b = 0; b < boxes.length; b++) {
      var box = boxOf(boxes[b]);
      if (!box) continue;
      var minX = Math.min(box[0], box[3]) - radius;
      var maxX = Math.max(box[0], box[3]) + radius;
      var minZ = Math.min(box[2], box[5]) - radius;
      var maxZ = Math.max(box[2], box[5]) + radius;
      var minY = Math.min(box[1], box[4]), maxY = Math.max(box[1], box[4]);
      if (maxY <= floorY + stepHeight) continue;      // step-over-able
      if (minY >= floorY + agentHeight) continue;     // overhead
      var cx0 = Math.max(0, Math.floor((minX - bounds[0]) / cellSize));
      var cx1 = Math.min(cols - 1, Math.floor((maxX - bounds[0]) / cellSize));
      var cz0 = Math.max(0, Math.floor((minZ - bounds[1]) / cellSize));
      var cz1 = Math.min(rows - 1, Math.floor((maxZ - bounds[1]) / cellSize));
      for (var cz = cz0; cz <= cz1; cz++) {
        for (var cx = cx0; cx <= cx1; cx++) {
          // Strict rectangle overlap: merely touching an edge is free.
          var cellMinX = bounds[0] + cx * cellSize;
          var cellMinZ = bounds[1] + cz * cellSize;
          if (cellMinX < maxX && cellMinX + cellSize > minX &&
              cellMinZ < maxZ && cellMinZ + cellSize > minZ)
            walkable[cz * cols + cx] = 0;
        }
      }
    }
    var blocked = 0;
    for (i = 0; i < walkable.length; i++) if (!walkable[i]) blocked++;
    return {
      version: VERSION, bounds: bounds, cellSize: cellSize,
      cols: cols, rows: rows, radius: radius, floorY: floorY,
      walkable: walkable, blockedCount: blocked
    };
  }

  function worldToCell(nav, p) {
    if (!nav || !validXZ(p)) return null;
    var cx = Math.floor((px(p) - nav.bounds[0]) / nav.cellSize);
    var cz = Math.floor((pz(p) - nav.bounds[1]) / nav.cellSize);
    if (cx < 0 || cz < 0 || cx >= nav.cols || cz >= nav.rows) return null;
    return { cx: cx, cz: cz };
  }
  function cellToWorld(nav, cx, cz) {
    return {
      x: nav.bounds[0] + (cx + 0.5) * nav.cellSize,
      y: nav.floorY,
      z: nav.bounds[1] + (cz + 0.5) * nav.cellSize
    };
  }
  function isWalkableCell(nav, cx, cz) {
    return !!nav && cx >= 0 && cz >= 0 && cx < nav.cols && cz < nav.rows &&
      nav.walkable[cz * nav.cols + cx] === 1;
  }
  function isWalkable(nav, p) {
    var c = worldToCell(nav, p);
    return !!c && isWalkableCell(nav, c.cx, c.cz);
  }

  // Nearest walkable cell centre to p (goal/start snapping when a point
  // sits inside an obstacle or outside the grid). Deterministic: rings
  // of increasing Chebyshev distance, ties by Euclidean distance then
  // cz then cx. opts.maxCells caps the ring search (default: whole
  // grid). Returns {x,y,z,cx,cz} or null when nothing is walkable.
  function nearestWalkable(nav, p, opts) {
    if (!nav || !validXZ(p)) return null;
    opts = opts || {};
    var cx = clamp(Math.floor((px(p) - nav.bounds[0]) / nav.cellSize), 0, nav.cols - 1);
    var cz = clamp(Math.floor((pz(p) - nav.bounds[1]) / nav.cellSize), 0, nav.rows - 1);
    var maxRing = isNum(opts.maxCells) ? Math.max(0, Math.round(opts.maxCells))
      : Math.max(nav.cols, nav.rows);
    for (var ring = 0; ring <= maxRing; ring++) {
      var best = null;
      for (var dz = -ring; dz <= ring; dz++) {
        for (var dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          var x = cx + dx, z = cz + dz;
          if (!isWalkableCell(nav, x, z)) continue;
          var w = cellToWorld(nav, x, z);
          var d = Math.hypot(w.x - px(p), w.z - pz(p));
          if (!best || d < best.d - EPS ||
              (Math.abs(d - best.d) <= EPS &&
               (z < best.cz || (z === best.cz && x < best.cx))))
            best = { x: w.x, y: w.y, z: w.z, cx: x, cz: z, d: d };
        }
      }
      if (best) return { x: best.x, y: best.y, z: best.z, cx: best.cx, cz: best.cz };
    }
    return null;
  }

  function pathLength(points, from) {
    if (!points || !points.length) return 0;
    var total = 0, prev = from || points[0];
    for (var i = from ? 0 : 1; i < points.length; i++) {
      total += Math.hypot(px(points[i]) - px(prev), pz(points[i]) - pz(prev));
      prev = points[i];
    }
    return total;
  }

  // A* over the grid, 8-directional. Diagonal steps require both
  // orthogonal neighbours walkable (no corner cutting through wall
  // corners). Open-set order is (f, h, cz, cx) so equal-cost routes
  // resolve identically everywhere. Start and goal snap to the nearest
  // walkable cell when inside an obstacle. Returns waypoints (world
  // {x,y,z}, start excluded, goal included — the exact goal point when
  // its cell is walkable, else the snapped centre) or null when
  // unreachable. Collinear runs compress by default (opts.compress
  // false keeps every cell centre). opts {visibility, boxes, smooth,
  // eyeHeight}: with an injected visibility module, string-pull
  // smoothing greedily skips waypoints that are in line-of-sight AND
  // whose connecting segment stays over walkable cells (sampled), so
  // smoothing never eats the clearance the grid baked in.
  var DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
              [1, 1, Math.SQRT2], [1, -1, Math.SQRT2],
              [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
  function findPath(nav, from, to, opts) {
    if (!nav || !validXZ(from) || !validXZ(to)) return null;
    opts = opts || {};
    var start = nearestWalkable(nav, from);
    var goal = nearestWalkable(nav, to);
    if (!start || !goal) return null;
    var cols = nav.cols, n = cols * nav.rows;
    var startIdx = start.cz * cols + start.cx;
    var goalIdx = goal.cz * cols + goal.cx;
    var goalExact = isWalkable(nav, to);
    if (startIdx === goalIdx)
      return [goalExact ? { x: px(to), y: nav.floorY, z: pz(to) }
                        : { x: goal.x, y: goal.y, z: goal.z }];
    var gScore = new Array(n), came = new Array(n), closed = new Array(n);
    for (var i = 0; i < n; i++) { gScore[i] = Infinity; came[i] = -1; closed[i] = 0; }
    function heuristic(idx) {
      var dx = Math.abs((idx % cols) - goal.cx);
      var dz = Math.abs(Math.floor(idx / cols) - goal.cz);
      return (Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz)) * nav.cellSize;
    }
    // Binary heap ordered by (f, h, cz, cx): deterministic expansion.
    var heap = [];
    function less(a, b) {
      if (Math.abs(a.f - b.f) > EPS) return a.f < b.f;
      if (Math.abs(a.h - b.h) > EPS) return a.h < b.h;
      var az = Math.floor(a.idx / cols), bz = Math.floor(b.idx / cols);
      if (az !== bz) return az < bz;
      return (a.idx % cols) < (b.idx % cols);
    }
    function push(node) {
      heap.push(node);
      var c = heap.length - 1;
      while (c > 0) {
        var parent = (c - 1) >> 1;
        if (!less(heap[c], heap[parent])) break;
        var t = heap[c]; heap[c] = heap[parent]; heap[parent] = t; c = parent;
      }
    }
    function pop() {
      var top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        var c = 0;
        for (;;) {
          var l = c * 2 + 1, r = l + 1, m = c;
          if (l < heap.length && less(heap[l], heap[m])) m = l;
          if (r < heap.length && less(heap[r], heap[m])) m = r;
          if (m === c) break;
          var t = heap[c]; heap[c] = heap[m]; heap[m] = t; c = m;
        }
      }
      return top;
    }
    gScore[startIdx] = 0;
    var h0 = heuristic(startIdx);
    push({ idx: startIdx, f: h0, h: h0 });
    var found = false;
    while (heap.length) {
      var cur = pop();
      if (closed[cur.idx]) continue;
      closed[cur.idx] = 1;
      if (cur.idx === goalIdx) { found = true; break; }
      var cx = cur.idx % cols, cz = Math.floor(cur.idx / cols);
      for (var d = 0; d < DIRS.length; d++) {
        var nx = cx + DIRS[d][0], nz = cz + DIRS[d][1];
        if (!isWalkableCell(nav, nx, nz)) continue;
        if (DIRS[d][0] !== 0 && DIRS[d][1] !== 0 &&
            (!isWalkableCell(nav, cx + DIRS[d][0], cz) ||
             !isWalkableCell(nav, cx, cz + DIRS[d][1]))) continue; // corner cut
        var nIdx = nz * cols + nx;
        if (closed[nIdx]) continue;
        var g = gScore[cur.idx] + DIRS[d][2] * nav.cellSize;
        if (g < gScore[nIdx] - EPS) {
          gScore[nIdx] = g; came[nIdx] = cur.idx;
          var h = heuristic(nIdx);
          push({ idx: nIdx, f: g + h, h: h });
        }
      }
    }
    if (!found) return null;
    var cells = [];
    for (var at = goalIdx; at !== -1; at = came[at]) cells.push(at);
    cells.reverse();
    var points = cells.slice(1).map(function (idx) {
      return cellToWorld(nav, idx % cols, Math.floor(idx / cols));
    });
    if (goalExact) points[points.length - 1] =
      { x: px(to), y: nav.floorY, z: pz(to) };
    if (opts.compress !== false) points = compressPath(from, points);
    if (opts.smooth && opts.visibility &&
        typeof opts.visibility.lineOfSight === 'function')
      points = smoothPath(nav, from, points, opts);
    return points;
  }

  // Drop interior points on a straight run from the previous point.
  function compressPath(from, points) {
    if (points.length < 2) return points;
    var out = [], prev = { x: px(from), z: pz(from) };
    for (var i = 0; i < points.length; i++) {
      var next = points[i + 1];
      if (next) {
        var ax = points[i].x - prev.x, az = points[i].z - prev.z;
        var bx = next.x - points[i].x, bz = next.z - points[i].z;
        var cross = ax * bz - az * bx;
        var dot = ax * bx + az * bz;
        if (Math.abs(cross) <= 1e-9 && dot > 0) continue;
      }
      out.push(points[i]); prev = points[i];
    }
    return out;
  }

  function segmentWalkable(nav, a, b) {
    var dist = Math.hypot(px(b) - px(a), pz(b) - pz(a));
    var steps = Math.max(1, Math.ceil(dist / (nav.cellSize * 0.5)));
    for (var i = 1; i < steps; i++) {
      var t = i / steps;
      if (!isWalkable(nav, { x: px(a) + (px(b) - px(a)) * t,
                             z: pz(a) + (pz(b) - pz(a)) * t })) return false;
    }
    return true;
  }
  function smoothPath(nav, from, points, opts) {
    var eye = num(opts.eyeHeight, 1.62, 0, 5);
    var boxes = opts.boxes || [];
    var out = [], anchor = { x: px(from), y: nav.floorY, z: pz(from) };
    var i = 0;
    while (i < points.length) {
      var best = i; // furthest reachable waypoint from the anchor
      for (var j = points.length - 1; j > i; j--) {
        var a = { x: anchor.x, y: anchor.y + eye, z: anchor.z };
        var b = { x: points[j].x, y: points[j].y + eye, z: points[j].z };
        if (opts.visibility.lineOfSight(a, b, boxes) &&
            segmentWalkable(nav, anchor, points[j])) { best = j; break; }
      }
      out.push(points[best]);
      anchor = points[best];
      i = best + 1;
    }
    return out;
  }

  // ---- Waypoint graph (alternative to the grid for hand-authored maps)
  // buildWaypointGraph(points, {boxes, visibility, maxDist, eyeHeight})
  // or (points, boxes, visibility). Edges join points within maxDist
  // (default Infinity) that have line-of-sight when a visibility module
  // is injected; without one, edges are distance-only (no occlusion
  // claim). Plain JSON: {nodes:[{x,y,z}], edges:[[{to,cost},...]]}.
  function buildWaypointGraph(points, opts, visibilityArg) {
    if (Array.isArray(opts)) opts = { boxes: opts, visibility: visibilityArg };
    opts = opts || {};
    var nodes = (points || []).filter(validXZ).map(function (p) {
      return { x: px(p), y: isNum(py(p)) ? py(p) : 0, z: pz(p) };
    });
    var maxDist = isNum(opts.maxDist) ? opts.maxDist : Infinity;
    var eye = num(opts.eyeHeight, 1.62, 0, 5);
    var edges = nodes.map(function () { return []; });
    for (var i = 0; i < nodes.length; i++) {
      for (var j = i + 1; j < nodes.length; j++) {
        var cost = Math.hypot(nodes[j].x - nodes[i].x, nodes[j].z - nodes[i].z);
        if (cost > maxDist) continue;
        if (opts.visibility &&
            typeof opts.visibility.lineOfSight === 'function' &&
            !opts.visibility.lineOfSight(
              { x: nodes[i].x, y: nodes[i].y + eye, z: nodes[i].z },
              { x: nodes[j].x, y: nodes[j].y + eye, z: nodes[j].z },
              opts.boxes || [])) continue;
        edges[i].push({ to: j, cost: cost });
        edges[j].push({ to: i, cost: cost });
      }
    }
    edges.forEach(function (list) {
      list.sort(function (a, b) { return a.to - b.to; });
    });
    return { version: VERSION, nodes: nodes, edges: edges };
  }
  // Dijkstra over a waypoint graph; ties break by node index.
  // Returns {path:[indices], points:[{x,y,z}], cost} or null.
  function findGraphPath(graph, fromIdx, toIdx) {
    if (!graph || !graph.nodes[fromIdx] || !graph.nodes[toIdx]) return null;
    var n = graph.nodes.length;
    var dist = new Array(n), came = new Array(n), done = new Array(n);
    for (var i = 0; i < n; i++) { dist[i] = Infinity; came[i] = -1; done[i] = 0; }
    dist[fromIdx] = 0;
    for (;;) {
      var cur = -1;
      for (i = 0; i < n; i++)
        if (!done[i] && dist[i] < Infinity &&
            (cur < 0 || dist[i] < dist[cur] - EPS)) cur = i;
      if (cur < 0 || cur === toIdx) break;
      done[cur] = 1;
      var list = graph.edges[cur] || [];
      for (var e = 0; e < list.length; e++) {
        var nd = dist[cur] + list[e].cost;
        if (nd < dist[list[e].to] - EPS) {
          dist[list[e].to] = nd; came[list[e].to] = cur;
        }
      }
    }
    if (dist[toIdx] === Infinity) return null;
    var path = [];
    for (var at = toIdx; at !== -1; at = came[at]) path.push(at);
    path.reverse();
    return {
      path: path, cost: dist[toIdx],
      points: path.map(function (idx) {
        var p = graph.nodes[idx]; return { x: p.x, y: p.y, z: p.z };
      })
    };
  }

  // ====================================================================
  // Bot brain
  // ====================================================================
  // Skill presets (tick counts assume the host tickRate, default 64).
  // Monotonic by design: higher tier reacts faster, aims tighter, turns
  // quicker, bursts shorter with shorter pauses, strafes more often,
  // remembers longer, sees further/wider and fights closer.
  var SKILL_PRESETS = {
    rookie:  { reactionTicks: 28, aimErrorRad: 0.090, turnRateRadPerTick: 0.035,
               burstTicks: 18, burstPauseTicks: 30, strafePeriodTicks: 70,
               memoryTicks: 64,  fovDeg: 100, viewDist: 35, aggression: 0.30 },
    regular: { reactionTicks: 18, aimErrorRad: 0.050, turnRateRadPerTick: 0.065,
               burstTicks: 14, burstPauseTicks: 22, strafePeriodTicks: 50,
               memoryTicks: 128, fovDeg: 115, viewDist: 45, aggression: 0.50 },
    veteran: { reactionTicks: 11, aimErrorRad: 0.026, turnRateRadPerTick: 0.100,
               burstTicks: 11, burstPauseTicks: 16, strafePeriodTicks: 38,
               memoryTicks: 192, fovDeg: 130, viewDist: 58, aggression: 0.68 },
    elite:   { reactionTicks: 6,  aimErrorRad: 0.012, turnRateRadPerTick: 0.140,
               burstTicks: 8,  burstPauseTicks: 12, strafePeriodTicks: 28,
               memoryTicks: 256, fovDeg: 145, viewDist: 72, aggression: 0.85 }
  };
  var PARAM_LIMITS = {
    reactionTicks: [0, 256], aimErrorRad: [0, 0.5],
    turnRateRadPerTick: [0.001, 0.5], burstTicks: [1, 128],
    burstPauseTicks: [0, 512], strafePeriodTicks: [4, 1024],
    memoryTicks: [0, 8192], fovDeg: [10, 360], viewDist: [1, 500],
    aggression: [0, 1], preferredRange: [1, 100],
    stuckWindowTicks: [4, 1024], repathIntervalTicks: [8, 8192]
  };
  var INT_PARAMS = { reactionTicks: 1, burstTicks: 1, burstPauseTicks: 1,
    strafePeriodTicks: 1, memoryTicks: 1, stuckWindowTicks: 1,
    repathIntervalTicks: 1 };

  // skillParams(skill, overrides, tickRate): skill is a preset name, a
  // number 0..1 (interpolated rookie->elite), or an overrides object.
  // Every parameter is clamped; junk falls back to the preset value.
  function skillParams(skill, overrides, tickRate) {
    var base;
    if (typeof skill === 'string' && SKILL_PRESETS[skill])
      base = Object.assign({}, SKILL_PRESETS[skill]);
    else if (isNum(skill)) {
      var t = clamp(skill, 0, 1), lo = SKILL_PRESETS.rookie, hi = SKILL_PRESETS.elite;
      base = {};
      Object.keys(lo).forEach(function (k) { base[k] = lerp(lo[k], hi[k], t); });
    } else base = Object.assign({}, SKILL_PRESETS.regular);
    if (skill && typeof skill === 'object')
      overrides = Object.assign({}, skill, overrides || {});
    overrides = overrides || {};
    var rate = [32, 64, 128].indexOf(tickRate) >= 0 ? tickRate
      : [32, 64, 128].indexOf(overrides.tickRate) >= 0 ? overrides.tickRate : 64;
    var out = {};
    Object.keys(PARAM_LIMITS).forEach(function (k) {
      var v = overrides[k] != null ? overrides[k] : base[k];
      if (k === 'preferredRange' && v == null)
        v = lerp(14, 5, isNum(overrides.aggression)
          ? clamp(overrides.aggression, 0, 1) : base.aggression);
      if (k === 'stuckWindowTicks' && v == null) v = 48;
      if (k === 'repathIntervalTicks' && v == null) v = 96;
      var lim = PARAM_LIMITS[k];
      out[k] = num(v, base[k] != null ? base[k] : lim[0], lim[0], lim[1]);
      if (INT_PARAMS[k]) out[k] = Math.round(out[k]);
    });
    if (isNum(overrides.reactionMs))
      out.reactionTicks = Math.round(clamp(overrides.reactionMs, 0, 4000) / 1000 * rate);
    if (isNum(overrides.turnRate) && overrides.turnRateRadPerTick == null)
      out.turnRateRadPerTick = clamp(overrides.turnRate, 0.001, 0.5);
    out.tickRate = rate;
    return out;
  }

  // createBot({id, skill, seed, team, tickRate, yaw, pitch, ...param
  // overrides}). Team convention: null/undefined = free-for-all (every
  // other entity is hostile); a shared non-null team is friendly.
  // Bot state is plain JSON (no functions, no injected modules), so
  // snapshotBot/restoreBot round-trip through JSON.stringify.
  function createBot(opts) {
    opts = opts || {};
    var id = opts.id != null ? opts.id : 'bot';
    var params = skillParams(opts.skill, opts.params || opts, opts.tickRate);
    var bot = {
      version: VERSION, id: id,
      team: opts.team != null ? opts.team : null,
      skill: typeof opts.skill === 'string' || isNum(opts.skill)
        ? opts.skill : 'regular',
      params: params,
      seed: opts.seed != null ? opts.seed : 1071,
      rng: hashSeed(opts.seed, id),
      seq: 0, lastTick: null, state: 'idle',
      yaw: wrapYaw(num(opts.yaw, 0)),
      pitch: clamp(num(opts.pitch, 0), -1.55, 1.55),
      targetId: null, acquireTick: 0, lastSeenTick: -1e9,
      lastKnownPos: null, aimErrYaw: 0, aimErrPitch: 0,
      burstLeft: 0, pauseUntilTick: 0,
      strafeDir: 1, strafeUntilTick: 0,
      path: null, pathIndex: 0, goalKey: null, pathGoalPos: null,
      pathTick: 0, nextRepathTick: 0, repathCount: 0,
      wanderPos: null, wanderYaw: 0, wanderUntilTick: 0,
      anchorPos: null, anchorTick: 0, stuckCount: 0, jumpTick: -1
    };
    bot.strafeDir = rngNext(bot) < 0.5 ? -1 : 1;
    bot.wanderYaw = wrapYaw((rngNext(bot) * 2 - 1) * Math.PI);
    return bot;
  }

  function snapshotBot(bot) { return JSON.parse(JSON.stringify(bot)); }
  function restoreBot(snap) {
    snap = snap || {};
    var bot = createBot({ id: snap.id, skill: snap.skill, seed: snap.seed,
      team: snap.team, yaw: snap.yaw, pitch: snap.pitch,
      params: snap.params, tickRate: snap.params && snap.params.tickRate });
    Object.keys(snap).forEach(function (k) {
      if (k !== 'params') bot[k] = JSON.parse(JSON.stringify(snap[k]));
    });
    bot.rng = (snap.rng || 0) >>> 0;
    return bot;
  }

  // Damage hook: flip strafe immediately (classic dodge), remember the
  // attacker's position as last-known so the bot turns to hunt it, and
  // occasionally hop at higher skill. fromPos optional.
  function notifyDamage(bot, tick, fromPos, fromId) {
    if (!bot) return bot;
    tick = Math.round(num(tick, bot.lastTick || 0, 0));
    bot.strafeDir = -bot.strafeDir;
    bot.strafeUntilTick = tick + Math.max(4,
      Math.round(bot.params.strafePeriodTicks * (0.6 + rngNext(bot) * 0.6)));
    if (validXZ(fromPos)) {
      bot.lastKnownPos = { x: px(fromPos), y: isNum(py(fromPos)) ? py(fromPos) : 0,
                           z: pz(fromPos) };
      bot.lastSeenTick = tick;
      if (fromId != null && bot.targetId == null) {
        bot.targetId = fromId; bot.acquireTick = tick;
      }
    }
    if (rngNext(bot) < bot.params.aggression * 0.35) bot.jumpTick = tick;
    return bot;
  }

  function neutralCommand(bot, tick) {
    return {
      seq: bot.seq++, tick: tick, subTick: 0, moveX: 0, moveZ: 0,
      yaw: bot.yaw, pitch: bot.pitch,
      buttons: { fire: false, jump: false, crouch: false }, viewTick: tick
    };
  }
  // World-space desired move dir -> command moveX/moveZ for a yaw.
  function worldToMove(dirX, dirZ, yaw) {
    var fx = -Math.sin(yaw), fz = -Math.cos(yaw);   // forward
    var rx = Math.cos(yaw), rz = -Math.sin(yaw);    // right
    var moveZ = dirX * fx + dirZ * fz;
    var moveX = dirX * rx + dirZ * rz;
    var mag = Math.hypot(moveX, moveZ);
    if (mag > 1) { moveX /= mag; moveZ /= mag; }
    return { moveX: moveX, moveZ: moveZ };
  }
  function turnToward(bot, desiredYaw, desiredPitch, dtTicks) {
    var maxTurn = bot.params.turnRateRadPerTick * dtTicks;
    var dy = wrapYaw(desiredYaw - bot.yaw);
    bot.yaw = wrapYaw(bot.yaw + clamp(dy, -maxTurn, maxTurn));
    var dp = clamp(desiredPitch, -1.55, 1.55) - bot.pitch;
    bot.pitch = clamp(bot.pitch + clamp(dp, -maxTurn * 0.7, maxTurn * 0.7),
      -1.55, 1.55);
  }

  // Visible-enemy acquisition. With perception.visibility, LOS comes
  // from visibleSet (preferred) or lineOfSight eye->chest; without it,
  // distance + FOV only (bots will see through walls — inject the
  // module if that matters). Score = dist + 8*|angle off-axis|, ties
  // by id. Point-blank (<2m) ignores the FOV cone. Current target is
  // kept unless a challenger scores < 60% of it (no flicker).
  function acquire(bot, self, entities, perception, tick) {
    var p = bot.params, vis = perception.visibility;
    var visibleIds = null;
    if (vis && typeof vis.visibleSet === 'function') {
      visibleIds = {};
      // LOS only from visibleSet (360 cone): the FOV test below is
      // ours, so a tracked target that slips behind is not dropped
      // by the cone the way a fresh acquisition would be.
      vis.visibleSet(
        { id: bot.id, pos: self.pos, yaw: bot.yaw, fovDeg: 360,
          maxDist: p.viewDist },
        entities, perception.boxes || []).forEach(function (id) {
          visibleIds[String(id)] = 1;
        });
    }
    var best = null, current = null;
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      if (!e || e.id == null || !validXZ(e.pos)) continue;
      if (String(e.id) === String(bot.id)) continue;
      if (e.alive === false || (isNum(e.hp) && e.hp <= 0)) continue;
      var eTeam = e.team != null ? e.team : null;
      if (bot.team != null && eTeam != null &&
          String(eTeam) === String(bot.team)) continue; // teammate
      var dx = px(e.pos) - px(self.pos), dz = pz(e.pos) - pz(self.pos);
      var dist = Math.hypot(dx, dz);
      if (dist > p.viewDist) continue;
      var angle = Math.abs(wrapYaw(Math.atan2(-dx, -dz) - bot.yaw));
      var isCurrent = bot.targetId != null &&
        String(e.id) === String(bot.targetId);
      if (dist >= 2 && angle > (p.fovDeg * Math.PI / 180) / 2 && !isCurrent)
        continue;
      if (visibleIds) { if (!visibleIds[String(e.id)]) continue; }
      else if (vis && typeof vis.lineOfSight === 'function') {
        var eyeY = (isNum(py(self.pos)) ? py(self.pos) : 0) + 1.62;
        var chestY = (isNum(py(e.pos)) ? py(e.pos) : 0) +
          (isNum(e.height) ? e.height : 1.8) * 0.55;
        if (!vis.lineOfSight({ x: px(self.pos), y: eyeY, z: pz(self.pos) },
              { x: px(e.pos), y: chestY, z: pz(e.pos) },
              perception.boxes || [])) continue;
      }
      var cand = { entity: e, dist: dist, angle: angle,
                   score: dist + 8 * angle };
      if (isCurrent) current = cand;
      if (!best || cand.score < best.score - EPS ||
          (Math.abs(cand.score - best.score) <= EPS &&
           idLess(e.id, best.entity.id) < 0)) best = cand;
    }
    if (current && best && String(best.entity.id) !== String(current.entity.id) &&
        best.score >= current.score * 0.6) best = current;
    return best;
  }

  // Steer toward a goal point, following a nav path when a grid is
  // supplied. Repaths when the goal key changes, the goal moved >2m
  // from the planned one, the path is exhausted short of the goal, the
  // repath interval elapsed (moving goals), or stuck recovery cleared
  // the path. Returns {dirX, dirZ, arrived, waypoint} (unit-ish dir).
  function steerTo(bot, selfPos, goalPos, goalKey, perception, tick, arriveRadius) {
    var dx = px(goalPos) - px(selfPos), dz = pz(goalPos) - pz(selfPos);
    var dist = Math.hypot(dx, dz);
    if (dist <= arriveRadius)
      return { dirX: 0, dirZ: 0, arrived: true, waypoint: null };
    var target = goalPos;
    var nav = perception.nav;
    if (nav) {
      var goalMoved = !bot.pathGoalPos ||
        Math.hypot(px(goalPos) - bot.pathGoalPos.x,
                   pz(goalPos) - bot.pathGoalPos.z) > 2;
      var needPath = bot.goalKey !== goalKey || !bot.path ||
        bot.pathIndex >= (bot.path ? bot.path.length : 0) ||
        (goalMoved && tick >= bot.nextRepathTick) ||
        tick - bot.pathTick >= bot.params.repathIntervalTicks &&
          goalMoved;
      if ((needPath && tick >= bot.nextRepathTick) || bot.goalKey !== goalKey) {
        bot.path = findPath(nav, selfPos, goalPos, {
          visibility: perception.visibility, boxes: perception.boxes,
          smooth: !!perception.visibility
        });
        bot.pathIndex = 0;
        bot.goalKey = goalKey;
        bot.pathGoalPos = { x: px(goalPos), z: pz(goalPos) };
        bot.pathTick = tick;
        bot.nextRepathTick = tick + 16; // failed/unreachable: retry soon, not every tick
        bot.repathCount++;
      }
      if (bot.path && bot.path.length) {
        var wpRadius = Math.max(0.6, nav.cellSize * 0.6);
        while (bot.pathIndex < bot.path.length - 1 &&
               Math.hypot(bot.path[bot.pathIndex].x - px(selfPos),
                          bot.path[bot.pathIndex].z - pz(selfPos)) <= wpRadius)
          bot.pathIndex++;
        target = bot.path[Math.min(bot.pathIndex, bot.path.length - 1)];
      }
    }
    var tx = px(target) - px(selfPos), tz = pz(target) - pz(selfPos);
    var td = Math.hypot(tx, tz);
    if (td <= EPS) return { dirX: 0, dirZ: 0, arrived: false, waypoint: target };
    return { dirX: tx / td, dirZ: tz / td, arrived: false, waypoint: target };
  }

  function pickGoal(bot, self, perception) {
    if (perception.goal != null) {
      var g = perception.goal;
      var pos = validXZ(g) ? g : g.pos;
      if (validXZ(pos))
        return { pos: pos, key: 'goal:' + (g.id != null ? g.id
          : Math.round(px(pos)) + ',' + Math.round(pz(pos))) };
    }
    var pickups = perception.pickups || [];
    var best = null;
    for (var i = 0; i < pickups.length; i++) {
      var pk = pickups[i];
      if (!pk || !validXZ(pk.pos)) continue;
      var dist = Math.hypot(px(pk.pos) - px(self.pos),
                            pz(pk.pos) - pz(self.pos));
      if (dist < 1) continue; // effectively collected; host removes it
      var weight = isNum(pk.weight) ? pk.weight : 1;
      if ((pk.kind === 'health' || pk.kind === 'medkit') &&
          isNum(self.hp) && self.hp < 50) weight *= 2;
      var score = weight / (1 + dist);
      if (!best || score > best.score + EPS ||
          (Math.abs(score - best.score) <= EPS &&
           idLess(pk.id != null ? pk.id : i, best.id) < 0))
        best = { pos: pk.pos, score: score, id: pk.id != null ? pk.id : i,
                 key: 'pickup:' + (pk.id != null ? pk.id : i) };
    }
    return best;
  }

  // update(bot, perception, tick) -> tick-core input command.
  // perception: { self:{pos,yaw,pitch,hp,alive,team}, entities:[{id,
  // pos,team,alive,hp,height}], boxes, nav, goal:{id,pos}|pos,
  // pickups:[{id,pos,kind,weight}], visibility }. Host owns truth:
  // perception is whatever the host lets the bot know (full state for
  // single-player, interest-filtered for networked fairness).
  function update(bot, perception, tick) {
    perception = perception || {};
    tick = Math.round(num(tick, bot.lastTick == null ? 0 : bot.lastTick + 1, 0));
    var dtTicks = bot.lastTick == null ? 1
      : clamp(tick - bot.lastTick, 1, 8);
    bot.lastTick = tick;
    var self = perception.self || {};
    var selfPos = validXZ(self.pos) ? self.pos : { x: 0, y: 0, z: 0 };
    if (isNum(self.yaw) && bot.seq === 0) bot.yaw = wrapYaw(self.yaw);
    if (self.alive === false || (isNum(self.hp) && self.hp <= 0)) {
      bot.state = 'dead'; bot.targetId = null; bot.path = null;
      bot.burstLeft = 0; bot.anchorPos = null;
      return neutralCommand(bot, tick);
    }
    var entities = perception.entities || [];
    var found = acquire(bot, { pos: selfPos, hp: self.hp }, entities,
                        perception, tick);
    var moveDirX = 0, moveDirZ = 0, fire = false, jump = bot.jumpTick === tick;
    var p = bot.params;

    if (found) {
      var e = found.entity;
      if (bot.targetId == null || String(e.id) !== String(bot.targetId)) {
        bot.targetId = e.id;
        bot.acquireTick = tick;
        bot.burstLeft = 0; bot.pauseUntilTick = 0;
        // Fresh aim error on acquisition, shrinking while tracking.
        bot.aimErrYaw = (rngNext(bot) * 2 - 1) * p.aimErrorRad;
        bot.aimErrPitch = (rngNext(bot) * 2 - 1) * p.aimErrorRad * 0.6;
      }
      bot.lastSeenTick = tick;
      bot.lastKnownPos = { x: px(e.pos),
        y: isNum(py(e.pos)) ? py(e.pos) : 0, z: pz(e.pos) };
      bot.state = 'combat';
      var decay = Math.pow(0.92, dtTicks);
      bot.aimErrYaw *= decay; bot.aimErrPitch *= decay;
      var desiredYaw = bearingTo(selfPos, e.pos);
      var eyeY = (isNum(py(selfPos)) ? py(selfPos) : 0) + 1.62;
      var chestY = (isNum(py(e.pos)) ? py(e.pos) : 0) +
        (isNum(e.height) ? e.height : 1.8) * 0.55;
      var desiredPitch = Math.atan2(chestY - eyeY, Math.max(found.dist, EPS));
      turnToward(bot, desiredYaw + bot.aimErrYaw,
                 desiredPitch + bot.aimErrPitch, dtTicks);
      // Burst discipline: reaction delay first, then fire only while
      // roughly on target; bursts and pauses are tick-counted.
      var aimOff = Math.hypot(wrapYaw(desiredYaw - bot.yaw),
                              desiredPitch - bot.pitch);
      var fireCone = clamp(p.aimErrorRad * 2, 0.05, 0.18);
      if (tick - bot.acquireTick >= p.reactionTicks &&
          aimOff <= fireCone && tick >= bot.pauseUntilTick) {
        if (bot.burstLeft <= 0) {
          bot.burstLeft = p.burstTicks;
          // Small re-roll per burst so spray walks deterministically.
          bot.aimErrYaw += (rngNext(bot) * 2 - 1) * p.aimErrorRad * 0.4;
        }
        fire = true;
        bot.burstLeft--;
        if (bot.burstLeft <= 0) bot.pauseUntilTick = tick + p.burstPauseTicks;
      }
      // Movement: close to preferred range / back off, always strafing.
      if (tick >= bot.strafeUntilTick) {
        bot.strafeDir = -bot.strafeDir;
        bot.strafeUntilTick = tick + Math.max(4, Math.round(
          p.strafePeriodTicks * (0.7 + rngNext(bot) * 0.6)));
      }
      var toX = (px(e.pos) - px(selfPos)) / Math.max(found.dist, EPS);
      var toZ = (pz(e.pos) - pz(selfPos)) / Math.max(found.dist, EPS);
      if (found.dist > p.preferredRange + 6 && perception.nav) {
        // Far target: path around geometry instead of hugging walls.
        var steer = steerTo(bot, selfPos, e.pos,
          'enemy:' + e.id, perception, tick, p.preferredRange);
        moveDirX = steer.dirX; moveDirZ = steer.dirZ;
      } else {
        var radial = clamp((found.dist - p.preferredRange) / 3, -1, 1) * 0.9;
        var strafeAmt = 0.55 + 0.35 * p.aggression;
        // Perpendicular of the to-target direction (right-hand side).
        var perpX = -toZ * bot.strafeDir, perpZ = toX * bot.strafeDir;
        moveDirX = toX * radial + perpX * strafeAmt;
        moveDirZ = toZ * radial + perpZ * strafeAmt;
        var mm = Math.hypot(moveDirX, moveDirZ);
        if (mm > 1) { moveDirX /= mm; moveDirZ /= mm; }
      }
    } else if (bot.targetId != null &&
               tick - bot.lastSeenTick <= p.memoryTicks &&
               bot.lastKnownPos) {
      // Lost sight: hunt the last known position until memory expires.
      bot.state = 'hunt';
      var hunt = steerTo(bot, selfPos, bot.lastKnownPos,
        'hunt:' + bot.targetId, perception, tick, 0.9);
      moveDirX = hunt.dirX; moveDirZ = hunt.dirZ;
      if (hunt.arrived) { bot.targetId = null; bot.lastKnownPos = null; }
      else turnToward(bot, Math.atan2(-moveDirX, -moveDirZ), 0, dtTicks);
    } else {
      bot.targetId = null; bot.lastKnownPos = null; bot.burstLeft = 0;
      var goal = pickGoal(bot, { pos: selfPos, hp: self.hp }, perception);
      if (goal) {
        bot.state = 'seek';
        var seek = steerTo(bot, selfPos, goal.pos, goal.key,
                           perception, tick, 0.8);
        moveDirX = seek.dirX; moveDirZ = seek.dirZ;
        if (!seek.arrived)
          turnToward(bot, Math.atan2(-moveDirX, -moveDirZ), 0, dtTicks);
        else bot.state = 'idle';
      } else {
        // Wander: seeded walkable nav points, or seeded headings when
        // the host gave no grid.
        bot.state = 'wander';
        if (perception.nav) {
          var nav = perception.nav;
          if (!bot.wanderPos ||
              Math.hypot(bot.wanderPos.x - px(selfPos),
                         bot.wanderPos.z - pz(selfPos)) <= 0.9) {
            bot.wanderPos = null;
            for (var tries = 0; tries < 24 && !bot.wanderPos; tries++) {
              var cx = Math.floor(rngNext(bot) * nav.cols);
              var cz = Math.floor(rngNext(bot) * nav.rows);
              if (isWalkableCell(nav, cx, cz)) bot.wanderPos = cellToWorld(nav, cx, cz);
            }
            bot.path = null; bot.goalKey = null;
          }
          if (bot.wanderPos) {
            var w = steerTo(bot, selfPos, bot.wanderPos, 'wander',
                            perception, tick, 0.9);
            moveDirX = w.dirX; moveDirZ = w.dirZ;
            if (w.arrived) bot.wanderPos = null;
            else turnToward(bot, Math.atan2(-moveDirX, -moveDirZ), 0, dtTicks);
          }
        } else {
          if (tick >= bot.wanderUntilTick) {
            bot.wanderYaw = wrapYaw(bot.wanderYaw +
              (rngNext(bot) * 2 - 1) * 1.8);
            bot.wanderUntilTick = tick + p.strafePeriodTicks * 2;
          }
          turnToward(bot, bot.wanderYaw, 0, dtTicks);
          moveDirX = -Math.sin(bot.yaw); moveDirZ = -Math.cos(bot.yaw);
        }
      }
    }

    // Stuck detection: trying to move but barely displaced over the
    // window -> jump, flip strafe, drop the path so next tick repaths.
    var trying = Math.hypot(moveDirX, moveDirZ) > 0.1;
    if (!trying) { bot.anchorPos = null; }
    else if (!bot.anchorPos) {
      bot.anchorPos = { x: px(selfPos), z: pz(selfPos) };
      bot.anchorTick = tick;
    } else if (tick - bot.anchorTick >= p.stuckWindowTicks) {
      var moved = Math.hypot(px(selfPos) - bot.anchorPos.x,
                             pz(selfPos) - bot.anchorPos.z);
      if (moved < 0.35) {
        bot.stuckCount++;
        jump = true;
        bot.strafeDir = -bot.strafeDir;
        bot.path = null; bot.goalKey = null; bot.nextRepathTick = 0;
        bot.wanderPos = null;
      }
      bot.anchorPos = { x: px(selfPos), z: pz(selfPos) };
      bot.anchorTick = tick;
    }

    var move = worldToMove(moveDirX, moveDirZ, bot.yaw);
    return {
      seq: bot.seq++, tick: tick, subTick: 0,
      moveX: move.moveX, moveZ: move.moveZ,
      yaw: bot.yaw, pitch: bot.pitch,
      buttons: { fire: fire, jump: jump, crouch: false },
      viewTick: tick
    };
  }

  // ---- Teams ----------------------------------------------------------
  // createBotTeam(specs) or createBotTeam({count, skill, team, seed,
  // idPrefix, ...shared overrides}); per-bot seeds derive from the team
  // seed + id. updateMany(teamOrBots, perception, tick): perception is
  // a shared object (self is resolved per bot from entities by id, and
  // team nav/boxes/visibility act as defaults) or fn(bot) -> perception.
  // Bots update in id-sorted order; returns {botId: command}.
  function createBotTeam(opts) {
    var specs;
    if (Array.isArray(opts)) specs = opts;
    else {
      opts = opts || {};
      var count = Math.round(num(opts.count, 4, 0, 256));
      specs = [];
      for (var i = 0; i < count; i++) {
        var spec = Object.assign({}, opts);
        delete spec.count;
        spec.id = (opts.idPrefix || 'bot') + i;
        specs.push(spec);
      }
    }
    return {
      version: VERSION,
      bots: specs.map(function (s) { return createBot(s); }),
      nav: (!Array.isArray(opts) && opts && opts.nav) || null,
      boxes: (!Array.isArray(opts) && opts && opts.boxes) || null,
      visibility: (!Array.isArray(opts) && opts && opts.visibility) || null
    };
  }
  function updateMany(teamOrBots, perception, tick) {
    var bots = Array.isArray(teamOrBots) ? teamOrBots
      : (teamOrBots && teamOrBots.bots) || [];
    var ordered = bots.slice().sort(function (a, b) { return idLess(a.id, b.id); });
    var commands = {};
    ordered.forEach(function (bot) {
      var per = typeof perception === 'function' ? perception(bot)
        : Object.assign({}, perception);
      if (!Array.isArray(perception) && teamOrBots && !Array.isArray(teamOrBots)) {
        if (per.nav == null) per.nav = teamOrBots.nav;
        if (per.boxes == null) per.boxes = teamOrBots.boxes;
        if (per.visibility == null) per.visibility = teamOrBots.visibility;
      }
      if (!per.self && per.entities) {
        for (var i = 0; i < per.entities.length; i++) {
          if (String(per.entities[i].id) === String(bot.id)) {
            per.self = per.entities[i]; break;
          }
        }
      }
      commands[bot.id] = update(bot, per, tick);
    });
    return commands;
  }

  return {
    version: VERSION,
    SKILL_PRESETS: SKILL_PRESETS, skillParams: skillParams,
    buildNavGrid: buildNavGrid, worldToCell: worldToCell,
    cellToWorld: cellToWorld, isWalkable: isWalkable,
    isWalkableCell: isWalkableCell, nearestWalkable: nearestWalkable,
    findPath: findPath, pathLength: pathLength,
    buildWaypointGraph: buildWaypointGraph, findGraphPath: findGraphPath,
    createBot: createBot, update: update, updateBot: update,
    notifyDamage: notifyDamage,
    snapshotBot: snapshotBot, restoreBot: restoreBot,
    snapshot: snapshotBot, restore: restoreBot,
    createBotTeam: createBotTeam, updateMany: updateMany,
    wrapYaw: wrapYaw, bearingTo: bearingTo
  };
});
