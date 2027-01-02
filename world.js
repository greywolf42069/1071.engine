// SPDX-License-Identifier: MIT
// 1071.engine 0.8.0-dev — world format (SDK module, zero dependencies)
// The map file every other module was waiting on: one plain-JSON
// document (brushes, spawns, pickups, triggers, waypoints, lights)
// that compiles deterministically into the exact shapes tick-core,
// visibility, footfall, match and bots already consume. No assets,
// no characters, no editor lock-in — a map is text a host can diff,
// hash, ship over the lobby wire, and validate before anyone spawns.
// Deterministic: normalization sorts by id and rounds to 1e-4, so the
// same map authored in any key/array order hashes identically on
// server and client (map-mismatch = hash-mismatch, caught in lobby).
// Classic script (Engine1071World) + CJS.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine1071World = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = '0.8.0-dev';
  var FORMAT = '1071.world';
  var FORMAT_VERSION = 1;
  // Caps are an anti-cheat / anti-DoS floor for maps off the wire:
  // a hostile map cannot make validation or nav rasterize unbounded.
  var LIMITS = { brushes: 4096, spawns: 256, pickups: 1024,
    triggers: 512, waypoints: 1024, lights: 512, coord: 10000,
    name: 64, id: 48, tags: 16 };
  var PICKUP_KINDS = ['health', 'armor', 'ammo', 'weapon', 'powerup', 'key'];
  var TRIGGER_KINDS = ['zone', 'damage', 'heal', 'teleport', 'objective',
    'kill', 'sound'];
  var TEAM_ANY = -1;

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt, lo, hi) {
    return isNum(v) ? clamp(v, lo == null ? -LIMITS.coord : lo,
      hi == null ? LIMITS.coord : hi) : dflt;
  }
  function round(v) { return Math.round(v * 10000) / 10000; }
  function px(p) { return Array.isArray(p) ? p[0] : p && p.x; }
  function py(p) { return Array.isArray(p) ? p[1] : p && p.y; }
  function pz(p) { return Array.isArray(p) ? p[2] : p && p.z; }
  function validPoint(p) { return !!p && isNum(px(p)) && isNum(py(p)) && isNum(pz(p)); }
  function point(p, dflt) {
    return validPoint(p)
      ? { x: round(num(px(p), 0)), y: round(num(py(p), 0)), z: round(num(pz(p), 0)) }
      : (dflt || { x: 0, y: 0, z: 0 });
  }
  function str(v, dflt, max) {
    if (typeof v !== 'string') return dflt;
    var s = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    return s ? s.slice(0, max || LIMITS.name) : dflt;
  }
  function idOf(v, fallback) {
    var s = str(v == null ? '' : String(v), '', LIMITS.id)
      .replace(/[^A-Za-z0-9_.:-]/g, '-');
    return s || fallback;
  }
  function tagsOf(v) {
    if (!Array.isArray(v)) return [];
    var seen = {}, out = [];
    v.forEach(function (t) {
      var s = idOf(t, '');
      if (s && !seen[s] && out.length < LIMITS.tags) { seen[s] = 1; out.push(s); }
    });
    return out.sort();
  }
  function teamOf(v) {
    return isNum(v) ? clamp(Math.round(v), TEAM_ANY, 15) : TEAM_ANY;
  }
  // Box input: [minX,minY,minZ,maxX,maxY,maxZ] (tick/visibility shape)
  // or {min:{x,y,z},max:{x,y,z}}. Output always {min,max} points with
  // min<=max per axis; degenerate (zero-volume) boxes return null.
  function boxOf(v) {
    var min, max;
    if (Array.isArray(v) && v.length >= 6 && v.slice(0, 6).every(isNum)) {
      min = { x: v[0], y: v[1], z: v[2] }; max = { x: v[3], y: v[4], z: v[5] };
    } else if (v && validPoint(v.min) && validPoint(v.max)) {
      min = point(v.min); max = point(v.max);
    } else return null;
    var b = { min: point({ x: Math.min(min.x, max.x), y: Math.min(min.y, max.y),
        z: Math.min(min.z, max.z) }),
      max: point({ x: Math.max(min.x, max.x), y: Math.max(min.y, max.y),
        z: Math.max(min.z, max.z) }) };
    if (b.max.x - b.min.x < 0.001 || b.max.y - b.min.y < 0.001 ||
        b.max.z - b.min.z < 0.001) return null;
    return b;
  }
  function boxArray(b) {
    return [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z];
  }
  function byId(a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; }
  function dedupe(list, errors, what) {
    var seen = {}, out = [];
    list.forEach(function (item) {
      if (seen[item.id]) { errors.push(what + ' duplicate id: ' + item.id); return; }
      seen[item.id] = 1; out.push(item);
    });
    return out.sort(byId);
  }

  // ---- Normalize / validate ------------------------------------------
  // normalizeMap never throws on junk: it returns the closest valid
  // map plus every error/warning it had to fix, so an editor can show
  // authors exactly what changed. validateMap is the strict gate a
  // server runs before accepting a map: ok only if nothing was fixed
  // and the map is playable (bounds, >=2 spawns).
  function normalizeMap(def) {
    var errors = [], warnings = [];
    def = def && typeof def === 'object' ? def : {};
    if (def.format != null && def.format !== FORMAT)
      errors.push('format must be ' + FORMAT);
    if (def.formatVersion != null && def.formatVersion !== FORMAT_VERSION)
      errors.push('unsupported formatVersion: ' + def.formatVersion);
    var bounds = boxOf(def.bounds);
    if (!bounds) {
      errors.push('bounds missing or degenerate');
      bounds = { min: { x: -32, y: 0, z: -32 }, max: { x: 32, y: 16, z: 32 } };
    }
    function list(v, cap, what) {
      if (v == null) return [];
      if (!Array.isArray(v)) { errors.push(what + ' must be an array'); return []; }
      if (v.length > cap) errors.push(what + ' over limit ' + cap);
      return v.slice(0, cap);
    }
    var brushes = dedupe(list(def.brushes, LIMITS.brushes, 'brushes')
      .map(function (b, i) {
        b = b || {};
        var box = boxOf(b.box || b);
        if (!box) { errors.push('brush ' + i + ' degenerate'); return null; }
        return { id: idOf(b.id, 'brush-' + i), box: box,
          material: idOf(b.material, 'concrete'),
          solid: b.solid !== false, visible: b.visible !== false,
          tags: tagsOf(b.tags) };
      }).filter(Boolean), errors, 'brush');
    var spawns = dedupe(list(def.spawns, LIMITS.spawns, 'spawns')
      .map(function (s, i) {
        s = s || {};
        if (!validPoint(s.pos)) { errors.push('spawn ' + i + ' bad pos'); return null; }
        return { id: idOf(s.id, 'spawn-' + i), pos: point(s.pos),
          yaw: round(num(s.yaw, 0, -Math.PI * 4, Math.PI * 4)),
          team: teamOf(s.team), tags: tagsOf(s.tags) };
      }).filter(Boolean), errors, 'spawn');
    var pickups = dedupe(list(def.pickups, LIMITS.pickups, 'pickups')
      .map(function (p, i) {
        p = p || {};
        if (!validPoint(p.pos)) { errors.push('pickup ' + i + ' bad pos'); return null; }
        var kind = PICKUP_KINDS.indexOf(p.kind) >= 0 ? p.kind : null;
        if (!kind) { errors.push('pickup ' + i + ' bad kind'); return null; }
        var out = { id: idOf(p.id, 'pickup-' + i), kind: kind,
          pos: point(p.pos), amount: round(num(p.amount, 25, 0, 10000)),
          respawnSec: round(num(p.respawnSec, 20, 0, 3600)),
          team: teamOf(p.team), tags: tagsOf(p.tags) };
        if (kind === 'weapon') out.weapon = idOf(p.weapon, 'rifle');
        return out;
      }).filter(Boolean), errors, 'pickup');
    var triggers = dedupe(list(def.triggers, LIMITS.triggers, 'triggers')
      .map(function (t, i) {
        t = t || {};
        var box = boxOf(t.box || t);
        if (!box) { errors.push('trigger ' + i + ' degenerate'); return null; }
        var kind = TRIGGER_KINDS.indexOf(t.kind) >= 0 ? t.kind : 'zone';
        var out = { id: idOf(t.id, 'trigger-' + i), kind: kind, box: box,
          team: teamOf(t.team), amount: round(num(t.amount, 0, -10000, 10000)),
          tags: tagsOf(t.tags) };
        if (kind === 'teleport') {
          if (!validPoint(t.target)) {
            errors.push('trigger ' + i + ' teleport needs target'); return null;
          }
          out.target = point(t.target);
          out.targetYaw = round(num(t.targetYaw, 0, -Math.PI * 4, Math.PI * 4));
        }
        return out;
      }).filter(Boolean), errors, 'trigger');
    var waypoints = dedupe(list(def.waypoints, LIMITS.waypoints, 'waypoints')
      .map(function (w, i) {
        w = w || {};
        if (!validPoint(w.pos)) { errors.push('waypoint ' + i + ' bad pos'); return null; }
        return { id: idOf(w.id, 'wp-' + i), pos: point(w.pos),
          weight: round(num(w.weight, 1, 0, 1000)), tags: tagsOf(w.tags) };
      }).filter(Boolean), errors, 'waypoint');
    var lights = dedupe(list(def.lights, LIMITS.lights, 'lights')
      .map(function (l, i) {
        l = l || {};
        if (!validPoint(l.pos)) { errors.push('light ' + i + ' bad pos'); return null; }
        return { id: idOf(l.id, 'light-' + i), pos: point(l.pos),
          color: idOf(l.color, 'ffffff'), intensity: round(num(l.intensity, 1, 0, 100)),
          radius: round(num(l.radius, 10, 0, 1000)), tags: tagsOf(l.tags) };
      }).filter(Boolean), errors, 'light');

    // Playability warnings (not format errors): authoring smells a
    // host may still choose to ship.
    if (spawns.length < 2) warnings.push('fewer than 2 spawns');
    var teams = {};
    spawns.forEach(function (s) { if (s.team >= 0) teams[s.team] = 1; });
    if (Object.keys(teams).length === 1)
      warnings.push('spawns for only one team');
    function outside(p) {
      return p.x < bounds.min.x || p.x > bounds.max.x ||
        p.y < bounds.min.y || p.y > bounds.max.y ||
        p.z < bounds.min.z || p.z > bounds.max.z;
    }
    spawns.forEach(function (s) {
      if (outside(s.pos)) warnings.push('spawn outside bounds: ' + s.id);
    });
    pickups.forEach(function (p) {
      if (outside(p.pos)) warnings.push('pickup outside bounds: ' + p.id);
    });

    var map = { format: FORMAT, formatVersion: FORMAT_VERSION,
      name: str(def.name, 'untitled'), author: str(def.author, ''),
      bounds: bounds, gravity: round(num(def.gravity, -20, -200, 0)),
      brushes: brushes, spawns: spawns, pickups: pickups,
      triggers: triggers, waypoints: waypoints, lights: lights };
    return { map: map, errors: errors, warnings: warnings };
  }
  function validateMap(def) {
    var r = normalizeMap(def);
    return { ok: r.errors.length === 0, errors: r.errors,
      warnings: r.warnings, map: r.map };
  }
  function createMap(def) { return normalizeMap(def).map; }
  function cloneMap(map) { return JSON.parse(JSON.stringify(createMap(map))); }

  // Canonical JSON: normalized map, keys in fixed construction order,
  // arrays id-sorted — byte-identical for equal maps. Hash is FNV-1a
  // 32-bit hex; lobby compares it before countdown.
  function serializeMap(map, opts) {
    var m = createMap(map);
    return JSON.stringify(m, null, opts && opts.pretty ? 2 : 0);
  }
  function parseMap(text) {
    if (typeof text !== 'string') {
      var r0 = normalizeMap(text);
      return { ok: r0.errors.length === 0, map: r0.map,
        errors: r0.errors, warnings: r0.warnings };
    }
    var def;
    try { def = JSON.parse(text); } catch (e) {
      return { ok: false, map: null, errors: ['invalid JSON'], warnings: [] };
    }
    var r = normalizeMap(def);
    return { ok: r.errors.length === 0, map: r.map,
      errors: r.errors, warnings: r.warnings };
  }
  function hashMap(map) {
    var s = serializeMap(map), h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i) & 0xff;
      h = Math.imul(h, 0x01000193);
    }
    return ('0000000' + (h >>> 0).toString(16)).slice(-8);
  }

  // ---- Builder (editor-lite surface) ----------------------------------
  // Mutating helpers for tools; each re-normalizes the touched item
  // through the same path as file load, so a built map and a loaded
  // map are indistinguishable. Return the stored item or null.
  function addItem(map, key, item) {
    var probe = {}; probe[key] = [item];
    var normalized = normalizeMap(probe).map[key][0];
    if (!normalized) return null;
    if (map[key].some(function (x) { return x.id === normalized.id; }))
      return null;
    if (map[key].length >= LIMITS[key]) return null;
    map[key].push(normalized); map[key].sort(byId);
    return normalized;
  }
  function addBrush(map, brush) { return addItem(map, 'brushes', brush); }
  function addSpawn(map, spawn) { return addItem(map, 'spawns', spawn); }
  function addPickup(map, pickup) { return addItem(map, 'pickups', pickup); }
  function addTrigger(map, trigger) { return addItem(map, 'triggers', trigger); }
  function addWaypoint(map, wp) { return addItem(map, 'waypoints', wp); }
  function removeById(map, id) {
    var keys = ['brushes', 'spawns', 'pickups', 'triggers', 'waypoints', 'lights'];
    for (var i = 0; i < keys.length; i++) {
      var list = map[keys[i]] || [];
      for (var j = 0; j < list.length; j++)
        if (list[j].id === id) { list.splice(j, 1); return keys[i]; }
    }
    return null;
  }

  // ---- Compile: one map -> every module's input shape -----------------
  function compileMap(def) {
    var map = createMap(def);
    var solid = map.brushes.filter(function (b) { return b.solid; });
    return {
      map: map, hash: hashMap(map),
      // tick-core createWorld({bounds, obstacles, gravity})
      tick: { bounds: [map.bounds.min.x, map.bounds.max.x,
          map.bounds.min.z, map.bounds.max.z],
        obstacles: solid.map(function (b) { return boxArray(b.box); }),
        gravity: map.gravity },
      // visibility cast scene boxes (id-tagged for tie-breaks)
      boxes: solid.map(function (b) {
        return { id: b.id, box: boxArray(b.box), material: b.material };
      }),
      // footfall surfaceAt surfaces (brush tops carry material)
      surfaces: solid.map(function (b) {
        return { id: b.id, box: boxArray(b.box), material: b.material };
      }),
      // match createMatch({spawnPoints}) — team -1 = any: omitted so
      // match's team filter treats it as universal.
      spawnPoints: map.spawns.map(function (s) {
        var sp = { id: s.id, pos: { x: s.pos.x, y: s.pos.y, z: s.pos.z },
          yaw: s.yaw };
        if (s.team >= 0) sp.team = s.team;
        return sp;
      }),
      // bots perception pickups + nav rasterize input
      pickups: map.pickups.map(function (p) {
        return { id: p.id, kind: p.kind, pos: { x: p.pos.x, y: p.pos.y, z: p.pos.z },
          amount: p.amount, respawnSec: p.respawnSec,
          weapon: p.weapon || null, weight: 1 };
      }),
      nav: { bounds: boxArray(map.bounds),
        boxes: solid.map(function (b) { return boxArray(b.box); }) },
      waypoints: map.waypoints.map(function (w) {
        return { id: w.id, pos: { x: w.pos.x, y: w.pos.y, z: w.pos.z },
          weight: w.weight };
      }),
      triggers: map.triggers, lights: map.lights
    };
  }

  // ---- Queries ---------------------------------------------------------
  function contains(box, p) {
    return p.x >= box.min.x && p.x <= box.max.x &&
      p.y >= box.min.y && p.y <= box.max.y &&
      p.z >= box.min.z && p.z <= box.max.z;
  }
  function brushesAt(map, pos) {
    if (!validPoint(pos)) return [];
    var p = point(pos);
    return createMap(map).brushes.filter(function (b) {
      return contains(b.box, p);
    });
  }
  function triggersAt(map, pos, kind) {
    if (!validPoint(pos)) return [];
    var p = point(pos);
    return createMap(map).triggers.filter(function (t) {
      return contains(t.box, p) && (!kind || t.kind === kind);
    });
  }
  function spawnsForTeam(map, team) {
    return createMap(map).spawns.filter(function (s) {
      return team == null || s.team === TEAM_ANY || s.team === team;
    });
  }
  function stats(map) {
    var m = createMap(map);
    return { name: m.name, hash: hashMap(m), brushes: m.brushes.length,
      solid: m.brushes.filter(function (b) { return b.solid; }).length,
      spawns: m.spawns.length, pickups: m.pickups.length,
      triggers: m.triggers.length, waypoints: m.waypoints.length,
      lights: m.lights.length,
      size: { x: round(m.bounds.max.x - m.bounds.min.x),
        y: round(m.bounds.max.y - m.bounds.min.y),
        z: round(m.bounds.max.z - m.bounds.min.z) } };
  }

  // One greybox arena proving the format end to end (example + tests
  // share it; hosts replace it, it is not a shipped level).
  function greyboxArena() {
    return createMap({ name: 'greybox-arena', author: '1071.engine',
      bounds: [-24, 0, -24, 24, 12, 24],
      brushes: [
        { id: 'floor', box: [-24, -1, -24, 24, 0, 24], material: 'concrete' },
        { id: 'wall-n', box: [-24, 0, -24, 24, 6, -23], material: 'concrete' },
        { id: 'wall-s', box: [-24, 0, 23, 24, 6, 24], material: 'concrete' },
        { id: 'wall-w', box: [-24, 0, -23, -23, 6, 23], material: 'concrete' },
        { id: 'wall-e', box: [23, 0, -23, 24, 6, 23], material: 'concrete' },
        { id: 'mid-block', box: [-3, 0, -3, 3, 3, 3], material: 'metal' },
        { id: 'ramp-step', box: [-10, 0, 6, -6, 1, 10], material: 'wood' },
        { id: 'glass-pane', box: [6, 0, -10, 10, 2.5, -9.8], material: 'glass' },
        { id: 'clip', box: [-1, 3, -1, 1, 6, 1], material: 'concrete',
          visible: false, tags: ['clip'] }
      ],
      spawns: [
        { id: 'spawn-a1', pos: { x: -18, y: 0, z: -18 }, yaw: 2.36, team: 0 },
        { id: 'spawn-a2', pos: { x: -18, y: 0, z: 18 }, yaw: 0.79, team: 0 },
        { id: 'spawn-b1', pos: { x: 18, y: 0, z: 18 }, yaw: -2.36, team: 1 },
        { id: 'spawn-b2', pos: { x: 18, y: 0, z: -18 }, yaw: -0.79, team: 1 },
        { id: 'spawn-ffa', pos: { x: 0, y: 0, z: 16 }, yaw: 0 }
      ],
      pickups: [
        { id: 'health-mid', kind: 'health', pos: { x: 0, y: 3.5, z: 0 }, amount: 50 },
        { id: 'armor-w', kind: 'armor', pos: { x: -14, y: 0.5, z: 0 }, amount: 50 },
        { id: 'rifle-e', kind: 'weapon', weapon: 'rifle',
          pos: { x: 14, y: 0.5, z: 0 } },
        { id: 'ammo-s', kind: 'ammo', pos: { x: 0, y: 0.5, z: 18 }, amount: 60 }
      ],
      triggers: [
        { id: 'mid-zone', kind: 'objective', box: [-6, 0, -6, 6, 4, 6] },
        { id: 'lava-pit', kind: 'damage', box: [8, 0, 8, 12, 0.5, 12], amount: 20 }
      ],
      waypoints: [
        { id: 'wp-mid', pos: { x: 0, y: 0, z: -8 } },
        { id: 'wp-w', pos: { x: -14, y: 0, z: 0 } },
        { id: 'wp-e', pos: { x: 14, y: 0, z: 0 } }
      ],
      lights: [
        { id: 'sun', pos: { x: 0, y: 11, z: 0 }, intensity: 2, radius: 60 }
      ] });
  }

  return { VERSION: VERSION, FORMAT: FORMAT, FORMAT_VERSION: FORMAT_VERSION,
    LIMITS: LIMITS, PICKUP_KINDS: PICKUP_KINDS, TRIGGER_KINDS: TRIGGER_KINDS,
    TEAM_ANY: TEAM_ANY,
    normalizeMap: normalizeMap, validateMap: validateMap,
    createMap: createMap, cloneMap: cloneMap,
    serializeMap: serializeMap, parseMap: parseMap, hashMap: hashMap,
    addBrush: addBrush, addSpawn: addSpawn, addPickup: addPickup,
    addTrigger: addTrigger, addWaypoint: addWaypoint,
    removeById: removeById, compileMap: compileMap,
    brushesAt: brushesAt, triggersAt: triggersAt,
    spawnsForTeam: spawnsForTeam, stats: stats, greyboxArena: greyboxArena };
});
