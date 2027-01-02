// 1071.engine 0.8 tick core tests. Run: node tests/tick.cjs
'use strict';
const assert = require('node:assert');
const T = require('../tick-core.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
function cmd(seq, over) {
  return Object.assign({ seq, tick: seq, subTick: 0.5, moveX: 0, moveZ: 0,
    yaw: 0, pitch: 0, buttons: {} }, over || {});
}

// Tick rates
check('tickRate 32/64/128 accepted, others rejected', () => {
  for (const r of [32, 64, 128]) assert.strictEqual(T.createWorld({ tickRate: r }).tickRate, r);
  assert.throws(() => T.createWorld({ tickRate: 60 }), RangeError);
  assert.throws(() => T.createInterpolator({ tickRate: 20 }), RangeError);
});

// Input sanitization (anti-cheat floor)
check('sanitizeInput clamps and rejects', () => {
  const c = T.sanitizeInput(cmd(1, { moveX: 9, moveZ: 9, pitch: 99, subTick: 7 }));
  assert.ok(Math.hypot(c.moveX, c.moveZ) <= 1.000001);
  assert.strictEqual(c.pitch, 1.55);
  assert.ok(c.subTick < 1);
  assert.strictEqual(T.sanitizeInput(null), null);
  assert.strictEqual(T.sanitizeInput({ seq: -1 }), null);
  assert.strictEqual(T.sanitizeInput({ seq: 1.5 }), null);
});

// Determinism: same seed + input log -> same hash, every tick rate
for (const rate of [32, 64, 128]) {
  check(`determinism at ${rate} tick (600 ticks, fire+jump+strafe)`, () => {
    const run = (seed) => {
      const w = T.createWorld({ tickRate: rate, seed, bounds: [-20, 20, -20, 20],
        obstacles: [[-1, 0, -6, 1, 3, -5]] });
      T.spawn(w, { id: 'a', x: 0, z: 0, yaw: 0 });
      T.spawn(w, { id: 'b', x: 3, z: -10, yaw: Math.PI });
      for (let i = 0; i < 600; i++) {
        T.stepWorld(w, {
          a: cmd(i, { moveZ: 1, moveX: Math.sin(i / 20), yaw: Math.sin(i / 50) * 0.4,
                      buttons: { fire: i % 9 === 0, jump: i % 90 === 0 } }),
          b: cmd(i, { moveX: Math.cos(i / 15), yaw: Math.PI + Math.cos(i / 40) * 0.3,
                      buttons: { fire: i % 11 === 0 } })
        });
      }
      return T.hashState(w);
    };
    assert.strictEqual(run(42), run(42));
    assert.notStrictEqual(run(42), run(43)); // spread stream differs
  });
}

// Snapshot/restore + JSON roundtrip
check('snapshot/restore hash-equal, JSON-safe', () => {
  const w = T.createWorld({ seed: 7 });
  T.spawn(w, { id: 'a', x: 1, z: 2 });
  for (let i = 0; i < 50; i++) T.stepWorld(w, { a: cmd(i, { moveZ: 1 }) });
  const snap = JSON.parse(JSON.stringify(T.snapshot(w)));
  const w2 = T.createWorld({ seed: 999 });
  T.restore(w2, snap);
  assert.strictEqual(T.hashState(w2), T.hashState(w));
});

// Server accumulator + input dedupe/ack
check('server accumulator steps fixed ticks, dedupes inputs, acks', () => {
  const s = T.createServer({ tickRate: 64 });
  s.addClient('a', { x: 0, z: 0 });
  assert.strictEqual(s.receiveInput('a', cmd(0, { moveZ: 1 })), true);
  assert.strictEqual(s.receiveInput('a', cmd(0, { moveZ: 1 })), false); // dupe seq
  assert.strictEqual(s.receiveInput('a', { seq: 'x' }), false);
  const r1 = s.advance(1000 / 64);           // exactly one tick
  assert.strictEqual(r1.steps, 1);
  assert.strictEqual(r1.snapshot.acks.a, 0);
  const r2 = s.advance(1000);                // stall: capped, no spiral
  assert.ok(r2.steps <= 8);
  assert.strictEqual(s.stats.inputsDropped, 2);
});

// Fire rate clamp server-side
check('fire rate clamped by weapon interval', () => {
  const s = T.createServer({ tickRate: 64, weapon: { damage: 10, fireIntervalSec: 0.25, spreadRad: 0 } });
  s.addClient('a', { x: 0, z: 0, yaw: 0 });
  s.addClient('b', { x: 0, z: -10, yaw: Math.PI });
  let shots = 0;
  for (let i = 0; i < 64; i++) {           // fire held for 1 second
    s.receiveInput('a', cmd(i, { buttons: { fire: true } }));
    shots += s.stepOnce().filter(e => e.type === 'damage' || e.type === 'fire').length;
  }
  assert.strictEqual(shots, 4);             // 1s / 0.25s, not 64
});

// Prediction + reconciliation
check('prediction error measured, replay converges to server', () => {
  const server = T.createServer({ tickRate: 64, bounds: [-20, 20, -20, 20] });
  server.addClient('a', { x: 0, z: 0, yaw: 0 });
  const pred = T.createPredictor({ tickRate: 64, entityId: 'a', bounds: [-20, 20, -20, 20] });
  pred.reset(server.makeSnapshot());
  // Client predicts 30 ticks forward; server only receives first 10
  // (packet loss / latency), then a snapshot arrives.
  for (let i = 0; i < 30; i++) {
    const c = cmd(i, { moveZ: 1 });
    pred.predict(c);
    if (i < 10) server.receiveInput('a', c);
  }
  for (let i = 0; i < 10; i++) server.stepOnce();
  const r = pred.reconcile(server.makeSnapshot());
  assert.strictEqual(r.replayed, 20);
  assert.ok(r.error > 0.5, 'error should reflect 20 unacked ticks, got ' + r.error);
  // Remaining inputs reach server; after full ack, states match exactly.
  for (let i = 10; i < 30; i++) server.receiveInput('a', cmd(i, { moveZ: 1 }));
  for (let i = 0; i < 20; i++) server.stepOnce();
  const r2 = pred.reconcile(server.makeSnapshot());
  assert.strictEqual(r2.replayed, 0);
  const local = pred.world.entities.get('a'), auth = server.world.entities.get('a');
  assert.ok(Math.abs(local.pos.z - auth.pos.z) < 1e-9);
});

// Interpolation midpoint + extrapolation cap/freeze
check('interpolation lerps, extrapolation capped then frozen', () => {
  const w = T.createWorld({ tickRate: 64 });
  T.spawn(w, { id: 'a', x: 0, z: 0 });
  const interp = T.createInterpolator({ tickRate: 64, delayMs: 100, maxExtrapolateMs: 100 });
  interp.push(T.snapshot(w));                       // tick 0, x=0
  w.entities.get('a').pos.x = 10; w.tick = 10;
  interp.push(T.snapshot(w));                       // tick 10, x=10
  assert.strictEqual(interp.sample(5).entities.a.pos.x, 5);
  assert.strictEqual(interp.sample(0).entities.a.pos.x, 0);
  const cap = interp.sample(10 + 6.4).entities.a.pos.x;   // +100ms cap
  const beyond = interp.sample(1000).entities.a.pos.x;    // frozen at cap
  assert.ok(cap > 10 && cap < 17, 'extrapolated ' + cap);
  assert.ok(Math.abs(beyond - cap) < 1e-9);
  assert.strictEqual(interp.push(T.snapshot(w)), false); // stale tick rejected
});

// Lag compensation: rewind hits where target was, clamp enforced
check('lag-comp rewind hits past position, clamp at 200ms', () => {
  const s = T.createServer({ tickRate: 64, maxRewindMs: 200,
    weapon: { damage: 50, fireIntervalSec: 0.1, spreadRad: 0 } });
  s.addClient('shooter', { x: 0, z: 0, yaw: 0 });          // faces -Z
  s.addClient('target', { x: 0, z: -10, yaw: 0 });
  // Target strafes right (+X) for 1 second; shooter idle.
  for (let i = 0; i < 64; i++) {
    s.receiveInput('target', cmd(i, { moveX: 1, yaw: 0 }));
    s.stepOnce();
  }
  const targetNow = s.world.entities.get('target').pos.x;
  assert.ok(targetNow > 3, 'target moved, x=' + targetNow);
  // Shooter fires with view from tick 0 (target dead ahead then).
  // 64 ticks ago > 200ms clamp, so rewind stops at tick 64-12.8=51.2,
  // where target is already well right: clamped shot must MISS.
  s.receiveInput('shooter', cmd(0, { buttons: { fire: true }, viewTick: 0 }));
  let ev = s.stepOnce().find(e => e.type === 'damage' || e.type === 'fire');
  assert.strictEqual(ev.type, 'fire');
  assert.strictEqual(ev.hit, null);
  assert.ok(s.stats.rewindsClamped >= 1);
  // Fresh server: fire with viewTick inside the window at a moment the
  // target was in the crosshair -> hit, even though it has since moved.
  const s2 = T.createServer({ tickRate: 64, maxRewindMs: 200,
    weapon: { damage: 50, fireIntervalSec: 0.1, spreadRad: 0 } });
  s2.addClient('shooter', { x: 0, z: 0, yaw: 0 });
  s2.addClient('target', { x: -0.8, z: -10, yaw: 0 });
  for (let i = 0; i < 20; i++) {  // target crosses the crosshair ~tick 13
    s2.receiveInput('target', cmd(i, { moveX: 1, yaw: 0 }));
    s2.stepOnce();
  }
  assert.ok(s2.world.entities.get('target').pos.x > 0.5, 'target past crosshair');
  s2.receiveInput('shooter', cmd(0, { buttons: { fire: true }, viewTick: 13 }));
  ev = s2.stepOnce().find(e => e.type === 'damage' || e.type === 'fire');
  assert.strictEqual(ev.type, 'damage');
  assert.strictEqual(ev.target, 'target');
});

// Death / respawn / score primitives
check('lethal damage scores, respawns after timer', () => {
  const w = T.createWorld({ tickRate: 64, respawnSec: 1,
    weapon: { damage: 100, fireIntervalSec: 0.1, spreadRad: 0 } });
  T.spawn(w, { id: 'a', x: 0, z: 0, yaw: 0 });
  T.spawn(w, { id: 'b', x: 0, z: -5, yaw: Math.PI });
  const ev = T.stepWorld(w, { a: cmd(0, { buttons: { fire: true } }) });
  assert.ok(ev.some(e => e.type === 'damage' && e.killed));
  assert.strictEqual(w.scores.a, 1);
  assert.strictEqual(w.entities.get('b').alive, false);
  for (let i = 0; i < 70; i++) T.stepWorld(w, {});
  assert.strictEqual(w.entities.get('b').alive, true);
  assert.strictEqual(w.entities.get('b').hp, 100);
});

// Loopback transport latency
check('loopback transport delivers after latency pumps', () => {
  const link = T.createLoopback({ latencyPumps: 3 });
  const got = [];
  link.b.onMessage(m => got.push(m));
  link.a.send({ type: 'input', seq: 1 });
  link.pump(); link.pump();
  assert.strictEqual(got.length, 0);
  link.pump(); link.pump();
  assert.strictEqual(got.length, 1);
});

// Sub-tick fire ordering
check('sub-tick timestamps order fire events inside a tick', () => {
  const w = T.createWorld({ tickRate: 64, weapon: { damage: 1, fireIntervalSec: 0.1, spreadRad: 0 } });
  T.spawn(w, { id: 'a', x: 0, z: 0, yaw: 0 });
  T.spawn(w, { id: 'b', x: 5, z: 0, yaw: 0 });
  const ev = T.stepWorld(w, {
    a: cmd(0, { subTick: 0.9, buttons: { fire: true } }),
    b: cmd(0, { subTick: 0.1, buttons: { fire: true } })
  }).filter(e => e.type === 'fire' || e.type === 'damage');
  assert.strictEqual(ev[0].shooter, 'b'); // earlier sub-tick first
  assert.strictEqual(ev[1].shooter, 'a');
});

console.log(`\ntick core: ${passed} checks passed`);
