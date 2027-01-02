// SPDX-License-Identifier: MIT
// 1071.engine 0.8.0-dev — tick core (SDK module, transport-agnostic)
// Fixed-tick deterministic simulation, server authority, client prediction,
// snapshot interpolation and lag-compensation history. No rendering, no
// transport, no game rules beyond the minimal entity/weapon primitives a
// host needs to prove the netcode. Classic script (Engine1071Tick) + CJS.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine1071Tick = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = '0.8.0-dev';
  var TICK_RATES = [32, 64, 128];

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  // Deterministic RNG (mulberry32). State lives in the world so snapshots
  // and replays reproduce the exact stream. Never Math.random in sim.
  function rngNext(state) {
    state.rng = (state.rng + 0x6D2B79F5) >>> 0;
    var t = state.rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function checkTickRate(rate) {
    if (TICK_RATES.indexOf(rate) < 0)
      throw new RangeError('tickRate must be one of 32, 64, 128; got ' + rate);
    return rate;
  }

  // ---- Input commands -------------------------------------------------
  // { seq, tick, subTick (0..1 fraction inside the tick), moveX, moveZ,
  //   yaw, pitch, buttons: { fire, jump, crouch }, viewTick (float, for
  //   lag-compensated fire) }
  // sanitizeInput is the server-side anti-cheat floor: every field is
  // clamped to a legal range, non-finite values are rejected outright.
  function sanitizeInput(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!Number.isInteger(raw.seq) || raw.seq < 0) return null;
    var moveX = isNum(raw.moveX) ? clamp(raw.moveX, -1, 1) : 0;
    var moveZ = isNum(raw.moveZ) ? clamp(raw.moveZ, -1, 1) : 0;
    var mag = Math.hypot(moveX, moveZ);
    if (mag > 1) { moveX /= mag; moveZ /= mag; }
    var b = raw.buttons || {};
    return {
      seq: raw.seq,
      tick: Number.isInteger(raw.tick) ? raw.tick : 0,
      subTick: isNum(raw.subTick) ? clamp(raw.subTick, 0, 0.999999) : 0,
      moveX: moveX, moveZ: moveZ,
      yaw: isNum(raw.yaw) ? raw.yaw : 0,
      pitch: isNum(raw.pitch) ? clamp(raw.pitch, -1.55, 1.55) : 0,
      buttons: { fire: !!b.fire, jump: !!b.jump, crouch: !!b.crouch },
      viewTick: isNum(raw.viewTick) ? raw.viewTick : null
    };
  }

  // ---- World ----------------------------------------------------------
  function createWorld(opts) {
    opts = opts || {};
    var tickRate = checkTickRate(opts.tickRate == null ? 64 : opts.tickRate);
    var world = {
      version: VERSION,
      tickRate: tickRate,
      dt: 1 / tickRate,
      tick: 0,
      rng: (opts.seed == null ? 1071 : opts.seed) >>> 0,
      gravity: opts.gravity == null ? -20 : opts.gravity,
      bounds: opts.bounds || null, // [minX, maxX, minZ, maxZ] planar
      obstacles: (opts.obstacles || []).map(function (o) { return o.slice(); }),
      entities: new Map(),
      scores: {},
      weapon: Object.assign(
        { damage: 34, fireIntervalSec: 0.12, spreadRad: 0.004, range: 200 },
        opts.weapon || {}),
      respawnSec: opts.respawnSec == null ? 2 : opts.respawnSec
    };
    return world;
  }

  function spawn(world, spec) {
    if (!spec || spec.id == null) throw new TypeError('spawn requires an id');
    var e = {
      id: spec.id,
      kind: spec.kind || 'player',
      team: spec.team == null ? 0 : spec.team,
      pos: { x: spec.x || 0, y: spec.y || 0, z: spec.z || 0 },
      prevPos: { x: spec.x || 0, y: spec.y || 0, z: spec.z || 0 },
      vel: { x: 0, y: 0, z: 0 },
      yaw: spec.yaw || 0, pitch: 0,
      hp: spec.hp == null ? 100 : spec.hp,
      maxHp: spec.hp == null ? 100 : spec.hp,
      alive: true,
      radius: spec.radius == null ? 0.35 : spec.radius,
      height: spec.height == null ? 1.8 : spec.height,
      crouching: false, grounded: true,
      nextFireTick: 0, respawnTick: 0,
      spawnPoint: { x: spec.x || 0, y: spec.y || 0, z: spec.z || 0, yaw: spec.yaw || 0 }
    };
    world.entities.set(e.id, e);
    if (world.scores[e.id] == null) world.scores[e.id] = 0;
    return e;
  }

  function despawn(world, id) { return world.entities.delete(id); }

  function sortedIds(world) {
    return Array.from(world.entities.keys()).sort(function (a, b) {
      return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
    });
  }

  // Ray vs AABB (slab method). Returns entry t or Infinity.
  function rayBox(ox, oy, oz, dx, dy, dz, box) {
    var tmin = 0, tmax = Infinity, o = [ox, oy, oz], d = [dx, dy, dz];
    for (var i = 0; i < 3; i++) {
      var lo = box[i], hi = box[i + 3];
      if (Math.abs(d[i]) < 1e-12) { if (o[i] < lo || o[i] > hi) return Infinity; }
      else {
        var t1 = (lo - o[i]) / d[i], t2 = (hi - o[i]) / d[i];
        if (t1 > t2) { var tmp = t1; t1 = t2; t2 = tmp; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return Infinity;
      }
    }
    return tmin;
  }

  // Hitscan from an entity. targetPos optionally overrides entity
  // positions (lag-comp rewind). Returns an event or null.
  function resolveFire(world, shooter, cmd, targetPos) {
    var eye = shooter.crouching ? 1.1 : 1.62;
    // Sub-tick: shooter origin interpolated inside the tick.
    var f = cmd ? cmd.subTick : 0;
    var ox = shooter.prevPos.x + (shooter.pos.x - shooter.prevPos.x) * f;
    var oy = shooter.prevPos.y + (shooter.pos.y - shooter.prevPos.y) * f + eye;
    var oz = shooter.prevPos.z + (shooter.pos.z - shooter.prevPos.z) * f;
    var yaw = shooter.yaw, pitch = shooter.pitch;
    if (world.weapon.spreadRad > 0) {
      yaw += (rngNext(world) * 2 - 1) * world.weapon.spreadRad;
      pitch += (rngNext(world) * 2 - 1) * world.weapon.spreadRad;
    }
    var cp = Math.cos(pitch);
    var dx = -Math.sin(yaw) * cp, dy = Math.sin(pitch), dz = -Math.cos(yaw) * cp;
    var wallT = world.weapon.range;
    for (var i = 0; i < world.obstacles.length; i++) {
      var t = rayBox(ox, oy, oz, dx, dy, dz, world.obstacles[i]);
      if (t < wallT) wallT = t;
    }
    var best = null;
    sortedIds(world).forEach(function (id) {
      if (id === shooter.id) return;
      var e = world.entities.get(id);
      if (!e.alive) return;
      var p = (targetPos && targetPos[id]) || e.pos;
      // Capsule: vertical segment [pos+radius, pos+height-radius],
      // radius e.radius. Closest approach ray-segment vs capsule axis.
      var r = e.radius;
      var ax = p.x, ay = p.y + r, az = p.z;
      var bx = p.x, by = p.y + Math.max(r, e.height - r), bz = p.z;
      var d1x = dx * wallT, d1y = dy * wallT, d1z = dz * wallT;
      var d2x = bx - ax, d2y = by - ay, d2z = bz - az;
      var rx = ox - ax, ry = oy - ay, rz = oz - az;
      var a = d1x * d1x + d1y * d1y + d1z * d1z;
      var e2 = d2x * d2x + d2y * d2y + d2z * d2z;
      var f2 = d2x * rx + d2y * ry + d2z * rz;
      var s, tt;
      if (a <= 1e-12) { s = 0; tt = e2 > 0 ? clamp(f2 / e2, 0, 1) : 0; }
      else {
        var c2 = d1x * rx + d1y * ry + d1z * rz;
        if (e2 <= 1e-12) { tt = 0; s = clamp(-c2 / a, 0, 1); }
        else {
          var b2 = d1x * d2x + d1y * d2y + d1z * d2z;
          var denom = a * e2 - b2 * b2;
          s = denom > 1e-12 ? clamp((b2 * f2 - c2 * e2) / denom, 0, 1) : 0;
          tt = (b2 * s + f2) / e2;
          if (tt < 0) { tt = 0; s = clamp(-c2 / a, 0, 1); }
          else if (tt > 1) { tt = 1; s = clamp((b2 - c2) / a, 0, 1); }
        }
      }
      var qx = ox + d1x * s - (ax + d2x * tt);
      var qy = oy + d1y * s - (ay + d2y * tt);
      var qz = oz + d1z * s - (az + d2z * tt);
      if (qx * qx + qy * qy + qz * qz > r * r) return;
      var t = s * wallT;
      if (t < 0 || t >= wallT) return;
      if (!best || t < best.t) {
        var hitY = oy + dy * t;
        var frac = clamp((hitY - p.y) / e.height, 0, 1);
        var zone = frac > 0.85 ? 'head' : frac < 0.35 ? 'limb' : 'torso';
        best = { target: e, t: t, zone: zone,
                 point: { x: ox + dx * t, y: hitY, z: oz + dz * t } };
      }
    });
    if (!best) return { type: 'fire', shooter: shooter.id, hit: null,
                        point: { x: ox + dx * wallT, y: oy + dy * wallT, z: oz + dz * wallT } };
    var mult = best.zone === 'head' ? 3 : best.zone === 'limb' ? 0.75 : 1;
    var damage = Math.round(world.weapon.damage * mult);
    best.target.hp -= damage;
    var ev = { type: 'damage', shooter: shooter.id, target: best.target.id,
               zone: best.zone, damage: damage, point: best.point, killed: false };
    if (best.target.hp <= 0 && best.target.alive) {
      best.target.alive = false; best.target.hp = 0;
      best.target.respawnTick = world.tick + Math.round(world.respawnSec * world.tickRate);
      world.scores[shooter.id] = (world.scores[shooter.id] || 0) + 1;
      ev.killed = true;
    }
    return ev;
  }

  // One fixed tick. inputs: { entityId: rawCommand }. opts.targetPosFor:
  // optional fn(shooterId, cmd) -> { entityId: {x,y,z} } for lag comp.
  // Deterministic: sorted entity order, seeded RNG, no wall clock.
  function stepWorld(world, inputs, opts) {
    opts = opts || {};
    inputs = inputs || {};
    var events = [];
    var ids = sortedIds(world);
    var cmds = {};
    ids.forEach(function (id) {
      var e = world.entities.get(id);
      e.prevPos = { x: e.pos.x, y: e.pos.y, z: e.pos.z };
      cmds[id] = inputs[id] ? sanitizeInput(inputs[id]) : null;
      if (!e.alive && world.tick >= e.respawnTick) {
        e.alive = true; e.hp = e.maxHp;
        e.pos = { x: e.spawnPoint.x, y: e.spawnPoint.y, z: e.spawnPoint.z };
        e.prevPos = { x: e.pos.x, y: e.pos.y, z: e.pos.z };
        e.vel = { x: 0, y: 0, z: 0 }; e.yaw = e.spawnPoint.yaw;
        events.push({ type: 'respawn', id: id });
      }
    });

    ids.forEach(function (id) {
      var e = world.entities.get(id), cmd = cmds[id];
      if (!e.alive) return;
      if (cmd) {
        e.yaw = cmd.yaw; e.pitch = cmd.pitch;
        e.crouching = cmd.buttons.crouch;
      }
      var speed = e.crouching ? 2.8 : 5.5;
      var wishX = 0, wishZ = 0;
      if (cmd && (cmd.moveX || cmd.moveZ)) {
        var fx = -Math.sin(e.yaw), fz = -Math.cos(e.yaw);   // forward, yaw 0 = -Z
        var rx = Math.cos(e.yaw), rz = -Math.sin(e.yaw);    // right
        wishX = (fx * cmd.moveZ + rx * cmd.moveX) * speed;
        wishZ = (fz * cmd.moveZ + rz * cmd.moveX) * speed;
      }
      var accel = e.grounded ? 40 : 8;
      var dvx = wishX - e.vel.x, dvz = wishZ - e.vel.z;
      var dv = Math.hypot(dvx, dvz), maxDv = accel * world.dt;
      if (dv > maxDv && dv > 0) { dvx *= maxDv / dv; dvz *= maxDv / dv; }
      e.vel.x += dvx; e.vel.z += dvz;
      if (cmd && cmd.buttons.jump && e.grounded && !e.crouching) {
        e.vel.y = 7; e.grounded = false;
      }
      e.vel.y += world.gravity * world.dt;
      e.pos.x += e.vel.x * world.dt;
      e.pos.y += e.vel.y * world.dt;
      e.pos.z += e.vel.z * world.dt;
      if (e.pos.y <= 0) { e.pos.y = 0; e.vel.y = 0; e.grounded = true; }
      else e.grounded = false;
      if (world.bounds) {
        e.pos.x = clamp(e.pos.x, world.bounds[0] + e.radius, world.bounds[1] - e.radius);
        e.pos.z = clamp(e.pos.z, world.bounds[2] + e.radius, world.bounds[3] - e.radius);
      }
      // Planar AABB slide: push out along smallest penetration axis.
      for (var i = 0; i < world.obstacles.length; i++) {
        var b = world.obstacles[i];
        if (e.pos.y >= b[4] || e.pos.y + e.height <= b[1]) continue;
        var minX = b[0] - e.radius, maxX = b[3] + e.radius;
        var minZ = b[2] - e.radius, maxZ = b[5] + e.radius;
        if (e.pos.x <= minX || e.pos.x >= maxX || e.pos.z <= minZ || e.pos.z >= maxZ) continue;
        var push = [
          { d: e.pos.x - minX, axis: 'x', to: minX }, { d: maxX - e.pos.x, axis: 'x', to: maxX },
          { d: e.pos.z - minZ, axis: 'z', to: minZ }, { d: maxZ - e.pos.z, axis: 'z', to: maxZ }
        ].sort(function (a, c) { return a.d - c.d; })[0];
        e.pos[push.axis] = push.to;
      }
    });

    // Fire events ordered by sub-tick timestamp, then entity id.
    var shooters = ids.filter(function (id) {
      var c = cmds[id], e = world.entities.get(id);
      return c && c.buttons.fire && e.alive && world.tick >= e.nextFireTick;
    }).sort(function (a, b) {
      return (cmds[a].subTick - cmds[b].subTick) ||
             (String(a) < String(b) ? -1 : 1);
    });
    shooters.forEach(function (id) {
      var e = world.entities.get(id);
      e.nextFireTick = world.tick + Math.max(1, Math.round(world.weapon.fireIntervalSec * world.tickRate));
      var targetPos = opts.targetPosFor ? opts.targetPosFor(id, cmds[id]) : null;
      events.push(resolveFire(world, e, cmds[id], targetPos));
    });

    world.tick++;
    return events;
  }

  // ---- Snapshot / restore / hash --------------------------------------
  function snapshot(world) {
    return {
      tick: world.tick, tickRate: world.tickRate, rng: world.rng,
      scores: Object.assign({}, world.scores),
      entities: sortedIds(world).map(function (id) {
        var e = world.entities.get(id);
        return { id: e.id, kind: e.kind, team: e.team,
          pos: { x: e.pos.x, y: e.pos.y, z: e.pos.z },
          vel: { x: e.vel.x, y: e.vel.y, z: e.vel.z },
          yaw: e.yaw, pitch: e.pitch, hp: e.hp, maxHp: e.maxHp,
          alive: e.alive, radius: e.radius, height: e.height,
          crouching: e.crouching, grounded: e.grounded,
          nextFireTick: e.nextFireTick, respawnTick: e.respawnTick,
          spawnPoint: Object.assign({}, e.spawnPoint) };
      })
    };
  }

  function restore(world, snap) {
    world.tick = snap.tick; world.rng = snap.rng >>> 0;
    world.scores = Object.assign({}, snap.scores);
    world.entities = new Map();
    snap.entities.forEach(function (s) {
      var e = spawn(world, { id: s.id, kind: s.kind, team: s.team,
        x: s.pos.x, y: s.pos.y, z: s.pos.z, yaw: s.yaw, hp: s.maxHp,
        radius: s.radius, height: s.height });
      e.vel = { x: s.vel.x, y: s.vel.y, z: s.vel.z };
      e.pitch = s.pitch; e.hp = s.hp; e.alive = s.alive;
      e.crouching = s.crouching; e.grounded = s.grounded;
      e.nextFireTick = s.nextFireTick; e.respawnTick = s.respawnTick;
      e.spawnPoint = Object.assign({}, s.spawnPoint);
      e.prevPos = { x: s.pos.x, y: s.pos.y, z: s.pos.z };
    });
    return world;
  }

  function hashState(world) {
    var parts = [world.tick, world.rng];
    sortedIds(world).forEach(function (id) {
      var e = world.entities.get(id);
      parts.push(id, e.hp, e.alive ? 1 : 0,
        e.pos.x.toFixed(6), e.pos.y.toFixed(6), e.pos.z.toFixed(6),
        e.vel.x.toFixed(6), e.vel.y.toFixed(6), e.vel.z.toFixed(6),
        e.yaw.toFixed(6), world.scores[id] || 0);
    });
    var s = parts.join('|'), h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  // ---- Server (transport-agnostic) ------------------------------------
  // Host feeds inputs via receiveInput and wall time via advance(); the
  // server emits plain-object snapshots the host serializes however it
  // likes (WebSocket, WebRTC, loopback). Clients send inputs only.
  function createServer(opts) {
    opts = opts || {};
    var world = createWorld(opts);
    var maxRewindMs = opts.maxRewindMs == null ? 200 : opts.maxRewindMs;
    var historySec = opts.historySec == null ? 1 : opts.historySec;
    var server = {
      world: world, tickRate: world.tickRate,
      clients: new Map(), // id -> { queue: Map seq->cmd, lastSeq, ackSeq }
      history: [],        // [{ tick, pos: { id: {x,y,z} } }]
      accumulatorMs: 0,
      stats: { inputsAccepted: 0, inputsDropped: 0, rewindsClamped: 0 }
    };

    server.addClient = function (id, spawnSpec) {
      spawn(world, Object.assign({ id: id }, spawnSpec || {}));
      server.clients.set(id, { queue: new Map(), lastSeq: -1, ackSeq: -1 });
      return id;
    };
    server.removeClient = function (id) {
      despawn(world, id); return server.clients.delete(id);
    };

    server.receiveInput = function (id, raw) {
      var client = server.clients.get(id);
      var cmd = sanitizeInput(raw);
      if (!client || !cmd || cmd.seq <= client.lastSeq || client.queue.has(cmd.seq)) {
        server.stats.inputsDropped++; return false;
      }
      client.lastSeq = cmd.seq;
      client.queue.set(cmd.seq, cmd);
      server.stats.inputsAccepted++;
      return true;
    };

    function recordHistory() {
      var pos = {};
      world.entities.forEach(function (e, id) {
        pos[id] = { x: e.pos.x, y: e.pos.y, z: e.pos.z };
      });
      server.history.push({ tick: world.tick, pos: pos });
      var cap = Math.ceil(historySec * world.tickRate) + 1;
      while (server.history.length > cap) server.history.shift();
    }
    recordHistory();

    // Positions at a fractional tick, clamped to the rewind window.
    server.sampleHistory = function (tickFloat) {
      var latest = world.tick;
      var minTick = latest - (maxRewindMs / 1000) * world.tickRate;
      var t = tickFloat;
      if (t < minTick) { t = minTick; server.stats.rewindsClamped++; }
      if (t > latest) t = latest;
      var h = server.history;
      if (!h.length) return {};
      if (t <= h[0].tick) return h[0].pos;
      for (var i = 1; i < h.length; i++) {
        if (h[i].tick >= t) {
          var a = h[i - 1], b = h[i];
          var f = b.tick === a.tick ? 0 : (t - a.tick) / (b.tick - a.tick);
          var out = {};
          Object.keys(b.pos).forEach(function (id) {
            var pa = a.pos[id] || b.pos[id], pb = b.pos[id];
            out[id] = { x: pa.x + (pb.x - pa.x) * f,
                        y: pa.y + (pb.y - pa.y) * f,
                        z: pa.z + (pb.z - pa.z) * f };
          });
          return out;
        }
      }
      return h[h.length - 1].pos;
    };

    server.stepOnce = function () {
      var inputs = {};
      server.clients.forEach(function (client, id) {
        // Consume the oldest queued command for this tick.
        var seqs = Array.from(client.queue.keys()).sort(function (a, b) { return a - b; });
        if (seqs.length) {
          inputs[id] = client.queue.get(seqs[0]);
          client.queue.delete(seqs[0]);
          client.ackSeq = seqs[0];
        }
      });
      var events = stepWorld(world, inputs, {
        targetPosFor: function (shooterId, cmd) {
          return cmd.viewTick == null ? null : server.sampleHistory(cmd.viewTick);
        }
      });
      recordHistory();
      return events;
    };

    // Accumulator decoupled from render. Returns snapshots to broadcast.
    server.advance = function (elapsedMs, maxSteps) {
      server.accumulatorMs += clamp(elapsedMs, 0, 250);
      var stepMs = 1000 / world.tickRate;
      var steps = 0, allEvents = [];
      maxSteps = maxSteps == null ? 8 : maxSteps;
      while (server.accumulatorMs >= stepMs && steps < maxSteps) {
        allEvents = allEvents.concat(server.stepOnce());
        server.accumulatorMs -= stepMs; steps++;
      }
      if (steps === maxSteps) server.accumulatorMs = 0; // drop backlog, no spiral
      return { steps: steps, events: allEvents, snapshot: server.makeSnapshot() };
    };

    server.makeSnapshot = function () {
      var snap = snapshot(world);
      snap.acks = {};
      server.clients.forEach(function (client, id) { snap.acks[id] = client.ackSeq; });
      return snap;
    };
    return server;
  }

  // ---- Client prediction + reconciliation -----------------------------
  function createPredictor(opts) {
    opts = opts || {};
    var world = createWorld(opts);
    var predictor = {
      world: world, entityId: opts.entityId,
      pending: [], lastAck: -1, lastError: 0
    };
    predictor.reset = function (snap) {
      restore(world, snap); predictor.pending = [];
      predictor.lastAck = snap.acks && snap.acks[predictor.entityId] != null
        ? snap.acks[predictor.entityId] : -1;
    };
    predictor.predict = function (rawCmd) {
      var cmd = sanitizeInput(rawCmd);
      if (!cmd) return null;
      predictor.pending.push(cmd);
      var inputs = {}; inputs[predictor.entityId] = cmd;
      return stepWorld(world, inputs);
    };
    // Correct to authoritative snapshot, replay unacked inputs.
    // Returns { error (metres, pre-correction), replayed }.
    predictor.reconcile = function (snap) {
      var ack = snap.acks && snap.acks[predictor.entityId] != null
        ? snap.acks[predictor.entityId] : predictor.lastAck;
      var local = world.entities.get(predictor.entityId);
      var auth = null;
      snap.entities.forEach(function (e) { if (e.id === predictor.entityId) auth = e; });
      var error = (local && auth)
        ? Math.hypot(local.pos.x - auth.pos.x, local.pos.y - auth.pos.y,
                     local.pos.z - auth.pos.z)
        : 0;
      predictor.lastError = error;
      predictor.lastAck = ack;
      restore(world, snap);
      predictor.pending = predictor.pending.filter(function (c) { return c.seq > ack; });
      var replayed = 0;
      predictor.pending.forEach(function (cmd) {
        var inputs = {}; inputs[predictor.entityId] = cmd;
        stepWorld(world, inputs); replayed++;
      });
      return { error: error, replayed: replayed };
    };
    return predictor;
  }

  // ---- Snapshot interpolation (remote entities) -----------------------
  function createInterpolator(opts) {
    opts = opts || {};
    var tickRate = checkTickRate(opts.tickRate == null ? 64 : opts.tickRate);
    var delayTicks = (opts.delayMs == null ? 100 : opts.delayMs) / 1000 * tickRate;
    var maxExtrapolateTicks = (opts.maxExtrapolateMs == null ? 100 : opts.maxExtrapolateMs) / 1000 * tickRate;
    var buffer = [];
    var interp = { buffer: buffer, delayTicks: delayTicks };
    interp.push = function (snap) {
      if (buffer.length && snap.tick <= buffer[buffer.length - 1].tick) return false;
      buffer.push(snap);
      while (buffer.length > tickRate * 2) buffer.shift();
      return true;
    };
    // Sample at fractional tick; default = latest - delay.
    interp.sample = function (tickFloat) {
      if (!buffer.length) return null;
      var latest = buffer[buffer.length - 1];
      var t = tickFloat == null ? latest.tick - delayTicks : tickFloat;
      if (t <= buffer[0].tick) return frame(buffer[0], buffer[0], 0);
      if (t >= latest.tick) {
        var prev = buffer.length > 1 ? buffer[buffer.length - 2] : latest;
        var span = Math.max(1, latest.tick - prev.tick);
        var f = 1 + Math.min(t - latest.tick, maxExtrapolateTicks) / span;
        return frame(prev, latest, f); // extrapolate, capped then frozen
      }
      for (var i = 1; i < buffer.length; i++) {
        if (buffer[i].tick >= t) {
          var a = buffer[i - 1], b = buffer[i];
          return frame(a, b, (t - a.tick) / Math.max(1, b.tick - a.tick));
        }
      }
      return frame(latest, latest, 0);
    };
    function frame(a, b, f) {
      var byId = {};
      a.entities.forEach(function (e) { byId[e.id] = e; });
      var out = { tick: a.tick + (b.tick - a.tick) * f, entities: {} };
      b.entities.forEach(function (e) {
        var p = byId[e.id] || e;
        var dyaw = e.yaw - p.yaw;
        while (dyaw > Math.PI) dyaw -= Math.PI * 2;
        while (dyaw < -Math.PI) dyaw += Math.PI * 2;
        out.entities[e.id] = {
          id: e.id, hp: e.hp, alive: e.alive, team: e.team,
          pos: { x: p.pos.x + (e.pos.x - p.pos.x) * f,
                 y: p.pos.y + (e.pos.y - p.pos.y) * f,
                 z: p.pos.z + (e.pos.z - p.pos.z) * f },
          yaw: p.yaw + dyaw * f, pitch: p.pitch + (e.pitch - p.pitch) * f
        };
      });
      return out;
    }
    return interp;
  }

  // ---- Loopback transport (proof harness / tests) ---------------------
  // In-memory message pair with fixed latency in pump() calls. Stands in
  // for WebSocket/WebRTC; the SDK never sees the difference.
  function createLoopback(opts) {
    opts = opts || {};
    var latency = opts.latencyPumps || 0;
    var queues = [[], []], handlers = [null, null], now = 0;
    function endpoint(me) {
      return {
        send: function (msg) { queues[1 - me].push({ at: now + latency, msg: msg }); },
        onMessage: function (fn) { handlers[me] = fn; }
      };
    }
    return {
      a: endpoint(0), b: endpoint(1),
      pump: function () {
        now++;
        for (var side = 0; side < 2; side++) {
          var due = queues[side].filter(function (q) { return q.at <= now; });
          queues[side] = queues[side].filter(function (q) { return q.at > now; });
          due.forEach(function (q) { if (handlers[side]) handlers[side](q.msg); });
        }
      }
    };
  }

  return {
    version: VERSION, TICK_RATES: TICK_RATES,
    sanitizeInput: sanitizeInput,
    createWorld: createWorld, spawn: spawn, despawn: despawn,
    stepWorld: stepWorld, snapshot: snapshot, restore: restore,
    hashState: hashState,
    createServer: createServer, createPredictor: createPredictor,
    createInterpolator: createInterpolator, createLoopback: createLoopback
  };
});
