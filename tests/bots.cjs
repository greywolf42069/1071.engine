// 1071.engine 0.8 bots/nav tests. Run: node tests/bots.cjs
'use strict';
const assert = require('node:assert');
const B = require('../bots.js');
const V = require('../visibility.js');
const T = require('../tick-core.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~= ${b}`);

// Arena: bounds [-5,-5]..[5,5] (x,z), wall x in [-0.5,0.5], z in [-5,2]
// leaves a gap at z > 2.
const WALL = [-0.5, 0, -5, 0.5, 3, 2];
const nav = B.buildNavGrid({ bounds: [-5, -5, 5, 5], cellSize: 1, boxes: [WALL], radius: 0.35 });

check('grid rasterizes obstacle + clearance inflation', () => {
  assert.strictEqual(nav.cols, 10); assert.strictEqual(nav.rows, 10);
  assert.strictEqual(B.isWalkable(nav, { x: 0, z: 0 }), false);      // in wall
  assert.strictEqual(B.isWalkable(nav, { x: -3.5, z: 0 }), true);    // open
  // Cell centred x=-1.5 spans [-2,-1]; inflated wall starts at -0.85,
  // so it stays free, while cell [-1,0] is eaten by clearance.
  assert.strictEqual(B.isWalkable(nav, { x: -1.5, z: 0 }), true);
  assert.strictEqual(B.isWalkable(nav, { x: -0.5, z: 0 }), false);
  const noClear = B.buildNavGrid({ bounds: [-5, -5, 5, 5], cellSize: 1, boxes: [WALL], radius: 0 });
  assert.ok(noClear.blockedCount < nav.blockedCount);
  // Low step (top 0.4 <= stepHeight) and overhead lintel do not block.
  const steps = B.buildNavGrid({ bounds: [-5, -5, 5, 5], cellSize: 1, radius: 0,
    boxes: [[-1, 0, -1, 1, 0.4, 1], [-1, 2.2, 2, 1, 3, 4]] });
  assert.strictEqual(B.isWalkable(steps, { x: 0, z: 0 }), true);
  assert.strictEqual(B.isWalkable(steps, { x: 0, z: 3 }), true);
});

check('world<->cell conversions roundtrip', () => {
  const c = B.worldToCell(nav, { x: -3.5, z: 4.5 });
  assert.deepStrictEqual(c, { cx: 1, cz: 9 });
  const w = B.cellToWorld(nav, c.cx, c.cz);
  near(w.x, -3.5); near(w.z, 4.5);
  assert.deepStrictEqual(B.worldToCell(nav, w), c);
  assert.strictEqual(B.worldToCell(nav, { x: 99, z: 0 }), null);
});

check('A* straight path compresses to the goal', () => {
  const open = B.buildNavGrid({ bounds: [-5, -5, 5, 5], cellSize: 1, boxes: [], radius: 0.35 });
  const path = B.findPath(open, { x: -4.5, z: -4.5 }, { x: 4.5, z: -4.5 });
  assert.strictEqual(path.length, 1);
  near(path[0].x, 4.5); near(path[0].z, -4.5);
  near(B.pathLength(path, { x: -4.5, z: -4.5 }), 9);
});

check('A* around wall: longer than direct, walkable, through the gap', () => {
  const from = { x: -3.5, z: -0.5 }, to = { x: 3.5, z: -0.5 };
  const path = B.findPath(nav, from, to);
  assert.ok(path && path.length >= 2);
  assert.ok(B.pathLength(path, from) > 7, 'detour beats straight line');
  for (const wp of path) assert.ok(B.isWalkable(nav, wp), `waypoint ${wp.x},${wp.z} walkable`);
  assert.ok(path.some(wp => wp.z > 2), 'route uses the z>2 gap');
  near(path[path.length - 1].x, 3.5); near(path[path.length - 1].z, -0.5);
});

check('A* never cuts corners diagonally', () => {
  // Centre cell blocked; diagonal (0,0)->(1,1)->(2,2) would clip it.
  const g = B.buildNavGrid({ bounds: [0, 0, 3, 3], cellSize: 1, radius: 0,
    boxes: [[1, 0, 1, 2, 3, 2]] });
  const path = B.findPath(g, { x: 0.5, z: 0.5 }, { x: 2.5, z: 2.5 }, { compress: false });
  assert.ok(path);
  let prev = { cx: 0, cz: 0 };
  for (const wp of path) {
    const c = B.worldToCell(g, wp);
    const dx = c.cx - prev.cx, dz = c.cz - prev.cz;
    assert.ok(Math.abs(dx) <= 1 && Math.abs(dz) <= 1);
    if (dx !== 0 && dz !== 0) {
      assert.ok(B.isWalkableCell(g, prev.cx + dx, prev.cz), 'ortho x neighbour free');
      assert.ok(B.isWalkableCell(g, prev.cx, prev.cz + dz), 'ortho z neighbour free');
    }
    prev = c;
  }
  assert.ok(B.pathLength(path, { x: 0.5, z: 0.5 }) > Math.hypot(2, 2));
});

check('unreachable goal -> null; goal inside obstacle snaps walkable', () => {
  const sealed = B.buildNavGrid({ bounds: [-5, -5, 5, 5], cellSize: 1, radius: 0.35,
    boxes: [[-0.5, 0, -5, 0.5, 3, 5]] }); // wall spans full depth
  assert.strictEqual(B.findPath(sealed, { x: -3.5, z: 0 }, { x: 3.5, z: 0 }), null);
  const snapped = B.nearestWalkable(nav, { x: 0, z: 0 }); // inside WALL
  assert.ok(snapped && B.isWalkable(nav, snapped));
  const path = B.findPath(nav, { x: -3.5, z: -0.5 }, { x: 0, z: 0 });
  assert.ok(path);
  const last = path[path.length - 1];
  assert.ok(B.isWalkable(nav, last) && !(last.x === 0 && last.z === 0));
});

check('LOS smoothing reduces waypoints, stays walkable', () => {
  const from = { x: -3.5, z: -0.5 }, to = { x: 3.5, z: -0.5 };
  const raw = B.findPath(nav, from, to, { compress: false });
  const smooth = B.findPath(nav, from, to,
    { visibility: V, boxes: [WALL], smooth: true });
  assert.ok(smooth.length < raw.length, `${smooth.length} < ${raw.length}`);
  for (const wp of smooth) assert.ok(B.isWalkable(nav, wp));
  assert.ok(B.pathLength(smooth, from) <= B.pathLength(raw, from) + 1e-9);
});

check('waypoint graph: LOS edges only, path goes around', () => {
  const pts = [{ x: -3, z: 0 }, { x: 3, z: 0 }, { x: 0, z: 4 }, { x: -3, z: 4 }, { x: 3, z: 4 }];
  const graph = B.buildWaypointGraph(pts, { boxes: [WALL], visibility: V });
  const direct = graph.edges[0].some(e => e.to === 1);
  assert.strictEqual(direct, false); // wall blocks -3,0 -> 3,0
  const route = B.findGraphPath(graph, 0, 1);
  assert.ok(route && route.path.length >= 3 && route.cost > 6);
  assert.strictEqual(B.findGraphPath(graph, 0, 99), null);
});

check('skill presets monotonic; numeric skill interpolates; clamps hold', () => {
  const r = B.skillParams('rookie'), e = B.skillParams('elite');
  assert.ok(e.reactionTicks < r.reactionTicks);
  assert.ok(e.aimErrorRad < r.aimErrorRad);
  assert.ok(e.turnRateRadPerTick > r.turnRateRadPerTick);
  assert.ok(e.burstPauseTicks < r.burstPauseTicks);
  assert.ok(e.memoryTicks > r.memoryTicks);
  const mid = B.skillParams(0.5);
  assert.ok(mid.reactionTicks < r.reactionTicks && mid.reactionTicks > e.reactionTicks);
  const clamped = B.skillParams('elite', { fovDeg: 9999, aggression: -3, reactionMs: 250 });
  assert.strictEqual(clamped.fovDeg, 360);
  assert.strictEqual(clamped.aggression, 0);
  assert.strictEqual(clamped.reactionTicks, 16); // 250ms @64tps
});

const SELF = { id: 'bot0', pos: { x: 0, y: 0, z: 0 }, yaw: 0, hp: 100, alive: true, team: 1 };
function enemy(id, x, z, extra) {
  return Object.assign({ id, pos: { x, y: 0, z }, team: 2, alive: true, hp: 100, height: 1.8 }, extra || {});
}

check('acquire ignores teammate, dead, behind-wall, behind-FOV', () => {
  const bot = B.createBot({ id: 'bot0', skill: 'veteran', seed: 7, team: 1 });
  const boxes = [[-1, 0, -6, 1, 3, -5]]; // wall ahead centre
  const entities = [
    enemy('mate', 0, -3, { team: 1 }),          // teammate, nearest
    enemy('corpse', 1, -3, { alive: false }),   // dead
    enemy('hidden', 0, -9),                      // behind wall
    enemy('behind', 0, 8),                       // outside FOV cone
    enemy('visible', 4, -8)                      // the one real target
  ];
  B.update(bot, { self: SELF, entities, boxes, visibility: V }, 0);
  assert.strictEqual(bot.targetId, 'visible');
  // Without visibility injected: distance+FOV only (documented fallback).
  const blind = B.createBot({ id: 'bot0', skill: 'veteran', seed: 7, team: 1 });
  B.update(blind, { self: SELF, entities, boxes }, 0);
  assert.strictEqual(blind.targetId, 'hidden');
});

check('reaction delay: no fire, then fire; burst pause pattern', () => {
  const bot = B.createBot({ id: 'bot0', skill: 'elite', seed: 3, team: 1 });
  const per = { self: SELF, entities: [enemy('e', 0, -6)], boxes: [], visibility: V };
  const fires = [];
  for (let t = 0; t < 90; t++) fires.push(B.update(bot, per, t).buttons.fire);
  const first = fires.indexOf(true);
  assert.ok(first >= bot.params.reactionTicks, `first fire at ${first}`);
  assert.ok(fires.slice(0, bot.params.reactionTicks).every(f => !f));
  // A burst run, then a pause gap, then fire again.
  let run = 0, maxRun = 0, gap = 0, maxGapAfterRun = 0, seenRun = false;
  for (const f of fires) {
    if (f) { if (seenRun && gap > 0) maxGapAfterRun = Math.max(maxGapAfterRun, gap); gap = 0; run++; maxRun = Math.max(maxRun, run); }
    else { if (run > 0) seenRun = true; run = 0; if (seenRun) gap++; }
  }
  assert.ok(maxRun >= 2 && maxRun <= bot.params.burstTicks, `burst run ${maxRun}`);
  assert.ok(maxGapAfterRun >= bot.params.burstPauseTicks - 1, `pause ${maxGapAfterRun}`);
  assert.ok(fires.lastIndexOf(true) > first + maxRun, 'fires again after pause');
});

check('aim converges yaw toward target within turn-rate limit', () => {
  const bot = B.createBot({ id: 'bot0', skill: 'rookie', seed: 5, team: 1 });
  // Target on bearing yaw = -1 (forward for -1 is (sin1, -cos1)).
  const target = enemy('e', Math.sin(1) * 10, -Math.cos(1) * 10);
  const per = { self: SELF, entities: [target], boxes: [], visibility: V };
  let cmd;
  for (let t = 0; t < 40; t++) cmd = B.update(bot, per, t);
  assert.ok(Math.abs(cmd.yaw - -1) < 0.06, `yaw ${cmd.yaw} -> -1`);
});

check('strafe flips on period and on notifyDamage', () => {
  const bot = B.createBot({ id: 'bot0', skill: 'elite', seed: 9, team: 1,
    params: { strafePeriodTicks: 5 } });
  const per = { self: SELF, entities: [enemy('e', 0, -6)], boxes: [], visibility: V };
  const signs = new Set();
  for (let t = 0; t < 60; t++) {
    const cmd = B.update(bot, per, t);
    if (Math.abs(cmd.moveX) > 0.1) signs.add(Math.sign(cmd.moveX));
  }
  assert.deepStrictEqual([...signs].sort(), [-1, 1]);
  const before = bot.strafeDir;
  B.notifyDamage(bot, 100, { x: 5, y: 0, z: -5 }, 'e');
  assert.strictEqual(bot.strafeDir, -before);
});

check('path following: move vector heads for the goal', () => {
  const open = B.buildNavGrid({ bounds: [-5, -5, 5, 5], cellSize: 1, boxes: [], radius: 0.35 });
  const bot = B.createBot({ id: 'bot0', skill: 'regular', seed: 2, team: 1 });
  const self = { id: 'bot0', pos: { x: -3.5, y: 0, z: 0 }, yaw: 0, hp: 100, alive: true };
  const cmd = B.update(bot, { self, entities: [], boxes: [], nav: open,
    goal: { id: 'g', pos: { x: 3.5, y: 0, z: 0 } }, visibility: V }, 0);
  // Convert command move back to world using its yaw.
  const fx = -Math.sin(cmd.yaw), fz = -Math.cos(cmd.yaw);
  const rx = Math.cos(cmd.yaw), rz = -Math.sin(cmd.yaw);
  const wx = fx * cmd.moveZ + rx * cmd.moveX;
  const wz = fz * cmd.moveZ + rz * cmd.moveX;
  assert.ok(wx > 0.7 && Math.abs(wz) < 0.3, `world move ${wx},${wz}`);
  assert.strictEqual(bot.state, 'seek');
  // Around-wall goal produces a multi-waypoint path through the gap.
  const bot2 = B.createBot({ id: 'bot0', skill: 'regular', seed: 2, team: 1 });
  B.update(bot2, { self: { id: 'bot0', pos: { x: -3.5, y: 0, z: -0.5 }, yaw: 0, hp: 100, alive: true },
    entities: [], boxes: [WALL], nav, goal: { id: 'g', pos: { x: 3.5, y: 0, z: -0.5 } },
    visibility: V }, 0);
  assert.ok(bot2.path && bot2.path.length >= 2 && bot2.path.some(wp => wp.z > 2));
});

check('stuck detection triggers jump + repath', () => {
  const open = B.buildNavGrid({ bounds: [-5, -5, 5, 5], cellSize: 1, boxes: [], radius: 0.35 });
  const bot = B.createBot({ id: 'bot0', skill: 'regular', seed: 4, team: 1,
    params: { stuckWindowTicks: 10 } });
  const self = { id: 'bot0', pos: { x: -3.5, y: 0, z: 0 }, yaw: 0, hp: 100, alive: true };
  let jumped = false;
  for (let t = 0; t < 16; t++) {
    const cmd = B.update(bot, { self, entities: [], boxes: [], nav: open,
      goal: { id: 'g', pos: { x: 3.5, y: 0, z: 0 } } }, t); // pos never moves
    if (cmd.buttons.jump) jumped = true;
  }
  assert.ok(jumped && bot.stuckCount >= 1 && bot.repathCount >= 2);
});

check('commands pass tick-core sanitizeInput; dead = neutral', () => {
  const bot = B.createBot({ id: 'bot0', skill: 'veteran', seed: 11, team: 1 });
  const per = { self: SELF, entities: [enemy('e', 2, -7)], boxes: [], visibility: V };
  for (let t = 0; t < 30; t++) {
    const cmd = B.update(bot, per, t);
    const clean = T.sanitizeInput(cmd);
    assert.ok(clean, 'sanitize accepts');
    assert.strictEqual(clean.seq, t);
    assert.ok(Math.hypot(clean.moveX, clean.moveZ) <= 1 + 1e-9);
  }
  const dead = B.update(bot, { self: Object.assign({}, SELF, { alive: false, hp: 0 }),
    entities: [enemy('e', 2, -7)] }, 30);
  assert.deepStrictEqual([dead.moveX, dead.moveZ, dead.buttons.fire], [0, 0, false]);
  assert.ok(T.sanitizeInput(dead));
});

check('lost target: hunts last known, does not fire', () => {
  const bot = B.createBot({ id: 'bot0', skill: 'elite', seed: 6, team: 1 });
  const seen = { self: SELF, entities: [enemy('e', 0, -8)], boxes: [], visibility: V };
  for (let t = 0; t < 20; t++) B.update(bot, seen, t);
  assert.strictEqual(bot.targetId, 'e');
  const gone = { self: SELF, entities: [], boxes: [], visibility: V };
  const cmd = B.update(bot, gone, 20);
  assert.strictEqual(bot.state, 'hunt');
  assert.strictEqual(cmd.buttons.fire, false);
  assert.ok(Math.hypot(cmd.moveX, cmd.moveZ) > 0.1, 'moves toward last known');
});

check('snapshot/restore: JSON roundtrip, identical continuation', () => {
  const per = { self: SELF, entities: [enemy('e', 3, -8)], boxes: [], visibility: V };
  const bot = B.createBot({ id: 'bot0', skill: 'veteran', seed: 13, team: 1 });
  for (let t = 0; t < 25; t++) B.update(bot, per, t);
  const restored = B.restoreBot(JSON.parse(JSON.stringify(B.snapshotBot(bot))));
  const a = [], b = [];
  for (let t = 25; t < 55; t++) { a.push(B.update(bot, per, t)); b.push(B.update(restored, per, t)); }
  assert.deepStrictEqual(b, a);
});

check('determinism: same seed identical, different seed diverges', () => {
  function run(seed) {
    const bot = B.createBot({ id: 'bot0', skill: 'regular', seed, team: 1 });
    const cmds = [];
    for (let t = 0; t < 80; t++) {
      const e = enemy('e', Math.sin(t / 9) * 4, -8 + Math.cos(t / 13) * 2);
      cmds.push(B.update(bot, { self: SELF, entities: [e], boxes: [], visibility: V }, t));
    }
    return JSON.stringify(cmds);
  }
  assert.strictEqual(run(42), run(42));
  assert.notStrictEqual(run(42), run(43));
});

check('team updateMany: sorted ids, shared perception, sanitized', () => {
  const team = B.createBotTeam({ count: 3, skill: 'regular', seed: 21, team: 1,
    idPrefix: 'bot', nav, boxes: [WALL], visibility: V });
  const entities = [
    { id: 'bot0', pos: { x: -3.5, y: 0, z: -0.5 }, yaw: 0, team: 1, alive: true, hp: 100 },
    { id: 'bot1', pos: { x: -3.5, y: 0, z: 3.5 }, yaw: 0, team: 1, alive: true, hp: 100 },
    { id: 'bot2', pos: { x: 3.5, y: 0, z: 3.5 }, yaw: 0, team: 1, alive: true, hp: 100 },
    enemy('prey', 3.5, -0.5)
  ];
  const cmds = B.updateMany(team, { entities, goal: { id: 'g', pos: { x: 3.5, y: 0, z: -0.5 } } }, 0);
  assert.deepStrictEqual(Object.keys(cmds), ['bot0', 'bot1', 'bot2']);
  for (const id of Object.keys(cmds)) assert.ok(T.sanitizeInput(cmds[id]));
  // Idle wander with a nav grid still produces movement.
  const lone = B.createBot({ id: 'w', skill: 'rookie', seed: 8 });
  const cmd = B.update(lone, { self: SELF, entities: [], boxes: [WALL], nav }, 0);
  assert.ok(Math.hypot(cmd.moveX, cmd.moveZ) > 0.1);
});

console.log(`bots: ${passed}/${passed} checks passed`);
