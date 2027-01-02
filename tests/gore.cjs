'use strict';
const assert = require('assert');
const G = require('../gore.js');
let n = 0;
function check(name, fn) { fn(); n++; console.log('ok', name); }
const hit = (over) => Object.assign({ targetId: 'p2', attackerId: 'p1', damage: 34, zone: 'torso',
  point: { x: 1, y: 1.25, z: -3 }, dir: { x: 0, y: 0, z: -1 }, tick: 100, weapon: 'rifle' }, over || {});

check('sanitize clamps junk, rejects no-target', () => {
  assert.strictEqual(G.sanitizeDamage(null), null);
  assert.strictEqual(G.sanitizeDamage({ damage: 5 }), null);
  const d = G.sanitizeDamage(hit({ damage: 1e9, zone: 'eye', dir: { x: 0, y: 0, z: -5 } }));
  assert.strictEqual(d.damage, 10000); assert.strictEqual(d.zone, 'torso');
  assert.ok(Math.abs(d.dir.z + 1) < 1e-9);
});
check('off emits nothing, sim untouched', () => {
  const g = G.createGore({ intensity: 'off' });
  assert.deepStrictEqual(G.onDamage(g, hit({ lethal: true, overkill: 99 })), []);
  assert.strictEqual(g.particles.length + g.corpses.length, 0);
});
check('full without mature confirmation clamps to reduced', () => {
  const g = G.createGore({ intensity: 'full' });
  assert.strictEqual(G.effectiveIntensity(g), 'reduced');
  assert.strictEqual(G.setIntensity(g, 'full', { matureConfirmed: true }), 'full');
  assert.strictEqual(G.setIntensity(g, 'bogus'), 'full');
});
check('spray+wound events, zone scaling', () => {
  const g = G.createGore({ intensity: 'full', matureConfirmed: true });
  const torso = G.onDamage(g, hit());
  const head = G.onDamage(g, hit({ zone: 'head', tick: 101 }));
  assert.strictEqual(torso[0].type, 'spray'); assert.strictEqual(torso[1].type, 'wound');
  assert.ok(head[0].count > torso[0].count);
  assert.ok(g.particles.length > 0);
  assert.strictEqual(G.woundsFor(g, 'p2').length, 2);
});
check('reduced is a third of full', () => {
  const full = G.createGore({ intensity: 'full', matureConfirmed: true });
  const red = G.createGore({ intensity: 'reduced' });
  const a = G.onDamage(full, hit(), { simulate: false })[0].count;
  const b = G.onDamage(red, hit(), { simulate: false })[0].count;
  assert.strictEqual(b, Math.ceil(a / 3));
});
check('determinism: same event, same particles', () => {
  const run = () => { const g = G.createGore({ intensity: 'full', matureConfirmed: true });
    G.onDamage(g, hit({ lethal: true })); for (let t = 101; t < 140; t++) G.step(g, t);
    return JSON.stringify(G.snapshot(g)); };
  assert.strictEqual(run(), run());
});
check('particle pool cap + dropped counted', () => {
  const g = G.createGore({ intensity: 'full', matureConfirmed: true, maxParticles: 10 });
  G.onDamage(g, hit({ damage: 500, zone: 'head' }));
  assert.strictEqual(g.particles.length, 10); assert.ok(g.stats.dropped > 0);
});
check('budget scales cap down under load', () => {
  const g = G.createGore({ maxParticles: 600 });
  assert.ok(G.setBudget(g, 33.4) < 600);
  assert.strictEqual(G.setBudget(g, 0), g.maxParticles);
});
check('particles fall, land, expire', () => {
  const g = G.createGore({ intensity: 'full', matureConfirmed: true });
  G.onDamage(g, hit());
  for (let t = 101; t < 400; t++) G.step(g, t);
  assert.strictEqual(g.particles.length, 0);
});
check('decal pool evicts oldest, fades, expires', () => {
  const g = G.createGore({ maxDecals: 3, decalTtlSec: 1 });
  for (let i = 0; i < 5; i++) G.addDecal(g, { point: { x: i, y: 0, z: 0 }, tick: 0 });
  assert.strictEqual(g.decals.length, 3); assert.strictEqual(g.decals[0].point.x, 2);
  assert.ok(G.decalOpacityAt(g, g.decals[0], 60) < G.decalOpacityAt(g, g.decals[0], 0));
  G.step(g, 100); assert.strictEqual(g.decals.length, 0);
});
check('wound cap + clearEntity on respawn', () => {
  const g = G.createGore({ maxWoundsPerEntity: 2 });
  for (let i = 0; i < 4; i++) G.onDamage(g, hit({ tick: 100 + i }));
  assert.strictEqual(G.woundsFor(g, 'p2').length, 2);
  G.onDamage(g, hit({ tick: 200, lethal: true }));
  assert.strictEqual(g.corpses.length, 1);
  G.clearEntity(g, 'p2');
  assert.strictEqual(G.woundsFor(g, 'p2').length, 0); assert.strictEqual(g.corpses.length, 0);
});
check('lethal -> ragdoll, bones hold, floor rest', () => {
  const g = G.createGore({ intensity: 'full', matureConfirmed: true });
  const ev = G.onDamage(g, hit({ lethal: true, damage: 80 }));
  const rag = ev.find(e => e.type === 'ragdoll'); assert.ok(rag);
  for (let t = 101; t < 400; t++) G.step(g, t);
  const c = g.corpses[0]; assert.ok(c);
  for (const name of G.JOINTS) assert.ok(c.joints[name].y >= g.floorY + 0.04, name);
  for (const b of c.bones) {
    const a = c.joints[b.a], d = c.joints[b.b];
    const dist = Math.hypot(a.x - d.x, a.y - d.y, a.z - d.z);
    assert.ok(Math.abs(dist - b.len) < 0.15, b.a + '-' + b.b + ' ' + dist + ' vs ' + b.len);
  }
});
check('corpse cap + expiry event', () => {
  const g = G.createGore({ maxCorpses: 1, corpseTtlSec: 0.5 });
  G.onDamage(g, hit({ targetId: 'a', lethal: true }));
  G.onDamage(g, hit({ targetId: 'b', lethal: true, tick: 101 }));
  assert.strictEqual(g.corpses.length, 1); assert.strictEqual(g.corpses[0].targetId, 'b');
  const ev = G.step(g, 200);
  assert.ok(ev.some(e => e.type === 'corpse-expired' && e.targetId === 'b'));
});
check('dismember only full + head/limb + overkill', () => {
  const full = G.createGore({ intensity: 'full', matureConfirmed: true });
  assert.ok(G.onDamage(full, hit({ zone: 'head', lethal: true, overkill: 60 })).some(e => e.type === 'dismember' && e.part === 'head'));
  assert.ok(!G.onDamage(full, hit({ zone: 'torso', lethal: true, overkill: 60, tick: 102 })).some(e => e.type === 'dismember'));
  assert.ok(!G.onDamage(full, hit({ zone: 'limb', lethal: true, overkill: 5, damage: 30, tick: 103 })).some(e => e.type === 'dismember'));
  const red = G.createGore({ intensity: 'reduced', matureConfirmed: true });
  assert.ok(!G.onDamage(red, hit({ zone: 'head', lethal: true, overkill: 60 })).some(e => e.type === 'dismember'));
});
check('server emit-only: simulate:false leaves pools empty', () => {
  const g = G.createGore({ intensity: 'full', matureConfirmed: true });
  const ev = G.onDamage(g, hit({ lethal: true, zone: 'head', overkill: 80 }), { simulate: false });
  assert.ok(ev.length >= 3);
  assert.strictEqual(g.particles.length + g.corpses.length + g.decals.length, 0);
  assert.strictEqual(G.woundsFor(g, 'p2').length, 0);
  // events are wire-safe JSON
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ev)), ev);
});
check('snapshot/restore roundtrip + caps enforced', () => {
  const g = G.createGore({ intensity: 'full', matureConfirmed: true, maxDecals: 2 });
  G.onDamage(g, hit({ lethal: true })); G.addDecal(g, { point: { x: 0, y: 0, z: 0 }, tick: 100 });
  const snap = G.snapshot(g);
  const g2 = G.createGore({ maxDecals: 1 });
  G.restore(g2, JSON.parse(JSON.stringify(snap)));
  assert.strictEqual(g2.corpses.length, 1); assert.ok(g2.decals.length <= 1);
  assert.strictEqual(G.effectiveIntensity(g2), 'full');
  for (let t = 101; t < 160; t++) { G.step(g, t); G.step(g2, t); }
  assert.strictEqual(JSON.stringify(g.corpses), JSON.stringify(g2.corpses));
});
console.log('gore: ' + n + '/' + n + ' PASS');
