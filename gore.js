// SPDX-License-Identifier: MIT
// 1071.engine 0.8.0-dev — gore (SDK module, zero dependencies)
// Damage-localized gore as replicated EVENTS, not state: the server
// damage event (hit point, direction, damage, zone) is the only thing
// that crosses the wire; every client derives the same spray, decals,
// ragdoll impulse and dismemberment hooks deterministically from it.
// Zero extra snapshot bandwidth, identical cause, cosmetic simulation
// local. Procedural only — no assets, no characters.
// Deterministic: no Math.random, no wall clock — particle/ragdoll
// variation hashes (targetId, tick, index), timers are tick-based.
// Intensity off/reduced/full is a client setting and never changes
// hitreg/sim: 'off' emits nothing, 'full' requires the host's
// mature-content confirmation, otherwise it clamps to 'reduced'.
// Classic script (Engine1071Gore) + CJS.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine1071Gore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = '0.8.0-dev';
  var INTENSITIES = ['off', 'reduced', 'full'];
  var ZONES = ['head', 'torso', 'limb'];

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt, lo, hi) {
    return isNum(v) ? clamp(v, lo == null ? -1e9 : lo, hi == null ? 1e9 : hi) : dflt;
  }
  function px(p) { return Array.isArray(p) ? p[0] : p && p.x; }
  function py(p) { return Array.isArray(p) ? p[1] : p && p.y; }
  function pz(p) { return Array.isArray(p) ? p[2] : p && p.z; }
  function validPoint(p) { return !!p && isNum(px(p)) && isNum(py(p)) && isNum(pz(p)); }
  function point(p, dflt) {
    return validPoint(p) ? { x: px(p), y: py(p), z: pz(p) } : (dflt || { x: 0, y: 0, z: 0 });
  }
  function norm(v) {
    var l = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
    return l > 1e-9 ? { x: v.x / l, y: v.y / l, z: v.z / l } : { x: 0, y: 0, z: -1 };
  }
  function hash01(key) {
    var h = 0x811c9dc5;
    for (var i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i) & 0xff;
      h = Math.imul(h, 0x01000193);
    }
    h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }
  function round(v, n) { var m = Math.pow(10, n == null ? 4 : n); return Math.round(v * m) / m; }
  function rpoint(p) { return { x: round(p.x), y: round(p.y), z: round(p.z) }; }

  // ---- Config ---------------------------------------------------------
  function createGore(opts) {
    opts = opts || {};
    var g = {
      version: VERSION,
      tickRate: [32, 64, 128].indexOf(opts.tickRate) >= 0 ? opts.tickRate : 64,
      intensity: INTENSITIES.indexOf(opts.intensity) >= 0 ? opts.intensity : 'reduced',
      matureConfirmed: opts.matureConfirmed === true,
      maxParticles: Math.round(num(opts.maxParticles, 600, 0, 20000)),
      maxDecals: Math.round(num(opts.maxDecals, 128, 0, 4096)),
      maxWoundsPerEntity: Math.round(num(opts.maxWoundsPerEntity, 12, 0, 128)),
      maxCorpses: Math.round(num(opts.maxCorpses, 12, 0, 64)),
      decalTtlSec: num(opts.decalTtlSec, 20, 0.1, 600),
      particleTtlSec: num(opts.particleTtlSec, 0.9, 0.05, 10),
      corpseTtlSec: num(opts.corpseTtlSec, 12, 0.1, 600),
      gravity: num(opts.gravity, -18, -100, 0),
      floorY: num(opts.floorY, 0, -1e6, 1e6),
      dismemberOverkill: num(opts.dismemberOverkill, 40, 0, 10000),
      particles: [], decals: [], corpses: [], wounds: {},
      seq: 0, stats: { damage: 0, sprays: 0, particlesSpawned: 0, decals: 0, ragdolls: 0, dismembers: 0, dropped: 0 }
    };
    return g;
  }
  function effectiveIntensity(g) {
    if (g.intensity === 'full' && !g.matureConfirmed) return 'reduced';
    return g.intensity;
  }
  function setIntensity(g, level, opts) {
    if (INTENSITIES.indexOf(level) < 0) return effectiveIntensity(g);
    if (opts && opts.matureConfirmed === true) g.matureConfirmed = true;
    if (opts && opts.matureConfirmed === false) g.matureConfirmed = false;
    g.intensity = level;
    if (level === 'off') { g.particles = []; g.decals = []; }
    return effectiveIntensity(g);
  }
  // Particle budget from a host frame-time probe: scale the cap, never
  // the sim. Returns the new cap.
  function setBudget(g, frameMs, targetMs) {
    targetMs = num(targetMs, 16.7, 1, 100);
    if (!isNum(frameMs) || frameMs <= 0) return g.maxParticles;
    var ratio = clamp(targetMs / frameMs, 0.25, 1.5);
    g.maxParticles = Math.round(clamp(g.maxParticles * ratio, 0, 20000));
    trimParticles(g);
    return g.maxParticles;
  }

  // ---- Damage event -> gore events ------------------------------------
  // Input is the server/match damage shape; junk is sanitized, counts
  // clamped (a forged event cannot flood a client). Output events are
  // plain JSON the host renders/simulates; onDamage also feeds the
  // local pools unless opts.simulate === false (server: emit only).
  function sanitizeDamage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.targetId == null) return null;
    var zone = ZONES.indexOf(raw.zone) >= 0 ? raw.zone : 'torso';
    return {
      targetId: String(raw.targetId),
      attackerId: raw.attackerId == null ? null : String(raw.attackerId),
      damage: num(raw.damage, 0, 0, 10000),
      zone: zone,
      point: point(raw.point),
      dir: norm(point(raw.dir, { x: 0, y: 0, z: -1 })),
      tick: Math.max(0, Math.round(num(raw.tick, 0, 0, 1e12))),
      weapon: typeof raw.weapon === 'string' ? raw.weapon.slice(0, 32) : null,
      lethal: raw.lethal === true,
      overkill: num(raw.overkill, 0, 0, 10000)
    };
  }
  function sprayCount(g, d) {
    var base = d.zone === 'head' ? 26 : d.zone === 'limb' ? 12 : 18;
    var n = Math.round(base * clamp(d.damage / 30, 0.25, 3));
    if (d.lethal) n = Math.round(n * 1.8);
    if (effectiveIntensity(g) === 'reduced') n = Math.ceil(n / 3);
    return clamp(n, 0, 240);
  }
  function onDamage(g, raw, opts) {
    opts = opts || {};
    var d = sanitizeDamage(raw);
    if (!d || d.damage <= 0) return [];
    g.stats.damage++;
    var level = effectiveIntensity(g);
    if (level === 'off') return [];
    var events = [];
    var seedKey = d.targetId + '|' + d.tick + '|' + Math.round(d.damage) + '|' + d.zone;
    var spray = {
      type: 'spray', targetId: d.targetId, attackerId: d.attackerId,
      zone: d.zone, tick: d.tick, weapon: d.weapon, lethal: d.lethal,
      origin: rpoint(d.point), dir: rpoint(d.dir),
      count: sprayCount(g, d),
      coneRad: d.zone === 'head' ? 0.55 : 0.4,
      speed: round(2.2 + clamp(d.damage, 0, 120) * 0.035, 3),
      ttlSec: g.particleTtlSec, seed: seedKey
    };
    events.push(spray); g.stats.sprays++;
    // Wound decal rides the entity (host attaches at zone/point).
    var wound = {
      type: 'wound', targetId: d.targetId, zone: d.zone, tick: d.tick,
      point: rpoint(d.point), dir: rpoint(d.dir),
      radius: round(clamp(0.05 + d.damage * 0.0012, 0.05, 0.28), 3),
      opacity: round(clamp(0.35 + d.damage / 120, 0.35, 1), 3)
    };
    events.push(wound);
    if (opts.simulate !== false) {
      spawnParticles(g, spray);
      recordWound(g, wound);
      if (opts.worldPoint) addDecal(g, { point: opts.worldPoint, normal: opts.worldNormal, tick: d.tick, radius: wound.radius * 1.6 });
    }
    if (d.lethal) {
      var rag = createRagdoll(g, d);
      events.push(rag); g.stats.ragdolls++;
      if (opts.simulate !== false) {
        g.corpses.push(rag.corpse);
        while (g.corpses.length > g.maxCorpses) g.corpses.shift();
      }
      var dis = dismemberFor(g, d);
      if (dis) { events.push(dis); g.stats.dismembers++; }
    }
    return events;
  }
  function dismemberFor(g, d) {
    if (effectiveIntensity(g) !== 'full') return null;
    if (d.zone === 'torso') return null;
    if (d.overkill < g.dismemberOverkill && d.damage < 100) return null;
    return {
      type: 'dismember', targetId: d.targetId, tick: d.tick,
      part: d.zone === 'head' ? 'head' : 'limb',
      point: rpoint(d.point), dir: rpoint(d.dir),
      impulse: round(clamp(2 + d.overkill * 0.04, 2, 9), 3)
    };
  }

  // ---- Particles (pooled, deterministic) ------------------------------
  function spawnParticles(g, spray) {
    var spawned = 0;
    for (var i = 0; i < spray.count; i++) {
      if (g.particles.length >= g.maxParticles) { g.stats.dropped += spray.count - i; break; }
      var a = hash01(spray.seed + '|a' + i) * Math.PI * 2;
      var r = Math.sqrt(hash01(spray.seed + '|r' + i)) * spray.coneRad;
      var sp = spray.speed * (0.45 + hash01(spray.seed + '|s' + i) * 0.9);
      // Cone around dir: build an orthonormal basis once per particle
      // (cheap, deterministic, no state).
      var d = spray.dir;
      var up = Math.abs(d.y) > 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
      var tx = up.y * d.z - up.z * d.y, ty = up.z * d.x - up.x * d.z, tz = up.x * d.y - up.y * d.x;
      var tl = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      var bx = d.y * tz - d.z * ty, by = d.z * tx - d.x * tz, bz = d.x * ty - d.y * tx;
      var ca = Math.cos(a) * Math.sin(r), sa = Math.sin(a) * Math.sin(r), cf = Math.cos(r);
      g.particles.push({
        x: spray.origin.x, y: spray.origin.y, z: spray.origin.z,
        vx: (d.x * cf + tx * ca + bx * sa) * sp,
        vy: (d.y * cf + ty * ca + by * sa) * sp + 0.6,
        vz: (d.z * cf + tz * ca + bz * sa) * sp,
        bornTick: spray.tick, ttlTicks: Math.max(1, Math.round(spray.ttlSec * g.tickRate)),
        size: round(0.012 + hash01(spray.seed + '|z' + i) * 0.03, 4)
      });
      spawned++;
    }
    g.stats.particlesSpawned += spawned;
    return spawned;
  }
  function trimParticles(g) {
    while (g.particles.length > g.maxParticles) g.particles.shift();
  }

  // ---- Decals + wounds --------------------------------------------------
  function addDecal(g, opts) {
    opts = opts || {};
    if (effectiveIntensity(g) === 'off' || g.maxDecals === 0) return null;
    var decal = {
      id: ++g.seq, point: rpoint(point(opts.point)),
      normal: rpoint(norm(point(opts.normal, { x: 0, y: 1, z: 0 }))),
      radius: round(num(opts.radius, 0.18, 0.02, 2), 3),
      opacity: round(num(opts.opacity, 0.85, 0, 1), 3),
      bornTick: Math.max(0, Math.round(num(opts.tick, 0, 0, 1e12))),
      ttlTicks: Math.max(1, Math.round(g.decalTtlSec * g.tickRate)),
      rot: round(hash01('decal|' + g.seq) * Math.PI * 2, 4)
    };
    g.decals.push(decal); g.stats.decals++;
    while (g.decals.length > g.maxDecals) g.decals.shift(); // oldest evicted
    return decal;
  }
  function recordWound(g, wound) {
    var list = g.wounds[wound.targetId] || (g.wounds[wound.targetId] = []);
    list.push(wound);
    while (list.length > g.maxWoundsPerEntity) list.shift();
    return list.length;
  }
  function woundsFor(g, targetId) { return (g.wounds[String(targetId)] || []).slice(); }
  function clearEntity(g, targetId) { // respawn: wounds + corpse gone
    delete g.wounds[String(targetId)];
    g.corpses = g.corpses.filter(function (c) { return c.targetId !== String(targetId); });
  }

  // ---- Ragdoll (jointed points, server-seeded impulse) ----------------
  var JOINTS = ['head', 'chest', 'pelvis', 'handL', 'handR', 'footL', 'footR'];
  var BONES = [['head', 'chest'], ['chest', 'pelvis'], ['chest', 'handL'], ['chest', 'handR'],
               ['pelvis', 'footL'], ['pelvis', 'footR']];
  var REST = { head: [0, 1.62, 0], chest: [0, 1.25, 0], pelvis: [0, 0.9, 0],
               handL: [-0.55, 0.95, 0], handR: [0.55, 0.95, 0],
               footL: [-0.18, 0.05, 0], footR: [0.18, 0.05, 0] };
  function createRagdoll(g, d) {
    var base = { x: d.point.x, y: Math.max(g.floorY, d.point.y - 1.25), z: d.point.z };
    var impulse = clamp(1.5 + d.damage * 0.03 + d.overkill * 0.02, 1.5, 8);
    var joints = {};
    JOINTS.forEach(function (name, i) {
      var rest = REST[name];
      var jitter = (hash01(d.targetId + '|' + d.tick + '|j' + i) - 0.5) * 0.6;
      joints[name] = {
        x: round(base.x + rest[0]), y: round(base.y + rest[1]), z: round(base.z + rest[2]),
        vx: round(d.dir.x * impulse + jitter), vy: round(1.2 + d.dir.y * impulse * 0.4),
        vz: round(d.dir.z * impulse + jitter)
      };
    });
    var bones = BONES.map(function (b) {
      var a = REST[b[0]], c = REST[b[1]];
      return { a: b[0], b: b[1], len: round(Math.sqrt(
        (a[0] - c[0]) * (a[0] - c[0]) + (a[1] - c[1]) * (a[1] - c[1]) + (a[2] - c[2]) * (a[2] - c[2]))) };
    });
    var corpse = {
      targetId: d.targetId, bornTick: d.tick,
      ttlTicks: Math.max(1, Math.round(g.corpseTtlSec * g.tickRate)),
      joints: joints, bones: bones
    };
    return { type: 'ragdoll', targetId: d.targetId, tick: d.tick, impulse: round(impulse, 3), corpse: corpse };
  }
  function stepCorpse(g, corpse, dt) {
    JOINTS.forEach(function (name) {
      var j = corpse.joints[name];
      j.vy += g.gravity * dt;
      j.x += j.vx * dt; j.y += j.vy * dt; j.z += j.vz * dt;
      if (j.y < g.floorY + 0.05) { // floor rest + friction
        j.y = g.floorY + 0.05;
        if (j.vy < 0) j.vy = 0;
        j.vx *= 0.8; j.vz *= 0.8;
      }
    });
    for (var iter = 0; iter < 3; iter++) {
      corpse.bones.forEach(function (bone) {
        var a = corpse.joints[bone.a], b = corpse.joints[bone.b];
        var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        var dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9;
        var diff = (dist - bone.len) / dist * 0.5;
        a.x += dx * diff; a.y += dy * diff; a.z += dz * diff;
        b.x -= dx * diff; b.y -= dy * diff; b.z -= dz * diff;
        [a, b].forEach(function (j) { if (j.y < g.floorY + 0.05) j.y = g.floorY + 0.05; });
      });
    }
  }

  // ---- Step / snapshot --------------------------------------------------
  function step(g, tick, dtTicks) {
    var dt = (dtTicks == null ? 1 : clamp(dtTicks, 0, 600)) / g.tickRate;
    var events = [];
    g.particles = g.particles.filter(function (p) {
      p.vy += g.gravity * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.y <= g.floorY + 0.01) { // lands: becomes a floor decal once
        if (effectiveIntensity(g) !== 'off' && hash01(p.x + '|' + p.z + '|' + p.bornTick) < 0.08) {
          addDecal(g, { point: { x: p.x, y: g.floorY + 0.01, z: p.z }, normal: { x: 0, y: 1, z: 0 }, tick: tick, radius: 0.07 });
        }
        return false;
      }
      return tick - p.bornTick < p.ttlTicks;
    });
    var beforeDecals = g.decals.length;
    g.decals = g.decals.filter(function (dc) { return tick - dc.bornTick < dc.ttlTicks; });
    if (g.decals.length < beforeDecals) events.push({ type: 'decals-expired', count: beforeDecals - g.decals.length, tick: tick });
    g.corpses = g.corpses.filter(function (c) {
      if (tick - c.bornTick >= c.ttlTicks) { events.push({ type: 'corpse-expired', targetId: c.targetId, tick: tick }); return false; }
      stepCorpse(g, c, dt);
      return true;
    });
    return events;
  }
  function decalOpacityAt(g, decal, tick) {
    var age = (tick - decal.bornTick) / decal.ttlTicks;
    if (age >= 1) return 0;
    return round(decal.opacity * (age < 0.8 ? 1 : 1 - (age - 0.8) / 0.2), 3);
  }
  function snapshot(g) {
    return JSON.parse(JSON.stringify({
      intensity: g.intensity, matureConfirmed: g.matureConfirmed,
      maxParticles: g.maxParticles, maxDecals: g.maxDecals,
      particles: g.particles, decals: g.decals, corpses: g.corpses,
      wounds: g.wounds, seq: g.seq, stats: g.stats
    }));
  }
  function restore(g, snap) {
    if (!snap || typeof snap !== 'object') return g;
    var s = JSON.parse(JSON.stringify(snap));
    g.intensity = INTENSITIES.indexOf(s.intensity) >= 0 ? s.intensity : g.intensity;
    g.matureConfirmed = s.matureConfirmed === true;
    g.particles = Array.isArray(s.particles) ? s.particles : [];
    g.decals = Array.isArray(s.decals) ? s.decals : [];
    g.corpses = Array.isArray(s.corpses) ? s.corpses : [];
    g.wounds = s.wounds && typeof s.wounds === 'object' ? s.wounds : {};
    g.seq = Math.round(num(s.seq, 0, 0, 1e12));
    if (s.stats) g.stats = s.stats;
    trimParticles(g);
    while (g.decals.length > g.maxDecals) g.decals.shift();
    while (g.corpses.length > g.maxCorpses) g.corpses.shift();
    return g;
  }

  return {
    VERSION: VERSION, INTENSITIES: INTENSITIES, ZONES: ZONES, JOINTS: JOINTS,
    createGore: createGore, effectiveIntensity: effectiveIntensity,
    setIntensity: setIntensity, setBudget: setBudget,
    sanitizeDamage: sanitizeDamage, onDamage: onDamage,
    spawnParticles: spawnParticles, addDecal: addDecal,
    recordWound: recordWound, woundsFor: woundsFor, clearEntity: clearEntity,
    createRagdoll: createRagdoll, step: step, decalOpacityAt: decalOpacityAt,
    snapshot: snapshot, restore: restore
  };
});
