// SPDX-License-Identifier: MIT
// 1071.engine 0.8.0-dev — visibility (SDK module, zero dependencies)
// Deterministic raycast / line-of-sight / visible-set / occlusion queries
// against axis-aligned boxes and vertical capsules. The geometry contract
// matches tick-core: boxes are [minX, minY, minZ, maxX, maxY, maxZ],
// capsules are entities { pos: {x,y,z}, radius, height } (pos = feet),
// hit zones are head (frac > 0.85), limb (frac < 0.35), else torso.
// No rendering, no transport, no Math.random, no wall clock: same inputs
// give bit-identical outputs on client and server, so hit registration,
// lag compensation, bot acquisition and anti-wallhack interest management
// can all share one implementation. Classic script
// (Engine1071Visibility) + CJS.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine1071Visibility = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = '0.8.0-dev';
  var EPS = 1e-9;

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  // Points/vectors accepted as {x,y,z} or [x,y,z]; always read as xyz.
  function px(p) { return Array.isArray(p) ? p[0] : p.x; }
  function py(p) { return Array.isArray(p) ? p[1] : p.y; }
  function pz(p) { return Array.isArray(p) ? p[2] : p.z; }
  function validPoint(p) {
    return !!p && isNum(px(p)) && isNum(py(p)) && isNum(pz(p));
  }

  // Unit direction for a yaw/pitch pair, same convention as tick-core
  // fire: yaw 0 faces -Z, positive pitch looks up.
  function dirFromYawPitch(yaw, pitch) {
    var cp = Math.cos(pitch || 0);
    return { x: -Math.sin(yaw || 0) * cp, y: Math.sin(pitch || 0),
             z: -Math.cos(yaw || 0) * cp };
  }

  // Normalize a direction; null when degenerate/non-finite.
  function unitDir(dir) {
    if (!validPoint(dir)) return null;
    var x = px(dir), y = py(dir), z = pz(dir);
    var len = Math.hypot(x, y, z);
    if (!(len > EPS)) return null;
    return { x: x / len, y: y / len, z: z / len };
  }

  function hitPoint(o, d, t) {
    return { x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t };
  }

  // ---- Ray vs axis-aligned box (slab method) --------------------------
  // box: [minX, minY, minZ, maxX, maxY, maxZ]. Returns
  // { t, point, normal } with t in world units along the (normalized)
  // direction, or null. Origin inside the box reports t = 0 with the
  // normal facing back along the ray. maxDist defaults to Infinity.
  function rayBox(origin, dir, box, maxDist) {
    if (!validPoint(origin) || !Array.isArray(box) || box.length < 6) return null;
    for (var i = 0; i < 6; i++) if (!isNum(box[i])) return null;
    var d = unitDir(dir);
    if (!d) return null;
    var o = { x: px(origin), y: py(origin), z: pz(origin) };
    var dv = [d.x, d.y, d.z], ov = [o.x, o.y, o.z];
    var tmin = -Infinity, tmax = Infinity, axis = -1, sign = 0;
    for (i = 0; i < 3; i++) {
      var lo = box[i], hi = box[i + 3];
      if (lo > hi) { var tmp = lo; lo = hi; hi = tmp; }
      if (Math.abs(dv[i]) < 1e-12) {
        if (ov[i] < lo || ov[i] > hi) return null;
      } else {
        var t1 = (lo - ov[i]) / dv[i], t2 = (hi - ov[i]) / dv[i];
        var s = -1;
        if (t1 > t2) { tmp = t1; t1 = t2; t2 = tmp; s = 1; }
        if (t1 > tmin) { tmin = t1; axis = i; sign = s; }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return null;
      }
    }
    var limit = isNum(maxDist) ? maxDist : Infinity;
    if (tmax < 0 || tmin > limit) return null;
    if (tmin < 0) { // origin inside
      return { t: 0, point: { x: o.x, y: o.y, z: o.z },
               normal: { x: -d.x, y: -d.y, z: -d.z }, inside: true };
    }
    var normal = { x: 0, y: 0, z: 0 };
    if (axis === 0) normal.x = sign;
    else if (axis === 1) normal.y = sign;
    else normal.z = sign;
    return { t: tmin, point: hitPoint(o, d, tmin), normal: normal, inside: false };
  }

  // Segment [entry, exit] of a ray through a box, or null. Used by
  // occlusion thickness; entry clamped to >= 0.
  function rayBoxSpan(o, d, box) {
    var dv = [d.x, d.y, d.z], ov = [o.x, o.y, o.z];
    var tmin = -Infinity, tmax = Infinity;
    for (var i = 0; i < 3; i++) {
      var lo = box[i], hi = box[i + 3];
      if (lo > hi) { var tmp = lo; lo = hi; hi = tmp; }
      if (Math.abs(dv[i]) < 1e-12) {
        if (ov[i] < lo || ov[i] > hi) return null;
      } else {
        var t1 = (lo - ov[i]) / dv[i], t2 = (hi - ov[i]) / dv[i];
        if (t1 > t2) { tmp = t1; t1 = t2; t2 = tmp; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return null;
      }
    }
    if (tmax < 0) return null;
    return [Math.max(tmin, 0), tmax];
  }

  // ---- Ray vs vertical capsule ----------------------------------------
  // capsule: { pos, radius, height } (tick-core entity shape, pos = feet)
  // or { a, b, radius } (axis segment endpoints). Exact solution: ray vs
  // finite cylinder plus the two cap spheres, smallest t >= 0 wins.
  // Returns { t, point, normal, zone, frac } or null. Zone thresholds
  // match tick-core damage: frac > 0.85 head, frac < 0.35 limb.
  function capsuleAxis(c) {
    if (!c || !isNum(c.radius) || !(c.radius > 0)) return null;
    if (validPoint(c.a) && validPoint(c.b)) {
      var ax = px(c.a), ay = py(c.a), az = pz(c.a);
      var bx = px(c.b), by = py(c.b), bz = pz(c.b);
      if (ay > by) { // keep a = bottom for zone math
        var tx = ax, ty = ay, tz = az; ax = bx; ay = by; az = bz;
        bx = tx; by = ty; bz = tz;
      }
      return { ax: ax, ay: ay, az: az, bx: bx, by: by, bz: bz,
               r: c.radius, baseY: ay - c.radius,
               height: (by - ay) + 2 * c.radius };
    }
    if (validPoint(c.pos) && isNum(c.height) && c.height > 0) {
      var r = c.radius, x = px(c.pos), y = py(c.pos), z = pz(c.pos);
      return { ax: x, ay: y + r, az: z,
               bx: x, by: y + Math.max(r, c.height - r), bz: z,
               r: r, baseY: y, height: c.height };
    }
    return null;
  }

  function zoneOf(frac) {
    return frac > 0.85 ? 'head' : frac < 0.35 ? 'limb' : 'torso';
  }

  function rayCapsule(origin, dir, capsule, maxDist) {
    if (!validPoint(origin)) return null;
    var cap = capsuleAxis(capsule);
    var d = unitDir(dir);
    if (!cap || !d) return null;
    var o = { x: px(origin), y: py(origin), z: pz(origin) };
    var limit = isNum(maxDist) ? maxDist : Infinity;
    var best = null;

    function consider(t, nx, ny, nz) {
      if (!(t >= 0) || t > limit) return;
      if (best && t >= best.t) return;
      var p = hitPoint(o, d, t);
      var frac = clamp((p.y - cap.baseY) / cap.height, 0, 1);
      var nl = Math.hypot(nx, ny, nz) || 1;
      best = { t: t, point: p, frac: frac, zone: zoneOf(frac),
               normal: { x: nx / nl, y: ny / nl, z: nz / nl } };
    }

    // Cap spheres at axis endpoints.
    var ends = [[cap.ax, cap.ay, cap.az], [cap.bx, cap.by, cap.bz]];
    for (var i = 0; i < 2; i++) {
      var cx = ends[i][0], cy = ends[i][1], cz = ends[i][2];
      var ox = o.x - cx, oy = o.y - cy, oz = o.z - cz;
      var bq = ox * d.x + oy * d.y + oz * d.z;
      var cq = ox * ox + oy * oy + oz * oz - cap.r * cap.r;
      var disc = bq * bq - cq;
      if (disc < 0) continue;
      var t = -bq - Math.sqrt(disc);
      if (t < 0) t = -bq + Math.sqrt(disc); // origin inside sphere: exit
      if (t < 0) continue;
      var p = hitPoint(o, d, t);
      consider(t, p.x - cx, p.y - cy, p.z - cz);
    }

    // Finite cylinder around the (vertical) axis segment: solve in XZ,
    // accept when the hit height lies within [ay, by].
    var ex = o.x - cap.ax, ez = o.z - cap.az;
    var aq = d.x * d.x + d.z * d.z;
    if (aq > EPS) {
      var bq2 = ex * d.x + ez * d.z;
      var cq2 = ex * ex + ez * ez - cap.r * cap.r;
      var disc2 = bq2 * bq2 - aq * cq2;
      if (disc2 >= 0) {
        var sq = Math.sqrt(disc2);
        var roots = [(-bq2 - sq) / aq, (-bq2 + sq) / aq];
        for (i = 0; i < 2; i++) {
          t = roots[i];
          if (t < 0) continue;
          var hy = o.y + d.y * t;
          if (hy < cap.ay - EPS || hy > cap.by + EPS) continue;
          var hp = hitPoint(o, d, t);
          consider(t, hp.x - cap.ax, 0, hp.z - cap.az);
          break; // nearer root in range is the entry
        }
      }
    }
    return best;
  }

  // ---- Scene cast ------------------------------------------------------
  // scene: { boxes: [box | {id, box}], capsules: [{id, pos, radius,
  // height} | {id, a, b, radius}] }. opts: { maxDist, ignoreId }.
  // Nearest hit wins; exact ties (within 1e-9) break deterministically:
  // box before capsule (cover wins), then id ascending, then scene
  // index. Returns { kind, id, index, t, point, normal, zone?, frac? }
  // or null. Ids default to the scene index when not supplied.
  function idOf(item, index) {
    return item && item.id != null ? item.id : index;
  }
  function idLess(a, b) {
    var sa = String(a), sb = String(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }
  function better(hit, best) {
    if (!best) return true;
    if (hit.t < best.t - EPS) return true;
    if (hit.t > best.t + EPS) return false;
    var rank = { box: 0, capsule: 1 };
    if (rank[hit.kind] !== rank[best.kind]) return rank[hit.kind] < rank[best.kind];
    var c = idLess(hit.id, best.id);
    if (c !== 0) return c < 0;
    return hit.index < best.index;
  }

  function cast(origin, dir, scene, opts) {
    scene = scene || {};
    opts = opts || {};
    var maxDist = isNum(opts.maxDist) ? opts.maxDist : Infinity;
    var best = null;
    var boxes = scene.boxes || [];
    for (var i = 0; i < boxes.length; i++) {
      var item = boxes[i];
      var box = Array.isArray(item) ? item : item && item.box;
      var id = idOf(item, i);
      if (opts.ignoreId != null && String(id) === String(opts.ignoreId)) continue;
      var h = rayBox(origin, dir, box, maxDist);
      if (!h) continue;
      var hit = { kind: 'box', id: id, index: i, t: h.t, point: h.point,
                  normal: h.normal, inside: h.inside };
      if (better(hit, best)) best = hit;
    }
    var capsules = scene.capsules || [];
    for (i = 0; i < capsules.length; i++) {
      var cap = capsules[i];
      id = idOf(cap, i);
      if (opts.ignoreId != null && String(id) === String(opts.ignoreId)) continue;
      h = rayCapsule(origin, dir, cap, maxDist);
      if (!h) continue;
      hit = { kind: 'capsule', id: id, index: i, t: h.t, point: h.point,
              normal: h.normal, zone: h.zone, frac: h.frac };
      if (better(hit, best)) best = hit;
    }
    return best;
  }

  // ---- Line of sight ---------------------------------------------------
  // True when the segment a->b is unobstructed by boxes (and optionally
  // capsules). Intersections within opts.epsilon (default 1e-4 m) of
  // either endpoint do not block, so standing flush against a wall or
  // targeting a point on a surface still reads as visible.
  function lineOfSight(a, b, boxes, opts) {
    if (!validPoint(a) || !validPoint(b)) return false;
    opts = opts || {};
    var eps = isNum(opts.epsilon) ? opts.epsilon : 1e-4;
    var dx = px(b) - px(a), dy = py(b) - py(a), dz = pz(b) - pz(a);
    var dist = Math.hypot(dx, dy, dz);
    if (!(dist > EPS)) return true;
    var dir = { x: dx / dist, y: dy / dist, z: dz / dist };
    var list = boxes || [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var box = Array.isArray(item) ? item : item && item.box;
      if (!Array.isArray(box)) continue;
      var span = rayBoxSpan({ x: px(a), y: py(a), z: pz(a) }, dir, box);
      if (span && span[0] < dist - eps && span[1] > eps) return false;
    }
    var capsules = opts.capsules || [];
    for (i = 0; i < capsules.length; i++) {
      if (opts.ignoreId != null &&
          String(idOf(capsules[i], i)) === String(opts.ignoreId)) continue;
      var h = rayCapsule(a, dir, capsules[i], dist);
      if (h && h.t > eps && h.t < dist - eps) return false;
    }
    return true;
  }

  // ---- Visible set -----------------------------------------------------
  // viewer: { id, pos, eyeHeight (default 1.62, 1.1 crouched hosts pass
  // their own), yaw, fovDeg (default 360 = no cone), maxDist }.
  // entities: [{ id, pos, radius, height, alive }]. An entity is visible
  // when alive, within maxDist, inside the yaw cone (when fovDeg < 360),
  // and line-of-sight reaches any sample height (default fractions
  // [0.9, 0.55] of height: near-head and chest). Returns ids sorted
  // ascending (string order) so server interest sets are deterministic.
  function visibleSet(viewer, entities, boxes, opts) {
    if (!viewer || !validPoint(viewer.pos)) return [];
    opts = opts || {};
    var eye = { x: px(viewer.pos),
                y: py(viewer.pos) + (isNum(viewer.eyeHeight) ? viewer.eyeHeight : 1.62),
                z: pz(viewer.pos) };
    var maxDist = isNum(opts.maxDist) ? opts.maxDist
      : isNum(viewer.maxDist) ? viewer.maxDist : Infinity;
    var fovDeg = isNum(opts.fovDeg) ? opts.fovDeg
      : isNum(viewer.fovDeg) ? viewer.fovDeg : 360;
    var samples = opts.sampleFracs || [0.9, 0.55];
    var out = [];
    var list = entities || [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (!e || !validPoint(e.pos) || e.alive === false) continue;
      if (viewer.id != null && e.id != null &&
          String(e.id) === String(viewer.id)) continue;
      var dx = px(e.pos) - eye.x, dz = pz(e.pos) - eye.z;
      var flat = Math.hypot(dx, dz);
      var height = isNum(e.height) ? e.height : 1.8;
      var dy = (py(e.pos) + height * 0.55) - eye.y;
      if (Math.hypot(flat, dy) > maxDist) continue;
      if (fovDeg < 360 && isNum(viewer.yaw) && flat > EPS) {
        // Entity bearing in tick-core yaw convention (0 = -Z).
        var bearing = Math.atan2(-dx, -dz);
        var diff = bearing - viewer.yaw;
        while (diff > Math.PI) diff -= 2 * Math.PI;
        while (diff < -Math.PI) diff += 2 * Math.PI;
        if (Math.abs(diff) > (fovDeg * Math.PI / 180) / 2) continue;
      }
      for (var s = 0; s < samples.length; s++) {
        var target = { x: px(e.pos), y: py(e.pos) + height * samples[s],
                       z: pz(e.pos) };
        if (lineOfSight(eye, target, boxes, opts)) {
          out.push(e.id != null ? e.id : i);
          break;
        }
      }
    }
    out.sort(idLess);
    return out;
  }

  // ---- Occlusion -------------------------------------------------------
  // Audio/footfall helper: how buried is source from listener behind
  // boxes? Returns { blocked, factor, thickness, blockers } where
  // thickness is total metres of box material the segment crosses and
  // factor = 1 - exp(-thickness * k), k = opts.k (default 0.8), in
  // [0, 1): 0 = clear, approaching 1 = fully buried. Deterministic;
  // hosts map factor to gain / lowpass / audibility as they like.
  function occlusion(listener, source, boxes, opts) {
    var clear = { blocked: false, factor: 0, thickness: 0, blockers: 0 };
    if (!validPoint(listener) || !validPoint(source)) return clear;
    opts = opts || {};
    var dx = px(source) - px(listener), dy = py(source) - py(listener),
        dz = pz(source) - pz(listener);
    var dist = Math.hypot(dx, dy, dz);
    if (!(dist > EPS)) return clear;
    var dir = { x: dx / dist, y: dy / dist, z: dz / dist };
    var o = { x: px(listener), y: py(listener), z: pz(listener) };
    var thickness = 0, blockers = 0;
    var list = boxes || [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var box = Array.isArray(item) ? item : item && item.box;
      if (!Array.isArray(box)) continue;
      var span = rayBoxSpan(o, dir, box);
      if (!span) continue;
      var lo = Math.max(span[0], 0), hi = Math.min(span[1], dist);
      if (hi > lo) { thickness += hi - lo; blockers++; }
    }
    var k = isNum(opts.k) ? opts.k : 0.8;
    return { blocked: blockers > 0,
             factor: thickness > 0 ? 1 - Math.exp(-thickness * k) : 0,
             thickness: thickness, blockers: blockers };
  }

  return {
    version: VERSION,
    dirFromYawPitch: dirFromYawPitch,
    rayBox: rayBox,
    rayCapsule: rayCapsule,
    cast: cast,
    lineOfSight: lineOfSight,
    visibleSet: visibleSet,
    occlusion: occlusion
  };
});
