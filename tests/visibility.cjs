// 1071.engine 0.8 visibility tests. Run: node tests/visibility.cjs
'use strict';
const assert = require('node:assert');
const V = require('../visibility.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~= ${b}`);

// Wall slab x in [-1,1], y in [0,3], z in [-6,-5]
const WALL = [-1, 0, -6, 1, 3, -5];
const O = { x: 0, y: 1.62, z: 0 };
const FWD = { x: 0, y: 0, z: -1 };

check('rayBox straight hit: t, point, normal', () => {
  const h = V.rayBox(O, FWD, WALL);
  near(h.t, 5); near(h.point.z, -5); assert.deepStrictEqual(h.normal, { x: 0, y: 0, z: 1 });
  assert.strictEqual(h.inside, false);
});

check('rayBox miss / behind / parallel-outside / maxDist', () => {
  assert.strictEqual(V.rayBox({ x: 5, y: 1, z: 0 }, FWD, WALL), null);
  assert.strictEqual(V.rayBox(O, { x: 0, y: 0, z: 1 }, WALL), null);
  assert.strictEqual(V.rayBox({ x: 0, y: 9, z: 0 }, FWD, WALL), null);
  assert.strictEqual(V.rayBox(O, FWD, WALL, 4.9), null);
  assert.ok(V.rayBox(O, FWD, WALL, 5));
});

check('rayBox unnormalized dir gives world-unit t; array points ok', () => {
  near(V.rayBox([0, 1.62, 0], [0, 0, -7], WALL).t, 5);
});

check('rayBox origin inside reports t=0 inside', () => {
  const h = V.rayBox({ x: 0, y: 1, z: -5.5 }, FWD, WALL);
  assert.strictEqual(h.t, 0); assert.strictEqual(h.inside, true);
});

check('rayBox grazing edge and degenerate inputs', () => {
  assert.ok(V.rayBox({ x: 1, y: 1, z: 0 }, FWD, WALL)); // on the x=1 face plane
  assert.strictEqual(V.rayBox(O, { x: 0, y: 0, z: 0 }, WALL), null);
  assert.strictEqual(V.rayBox(O, FWD, [0, 0, 0]), null);
  assert.strictEqual(V.rayBox(null, FWD, WALL), null);
  assert.strictEqual(V.rayBox(O, FWD, WALL, NaN).t, 5); // NaN maxDist = unbounded
});

const CAP = { id: 'b', pos: { x: 0, y: 0, z: -10 }, radius: 0.35, height: 1.8 };
check('rayCapsule torso hit: t = dist - radius, zone torso', () => {
  // Eye 1.62 is above axis top (1.45): cap-sphere hit, not cylinder.
  const h = V.rayCapsule(O, FWD, CAP);
  near(h.t, 10 - Math.sqrt(0.35 ** 2 - 0.17 ** 2), 1e-9);
  assert.strictEqual(h.zone, 'head'); // frac 1.62/1.8 = 0.9
  // Chest height hits the cylinder: t = dist - radius, normal +Z.
  const chest = V.rayCapsule({ x: 0, y: 1.0, z: 0 }, FWD, CAP);
  near(chest.t, 10 - 0.35, 1e-9); near(chest.normal.z, 1, 1e-9);
});

check('rayCapsule zones: head / limb thresholds match tick-core', () => {
  const head = V.rayCapsule({ x: 0, y: 1.7, z: 0 }, FWD, CAP); // frac .944
  assert.strictEqual(head.zone, 'head');
  const limb = V.rayCapsule({ x: 0, y: 0.4, z: 0 }, FWD, CAP); // frac .222
  assert.strictEqual(limb.zone, 'limb');
  const edge = V.rayCapsule({ x: 0, y: 1.8 * 0.85, z: 0 }, FWD, CAP);
  assert.strictEqual(edge.zone, 'torso'); // > 0.85 is head, boundary is torso
});

check('rayCapsule cap sphere from above, miss, segment form', () => {
  const top = V.rayCapsule({ x: 0, y: 5, z: -10 }, { x: 0, y: -1, z: 0 }, CAP);
  near(top.t, 5 - 1.8, 1e-9); assert.strictEqual(top.zone, 'head');
  assert.strictEqual(V.rayCapsule({ x: 2, y: 1, z: 0 }, FWD, CAP), null);
  const seg = V.rayCapsule({ x: 0, y: 1.0, z: 0 }, FWD,
    { a: { x: 0, y: 0.35, z: -10 }, b: { x: 0, y: 1.45, z: -10 }, radius: 0.35 });
  near(seg.t, 9.65, 1e-9); assert.strictEqual(seg.zone, 'torso');
  assert.strictEqual(V.rayCapsule(O, FWD, { pos: CAP.pos, radius: 0, height: 1.8 }), null);
});

check('cast nearest wins; wall occludes capsule behind it', () => {
  const scene = { boxes: [{ id: 'wall', box: WALL }], capsules: [CAP] };
  const h = V.cast(O, FWD, scene);
  assert.strictEqual(h.kind, 'box'); assert.strictEqual(h.id, 'wall'); near(h.t, 5);
  const open = V.cast(O, FWD, { capsules: [CAP] });
  assert.strictEqual(open.kind, 'capsule'); assert.strictEqual(open.zone, 'head');
  assert.strictEqual(V.cast(O, FWD, scene, { maxDist: 4 }), null);
  assert.strictEqual(V.cast(O, { x: 0, y: 0, z: 1 }, scene), null);
});

check('cast tie-break deterministic: box before capsule, then id', () => {
  // Capsule surface and box face both exactly at t=5.
  const cap = { id: 'aaa', pos: { x: 0, y: 0, z: -5.35 }, radius: 0.35, height: 1.8 };
  const scene = { boxes: [{ id: 'zzz', box: WALL }], capsules: [cap] };
  assert.strictEqual(V.cast(O, FWD, scene).kind, 'box');
  // Two identical capsules: lower id wins regardless of scene order.
  const c1 = { id: 'b', pos: CAP.pos, radius: 0.35, height: 1.8 };
  const c2 = { id: 'a', pos: CAP.pos, radius: 0.35, height: 1.8 };
  assert.strictEqual(V.cast(O, FWD, { capsules: [c1, c2] }).id, 'a');
  assert.strictEqual(V.cast(O, FWD, { capsules: [c2, c1] }).id, 'a');
  // ignoreId skips the shooter capsule.
  assert.strictEqual(V.cast(O, FWD, { capsules: [c2] }, { ignoreId: 'a' }), null);
});

check('lineOfSight clear / blocked / endpoint epsilon', () => {
  assert.strictEqual(V.lineOfSight(O, { x: 0, y: 1.62, z: -4 }, [WALL]), true);
  assert.strictEqual(V.lineOfSight(O, { x: 0, y: 1.62, z: -10 }, [WALL]), false);
  // Target exactly on the wall face: visible.
  assert.strictEqual(V.lineOfSight(O, { x: 0, y: 1.62, z: -5 }, [WALL]), true);
  // Around the wall edge: visible.
  assert.strictEqual(V.lineOfSight(O, { x: 3, y: 1.62, z: -10 }, [WALL]), true);
  assert.strictEqual(V.lineOfSight(O, O, [WALL]), true);
});

check('visibleSet: occlusion, fov cone, maxDist, dead, self, sorted', () => {
  const viewer = { id: 'me', pos: { x: 0, y: 0, z: 0 }, yaw: 0, fovDeg: 90 };
  const ents = [
    { id: 'me', pos: { x: 0, y: 0, z: -3 }, radius: 0.35, height: 1.8 },
    { id: 'behind-wall', pos: { x: 0, y: 0, z: -10 }, radius: 0.35, height: 1.8 },
    { id: 'open', pos: { x: 3, y: 0, z: -10 }, radius: 0.35, height: 1.8 },
    { id: 'behind-me', pos: { x: 0, y: 0, z: 10 }, radius: 0.35, height: 1.8 },
    { id: 'dead', pos: { x: -3, y: 0, z: -10 }, radius: 0.35, height: 1.8, alive: false },
    { id: 'far', pos: { x: -30, y: 0, z: -100 }, radius: 0.35, height: 1.8 }
  ];
  assert.deepStrictEqual(
    V.visibleSet(viewer, ents, [WALL], { maxDist: 50 }), ['open']);
  // No cone, no range cap: behind-me and far join, wall still blocks.
  assert.deepStrictEqual(
    V.visibleSet({ id: 'me', pos: viewer.pos }, ents, [WALL]),
    ['behind-me', 'far', 'open']);
});

check('visibleSet head sample sees over low cover', () => {
  const low = [-1, 0, -6, 1, 1.4, -5]; // chest blocked, head clear
  const viewer = { id: 'me', pos: { x: 0, y: 0, z: 0 } };
  const ents = [{ id: 'b', pos: { x: 0, y: 0, z: -10 }, radius: 0.35, height: 1.8 }];
  assert.deepStrictEqual(V.visibleSet(viewer, ents, [low]), ['b']);
  assert.deepStrictEqual(
    V.visibleSet(viewer, ents, [low], { sampleFracs: [0.55] }), []);
});

check('occlusion clear / one wall / thicker is more buried', () => {
  const clear = V.occlusion(O, { x: 0, y: 1.62, z: -4 }, [WALL]);
  assert.deepStrictEqual(clear, { blocked: false, factor: 0, thickness: 0, blockers: 0 });
  const one = V.occlusion(O, { x: 0, y: 1.62, z: -10 }, [WALL]);
  assert.strictEqual(one.blocked, true); assert.strictEqual(one.blockers, 1);
  near(one.thickness, 1); near(one.factor, 1 - Math.exp(-0.8));
  const two = V.occlusion(O, { x: 0, y: 1.62, z: -20 },
    [WALL, [-1, 0, -16, 1, 3, -14]]);
  assert.strictEqual(two.blockers, 2); near(two.thickness, 3);
  assert.ok(two.factor > one.factor && two.factor < 1);
});

check('dirFromYawPitch matches tick-core fire convention', () => {
  const d = V.dirFromYawPitch(0, 0);
  near(d.x, 0); near(d.y, 0); near(d.z, -1);
  const up = V.dirFromYawPitch(0, Math.PI / 2);
  near(up.y, 1);
  const right = V.dirFromYawPitch(-Math.PI / 2, 0); // yaw -90deg faces +X
  near(right.x, 1, 1e-12);
});

check('determinism: 5000 mixed casts identical across runs', () => {
  const scene = {
    boxes: [WALL, [2, 0, -12, 4, 2, -11], [-6, 0, -3, -5, 4, 2]],
    capsules: [CAP, { id: 'c', pos: { x: 3, y: 0, z: -14 }, radius: 0.35, height: 1.8 }]
  };
  const run = () => {
    let h = 0x811c9dc5;
    for (let i = 0; i < 5000; i++) {
      const yaw = (i % 628) / 100 - 3.14, pitch = ((i * 7) % 100) / 100 - 0.5;
      const hit = V.cast(O, V.dirFromYawPitch(yaw, pitch), scene);
      const s = hit ? `${hit.kind}:${hit.id}:${hit.t.toFixed(12)}:${hit.zone || ''}` : 'null';
      for (let j = 0; j < s.length; j++) { h ^= s.charCodeAt(j); h = Math.imul(h, 0x01000193); }
    }
    return (h >>> 0).toString(16);
  };
  assert.strictEqual(run(), run());
});

check('perf floor: 20000 casts vs 12-entity scene under 2s', () => {
  const boxes = [];
  for (let i = 0; i < 24; i++) boxes.push([i - 12, 0, -8 - (i % 5), i - 11, 3, -7 - (i % 5)]);
  const capsules = [];
  for (let i = 0; i < 12; i++)
    capsules.push({ id: 'e' + i, pos: { x: i - 6, y: 0, z: -14 }, radius: 0.35, height: 1.8 });
  const scene = { boxes, capsules };
  const t0 = Date.now();
  let hits = 0;
  for (let i = 0; i < 20000; i++) {
    if (V.cast(O, V.dirFromYawPitch((i % 628) / 100 - 3.14, 0), scene)) hits++;
  }
  const ms = Date.now() - t0;
  assert.ok(hits > 0);
  assert.ok(ms < 2000, `20000 casts took ${ms}ms`);
  console.log(`   (${hits} hits, ${ms}ms, ${Math.round(20000 / (ms / 1000))} casts/s)`);
});

console.log(`\nvisibility: ${passed} checks passed`);
