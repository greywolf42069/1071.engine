// SPDX-License-Identifier: MIT
// 1071.engine 0.8.0-dev — weapons (SDK module, zero dependencies)
// Weapon definitions, per-entity loadout state (ammo/reload/switch/
// cooldown), deterministic spread+recoil, hitscan resolution and
// projectile simulation with splash. Transport-agnostic: every output
// is a plain JSON event a host can replicate; no damage is applied
// here — events carry damage, the host/world owns hp (tick-core does).
// Deterministic: no Math.random, no wall clock — spread hashes
// (entityId, shotCount, pellet), so predicted and authoritative shots
// land identically. Tick-based timers only (host passes tick+tickRate).
// Geometry contract matches tick-core/visibility: boxes
// [minX,minY,minZ,maxX,maxY,maxZ], capsules {id,pos,radius,height},
// zones head frac>0.85 / limb frac<0.35. Hitscan/projectile collision
// uses the injected visibility module (Engine1071Visibility /
// 1071.engine/visibility); without it, shots report pellets only.
// Classic script (Engine1071Weapons) + CJS.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine1071Weapons = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = '0.8.0-dev';

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt, lo, hi) {
    return isNum(v) ? clamp(v, lo == null ? -1e9 : lo, hi == null ? 1e9 : hi) : dflt;
  }
  function px(p) { return Array.isArray(p) ? p[0] : p.x; }
  function py(p) { return Array.isArray(p) ? p[1] : p.y; }
  function pz(p) { return Array.isArray(p) ? p[2] : p.z; }
  function validPoint(p) { return !!p && isNum(px(p)) && isNum(py(p)) && isNum(pz(p)); }
  function point(p) { return { x: px(p), y: py(p), z: pz(p) }; }

  // Deterministic hash -> [0,1). FNV-1a over a string key, then a
  // xorshift finalizer. Same inputs, same spread, every peer.
  function hash01(key) {
    var h = 0x811c9dc5;
    for (var i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i) & 0xff;
      h = Math.imul(h, 0x01000193);
    }
    h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }

  // ---- Weapon definitions ---------------------------------------------
  // kind: 'hitscan' | 'projectile'. damage: per pellet / direct hit.
  // falloffStart/falloffEnd (m): damage lerps to falloffMin fraction.
  // zoneMult: head/torso/limb. spreadRad: cone half-angle at rest;
  // spreadMoveRad added at full move speed, spreadAirRad airborne.
  // recoil: {pitch, yaw} radians kicked per shot, recoverSec to settle;
  // pattern repeats every `pattern` shots (deterministic spray).
  // splash: projectile only {radius, damage} centre damage, linear to 0.
  var WEAPONS = {
    pistol:  { kind: 'hitscan', damage: 26, pellets: 1, fireIntervalSec: 0.28,
               mag: 12, reserve: 48, reloadSec: 1.1, switchSec: 0.35,
               range: 120, spreadRad: 0.006, spreadMoveRad: 0.010, spreadAirRad: 0.020,
               falloffStart: 18, falloffEnd: 55, falloffMin: 0.45,
               zoneMult: { head: 3, torso: 1, limb: 0.75 },
               recoil: { pitch: 0.012, yaw: 0.002, recoverSec: 0.35, pattern: 6 },
               auto: false },
    rifle:   { kind: 'hitscan', damage: 34, pellets: 1, fireIntervalSec: 0.12,
               mag: 30, reserve: 90, reloadSec: 2.0, switchSec: 0.5,
               range: 200, spreadRad: 0.004, spreadMoveRad: 0.012, spreadAirRad: 0.030,
               falloffStart: 30, falloffEnd: 90, falloffMin: 0.6,
               zoneMult: { head: 3, torso: 1, limb: 0.75 },
               recoil: { pitch: 0.009, yaw: 0.003, recoverSec: 0.5, pattern: 10 },
               auto: true },
    smg:     { kind: 'hitscan', damage: 20, pellets: 1, fireIntervalSec: 0.07,
               mag: 32, reserve: 128, reloadSec: 1.6, switchSec: 0.4,
               range: 140, spreadRad: 0.012, spreadMoveRad: 0.008, spreadAirRad: 0.025,
               falloffStart: 14, falloffEnd: 45, falloffMin: 0.35,
               zoneMult: { head: 2.5, torso: 1, limb: 0.8 },
               recoil: { pitch: 0.006, yaw: 0.004, recoverSec: 0.4, pattern: 12 },
               auto: true },
    shotgun: { kind: 'hitscan', damage: 11, pellets: 8, fireIntervalSec: 0.85,
               mag: 6, reserve: 24, reloadSec: 2.6, switchSec: 0.55,
               range: 60, spreadRad: 0.045, spreadMoveRad: 0.010, spreadAirRad: 0.020,
               falloffStart: 6, falloffEnd: 22, falloffMin: 0.15,
               zoneMult: { head: 2, torso: 1, limb: 0.8 },
               recoil: { pitch: 0.035, yaw: 0.004, recoverSec: 0.8, pattern: 4 },
               auto: false },
    sniper:  { kind: 'hitscan', damage: 110, pellets: 1, fireIntervalSec: 1.4,
               mag: 5, reserve: 20, reloadSec: 2.8, switchSec: 0.7,
               range: 400, spreadRad: 0.0004, spreadMoveRad: 0.020, spreadAirRad: 0.060,
               falloffStart: 400, falloffEnd: 401, falloffMin: 1,
               zoneMult: { head: 2.5, torso: 1, limb: 0.6 },
               recoil: { pitch: 0.05, yaw: 0.002, recoverSec: 1.2, pattern: 3 },
               auto: false },
    rocket:  { kind: 'projectile', damage: 90, pellets: 1, fireIntervalSec: 0.9,
               mag: 4, reserve: 12, reloadSec: 2.4, switchSec: 0.6,
               range: 300, spreadRad: 0.002, spreadMoveRad: 0.004, spreadAirRad: 0.010,
               falloffStart: 300, falloffEnd: 301, falloffMin: 1,
               zoneMult: { head: 1.5, torso: 1, limb: 0.85 },
               recoil: { pitch: 0.02, yaw: 0.002, recoverSec: 0.7, pattern: 4 },
               auto: false, speed: 42, gravity: 0, radius: 0.12, lifeSec: 6,
               splash: { radius: 4.5, damage: 80 } }
  };

  function sanitizeDef(name, d) {
    d = d || {};
    var base = WEAPONS[name] || WEAPONS.rifle;
    var zm = d.zoneMult || {}, rc = d.recoil || {}, sp = d.splash || {};
    var out = {
      name: name,
      kind: d.kind === 'projectile' ? 'projectile' : 'hitscan',
      damage: num(d.damage, base.damage, 0, 10000),
      pellets: Math.round(num(d.pellets, base.pellets, 1, 64)),
      fireIntervalSec: num(d.fireIntervalSec, base.fireIntervalSec, 0.01, 10),
      mag: Math.round(num(d.mag, base.mag, 1, 1000)),
      reserve: Math.round(num(d.reserve, base.reserve, 0, 100000)),
      reloadSec: num(d.reloadSec, base.reloadSec, 0, 30),
      switchSec: num(d.switchSec, base.switchSec, 0, 10),
      range: num(d.range, base.range, 1, 5000),
      spreadRad: num(d.spreadRad, base.spreadRad, 0, 1),
      spreadMoveRad: num(d.spreadMoveRad, base.spreadMoveRad, 0, 1),
      spreadAirRad: num(d.spreadAirRad, base.spreadAirRad, 0, 1),
      falloffStart: num(d.falloffStart, base.falloffStart, 0, 5000),
      falloffEnd: num(d.falloffEnd, base.falloffEnd, 0, 5000),
      falloffMin: num(d.falloffMin, base.falloffMin, 0, 1),
      zoneMult: {
        head: num(zm.head, base.zoneMult.head, 0, 20),
        torso: num(zm.torso, base.zoneMult.torso, 0, 20),
        limb: num(zm.limb, base.zoneMult.limb, 0, 20)
      },
      recoil: {
        pitch: num(rc.pitch, base.recoil.pitch, -1, 1),
        yaw: num(rc.yaw, base.recoil.yaw, -1, 1),
        recoverSec: num(rc.recoverSec, base.recoil.recoverSec, 0.01, 10),
        pattern: Math.round(num(rc.pattern, base.recoil.pattern, 1, 64))
      },
      auto: d.auto == null ? !!base.auto : !!d.auto
    };
    if (out.falloffEnd <= out.falloffStart) out.falloffEnd = out.falloffStart + 1;
    if (out.kind === 'projectile') {
      out.speed = num(d.speed, base.speed || 40, 1, 1000);
      out.gravity = num(d.gravity, base.gravity || 0, -100, 100);
      out.radius = num(d.radius, base.radius || 0.1, 0, 5);
      out.lifeSec = num(d.lifeSec, base.lifeSec || 5, 0.1, 60);
      out.splash = {
        radius: num(sp.radius, (base.splash || {}).radius || 0, 0, 100),
        damage: num(sp.damage, (base.splash || {}).damage || 0, 0, 10000)
      };
    }
    return out;
  }

  function weapon(name, registry) {
    if (registry && registry[name]) return registry[name];
    return sanitizeDef(name, WEAPONS[name]);
  }
  // Custom registry merged over built-ins; every def sanitized/clamped
  // (server anti-cheat floor: a client-supplied def cannot exceed caps).
  function defineWeapons(extra) {
    var reg = {}, k;
    for (k in WEAPONS) reg[k] = sanitizeDef(k, WEAPONS[k]);
    if (extra) for (k in extra) reg[k] = sanitizeDef(k, extra[k]);
    return reg;
  }

  // Damage for one pellet/direct hit at distance, by zone. Integer out,
  // matching tick-core's Math.round(damage * mult) convention.
  function damageAt(def, distance, zone) {
    var d = def && def.zoneMult ? def : sanitizeDef('rifle', def);
    var dist = isNum(distance) ? Math.max(0, distance) : 0;
    var f = 1;
    if (dist > d.falloffStart) {
      var t = clamp((dist - d.falloffStart) / (d.falloffEnd - d.falloffStart), 0, 1);
      f = 1 - t * (1 - d.falloffMin);
    }
    var mult = d.zoneMult[zone] == null ? 1 : d.zoneMult[zone];
    return Math.round(d.damage * f * mult);
  }

  // ---- Loadout state ----------------------------------------------------
  // Per entity: slots {name: {ammo, reserve}}, current, timers in ticks.
  // Host calls update() each tick (reload/switch completion events),
  // tryFire()/startReload()/switchTo() from sanitized inputs only.
  function createLoadout(opts) {
    opts = opts || {};
    var registry = opts.registry || defineWeapons();
    var names = (opts.weapons && opts.weapons.length ? opts.weapons : ['rifle'])
      .filter(function (n) { return registry[n]; });
    if (!names.length) names = ['rifle'];
    var slots = {};
    names.forEach(function (n) {
      var d = registry[n];
      slots[n] = { ammo: d.mag, reserve: d.reserve };
    });
    return {
      entityId: opts.entityId == null ? null : opts.entityId,
      registry: registry, slots: slots,
      current: names.indexOf(opts.current) >= 0 ? opts.current : names[0],
      nextFireTick: 0, reloadEndTick: -1, switchEndTick: -1, pending: null,
      shotCount: 0, recoilPitch: 0, recoilYaw: 0, lastShotTick: -1e9
    };
  }

  function ticks(sec, tickRate) {
    return Math.max(0, Math.round(sec * (isNum(tickRate) && tickRate > 0 ? tickRate : 64)));
  }
  function currentDef(lo) { return lo.registry[lo.current]; }
  function busy(lo, tick) {
    return tick < lo.reloadEndTick || tick < lo.switchEndTick;
  }

  function startReload(lo, tick, tickRate) {
    var d = currentDef(lo), s = lo.slots[lo.current];
    if (!s || s.ammo >= d.mag || s.reserve <= 0 || tick < lo.reloadEndTick ||
        tick < lo.switchEndTick)
      return null;
    lo.reloadEndTick = tick + Math.max(1, ticks(d.reloadSec, tickRate));
    return { type: 'reload-start', entityId: lo.entityId, weapon: lo.current,
             tick: tick, endTick: lo.reloadEndTick };
  }

  function switchTo(lo, name, tick, tickRate) {
    if (!lo.slots[name] || name === lo.current) return null;
    var d = lo.registry[name];
    lo.pending = name;
    lo.reloadEndTick = -1; // switching cancels reload, ammo untouched
    lo.switchEndTick = tick + Math.max(1, ticks(d.switchSec, tickRate));
    return { type: 'switch-start', entityId: lo.entityId, from: lo.current,
             to: name, tick: tick, endTick: lo.switchEndTick };
  }

  // Advance timers; returns completion events (reload refills from
  // reserve, switch swaps current). Call once per tick before tryFire.
  function update(lo, tick) {
    var events = [];
    if (lo.reloadEndTick >= 0 && tick >= lo.reloadEndTick) {
      var d = currentDef(lo), s = lo.slots[lo.current];
      var take = Math.min(d.mag - s.ammo, s.reserve);
      s.ammo += take; s.reserve -= take;
      lo.reloadEndTick = -1;
      events.push({ type: 'reload-done', entityId: lo.entityId,
                    weapon: lo.current, tick: tick,
                    ammo: s.ammo, reserve: s.reserve });
    }
    if (lo.switchEndTick >= 0 && tick >= lo.switchEndTick && lo.pending) {
      lo.current = lo.pending; lo.pending = null; lo.switchEndTick = -1;
      lo.recoilPitch = 0; lo.recoilYaw = 0;
      events.push({ type: 'switch-done', entityId: lo.entityId,
                    weapon: lo.current, tick: tick });
    }
    return events;
  }

  function addAmmo(lo, name, amount) {
    var s = lo.slots[name];
    if (!s || !isNum(amount)) return null;
    s.reserve = clamp(s.reserve + Math.round(amount), 0, 100000);
    return { type: 'ammo', entityId: lo.entityId, weapon: name,
             reserve: s.reserve };
  }

  // Spread cone for current movement state. move01: 0..1 speed fraction.
  function spreadFor(def, opts) {
    opts = opts || {};
    var s = def.spreadRad +
      def.spreadMoveRad * clamp(isNum(opts.move01) ? opts.move01 : 0, 0, 1) +
      (opts.airborne ? def.spreadAirRad : 0) +
      (opts.crouched ? -def.spreadRad * 0.4 : 0);
    return Math.max(0, s);
  }

  // Deterministic pellet direction offsets (yaw/pitch deltas, radians)
  // for one shot. Uniform disc sample from hashed uniforms.
  function pelletOffsets(lo, def, spread) {
    var out = [];
    for (var i = 0; i < def.pellets; i++) {
      var key = String(lo.entityId) + ':' + lo.shotCount + ':' + i + ':' + def.name;
      var r = Math.sqrt(hash01(key)) * spread;
      var a = hash01(key + ':a') * Math.PI * 2;
      out.push({ yaw: Math.cos(a) * r, pitch: Math.sin(a) * r });
    }
    return out;
  }

  function dirFromYawPitch(yaw, pitch) {
    var cp = Math.cos(pitch);
    return { x: -Math.sin(yaw) * cp, y: Math.sin(pitch), z: -Math.cos(yaw) * cp };
  }

  // Attempt one shot. ctx: {tick, tickRate, origin, yaw, pitch,
  // move01, airborne, crouched, scene:{boxes,capsules}, visibility,
  // ignoreId}. Returns null when blocked (cooldown/reload/switch/empty
  // — empty also yields a dry-fire event via opts? no: check ammo), or
  // a shot event: hitscan pellets resolved through visibility.cast,
  // projectile pellets returned as spawn descriptors for stepProjectiles.
  function tryFire(lo, ctx) {
    ctx = ctx || {};
    var tick = isNum(ctx.tick) ? ctx.tick : 0;
    var tickRate = isNum(ctx.tickRate) && ctx.tickRate > 0 ? ctx.tickRate : 64;
    var def = currentDef(lo), slot = lo.slots[lo.current];
    if (!slot || tick < lo.nextFireTick || busy(lo, tick)) return null;
    if (slot.ammo <= 0) {
      lo.nextFireTick = tick + Math.max(1, ticks(def.fireIntervalSec, tickRate));
      return { type: 'dry-fire', entityId: lo.entityId, weapon: lo.current,
               tick: tick, ammo: 0, reserve: slot.reserve };
    }
    slot.ammo -= 1;
    lo.nextFireTick = tick + Math.max(1, ticks(def.fireIntervalSec, tickRate));
    // Recoil decays linearly toward 0 over recoverSec between shots.
    var since = (tick - lo.lastShotTick) / tickRate;
    var decay = clamp(1 - since / def.recoil.recoverSec, 0, 1);
    lo.recoilPitch *= decay; lo.recoilYaw *= decay;
    var pat = lo.shotCount % def.recoil.pattern;
    var kickYaw = def.recoil.yaw * Math.sin(pat * 2.399963); // golden angle
    lo.recoilPitch += def.recoil.pitch;
    lo.recoilYaw += kickYaw;
    lo.lastShotTick = tick;

    var spread = spreadFor(def, ctx);
    var yaw = isNum(ctx.yaw) ? ctx.yaw : 0;
    var pitch = isNum(ctx.pitch) ? ctx.pitch : 0;
    var offsets = pelletOffsets(lo, def, spread);
    var ev = { type: 'shot', entityId: lo.entityId, weapon: lo.current,
               kind: def.kind, tick: tick, shot: lo.shotCount,
               ammo: slot.ammo, reserve: slot.reserve, spread: spread,
               recoil: { pitch: lo.recoilPitch, yaw: lo.recoilYaw },
               pellets: [] };
    lo.shotCount += 1;

    var origin = validPoint(ctx.origin) ? point(ctx.origin) : null;
    offsets.forEach(function (off, i) {
      var dir = dirFromYawPitch(yaw + off.yaw, pitch + off.pitch);
      var pellet = { index: i, dir: dir, hit: null };
      if (def.kind === 'projectile') {
        pellet.projectile = {
          id: String(lo.entityId) + ':' + ev.shot + ':' + i,
          weapon: def.name, ownerId: lo.entityId,
          pos: origin, vel: { x: dir.x * def.speed, y: dir.y * def.speed,
                              z: dir.z * def.speed },
          bornTick: tick, tickRate: tickRate
        };
      } else if (origin && ctx.visibility && ctx.scene) {
        var hit = ctx.visibility.cast(origin, dir, ctx.scene,
          { maxDist: def.range, ignoreId: ctx.ignoreId == null ? lo.entityId : ctx.ignoreId });
        if (hit) {
          pellet.hit = {
            kind: hit.kind, id: hit.id == null ? null : hit.id,
            t: hit.t, point: hit.point, normal: hit.normal || null,
            zone: hit.zone || null,
            damage: hit.kind === 'capsule' ? damageAt(def, hit.t, hit.zone) : 0
          };
        }
      }
      ev.pellets.push(pellet);
    });
    return ev;
  }

  // ---- Projectiles ------------------------------------------------------
  // Host keeps the array; step once per tick. Mutates projectile pos/vel,
  // returns {alive:[...], events:[impact...]}. Impact damage events are
  // per capsule in splash radius (direct hit uses zone damage, others
  // splash falloff); LOS check optional via visibility.lineOfSight.
  function stepProjectiles(list, ctx) {
    ctx = ctx || {};
    var tickRate = isNum(ctx.tickRate) && ctx.tickRate > 0 ? ctx.tickRate : 64;
    var dt = 1 / tickRate;
    var registry = ctx.registry || defineWeapons();
    var scene = ctx.scene || { boxes: [], capsules: [] };
    var alive = [], events = [];
    (list || []).forEach(function (p) {
      var def = registry[p.weapon] || sanitizeDef(p.weapon, WEAPONS[p.weapon]);
      if (!validPoint(p.pos) || !validPoint(p.vel)) return;
      var age = (ctx.tick - p.bornTick) / tickRate;
      if (age > (def.lifeSec || 5)) {
        events.push({ type: 'projectile-expire', id: p.id, weapon: p.weapon,
                      ownerId: p.ownerId, tick: ctx.tick, pos: point(p.pos) });
        return;
      }
      p.vel.y -= (def.gravity || 0) * dt;
      var step = { x: p.vel.x * dt, y: p.vel.y * dt, z: p.vel.z * dt };
      var dist = Math.sqrt(step.x * step.x + step.y * step.y + step.z * step.z);
      var hit = null;
      if (dist > 1e-9 && ctx.visibility) {
        var dir = { x: step.x / dist, y: step.y / dist, z: step.z / dist };
        hit = ctx.visibility.cast(point(p.pos), dir, scene,
          { maxDist: dist + (def.radius || 0), ignoreId: p.ownerId });
      }
      if (!hit) {
        p.pos = { x: p.pos.x + step.x, y: p.pos.y + step.y, z: p.pos.z + step.z };
        alive.push(p);
        return;
      }
      var impact = { type: 'impact', id: p.id, weapon: p.weapon,
                     ownerId: p.ownerId, tick: ctx.tick,
                     point: hit.point, normal: hit.normal || null,
                     hitKind: hit.kind, hitId: hit.id == null ? null : hit.id,
                     zone: hit.zone || null, damage: [] };
      var splash = def.splash || { radius: 0, damage: 0 };
      (scene.capsules || []).forEach(function (c) {
        if (c.alive === false) return;
        var centre = { x: px(c.pos), y: py(c.pos) + (c.height || 1.8) / 2, z: pz(c.pos) };
        var dx = centre.x - hit.point.x, dy = centre.y - hit.point.y,
            dz = centre.z - hit.point.z;
        var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        var dmg = 0;
        if (hit.kind === 'capsule' && hit.id === c.id)
          dmg = damageAt(def, 0, hit.zone);
        else if (splash.radius > 0 && d < splash.radius)
          dmg = Math.round(splash.damage * (1 - d / splash.radius));
        if (dmg > 0 && ctx.visibility && splash.radius > 0 &&
            !(hit.kind === 'capsule' && hit.id === c.id) &&
            !ctx.visibility.lineOfSight(hit.point, centre, scene.boxes || []))
          dmg = 0; // wall between blast and target eats the splash
        if (dmg > 0)
          impact.damage.push({ targetId: c.id, damage: dmg, distance: d,
                               direct: hit.kind === 'capsule' && hit.id === c.id });
      });
      impact.damage.sort(function (a, b) {
        return String(a.targetId) < String(b.targetId) ? -1 : 1;
      });
      events.push(impact);
    });
    return { alive: alive, events: events };
  }

  // ---- Snapshot / restore (JSON-safe, registry not serialized) ---------
  function snapshotLoadout(lo) {
    var slots = {};
    Object.keys(lo.slots).sort().forEach(function (k) {
      slots[k] = { ammo: lo.slots[k].ammo, reserve: lo.slots[k].reserve };
    });
    return { entityId: lo.entityId, slots: slots, current: lo.current,
             nextFireTick: lo.nextFireTick, reloadEndTick: lo.reloadEndTick,
             switchEndTick: lo.switchEndTick, pending: lo.pending,
             shotCount: lo.shotCount, recoilPitch: lo.recoilPitch,
             recoilYaw: lo.recoilYaw, lastShotTick: lo.lastShotTick };
  }
  function restoreLoadout(snap, opts) {
    opts = opts || {};
    var lo = createLoadout({ entityId: snap.entityId,
      weapons: Object.keys(snap.slots || {}), current: snap.current,
      registry: opts.registry });
    Object.keys(snap.slots || {}).forEach(function (k) {
      if (lo.slots[k]) {
        lo.slots[k].ammo = clamp(Math.round(snap.slots[k].ammo || 0), 0, 1000);
        lo.slots[k].reserve = clamp(Math.round(snap.slots[k].reserve || 0), 0, 100000);
      }
    });
    lo.nextFireTick = snap.nextFireTick || 0;
    lo.reloadEndTick = snap.reloadEndTick == null ? -1 : snap.reloadEndTick;
    lo.switchEndTick = snap.switchEndTick == null ? -1 : snap.switchEndTick;
    lo.pending = snap.pending || null;
    lo.shotCount = snap.shotCount || 0;
    lo.recoilPitch = snap.recoilPitch || 0;
    lo.recoilYaw = snap.recoilYaw || 0;
    lo.lastShotTick = snap.lastShotTick == null ? -1e9 : snap.lastShotTick;
    return lo;
  }

  return { version: VERSION, WEAPONS: WEAPONS, weapon: weapon,
           defineWeapons: defineWeapons, damageAt: damageAt,
           createLoadout: createLoadout, currentDef: currentDef,
           startReload: startReload, switchTo: switchTo, update: update,
           addAmmo: addAmmo, spreadFor: spreadFor, tryFire: tryFire,
           stepProjectiles: stepProjectiles,
           snapshotLoadout: snapshotLoadout, restoreLoadout: restoreLoadout,
           hash01: hash01 };
});
