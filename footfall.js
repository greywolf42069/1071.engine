// SPDX-License-Identifier: MIT
// 1071.engine 0.8.0-dev — footfall (SDK module, zero dependencies)
// Surface/material step detection, stride tracking and audio cue events.
// Transport-agnostic: cues are plain JSON objects a host can send over
// WebSocket/WebRTC/loopback or keep local; no audio is played here, the
// host maps material+gain+pitch to its own samples/synth. Deterministic:
// no Math.random, no wall clock — per-step variation is a hash of
// (entityId, stepCount), so client prediction and server authority emit
// identical cues from identical movement. Occlusion integration: pass
// the visibility module (Engine1071Visibility / 1071.engine/visibility)
// to cueForListener/audibleSet for wall-muffled gain + lowpass.
// Geometry contract matches tick-core/visibility: surfaces are boxes
// [minX,minY,minZ,maxX,maxY,maxZ] with a material name; entity pos is feet.
// Classic script (Engine1071Footfall) + CJS.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine1071Footfall = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = '0.8.0-dev';
  var EPS = 1e-9;

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function px(p) { return Array.isArray(p) ? p[0] : p.x; }
  function py(p) { return Array.isArray(p) ? p[1] : p.y; }
  function pz(p) { return Array.isArray(p) ? p[2] : p.z; }
  function validPoint(p) {
    return !!p && isNum(px(p)) && isNum(py(p)) && isNum(pz(p));
  }
  function point(p) { return { x: px(p), y: py(p), z: pz(p) }; }

  // ---- Materials -------------------------------------------------------
  // gain: relative loudness 0..1 at source. pitch: base playback rate.
  // radius: hearing radius in metres at gain 1 (before occlusion).
  // stride: multiplier on stride length (soft surfaces shorten steps).
  // lowpass: suggested host filter ceiling in Hz (muffled surfaces low).
  var MATERIALS = {
    concrete: { gain: 0.80, pitch: 1.00, radius: 28, stride: 1.00, lowpass: 12000 },
    tile:     { gain: 0.85, pitch: 1.15, radius: 30, stride: 1.00, lowpass: 14000 },
    wood:     { gain: 0.75, pitch: 0.90, radius: 26, stride: 1.00, lowpass: 9000 },
    metal:    { gain: 1.00, pitch: 1.25, radius: 40, stride: 1.00, lowpass: 16000 },
    gravel:   { gain: 0.90, pitch: 0.95, radius: 32, stride: 0.92, lowpass: 10000 },
    dirt:     { gain: 0.55, pitch: 0.85, radius: 20, stride: 0.95, lowpass: 7000 },
    grass:    { gain: 0.40, pitch: 0.80, radius: 15, stride: 0.95, lowpass: 6000 },
    sand:     { gain: 0.45, pitch: 0.75, radius: 16, stride: 0.88, lowpass: 5500 },
    snow:     { gain: 0.60, pitch: 0.70, radius: 20, stride: 0.85, lowpass: 5000 },
    mud:      { gain: 0.65, pitch: 0.65, radius: 18, stride: 0.82, lowpass: 4500 },
    carpet:   { gain: 0.25, pitch: 0.85, radius: 10, stride: 1.00, lowpass: 4000 },
    water:    { gain: 0.95, pitch: 0.90, radius: 34, stride: 0.90, lowpass: 8000 },
    glass:    { gain: 0.90, pitch: 1.40, radius: 32, stride: 1.00, lowpass: 16000 }
  };
  var FALLBACK = { gain: 0.7, pitch: 1, radius: 24, stride: 1, lowpass: 10000 };

  function material(name, registry) {
    var m = (registry && registry[name]) || MATERIALS[name] || FALLBACK;
    return { name: name || 'concrete',
             gain: isNum(m.gain) ? clamp(m.gain, 0, 2) : FALLBACK.gain,
             pitch: isNum(m.pitch) && m.pitch > 0 ? m.pitch : 1,
             radius: isNum(m.radius) && m.radius > 0 ? m.radius : FALLBACK.radius,
             stride: isNum(m.stride) && m.stride > 0 ? m.stride : 1,
             lowpass: isNum(m.lowpass) && m.lowpass > 0 ? m.lowpass : FALLBACK.lowpass };
  }
  // Host-extensible registry: returns a merged copy, defaults untouched.
  function defineMaterials(extra) {
    var out = {}, k;
    for (k in MATERIALS) out[k] = MATERIALS[k];
    if (extra) for (k in extra) out[k] = extra[k];
    return out;
  }

  // ---- Surface detection ----------------------------------------------
  // surfaces: [{id?, box:[minX,minY,minZ,maxX,maxY,maxZ], material}]
  // (bare box arrays accepted, material = opts.defaultMaterial).
  // Picks the highest surface top at or below feet (+opts.tolerance,
  // default 0.35m step-up) containing x/z; ties break by id then index,
  // so stacked floors/ramps-as-steps resolve deterministically.
  // opts.maxDrop: ignore tops more than this below feet (default 1.2m,
  // i.e. airborne over a floor far below reports no surface).
  function surfaceAt(pos, surfaces, opts) {
    if (!validPoint(pos)) return null;
    opts = opts || {};
    var tol = isNum(opts.tolerance) ? opts.tolerance : 0.35;
    var maxDrop = isNum(opts.maxDrop) ? opts.maxDrop : 1.2;
    var x = px(pos), y = py(pos), z = pz(pos);
    var best = null;
    var list = surfaces || [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var box = Array.isArray(s) ? s : s && s.box;
      if (!Array.isArray(box) || box.length < 6) continue;
      if (x < box[0] || x > box[3] || z < box[2] || z > box[5]) continue;
      var top = box[4];
      if (top > y + tol || top < y - maxDrop) continue;
      var id = (!Array.isArray(s) && s.id != null) ? String(s.id) : '';
      if (!best || top > best.top + EPS ||
          (Math.abs(top - best.top) <= EPS &&
           (id < best.id || (id === best.id && i < best.index)))) {
        best = { id: id || null, index: i, top: top, box: box,
                 material: (!Array.isArray(s) && s.material) ||
                           opts.defaultMaterial || 'concrete' };
      }
    }
    if (!best) return null;
    return { id: best.id, index: best.index, top: best.top,
             material: best.material,
             drop: Math.max(0, y - best.top) };
  }

  // Deterministic 0..1 variation from (seed string, counter): FNV-1a.
  function variation(seed, n) {
    var h = 0x811c9dc5, s = String(seed) + ':' + n;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return (h % 10000) / 10000;
  }

  // ---- Stride tracker ---------------------------------------------------
  // One tracker per entity (or createBank for many). Feed it movement
  // state each tick/frame; it returns cue events (usually [] or [cue]).
  // state: {id, pos, vel?|speed?, grounded, crouch?, sprint?, tick?, time?}
  // opts: {stride (m, default 0.75), surfaces, materials,
  //        defaultMaterial, minSpeed (0.4), landMinFall (2.5 m/s),
  //        crouchGain (0.35), sprintGain (1.25), walkGain (0.7)}
  function createTracker(opts) {
    opts = opts || {};
    var baseStride = isNum(opts.stride) && opts.stride > 0 ? opts.stride : 0.75;
    var minSpeed = isNum(opts.minSpeed) ? opts.minSpeed : 0.4;
    var acc = 0, steps = 0, foot = 'left', lastPos = null,
        wasGrounded = true, fallSpeed = 0, lastTick = null;

    function makeCue(type, state, surf, speed, gainScale) {
      var mat = material(surf ? surf.material : (opts.defaultMaterial || 'concrete'),
                         opts.materials);
      var v = variation(state.id != null ? state.id : 'entity', steps);
      var gain = clamp(mat.gain * gainScale, 0, 1.5);
      return { type: type, // 'footstep' | 'land' | 'jump'
               entityId: state.id != null ? state.id : null,
               foot: type === 'footstep' ? foot : null,
               material: mat.name,
               surfaceId: surf ? surf.id : null,
               pos: point(state.pos),
               tick: isNum(state.tick) ? state.tick : null,
               time: isNum(state.time) ? state.time : null,
               step: steps,
               speed: speed,
               gain: gain,
               pitch: mat.pitch * (0.94 + v * 0.12),
               radius: mat.radius * Math.max(0.15, gain),
               lowpass: mat.lowpass };
    }

    function update(state) {
      var cues = [];
      if (!state || !validPoint(state.pos)) return cues;
      var pos = point(state.pos);
      var vel = validPoint(state.vel) ? point(state.vel) : null;
      var speed = isNum(state.speed) ? Math.abs(state.speed)
                : vel ? Math.hypot(vel.x, vel.z) : 0;
      var grounded = state.grounded !== false;
      var surf = surfaceAt(pos, opts.surfaces, opts);

      if (vel && vel.y < 0) fallSpeed = Math.max(fallSpeed, -vel.y);
      if (!wasGrounded && grounded) { // landing
        var landMin = isNum(opts.landMinFall) ? opts.landMinFall : 2.5;
        if (fallSpeed >= landMin) {
          steps++;
          cues.push(makeCue('land', state, surf, speed,
                    clamp(0.5 + fallSpeed / 12, 0.5, 1.4)));
        }
        acc = 0; fallSpeed = 0;
      } else if (wasGrounded && !grounded) { // jump / walked off ledge
        if (vel && vel.y > 1) {
          steps++;
          cues.push(makeCue('jump', state, surf, speed, 0.6));
        }
        acc = 0;
      }
      wasGrounded = grounded;

      if (grounded && lastPos) {
        var dx = pos.x - lastPos.x, dz = pos.z - lastPos.z;
        var moved = Math.hypot(dx, dz);
        // Teleport/respawn guard: a single-frame jump > 3m is not a step.
        if (moved <= 3 && speed >= minSpeed) {
          acc += moved;
          var mat = material(surf ? surf.material : opts.defaultMaterial,
                             opts.materials);
          // Longer strides at speed, shorter crouched / on soft ground.
          var stride = baseStride * mat.stride *
                       clamp(0.7 + speed / 6, 0.7, 1.6) *
                       (state.crouch ? 0.7 : 1);
          while (acc >= stride) {
            acc -= stride; steps++;
            var scale = state.crouch ? (isNum(opts.crouchGain) ? opts.crouchGain : 0.35)
                      : state.sprint ? (isNum(opts.sprintGain) ? opts.sprintGain : 1.25)
                      : speed < 2.2 ? (isNum(opts.walkGain) ? opts.walkGain : 0.7)
                      : 1;
            cues.push(makeCue('footstep', state, surf, speed, scale));
            foot = foot === 'left' ? 'right' : 'left';
          }
        } else if (speed < minSpeed) {
          acc = Math.min(acc, baseStride * 0.5); // settle, don't bank steps
        }
      }
      lastPos = pos;
      lastTick = isNum(state.tick) ? state.tick : lastTick;
      return cues;
    }

    return { update: update,
             reset: function () { acc = 0; lastPos = null; wasGrounded = true; fallSpeed = 0; },
             get steps() { return steps; },
             get foot() { return foot; } };
  }

  // Many entities, one call per tick. Trackers created lazily by id;
  // forget(id) on despawn. Cue order = input order (deterministic).
  function createBank(opts) {
    var trackers = {};
    return {
      update: function (states) {
        var cues = [];
        (states || []).forEach(function (s) {
          if (!s || s.id == null) return;
          if (!trackers[s.id]) trackers[s.id] = createTracker(opts);
          cues = cues.concat(trackers[s.id].update(s));
        });
        return cues;
      },
      forget: function (id) { delete trackers[id]; },
      get size() { return Object.keys(trackers).length; }
    };
  }

  // ---- Listener audibility (occlusion integration) ----------------------
  // listener: {id?, pos, yaw?} (eye/ear pos; yaw 0 faces -Z as tick-core).
  // boxes: occluder AABBs for visibility.occlusion. visibility: the
  // visibility module object; omit for distance-only attenuation.
  // Returns {audible, gain, pan (-1..1), lowpass, distance, occlusion}.
  function cueForListener(cue, listener, boxes, visibility, opts) {
    opts = opts || {};
    var silent = { audible: false, gain: 0, pan: 0, lowpass: 0,
                   distance: Infinity, occlusion: 0 };
    if (!cue || !validPoint(cue.pos) || !listener || !validPoint(listener.pos))
      return silent;
    if (listener.id != null && cue.entityId != null &&
        String(listener.id) === String(cue.entityId) && !opts.self)
      return silent; // own steps are a local mix decision, not a cue
    var dx = px(cue.pos) - px(listener.pos),
        dy = py(cue.pos) - py(listener.pos),
        dz = pz(cue.pos) - pz(listener.pos);
    var dist = Math.hypot(dx, dy, dz);
    var radius = isNum(cue.radius) && cue.radius > 0 ? cue.radius : 24;
    if (dist > radius) { silent.distance = dist; return silent; }
    var atten = 1 / (1 + dist * (isNum(opts.attenK) ? opts.attenK : 0.22));
    var occ = 0, lowpass = isNum(cue.lowpass) ? cue.lowpass : 10000;
    if (visibility && visibility.occlusion && boxes && boxes.length) {
      var o = visibility.occlusion(listener.pos, cue.pos, boxes, opts);
      occ = clamp(o.factor || 0, 0, 1);
      lowpass = Math.round(lowpass * (1 - occ * 0.85));
    }
    var gain = (isNum(cue.gain) ? cue.gain : 0.7) * atten * (1 - occ * 0.85);
    var pan = 0;
    if (isNum(listener.yaw) && dist > EPS) {
      // Right vector for yaw 0 = -Z is +X; pan = sin of relative bearing.
      var bearing = Math.atan2(dx, -dz);
      var rel = bearing - listener.yaw;
      pan = clamp(Math.sin(rel), -1, 1) * clamp(dist / 3, 0, 1);
    }
    var threshold = isNum(opts.threshold) ? opts.threshold : 0.01;
    return { audible: gain >= threshold, gain: gain, pan: pan,
             lowpass: lowpass, distance: dist, occlusion: occ };
  }

  // Interest management: which cues each listener should receive, with
  // per-listener mix attached. Server sends only audible cues (anti-
  // wallhack: inaudible/occluded steps never reach the client).
  // Returns [{listenerId, cue, mix}] in listener-then-cue order.
  function audibleSet(cues, listeners, boxes, visibility, opts) {
    var out = [];
    (listeners || []).forEach(function (l) {
      (cues || []).forEach(function (cue) {
        var mix = cueForListener(cue, l, boxes, visibility, opts);
        if (mix.audible)
          out.push({ listenerId: l.id != null ? l.id : null, cue: cue, mix: mix });
      });
    });
    return out;
  }

  return { version: VERSION, MATERIALS: MATERIALS,
           material: material, defineMaterials: defineMaterials,
           surfaceAt: surfaceAt, createTracker: createTracker,
           createBank: createBank, cueForListener: cueForListener,
           audibleSet: audibleSet, variation: variation };
});
