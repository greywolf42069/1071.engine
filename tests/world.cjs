'use strict';
const assert = require('assert');
const W = require('../world.js');
const Tick = require('../tick-core.js');
const Vis = require('../visibility.js');
const Foot = require('../footfall.js');
const Match = require('../match.js');
const Bots = require('../bots.js');
let n = 0;
function check(name, fn) { fn(); n++; console.log('ok', name); }

check('greybox arena validates clean', () => {
  const r = W.validateMap(W.greyboxArena());
  assert.strictEqual(r.ok, true, r.errors.join(';'));
  assert.deepStrictEqual(r.warnings, []);
  const s = W.stats(r.map);
  assert.strictEqual(s.brushes, 9); assert.strictEqual(s.spawns, 5);
  assert.strictEqual(s.size.x, 48);
});
check('serialize/parse roundtrip byte-identical', () => {
  const a = W.serializeMap(W.greyboxArena());
  const p = W.parseMap(a);
  assert.strictEqual(p.ok, true);
  assert.strictEqual(W.serializeMap(p.map), a);
  assert.strictEqual(W.parseMap('{junk').ok, false);
  assert.strictEqual(W.parseMap('{junk').map, null);
});
check('hash order-independent, content-sensitive', () => {
  const m = W.greyboxArena();
  const shuffled = JSON.parse(W.serializeMap(m));
  shuffled.brushes.reverse(); shuffled.spawns.reverse();
  assert.strictEqual(W.hashMap(shuffled), W.hashMap(m));
  const moved = W.cloneMap(m); moved.spawns[0].pos.x += 1;
  assert.notStrictEqual(W.hashMap(moved), W.hashMap(m));
  assert.ok(/^[0-9a-f]{8}$/.test(W.hashMap(m)));
});
check('junk normalized with errors, never throws', () => {
  const r = W.normalizeMap({ format: 'nope', formatVersion: 99,
    brushes: [{ id: 'x', box: [0, 0, 0, 0, 1, 1] }, 'junk', null],
    spawns: [{ pos: 'here' }], pickups: [{ kind: 'gold', pos: [0, 0, 0] }] });
  assert.ok(r.errors.length >= 5);
  assert.strictEqual(r.map.brushes.length, 0);
  assert.strictEqual(W.validateMap(null).ok, false);
  assert.ok(W.createMap(null).bounds.max.x > 0);
});
check('box forms: array, min/max, inverted corners', () => {
  const m = W.createMap({ bounds: [10, 5, 10, -10, 0, -10], brushes: [
    { id: 'a', box: { min: [2, 2, 2], max: [0, 0, 0] } },
    { id: 'b', min: { x: 3, y: 0, z: 3 }, max: { x: 5, y: 2, z: 5 } }] });
  assert.strictEqual(m.bounds.min.x, -10);
  assert.deepStrictEqual(m.brushes[0].box.min, { x: 0, y: 0, z: 0 });
  assert.strictEqual(m.brushes[1].box.max.y, 2);
});
check('duplicate ids dropped + reported', () => {
  const r = W.normalizeMap({ bounds: [-5, 0, -5, 5, 5, 5], spawns: [
    { id: 's', pos: [0, 0, 0] }, { id: 's', pos: [1, 0, 1] }] });
  assert.strictEqual(r.map.spawns.length, 1);
  assert.ok(r.errors.some(e => /duplicate/.test(e)));
});
check('caps enforced (wire DoS floor)', () => {
  const many = Array.from({ length: W.LIMITS.spawns + 50 },
    (_, i) => ({ id: 's' + i, pos: [0, 0, 0] }));
  const r = W.normalizeMap({ bounds: [-5, 0, -5, 5, 5, 5], spawns: many });
  assert.strictEqual(r.map.spawns.length, W.LIMITS.spawns);
  assert.ok(r.errors.some(e => /over limit/.test(e)));
});
check('coords clamped + rounded, ids/tags sanitized', () => {
  const m = W.createMap({ bounds: [-5, 0, -5, 5, 5, 5], spawns: [
    { id: 'a b/c!', pos: [1e9, 0.123456, 0], tags: ['x', 'x', 'y z'] }] });
  assert.strictEqual(m.spawns[0].pos.x, W.LIMITS.coord);
  assert.strictEqual(m.spawns[0].pos.y, 0.1235);
  assert.ok(!/[\s/!]/.test(m.spawns[0].id));
  assert.deepStrictEqual(m.spawns[0].tags, ['x', 'y-z']);
});
check('warnings: one-team + outside bounds', () => {
  const r = W.validateMap({ bounds: [-5, 0, -5, 5, 5, 5], spawns: [
    { id: 'a', pos: [0, 0, 0], team: 0 },
    { id: 'b', pos: [99, 0, 0], team: 0 }] });
  assert.strictEqual(r.ok, true);
  assert.ok(r.warnings.some(w => /one team/.test(w)));
  assert.ok(r.warnings.some(w => /outside bounds: b/.test(w)));
});
check('teleport trigger needs target', () => {
  const bad = W.normalizeMap({ bounds: [-5, 0, -5, 5, 5, 5], triggers: [
    { id: 't', kind: 'teleport', box: [0, 0, 0, 1, 2, 1] }] });
  assert.strictEqual(bad.map.triggers.length, 0);
  const good = W.createMap({ bounds: [-5, 0, -5, 5, 5, 5], triggers: [
    { id: 't', kind: 'teleport', box: [0, 0, 0, 1, 2, 1], target: [3, 0, 3] }] });
  assert.deepStrictEqual(good.triggers[0].target, { x: 3, y: 0, z: 3 });
});
check('builder add/remove, dup + junk rejected', () => {
  const m = W.greyboxArena();
  assert.ok(W.addBrush(m, { id: 'new', box: [0, 0, 14, 2, 2, 16] }));
  assert.strictEqual(W.addBrush(m, { id: 'new', box: [0, 0, 14, 2, 2, 16] }), null);
  assert.strictEqual(W.addSpawn(m, { id: 'bad' }), null);
  assert.strictEqual(W.removeById(m, 'new'), 'brushes');
  assert.strictEqual(W.removeById(m, 'nope'), null);
  assert.strictEqual(W.validateMap(m).ok, true);
});
check('compile shapes: tick bounds/obstacles/gravity', () => {
  const c = W.compileMap(W.greyboxArena());
  assert.deepStrictEqual(c.tick.bounds, [-24, 24, -24, 24]);
  assert.strictEqual(c.tick.obstacles.length, 9);
  assert.ok(c.tick.obstacles.every(o => o.length === 6));
  assert.strictEqual(c.hash, W.hashMap(W.greyboxArena()));
});
check('compile feeds tick-core world + spawn', () => {
  const c = W.compileMap(W.greyboxArena());
  const world = Tick.createWorld({ tickRate: 64, seed: 7,
    bounds: c.tick.bounds, obstacles: c.tick.obstacles,
    gravity: c.tick.gravity });
  const sp = c.spawnPoints[0];
  Tick.spawn(world, { id: 'p1', x: sp.pos.x, y: sp.pos.y, z: sp.pos.z,
    yaw: sp.yaw, team: sp.team });
  for (let t = 0; t < 64; t++) Tick.stepWorld(world, {});
  assert.ok(Tick.hashState(world));
});
check('compile feeds visibility cast + LOS', () => {
  const c = W.compileMap(W.greyboxArena());
  const hit = Vis.cast({ x: 0, y: 1.5, z: -10 }, { x: 0, y: 0, z: 1 },
    { boxes: c.boxes, capsules: [] });
  assert.ok(hit && hit.id === 'mid-block', JSON.stringify(hit));
  assert.strictEqual(Vis.lineOfSight({ x: -18, y: 1.5, z: -18 },
    { x: 18, y: 1.5, z: 18 }, c.boxes), false);
});
check('compile feeds footfall surfaces/materials', () => {
  const c = W.compileMap(W.greyboxArena());
  const onStep = Foot.surfaceAt({ x: -8, y: 1, z: 8 }, c.surfaces);
  assert.strictEqual(onStep.id, 'ramp-step');
  assert.strictEqual(onStep.material, 'wood');
  const onFloor = Foot.surfaceAt({ x: -14, y: 0, z: 0 }, c.surfaces);
  assert.strictEqual(onFloor.material, 'concrete');
});
check('compile feeds match spawnPoints (any-team universal)', () => {
  const c = W.compileMap(W.greyboxArena());
  const ffa = c.spawnPoints.find(s => s.id === 'spawn-ffa');
  assert.strictEqual('team' in ffa, false);
  const m = Match.createMatch({ mode: 'team', spawnPoints: c.spawnPoints });
  Match.join(m, 'p1', { team: 1 });
  const pick = Match.pickSpawn(m, m.players.p1, 0);
  assert.ok(pick && pick.pos);
  assert.ok(Math.abs(pick.pos.x) === 18 || pick.pos.z === 16);
});
check('compile feeds bots nav grid + path', () => {
  const c = W.compileMap(W.greyboxArena());
  const nav = Bots.buildNavGrid({ bounds: c.nav.bounds, boxes: c.nav.boxes,
    cellSize: 1, radius: 0.4, floorY: 0 });
  const path = Bots.findPath(nav, { x: -18, y: 0, z: -18 },
    { x: 18, y: 0, z: 18 });
  assert.ok(path && path.length >= 2);
  assert.strictEqual(c.pickups.length, 4);
  assert.ok(c.pickups.every(p => p.pos && p.kind));
});
check('queries: brushesAt/triggersAt/spawnsForTeam', () => {
  const m = W.greyboxArena();
  assert.ok(W.brushesAt(m, [0, 1, 0]).some(b => b.id === 'mid-block'));
  assert.deepStrictEqual(W.brushesAt(m, 'junk'), []);
  assert.strictEqual(W.triggersAt(m, [0, 1, 0], 'objective').length, 1);
  assert.strictEqual(W.triggersAt(m, [10, 0.2, 10], 'damage').length, 1);
  assert.strictEqual(W.spawnsForTeam(m, 0).length, 3); // 2 team + ffa
  assert.strictEqual(W.spawnsForTeam(m).length, 5);
});
check('non-solid brush excluded from compile, kept in map', () => {
  const m = W.greyboxArena();
  W.addBrush(m, { id: 'ghost', box: [0, 0, 14, 2, 2, 16], solid: false });
  const c = W.compileMap(m);
  assert.strictEqual(c.tick.obstacles.length, 9);
  assert.strictEqual(c.map.brushes.length, 10);
});
check('determinism: 200 normalize+hash identical', () => {
  const text = W.serializeMap(W.greyboxArena(), { pretty: true });
  const h = W.hashMap(W.parseMap(text).map);
  for (let i = 0; i < 200; i++)
    assert.strictEqual(W.hashMap(W.parseMap(text).map), h);
});

console.log('world: ' + n + '/' + n + ' PASS');
