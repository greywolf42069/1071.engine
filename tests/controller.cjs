'use strict';
const assert = require('node:assert');
const C = require('../controller.js');
const T = require('../tick-core.js');
let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

check('config sanitize clamps', () => {
  const cfg = C.sanitizeConfig({ tickRate: 999, sensitivity: 5, deadzone: 2, weaponSlots: 99 });
  assert.strictEqual(cfg.tickRate, 64);
  assert.strictEqual(cfg.sensitivity, 0.1);
  assert.strictEqual(cfg.deadzone, 0.9);
  assert.strictEqual(cfg.weaponSlots, 6);
});

check('WASD sample -> tick-core command shape', () => {
  const c = C.createController();
  C.setCode(c, 'KeyW', true, 0); C.setCode(c, 'KeyD', true, 0);
  const cmd = C.sample(c, 0);
  assert.ok(near(Math.hypot(cmd.moveX, cmd.moveZ), 1));
  assert.ok(cmd.moveX > 0 && cmd.moveZ > 0);
  const clean = T.sanitizeInput(cmd);
  assert.ok(clean && clean.seq === 0 && clean.buttons.fire === false);
  assert.deepStrictEqual(cmd.pressed.sort(), ['forward', 'right']);
  assert.deepStrictEqual(C.sample(c, 1).pressed, []); // edges consumed
});

check('opposing keys cancel, key repeat is not an edge', () => {
  const c = C.createController();
  C.setCode(c, 'KeyW', true, 0); C.setCode(c, 'KeyW', true, 1);
  C.setCode(c, 'KeyS', true, 1);
  const cmd = C.sample(c, 1);
  assert.strictEqual(cmd.moveZ, 0);
  assert.deepStrictEqual(cmd.pressed, ['forward', 'back']);
});

check('mouse look: right turns right, pitch clamps, invertY', () => {
  const c = C.createController({ sensitivity: 0.01 });
  C.addMouseDelta(c, 100, 0);
  assert.ok(near(c.yaw, -1)); // forward rotates -Z -> +X
  C.addMouseDelta(c, 0, -10000);
  assert.strictEqual(c.pitch, 1.55);
  const inv = C.createController({ sensitivity: 0.01, invertY: true });
  C.addMouseDelta(inv, 0, -100);
  assert.ok(near(inv.pitch, -1));
  const wrapped = C.createController({ sensitivity: 0.01 });
  C.addMouseDelta(wrapped, -1000, 0);
  assert.ok(wrapped.yaw <= Math.PI && wrapped.yaw > -Math.PI);
});

check('sens helpers cm360 + zoom scale', () => {
  const s = C.sensFromCm360(34, 800);
  assert.ok(s > 0.0005 && s < 0.001);
  assert.ok(near(C.sensFromCm360(17, 800), s * 2, 1e-12));
  assert.strictEqual(C.sensFromCm360(0, 800), null);
  assert.ok(C.zoomSensScale(30, 90) < 0.3);
  assert.ok(near(C.zoomSensScale(90, 90), 1));
});

check('buttons: fire/jump/crouch/sprint/reload/use held state', () => {
  const c = C.createController();
  ['Mouse0', 'Space', 'KeyC', 'ShiftLeft', 'KeyR', 'KeyE', 'Mouse2']
    .forEach(code => C.setCode(c, code, true, 0));
  const b = C.sample(c, 0).buttons;
  assert.deepStrictEqual(b, { fire: true, jump: true, crouch: true,
    sprint: true, altFire: true, reload: true, use: true, dodge: false });
  C.setCode(c, 'Mouse0', false, 1);
  assert.strictEqual(C.sample(c, 1).buttons.fire, false);
});

