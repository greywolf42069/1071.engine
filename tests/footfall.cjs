// 1071.engine 0.8 footfall tests. Run: node tests/footfall.cjs
'use strict';
const assert = require('node:assert');
const F = require('../footfall.js');
const V = require('../visibility.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~= ${b}`);

const FLOOR = { id: 'floor', box: [-20, -1, -20, 20, 0, 20], material: 'concrete' };
const RUG = { id: 'rug', box: [2, 0, -2, 6, 0.05, 2], material: 'carpet' };
const DECK = { id: 'deck', box: [10, 2.9, -2, 14, 3, 2], material: 'wood' };

check('surfaceAt picks highest top under feet, material + id', () => {
  assert.strictEqual(F.surfaceAt({ x: 0, y: 0, z: 0 }, [FLOOR, RUG]).material, 'concrete');
  const rug = F.surfaceAt({ x: 4, y: 0.05, z: 0 }, [FLOOR, RUG]);
  assert.strictEqual(rug.id, 'rug'); assert.strictEqual(rug.material, 'carpet');
  assert.strictEqual(F.surfaceAt({ x: 12, y: 3, z: 0 }, [FLOOR, DECK]).material, 'wood');
  assert.strictEqual(F.surfaceAt({ x: 99, y: 0, z: 0 }, [FLOOR]), null);
});

check('surfaceAt maxDrop/tolerance: airborne far above = none, step-up ok', () => {
  assert.strictEqual(F.surfaceAt({ x: 0, y: 5, z: 0 }, [FLOOR]), null);
  assert.ok(F.surfaceAt({ x: 0, y: 1, z: 0 }, [FLOOR])); // within 1.2 drop
  assert.ok(F.surfaceAt({ x: 4, y: 0, z: 0 }, [RUG])); // top 0.05 within tol
  assert.strictEqual(F.surfaceAt(null, [FLOOR]), null);
  assert.strictEqual(F.surfaceAt({ x: 0, y: 0, z: 0 }, [[-1,-1,-1,1,0,1]]).material, 'concrete');
});

check('materials: defaults, fallback, custom registry merge', () => {
  assert.ok(F.material('metal').gain > F.material('carpet').gain);
  assert.ok(F.material('metal').radius > F.material('grass').radius);
  assert.strictEqual(F.material('nope').gain, 0.7);
  const reg = F.defineMaterials({ lava: { gain: 1, pitch: 0.5, radius: 9, stride: 1, lowpass: 3000 },
                                  wood: { gain: 0.1, pitch: 1, radius: 5, stride: 1, lowpass: 1000 } });
  assert.strictEqual(F.material('lava', reg).radius, 9);
  assert.strictEqual(F.material('wood', reg).gain, 0.1);
  assert.strictEqual(F.material('wood').gain, 0.75); // defaults untouched
});

// Walk helper: move +x at speed for seconds in 64Hz ticks, collect cues.
function walk(opts, state, seconds, speed = 4) {
  const t = F.createTracker(opts); const cues = [];
  const dt = 1 / 64; let x = state.x || 0;
  for (let i = 0; i <= seconds * 64; i++) {
    cues.push(...t.update({ id: state.id || 'p1', pos: { x, y: state.y || 0, z: 0 },
      vel: { x: speed, y: 0, z: 0 }, grounded: true, tick: i,
      crouch: state.crouch, sprint: state.sprint }));
    x += speed * dt;
  }
  return cues;
}

check('stride: steps emitted, feet alternate, cue shape JSON-safe', () => {
  const cues = walk({ surfaces: [FLOOR] }, {}, 4, 4); // 16m at run speed
  assert.ok(cues.length >= 12 && cues.length <= 24, `steps=${cues.length}`);
  assert.ok(cues.every(c => c.type === 'footstep' && c.material === 'concrete'));
  for (let i = 1; i < cues.length; i++) assert.notStrictEqual(cues[i].foot, cues[i-1].foot);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(cues[0])), cues[0]);
  assert.ok(cues[0].radius > 10 && cues[0].pitch > 0.8 && cues[0].pitch < 1.2);
});

check('stride scales: sprint fewer+louder, crouch more+quieter, idle none', () => {
  const run = walk({ surfaces: [FLOOR] }, {}, 4, 4);
  const sprint = walk({ surfaces: [FLOOR] }, { sprint: true }, 4, 6);
  const crouch = walk({ surfaces: [FLOOR] }, { crouch: true }, 4, 1.5);
  assert.ok(sprint[0].gain > run[0].gain);
  assert.ok(crouch[0].gain < run[0].gain * 0.5);
  assert.ok(crouch.length > 4);
  const idle = walk({ surfaces: [FLOOR] }, {}, 2, 0.1);
  assert.strictEqual(idle.length, 0);
});

check('material changes mid-walk: concrete -> carpet quieter', () => {
  const cues = walk({ surfaces: [FLOOR, RUG] }, {}, 2, 4); // crosses rug x 2..6
  const mats = new Set(cues.map(c => c.material));
  assert.ok(mats.has('concrete') && mats.has('carpet'), [...mats].join());
  const carpet = cues.find(c => c.material === 'carpet');
  const concrete = cues.find(c => c.material === 'concrete');
  assert.ok(carpet.gain < concrete.gain && carpet.radius < concrete.radius);
});

