// 1071.engine 0.8 weapons tests. Run: node tests/weapons.cjs
'use strict';
const assert = require('node:assert');
const W = require('../weapons.js');
const V = require('../visibility.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~= ${b}`);

const TARGET = { id: 'bot', pos: { x: 0, y: 0, z: -10 }, radius: 0.4, height: 1.8 };
const WALL = { id: 'wall', box: [-2, 0, -6, 2, 3, -5.8] };
const EYE = { x: 0, y: 1.6, z: 0 };

check('presets + custom registry sanitized/clamped', () => {
  assert.strictEqual(W.weapon('rifle').damage, 34);
  assert.strictEqual(W.weapon('rocket').kind, 'projectile');
  const reg = W.defineWeapons({ rail: { kind: 'hitscan', damage: 99999, pellets: 0, mag: 3 } });
  assert.strictEqual(reg.rail.damage, 10000); // cap
  assert.strictEqual(reg.rail.pellets, 1);
  assert.strictEqual(reg.rifle.damage, 34); // defaults untouched
  assert.strictEqual(W.weapon('nope').name, 'nope'); // falls back to rifle stats
});

check('damageAt falloff + zones', () => {
  const rifle = W.weapon('rifle');
  assert.strictEqual(W.damageAt(rifle, 10, 'torso'), 34);
  assert.strictEqual(W.damageAt(rifle, 10, 'head'), 102);
  assert.strictEqual(W.damageAt(rifle, 10, 'limb'), 26); // round(34*.75)
  assert.strictEqual(W.damageAt(rifle, 90, 'torso'), 20); // round(34*.6)
  assert.strictEqual(W.damageAt(rifle, 500, 'torso'), 20); // clamped at min
  const mid = W.damageAt(rifle, 60, 'torso');
  assert.ok(mid < 34 && mid > 20);
});

check('loadout defaults + unknown weapons filtered', () => {
  const lo = W.createLoadout({ entityId: 'p1', weapons: ['rifle', 'bogus', 'pistol'] });
  assert.strictEqual(lo.current, 'rifle');
  assert.strictEqual(lo.slots.rifle.ammo, 30);
  assert.strictEqual(lo.slots.bogus, undefined);
  assert.strictEqual(W.createLoadout({ weapons: [] }).current, 'rifle');
});

check('tryFire cooldown, ammo, deterministic spread', () => {
  const mk = () => W.createLoadout({ entityId: 'p1', weapons: ['shotgun'] });
  const a = mk(), b = mk();
  const ctx = { tick: 0, tickRate: 64, origin: EYE, yaw: 0, pitch: 0,
                scene: { boxes: [], capsules: [TARGET] }, visibility: V };
  const ea = W.tryFire(a, ctx), eb = W.tryFire(b, ctx);
  assert.strictEqual(ea.pellets.length, 8);
  assert.deepStrictEqual(ea.pellets.map(p => p.dir), eb.pellets.map(p => p.dir));
  assert.strictEqual(ea.ammo, 5);
  assert.strictEqual(W.tryFire(a, { ...ctx, tick: 10 }), null); // cooldown
  assert.ok(W.tryFire(a, { ...ctx, tick: 100 })); // 0.85s*64=54 ticks
});

check('hitscan resolves through visibility: hit, wall block, self-ignore', () => {
  const lo = W.createLoadout({ entityId: 'p1', weapons: ['sniper'] });
  const scene = { boxes: [], capsules: [TARGET,
    { id: 'p1', pos: { x: 0, y: 0, z: 0 }, radius: 0.4, height: 1.8 }] };
  const ev = W.tryFire(lo, { tick: 0, tickRate: 64, origin: EYE, yaw: 0, pitch: 0,
                             scene, visibility: V });
  const hit = ev.pellets[0].hit;
  assert.strictEqual(hit.kind, 'capsule'); assert.strictEqual(hit.id, 'bot');
  assert.ok(hit.damage > 0);
  const lo2 = W.createLoadout({ entityId: 'p1', weapons: ['sniper'] });
  const ev2 = W.tryFire(lo2, { tick: 0, tickRate: 64, origin: EYE, yaw: 0, pitch: 0,
    scene: { boxes: [WALL], capsules: [TARGET] }, visibility: V });
  assert.strictEqual(ev2.pellets[0].hit.kind, 'box');
  assert.strictEqual(ev2.pellets[0].hit.damage, 0);
});

check('headshot zone damage via pitch', () => {
  const lo = W.createLoadout({ entityId: 'p1', weapons: ['rifle'] });
  // aim slightly up at head height 1.7 at 10m from eye 1.6
  const ev = W.tryFire(lo, { tick: 0, tickRate: 64, origin: EYE, yaw: 0,
    pitch: Math.atan2(0.12, 10), scene: { boxes: [], capsules: [TARGET] }, visibility: V });
  assert.strictEqual(ev.pellets[0].hit.zone, 'head');
  assert.strictEqual(ev.pellets[0].hit.damage, 102);
});

check('spread grows move/air, shrinks crouch', () => {
  const rifle = W.weapon('rifle');
  const base = W.spreadFor(rifle, {});
  assert.ok(W.spreadFor(rifle, { move01: 1 }) > base);
  assert.ok(W.spreadFor(rifle, { airborne: true }) > W.spreadFor(rifle, { move01: 1 }));
  assert.ok(W.spreadFor(rifle, { crouched: true }) < base);
});

check('reload: timer, refill from reserve, blocks fire, no-op cases', () => {
  const lo = W.createLoadout({ entityId: 'p1', weapons: ['pistol'] });
  assert.strictEqual(W.startReload(lo, 0, 64), null); // full mag
  lo.slots.pistol.ammo = 3;
  const ev = W.startReload(lo, 0, 64);
  assert.ok(ev && ev.endTick === Math.round(1.1 * 64));
  assert.strictEqual(W.tryFire(lo, { tick: 10, tickRate: 64, origin: EYE }), null);
  assert.deepStrictEqual(W.update(lo, ev.endTick - 1), []);
  const done = W.update(lo, ev.endTick);
  assert.strictEqual(done[0].type, 'reload-done');
  assert.strictEqual(lo.slots.pistol.ammo, 12);
  assert.strictEqual(lo.slots.pistol.reserve, 48 - 9);
  lo.slots.pistol.ammo = 0; lo.slots.pistol.reserve = 0;
  assert.strictEqual(W.startReload(lo, 500, 64), null); // no reserve
});

check('dry-fire event + addAmmo', () => {
  const lo = W.createLoadout({ entityId: 'p1', weapons: ['pistol'] });
  lo.slots.pistol.ammo = 0;
  const ev = W.tryFire(lo, { tick: 0, tickRate: 64, origin: EYE });
  assert.strictEqual(ev.type, 'dry-fire');
  assert.strictEqual(W.addAmmo(lo, 'pistol', 24).reserve, 72);
  assert.strictEqual(W.addAmmo(lo, 'rifle', 24), null); // not in loadout
});

check('switch: timer, cancels reload, resets recoil', () => {
  const lo = W.createLoadout({ entityId: 'p1', weapons: ['rifle', 'pistol'] });
  lo.slots.rifle.ammo = 5; lo.recoilPitch = 0.05;
  assert.ok(W.startReload(lo, 0, 64));
  const ev = W.switchTo(lo, 'pistol', 1, 64);
  assert.strictEqual(ev.to, 'pistol');
  assert.strictEqual(W.switchTo(lo, 'rifle', 2, 64), null); // still current
  assert.strictEqual(W.tryFire(lo, { tick: 5, tickRate: 64, origin: EYE }), null);
  const done = W.update(lo, ev.endTick);
  assert.strictEqual(done[0].type, 'switch-done');
  assert.strictEqual(lo.current, 'pistol');
  assert.strictEqual(lo.slots.rifle.ammo, 5); // reload cancelled, no refill
  assert.strictEqual(lo.recoilPitch, 0);
});

check('recoil accumulates, decays between shots', () => {
  const lo = W.createLoadout({ entityId: 'p1', weapons: ['rifle'] });
  const ctx = t => ({ tick: t, tickRate: 64, origin: EYE, yaw: 0, pitch: 0 });
  const e1 = W.tryFire(lo, ctx(0));
  const e2 = W.tryFire(lo, ctx(8)); // min interval, little decay
  assert.ok(e2.recoil.pitch > e1.recoil.pitch);
  const e3 = W.tryFire(lo, ctx(8 + 64 * 5)); // long pause: settled
  near(e3.recoil.pitch, W.weapon('rifle').recoil.pitch, 1e-9);
});

check('projectile spawn + step + direct impact splash', () => {
  const lo = W.createLoadout({ entityId: 'p1', weapons: ['rocket'] });
  const ev = W.tryFire(lo, { tick: 0, tickRate: 64, origin: EYE, yaw: 0, pitch: 0 });
  assert.strictEqual(ev.kind, 'projectile');
  let projs = ev.pellets.map(p => p.projectile);
  assert.ok(projs[0].vel.z < 0); // yaw 0 faces -Z
  const bystander = { id: 'near', pos: { x: 2, y: 0, z: -10 }, radius: 0.4, height: 1.8 };
  const far = { id: 'far', pos: { x: 20, y: 0, z: -10 }, radius: 0.4, height: 1.8 };
  let impact = null;
  for (let t = 1; t < 64 && !impact; t++) {
    const r = W.stepProjectiles(projs, { tick: t, tickRate: 64, visibility: V,
      scene: { boxes: [], capsules: [TARGET, bystander, far] } });
    projs = r.alive;
    impact = r.events.find(e => e.type === 'impact') || null;
  }
  assert.ok(impact, 'rocket should impact');
  assert.strictEqual(impact.hitId, 'bot');
  const dmg = Object.fromEntries(impact.damage.map(d => [d.targetId, d]));
  assert.strictEqual(dmg.bot.direct, true);
  assert.ok(dmg.bot.damage >= 90);
  assert.ok(dmg.near && dmg.near.damage > 0 && dmg.near.damage < 80); // splash falloff
  assert.strictEqual(dmg.far, undefined);
});

check('splash blocked by wall, expire by life', () => {
  const reg = W.defineWeapons();
  const p = { id: 'x', weapon: 'rocket', ownerId: 'p1', bornTick: 0,
              pos: { x: 0, y: 1.6, z: -5.3 }, vel: { x: 0, y: 0, z: -42 } };
  const r = W.stepProjectiles([p], { tick: 1, tickRate: 64, visibility: V, registry: reg,
    scene: { boxes: [WALL], capsules: [TARGET] } });
  const impact = r.events.find(e => e.type === 'impact');
  assert.ok(impact && impact.hitKind === 'box');
  assert.deepStrictEqual(impact.damage, []); // wall eats splash to bot behind it
  const old = { id: 'y', weapon: 'rocket', ownerId: 'p1', bornTick: 0,
                pos: { x: 0, y: 50, z: 0 }, vel: { x: 0, y: 0, z: -1 } };
  const r2 = W.stepProjectiles([old], { tick: 64 * 7, tickRate: 64, visibility: V,
    scene: { boxes: [], capsules: [] } });
  assert.strictEqual(r2.events[0].type, 'projectile-expire');
  assert.strictEqual(r2.alive.length, 0);
});

check('snapshot/restore JSON roundtrip preserves state + spread', () => {
  const lo = W.createLoadout({ entityId: 'p1', weapons: ['rifle', 'rocket'] });
  W.tryFire(lo, { tick: 0, tickRate: 64, origin: EYE, yaw: 0, pitch: 0 });
  const snap = JSON.parse(JSON.stringify(W.snapshotLoadout(lo)));
  const lo2 = W.restoreLoadout(snap);
  assert.strictEqual(lo2.slots.rifle.ammo, 29);
  assert.strictEqual(lo2.shotCount, 1);
  const ctx = { tick: 100, tickRate: 64, origin: EYE, yaw: 0, pitch: 0 };
  assert.deepStrictEqual(W.tryFire(lo, ctx).pellets.map(p => p.dir),
                         W.tryFire(lo2, ctx).pellets.map(p => p.dir));
});

check('determinism: 200 shots hash-equal across two loadouts', () => {
  const run = () => {
    const lo = W.createLoadout({ entityId: 'p9', weapons: ['smg'] });
    let h = 0;
    for (let i = 0; i < 200; i++) {
      if (lo.slots.smg.ammo === 0) { lo.slots.smg.reserve += 32; W.startReload(lo, i * 10, 64); W.update(lo, i * 10 + 200); }
      const ev = W.tryFire(lo, { tick: i * 10 + 300, tickRate: 64, origin: EYE, yaw: 0, pitch: 0,
        scene: { boxes: [], capsules: [TARGET] }, visibility: V });
      if (ev && ev.pellets[0].hit) h = (h * 31 + ev.pellets[0].hit.damage) >>> 0;
    }
    return h;
  };
  assert.strictEqual(run(), run());
  assert.ok(run() > 0);
});

console.log(`\nweapons: ${passed} checks passed`);