check('weapon slots: digit, wheel cycle wraps, changed flag consumed', () => {
  const c = C.createController({ weaponSlots: 3 });
  C.setCode(c, 'Digit3', true, 0); C.setCode(c, 'Digit3', false, 0);
  let cmd = C.sample(c, 0);
  assert.strictEqual(cmd.weaponSlot, 2); assert.strictEqual(cmd.weaponChanged, true);
  C.setCode(c, 'WheelDown', true, 1); C.setCode(c, 'WheelDown', false, 1);
  cmd = C.sample(c, 1);
  assert.strictEqual(cmd.weaponSlot, 0); // wraps 2 -> 0
  assert.strictEqual(C.sample(c, 2).weaponChanged, false);
});

check('double-tap dodge direction + cooldown', () => {
  const c = C.createController({ dodgeWindowTicks: 18, dodgeCooldownTicks: 48 });
  C.setCode(c, 'KeyA', true, 0); C.setCode(c, 'KeyA', false, 4);
  const ev = C.setCode(c, 'KeyA', true, 10);
  assert.ok(ev.some(e => e.type === 'dodge' && e.x === -1 && e.z === 0));
  const cmd = C.sample(c, 10);
  assert.strictEqual(cmd.buttons.dodge, true);
  assert.deepStrictEqual(cmd.dodge, { x: -1, z: 0 });
  assert.strictEqual(C.sample(c, 11).dodge, null); // consumed once
  // inside cooldown: no second dodge
  C.setCode(c, 'KeyA', false, 12); C.setCode(c, 'KeyD', true, 14);
  C.setCode(c, 'KeyD', false, 16);
  assert.ok(!C.setCode(c, 'KeyD', true, 20).some(e => e.type === 'dodge'));
});

check('slow double press is not a dodge; dodge key uses held move', () => {
  const c = C.createController({ dodgeWindowTicks: 10 });
  C.setCode(c, 'KeyW', true, 0); C.setCode(c, 'KeyW', false, 2);
  assert.ok(!C.setCode(c, 'KeyW', true, 30).some(e => e.type === 'dodge'));
  const ev = C.setCode(c, 'AltLeft', true, 31);
  assert.ok(ev.some(e => e.type === 'dodge' && e.z === 1 && e.source === 'key'));
});

check('rebind steals code, import/export roundtrip, junk dropped', () => {
  const c = C.createController();
  const r = C.rebind(c, 'jump', ['KeyW']);
  assert.deepStrictEqual(r.stolen, [{ action: 'forward', code: 'KeyW' }]);
  C.setCode(c, 'KeyW', true, 0);
  assert.strictEqual(C.sample(c, 0).buttons.jump, true);
  assert.strictEqual(C.rebind(c, 'bogus', ['KeyX']), null);
  const exported = C.exportBindings(c);
  const c2 = C.createController();
  C.importBindings(c2, Object.assign({}, exported, { forward: ['KeyW', 42, ''] }));
  assert.deepStrictEqual(C.exportBindings(c2).forward, ['KeyW']);
});

check('gamepad: deadzone, analog move, look integrates per tick', () => {
  const c = C.createController({ deadzone: 0.2, gamepadLookRadSec: 3.2 });
  C.setGamepad(c, { axes: [0.1, -0.1, 0, 0], buttons: [] }, 0);
  let cmd = C.sample(c, 0);
  assert.strictEqual(cmd.moveX, 0); assert.strictEqual(cmd.moveZ, 0);
  C.setGamepad(c, { axes: [0, -1, 1, 0], buttons: { 7: { pressed: true } } }, 1);
  cmd = C.sample(c, 1);
  assert.ok(cmd.moveZ > 0.99);
  assert.strictEqual(cmd.buttons.fire, true);
  assert.ok(near(cmd.yaw, -3.2 / 64, 1e-9));
  C.setGamepad(c, null, 2);
  assert.strictEqual(C.sample(c, 2).buttons.fire, false);
});