check('determinism: same movement = identical cues, pitch varies per step', () => {
  const a = walk({ surfaces: [FLOOR] }, {}, 3, 4);
  const b = walk({ surfaces: [FLOOR] }, {}, 3, 4);
  assert.deepStrictEqual(a, b);
  assert.ok(new Set(a.map(c => c.pitch)).size > 3);
});

check('jump + land cues, soft landing silent, teleport no step burst', () => {
  const t = F.createTracker({ surfaces: [FLOOR] });
  const base = { id: 'p1', pos: { x: 0, y: 0, z: 0 }, grounded: true };
  assert.strictEqual(t.update(base).length, 0);
  const jump = t.update({ ...base, pos: { x: 0, y: 0.2, z: 0 },
    vel: { x: 0, y: 4, z: 0 }, grounded: false });
  assert.strictEqual(jump[0].type, 'jump');
  t.update({ ...base, pos: { x: 0, y: 1, z: 0 }, vel: { x: 0, y: -6, z: 0 }, grounded: false });
  const land = t.update({ ...base, vel: { x: 0, y: 0, z: 0 } });
  assert.strictEqual(land[0].type, 'land'); assert.ok(land[0].gain > 0.5);
  // teleport 100m: no cues
  assert.strictEqual(t.update({ ...base, pos: { x: 100, y: 0, z: 0 },
    vel: { x: 4, y: 0, z: 0 } }).length, 0);
});

check('bank: many entities, forget, order preserved', () => {
  const bank = F.createBank({ surfaces: [FLOOR] });
  let cues = [];
  for (let i = 0; i <= 128; i++) {
    cues.push(...bank.update([
      { id: 'a', pos: { x: i * 0.0625, y: 0, z: 0 }, vel: { x: 4, y: 0, z: 0 }, grounded: true },
      { id: 'b', pos: { x: 0, y: 0, z: i * 0.0625 }, vel: { x: 0, y: 0, z: 4 }, grounded: true }]));
  }
  assert.ok(cues.some(c => c.entityId === 'a') && cues.some(c => c.entityId === 'b'));
  assert.strictEqual(bank.size, 2);
  bank.forget('a'); assert.strictEqual(bank.size, 1);
});

const CUE = { type: 'footstep', entityId: 'enemy', material: 'metal',
  pos: { x: 0, y: 0, z: -10 }, gain: 1, pitch: 1.25, radius: 40, lowpass: 16000 };
const EAR = { id: 'me', pos: { x: 0, y: 1.62, z: 0 }, yaw: 0 };

check('cueForListener: distance attenuation, radius cutoff, self silent', () => {
  const nearMix = F.cueForListener({ ...CUE, pos: { x: 0, y: 0, z: -2 } }, EAR, [], V);
  const farMix = F.cueForListener(CUE, EAR, [], V);
  assert.ok(nearMix.audible && farMix.audible && nearMix.gain > farMix.gain);
  assert.strictEqual(F.cueForListener({ ...CUE, pos: { x: 0, y: 0, z: -100 } }, EAR, [], V).audible, false);
  assert.strictEqual(F.cueForListener({ ...CUE, entityId: 'me' }, EAR, [], V).audible, false);
  assert.ok(F.cueForListener({ ...CUE, entityId: 'me' }, EAR, [], V, { self: true }).audible);
});

check('occlusion integration: wall muffles gain + lowpass via visibility', () => {
  const wall = [[-2, 0, -6, 2, 3, -5]];
  const open = F.cueForListener(CUE, EAR, [], V);
  const muffled = F.cueForListener(CUE, EAR, wall, V);
  assert.ok(muffled.occlusion > 0.3, `occ=${muffled.occlusion}`);
  assert.ok(muffled.gain < open.gain * 0.7);
  assert.ok(muffled.lowpass < open.lowpass);
  // no visibility module: distance only, still works
  near(F.cueForListener(CUE, EAR, wall, null).occlusion, 0);
});

check('pan: source right = +, left = -, ahead = 0', () => {
  const right = F.cueForListener({ ...CUE, pos: { x: 10, y: 0, z: 0 } }, EAR, [], V);
  const left = F.cueForListener({ ...CUE, pos: { x: -10, y: 0, z: 0 } }, EAR, [], V);
  const ahead = F.cueForListener(CUE, EAR, [], V);
  assert.ok(right.pan > 0.5 && left.pan < -0.5 && Math.abs(ahead.pan) < 0.01);
});

check('audibleSet: interest filter drops inaudible + self per listener', () => {
  const cues = [CUE, { ...CUE, entityId: 'me', pos: { x: 0, y: 0, z: -3 } },
                { ...CUE, entityId: 'far', pos: { x: 0, y: 0, z: -90 } }];
  const out = F.audibleSet(cues, [EAR, { id: 'other', pos: { x: 0, y: 1.6, z: -9 }, yaw: 3.14 }], [], V);
  assert.strictEqual(out.filter(o => o.listenerId === 'me').length, 1);
  assert.ok(out.every(o => o.mix.audible && o.mix.gain > 0));
});

console.log(`\nfootfall: ${passed} checks passed`);