check('recoil view-punch decays, command aim clean by default', () => {
  const c = C.createController();
  C.applyRecoil(c, { pitch: 0.1, yaw: 0.02 });
  assert.ok(near(C.viewAngles(c).pitch, 0.1));
  const cmd = C.sample(c, 0);
  assert.strictEqual(cmd.pitch, 0);
  for (let t = 1; t <= 200; t++) C.sample(c, t);
  assert.strictEqual(C.viewAngles(c).pitch, 0);
  const spray = C.createController({ recoilInCommand: true });
  C.applyRecoil(spray, { pitch: 0.1, yaw: 0 });
  assert.ok(C.sample(spray, 0).pitch > 0.08);
});

check('disabled / clearInputs: nothing stuck down', () => {
  const c = C.createController();
  C.setCode(c, 'KeyW', true, 0); C.setCode(c, 'Mouse0', true, 0);
  C.setEnabled(c, false);
  let cmd = C.sample(c, 1);
  assert.strictEqual(cmd.moveZ, 0); assert.strictEqual(cmd.buttons.fire, false);
  C.setCode(c, 'KeyW', true, 2); // ignored while disabled
  C.setEnabled(c, true);
  assert.strictEqual(C.sample(c, 3).moveZ, 0);
  C.setCode(c, 'KeyW', true, 4); C.clearInputs(c);
  assert.strictEqual(C.sample(c, 5).moveZ, 0);
});

check('snapshot/restore: angles, seq, bindings survive', () => {
  const c = C.createController({ sensitivity: 0.01 });
  C.rebind(c, 'jump', ['KeyJ']);
  C.addMouseDelta(c, 50, -20);
  C.sample(c, 0); C.sample(c, 1);
  const r = C.restore(JSON.parse(JSON.stringify(C.snapshot(c))));
  assert.ok(near(r.yaw, c.yaw)); assert.ok(near(r.pitch, c.pitch));
  assert.strictEqual(r.seq, 2);
  C.setCode(r, 'KeyJ', true, 2);
  assert.strictEqual(C.sample(r, 2).buttons.jump, true);
});

check('attach: fake target listeners, lock gate, detach clears', () => {
  const handlers = {};
  const target = {
    addEventListener: (n, f) => { handlers[n] = f; },
    removeEventListener: (n) => { delete handlers[n]; }
  };
  const c = C.createController({ sensitivity: 0.01 });
  let tick = 0;
  const detach = C.attach(c, target, { getTick: () => tick });
  handlers.keydown({ code: 'KeyW' });
  handlers.mousemove({ movementX: 100, movementY: 0 }); // not locked: ignored
  assert.strictEqual(c.yaw, 0);
  c.pointerLocked = true;
  handlers.mousemove({ movementX: 100, movementY: 0 });
  assert.ok(near(c.yaw, -1));
  handlers.wheel({ deltaY: 120 });
  assert.strictEqual(c.weaponSlot, 1);
  handlers.blur();
  assert.strictEqual(C.sample(c, 0).moveZ, 0);
  detach();
  assert.deepStrictEqual(Object.keys(handlers), []);
  assert.strictEqual(C.attach(c, null), null);
});

check('determinism: same event script, same commands', () => {
  function run() {
    const c = C.createController({ sensitivity: 0.003 });
    const out = [];
    for (let t = 0; t < 128; t++) {
      if (t === 0) C.setCode(c, 'KeyW', true, t);
      if (t === 10) C.setCode(c, 'Space', true, t);
      if (t === 20) { C.setCode(c, 'KeyA', true, t); }
      if (t === 24) { C.setCode(c, 'KeyA', false, t); }
      if (t === 28) { C.setCode(c, 'KeyA', true, t); }
      C.addMouseDelta(c, (t % 7) - 3, (t % 5) - 2);
      out.push(C.sample(c, t, { subTick: 0.5, viewTick: t - 6.4 }));
    }
    return JSON.stringify(out);
  }
  assert.strictEqual(run(), run());
});

console.log(`\ncontroller: ${passed} checks passed`);
