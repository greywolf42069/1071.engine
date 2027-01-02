// SPDX-License-Identifier: MIT
// 1071.engine 0.8.0-dev — controller (SDK module, zero dependencies)
// Client input mapping: keyboard/mouse/gamepad state -> the plain-object
// input command tick-core consumes ({seq,tick,subTick,moveX,moveZ,yaw,
// pitch,buttons,viewTick}). Movement physics stay in tick-core; this
// module owns look angles, action bindings, edge detection, double-tap
// dodge, weapon-slot selection and recoil view-punch. It never trusts
// itself: every command it emits still passes tick-core sanitizeInput
// server-side, and extended buttons (sprint/altFire/reload/use/dodge)
// are advisory until the host sim reads them.
// Deterministic given the same event script: no Math.random, no wall
// clock — the host passes tick numbers, timers are tick-based. Browser
// glue (attach) is optional; the state machine is pure and Node-testable.
// Yaw convention matches tick-core: yaw 0 faces -Z, forward is
// (-sin yaw, -cos yaw), so mouse-right decreases yaw. Pitch + is up,
// clamped to +-1.55 rad (the sanitizeInput clamp).
// Classic script (Engine1071Controller) + CJS.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine1071Controller = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = '0.8.0-dev';
  var PITCH_LIMIT = 1.55;

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt, lo, hi) {
    return isNum(v) ? clamp(v, lo == null ? -1e9 : lo, hi == null ? 1e9 : hi) : dflt;
  }
  function wrapYaw(y) {
    y = y % (Math.PI * 2);
    if (y > Math.PI) y -= Math.PI * 2;
    if (y <= -Math.PI) y += Math.PI * 2;
    return y;
  }

  // ---- Actions & bindings ---------------------------------------------
  // Codes are KeyboardEvent.code strings, plus Mouse0/1/2 and WheelUp/
  // WheelDown so every input shares one namespace and one rebind path.
  var ACTIONS = ['forward', 'back', 'left', 'right', 'jump', 'crouch',
    'sprint', 'fire', 'altFire', 'reload', 'use', 'dodge',
    'weapon1', 'weapon2', 'weapon3', 'weapon4', 'weapon5', 'weapon6',
    'nextWeapon', 'prevWeapon', 'scoreboard'];
  var MOVE_ACTIONS = { forward: [0, 1], back: [0, -1], left: [-1, 0], right: [1, 0] };

  var DEFAULT_BINDINGS = {
    forward: ['KeyW', 'ArrowUp'],
    back: ['KeyS', 'ArrowDown'],
    left: ['KeyA', 'ArrowLeft'],
    right: ['KeyD', 'ArrowRight'],
    jump: ['Space'],
    crouch: ['ControlLeft', 'KeyC'],
    sprint: ['ShiftLeft'],
    fire: ['Mouse0'],
    altFire: ['Mouse2'],
    reload: ['KeyR'],
    use: ['KeyE'],
    dodge: ['AltLeft'],
    weapon1: ['Digit1'], weapon2: ['Digit2'], weapon3: ['Digit3'],
    weapon4: ['Digit4'], weapon5: ['Digit5'], weapon6: ['Digit6'],
    nextWeapon: ['WheelDown', 'KeyQ'],
    prevWeapon: ['WheelUp'],
    scoreboard: ['Tab']
  };

  function sanitizeBindings(raw) {
    var out = {};
    ACTIONS.forEach(function (a) {
      var src = raw && Array.isArray(raw[a]) ? raw[a] : DEFAULT_BINDINGS[a];
      var seen = {}, list = [];
      src.forEach(function (code) {
        if (typeof code === 'string' && code.length > 0 && code.length <= 32 && !seen[code]) {
          seen[code] = 1; list.push(code);
        }
      });
      out[a] = list.slice(0, 4);
    });
    return out;
  }

  function sanitizeConfig(opts) {
    opts = opts || {};
    return {
      tickRate: [32, 64, 128].indexOf(opts.tickRate) >= 0 ? opts.tickRate : 64,
      // radians per mouse count; default ~34cm/360 at 800dpi
      sensitivity: num(opts.sensitivity, 0.0022, 0.00001, 0.1),
      sensitivityY: opts.sensitivityY == null ? null
        : num(opts.sensitivityY, 0.0022, 0.00001, 0.1),
      invertY: !!opts.invertY,
      pitchLimit: num(opts.pitchLimit, PITCH_LIMIT, 0.1, PITCH_LIMIT),
      deadzone: num(opts.deadzone, 0.18, 0, 0.9),
      gamepadLookRadSec: num(opts.gamepadLookRadSec, 2.6, 0.1, 20),
      doubleTapDodge: opts.doubleTapDodge !== false,
      dodgeWindowTicks: Math.round(num(opts.dodgeWindowTicks, 18, 1, 128)),
      dodgeCooldownTicks: Math.round(num(opts.dodgeCooldownTicks, 48, 0, 640)),
      weaponSlots: Math.round(num(opts.weaponSlots, 6, 1, 6)),
      recoilInCommand: !!opts.recoilInCommand,
      recoilRecoverPerTick: num(opts.recoilRecoverPerTick, 0.12, 0, 1)
    };
  }

  // Sensitivity helpers: settings screens speak cm/360 and FOV, the
  // module speaks rad/count. Zoom sens scales by tan(fov/2) ratio so
  // crosshair speed on screen stays constant while scoped.
  function sensFromCm360(cm, dpi) {
    if (!isNum(cm) || !isNum(dpi) || cm <= 0 || dpi <= 0) return null;
    return (Math.PI * 2) / ((cm / 2.54) * dpi);
  }
  function zoomSensScale(fovDeg, baseFovDeg) {
    if (!isNum(fovDeg) || !isNum(baseFovDeg)) return 1;
    var f = clamp(fovDeg, 5, 179), b = clamp(baseFovDeg, 5, 179);
    return Math.tan(f * Math.PI / 360) / Math.tan(b * Math.PI / 360);
  }

  function createController(opts) {
    opts = opts || {};
    var c = {
      config: sanitizeConfig(opts),
      bindings: sanitizeBindings(opts.bindings),
      yaw: wrapYaw(num(opts.yaw, 0)),
      pitch: clamp(num(opts.pitch, 0), -PITCH_LIMIT, PITCH_LIMIT),
      seq: 0,
      enabled: opts.enabled !== false,
      pointerLocked: false,
      weaponSlot: Math.round(clamp(num(opts.weaponSlot, 0), 0, 5)),
      _codes: {},        // code -> true while held
      _actions: {},      // action -> count of held codes
      _pressed: [],      // action edges since last sample
      _lastTap: {},      // move action -> {downTick, released}
      _dodgeReadyTick: 0,
      _pendingDodge: null,
      _weaponChanged: false,
      _pad: null,        // last gamepad state {axes, buttons}
      _padPrev: {},
      _recoil: { pitch: 0, yaw: 0 },
      _lastSampleTick: null
    };
    c._codeToActions = buildReverse(c.bindings);
    return c;
  }

  function buildReverse(bindings) {
    var rev = {};
    ACTIONS.forEach(function (a) {
      bindings[a].forEach(function (code) {
        (rev[code] = rev[code] || []).push(a);
      });
    });
    return rev;
  }

  // Rebind one action; a code stolen from another action is removed
  // there (reported in `stolen`) so one key never fires two actions
  // unless the host binds it twice on purpose via sanitizeBindings.
  function rebind(c, action, codes) {
    if (ACTIONS.indexOf(action) < 0) return null;
    var next = sanitizeBindings(Object.assign({}, c.bindings, { [action]: codes }));
    var stolen = [];
    ACTIONS.forEach(function (a) {
      if (a === action) return;
      next[a] = next[a].filter(function (code) {
        if (next[action].indexOf(code) >= 0) { stolen.push({ action: a, code: code }); return false; }
        return true;
      });
    });
    clearInputs(c);
    c.bindings = next;
    c._codeToActions = buildReverse(next);
    return { bindings: exportBindings(c), stolen: stolen };
  }
  function exportBindings(c) { return JSON.parse(JSON.stringify(c.bindings)); }
  function importBindings(c, raw) {
    clearInputs(c);
    c.bindings = sanitizeBindings(raw);
    c._codeToActions = buildReverse(c.bindings);
    return exportBindings(c);
  }

  function actionDown(c, action) { return (c._actions[action] || 0) > 0; }

  function pressAction(c, action, tick, events) {
    c._actions[action] = (c._actions[action] || 0) + 1;
    if (c._actions[action] !== 1) return;
    c._pressed.push(action);
    events.push({ type: 'action-down', action: action, tick: tick });
    if (action.indexOf('weapon') === 0 && action.length === 7) {
      var slot = +action.charAt(6) - 1;
      if (slot < c.config.weaponSlots && slot !== c.weaponSlot) {
        c.weaponSlot = slot; c._weaponChanged = true;
        events.push({ type: 'weapon', slot: slot, tick: tick });
      }
    } else if (action === 'nextWeapon' || action === 'prevWeapon') {
      var d = action === 'nextWeapon' ? 1 : -1;
      c.weaponSlot = (c.weaponSlot + d + c.config.weaponSlots) % c.config.weaponSlots;
      c._weaponChanged = true;
      events.push({ type: 'weapon', slot: c.weaponSlot, tick: tick });
    } else if (action === 'dodge') {
      queueDodge(c, currentMove(c), tick, events, 'key');
    }
    // Double-tap dodge: second press of a move direction, released in
    // between, inside the window. Direction is that key, UT-style.
    if (MOVE_ACTIONS[action] && c.config.doubleTapDodge) {
      var last = c._lastTap[action];
      if (last && last.released && tick - last.downTick <= c.config.dodgeWindowTicks) {
        queueDodge(c, MOVE_ACTIONS[action], tick, events, 'double-tap');
        delete c._lastTap[action];
      } else {
        c._lastTap[action] = { downTick: tick, released: false };
      }
    }
  }

  function releaseAction(c, action, tick, events) {
    if (!actionDown(c, action)) return;
    c._actions[action]--;
    if (c._actions[action] > 0) return;
    events.push({ type: 'action-up', action: action, tick: tick });
    if (c._lastTap[action]) c._lastTap[action].released = true;
  }

  function currentMove(c) {
    var x = (actionDown(c, 'right') ? 1 : 0) - (actionDown(c, 'left') ? 1 : 0);
    var z = (actionDown(c, 'forward') ? 1 : 0) - (actionDown(c, 'back') ? 1 : 0);
    if (x === 0 && z === 0) z = 1; // bare dodge key = dodge forward
    var m = Math.hypot(x, z);
    return [x / m, z / m];
  }

  function queueDodge(c, dir, tick, events, source) {
    if (tick < c._dodgeReadyTick || c._pendingDodge) return false;
    c._pendingDodge = { x: dir[0], z: dir[1], tick: tick, source: source };
    c._dodgeReadyTick = tick + c.config.dodgeCooldownTicks;
    events.push({ type: 'dodge', x: dir[0], z: dir[1], tick: tick, source: source });
    return true;
  }

  // One entry point for every digital input: keyboard code, Mouse0/1/2,
  // WheelUp/Down (momentary: down then immediate up by the caller/attach).
  function setCode(c, code, down, tick) {
    var events = [];
    if (!c.enabled || typeof code !== 'string') return events;
    tick = Math.round(num(tick, 0, 0));
    if (down) {
      if (c._codes[code]) return events; // key repeat: not a new edge
      c._codes[code] = true;
      (c._codeToActions[code] || []).forEach(function (a) { pressAction(c, a, tick, events); });
    } else {
      if (!c._codes[code]) return events;
      delete c._codes[code];
      (c._codeToActions[code] || []).forEach(function (a) { releaseAction(c, a, tick, events); });
    }
    return events;
  }

  function addMouseDelta(c, dx, dy, opts) {
    if (!c.enabled || !isNum(dx) || !isNum(dy)) return;
    var scale = opts && isNum(opts.sensScale) ? clamp(opts.sensScale, 0, 10) : 1;
    var sx = c.config.sensitivity * scale;
    var sy = (c.config.sensitivityY == null ? c.config.sensitivity
      : c.config.sensitivityY) * scale;
    c.yaw = wrapYaw(c.yaw - dx * sx);
    c.pitch = clamp(c.pitch + (c.config.invertY ? dy : -dy) * sy,
      -c.config.pitchLimit, c.config.pitchLimit);
  }

  // Standard-mapping gamepad snapshot; host polls navigator.getGamepads
  // (or a test fake) and hands plain arrays in. Look stick integrates
  // in sample() so rate is tick-based, not frame-based.
  var PAD_BUTTONS = { 0: 'jump', 1: 'crouch', 2: 'reload', 3: 'nextWeapon',
    4: 'prevWeapon', 5: 'nextWeapon', 6: 'altFire', 7: 'fire',
    9: 'scoreboard', 10: 'sprint', 11: 'use' };
  function setGamepad(c, pad, tick) {
    var events = [];
    if (!c.enabled) return events;
    tick = Math.round(num(tick, 0, 0));
    var rawButtons = pad && pad.buttons ? pad.buttons : [];
    var buttons = [];
    Object.keys(rawButtons).forEach(function (i) {
      var b = rawButtons[i];
      buttons[i] = !!(b && (b.pressed || b === true || (isNum(b) && b > 0.5)));
    });
    c._pad = pad ? { axes: (pad.axes || []).slice(0, 4), buttons: buttons } : null;
    var now = {};
    if (c._pad) Object.keys(PAD_BUTTONS).forEach(function (i) {
      if (c._pad.buttons[i]) now[PAD_BUTTONS[i]] = true;
    });
    Object.keys(now).forEach(function (a) {
      if (!c._padPrev[a]) pressAction(c, a, tick, events);
    });
    Object.keys(c._padPrev).forEach(function (a) {
      if (!now[a]) releaseAction(c, a, tick, events);
    });
    c._padPrev = now;
    return events;
  }

  function applyDeadzone(x, y, dz) {
    var m = Math.hypot(x, y);
    if (m <= dz) return [0, 0];
    var s = Math.min(1, (m - dz) / (1 - dz)) / m;
    return [x * s, y * s];
  }

  // Recoil view-punch from weapons events ({pitch,yaw} kick). Camera
  // reads viewAngles(); the command carries raw aim unless the host
  // opts into recoilInCommand (spray-compensation model).
  function applyRecoil(c, kick) {
    if (!kick) return;
    c._recoil.pitch = clamp(c._recoil.pitch + num(kick.pitch, 0), -0.5, 0.5);
    c._recoil.yaw = clamp(c._recoil.yaw + num(kick.yaw, 0), -0.5, 0.5);
  }
  function viewAngles(c) {
    return { yaw: wrapYaw(c.yaw + c._recoil.yaw),
      pitch: clamp(c.pitch + c._recoil.pitch, -PITCH_LIMIT, PITCH_LIMIT) };
  }

  function setEnabled(c, enabled) {
    c.enabled = !!enabled;
    if (!c.enabled) clearInputs(c);
  }
  // Blur / pointer-unlock / rebind: nothing may stay stuck down.
  function clearInputs(c) {
    c._codes = {}; c._actions = {}; c._pad = null; c._padPrev = {};
    c._pressed = []; c._pendingDodge = null; c._lastTap = {};
  }

  // Build one tick command. Consumes pressed edges, pending dodge and
  // weapon-changed flag. Analog stick + keys sum, then normalize >1 —
  // the same shape sanitizeInput clamps server-side.
  function sample(c, tick, opts) {
    opts = opts || {};
    tick = Math.round(num(tick, 0, 0));
    var dtTicks = c._lastSampleTick == null ? 1
      : clamp(tick - c._lastSampleTick, 0, c.config.tickRate);
    c._lastSampleTick = tick;

    var moveX = (actionDown(c, 'right') ? 1 : 0) - (actionDown(c, 'left') ? 1 : 0);
    var moveZ = (actionDown(c, 'forward') ? 1 : 0) - (actionDown(c, 'back') ? 1 : 0);
    if (c._pad && c.enabled) {
      var stick = applyDeadzone(num(c._pad.axes[0], 0), num(c._pad.axes[1], 0),
        c.config.deadzone);
      moveX += stick[0]; moveZ += -stick[1];
      var look = applyDeadzone(num(c._pad.axes[2], 0), num(c._pad.axes[3], 0),
        c.config.deadzone);
      var rate = c.config.gamepadLookRadSec * dtTicks / c.config.tickRate;
      c.yaw = wrapYaw(c.yaw - look[0] * rate);
      c.pitch = clamp(c.pitch + (c.config.invertY ? look[1] : -look[1]) * rate,
        -c.config.pitchLimit, c.config.pitchLimit);
    }
    var mag = Math.hypot(moveX, moveZ);
    if (mag > 1) { moveX /= mag; moveZ /= mag; }

    // Recoil decay, tick-count based so prediction matches authority.
    var keep = Math.pow(1 - c.config.recoilRecoverPerTick, dtTicks);
    c._recoil.pitch *= keep; c._recoil.yaw *= keep;
    if (Math.abs(c._recoil.pitch) < 1e-6) c._recoil.pitch = 0;
    if (Math.abs(c._recoil.yaw) < 1e-6) c._recoil.yaw = 0;

    var aim = c.config.recoilInCommand ? viewAngles(c)
      : { yaw: c.yaw, pitch: c.pitch };
    var dodge = c._pendingDodge;
    var cmd = {
      seq: c.seq++,
      tick: tick,
      subTick: clamp(num(opts.subTick, 0), 0, 0.999999),
      moveX: moveX, moveZ: moveZ,
      yaw: aim.yaw, pitch: aim.pitch,
      buttons: {
        fire: actionDown(c, 'fire'),
        jump: actionDown(c, 'jump'),
        crouch: actionDown(c, 'crouch'),
        sprint: actionDown(c, 'sprint'),
        altFire: actionDown(c, 'altFire'),
        reload: actionDown(c, 'reload'),
        use: actionDown(c, 'use'),
        dodge: !!dodge
      },
      dodge: dodge ? { x: dodge.x, z: dodge.z } : null,
      weaponSlot: c.weaponSlot,
      weaponChanged: c._weaponChanged,
      pressed: c._pressed.slice(),
      viewTick: isNum(opts.viewTick) ? opts.viewTick : tick
    };
    c._pressed = []; c._pendingDodge = null; c._weaponChanged = false;
    return cmd;
  }

  function snapshot(c) {
    return JSON.parse(JSON.stringify({ config: c.config, bindings: c.bindings,
      yaw: c.yaw, pitch: c.pitch, seq: c.seq, weaponSlot: c.weaponSlot }));
  }
  function restore(snap) {
    snap = snap || {};
    var c = createController(Object.assign({}, snap.config,
      { bindings: snap.bindings, yaw: snap.yaw, pitch: snap.pitch,
        weaponSlot: snap.weaponSlot }));
    c.seq = Math.round(num(snap.seq, 0, 0));
    return c;
  }

  // Browser glue. Host owns pointer-lock request (must be a user
  // gesture); attach only listens. Returns detach(). opts:
  // {requireLock:true, preventDefault:['Tab','Space'], onEvent(fn),
  //  getTick(fn)} — getTick stamps edges; default 0 (sample tick rules).
  function attach(c, target, opts) {
    opts = opts || {};
    if (!target || typeof target.addEventListener !== 'function') return null;
    var getTick = typeof opts.getTick === 'function' ? opts.getTick
      : function () { return 0; };
    var prevent = opts.preventDefault || ['Tab'];
    function emit(events) {
      if (typeof opts.onEvent === 'function' && events.length) opts.onEvent(events);
    }
    function onKey(down) {
      return function (e) {
        if (prevent.indexOf(e.code) >= 0 && e.preventDefault) e.preventDefault();
        if (e.repeat) return;
        emit(setCode(c, e.code, down, getTick()));
      };
    }
    var kd = onKey(true), ku = onKey(false);
    function mm(e) {
      if (opts.requireLock !== false && !c.pointerLocked) return;
      addMouseDelta(c, e.movementX || 0, e.movementY || 0,
        { sensScale: opts.sensScale });
    }
    function md(e) { emit(setCode(c, 'Mouse' + e.button, true, getTick())); }
    function mu(e) { emit(setCode(c, 'Mouse' + e.button, false, getTick())); }
    function wh(e) {
      var code = e.deltaY < 0 ? 'WheelUp' : 'WheelDown';
      emit(setCode(c, code, true, getTick()));
      emit(setCode(c, code, false, getTick()));
    }
    function blur() { clearInputs(c); }
    function plc() {
      var doc = target.ownerDocument || (typeof document !== 'undefined' ? document : null);
      c.pointerLocked = !!(doc && doc.pointerLockElement);
      if (!c.pointerLocked) clearInputs(c);
    }
    target.addEventListener('keydown', kd);
    target.addEventListener('keyup', ku);
    target.addEventListener('mousemove', mm);
    target.addEventListener('mousedown', md);
    target.addEventListener('mouseup', mu);
    target.addEventListener('wheel', wh);
    target.addEventListener('blur', blur);
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('pointerlockchange', plc);
    }
    return function detach() {
      target.removeEventListener('keydown', kd);
      target.removeEventListener('keyup', ku);
      target.removeEventListener('mousemove', mm);
      target.removeEventListener('mousedown', md);
      target.removeEventListener('mouseup', mu);
      target.removeEventListener('wheel', wh);
      target.removeEventListener('blur', blur);
      if (typeof document !== 'undefined' && document.removeEventListener) {
        document.removeEventListener('pointerlockchange', plc);
      }
      clearInputs(c);
    };
  }

  return {
    version: VERSION, ACTIONS: ACTIONS, DEFAULT_BINDINGS: DEFAULT_BINDINGS,
    sanitizeConfig: sanitizeConfig, sanitizeBindings: sanitizeBindings,
    createController: createController, rebind: rebind,
    exportBindings: exportBindings, importBindings: importBindings,
    actionDown: actionDown, setCode: setCode, addMouseDelta: addMouseDelta,
    setGamepad: setGamepad, applyDeadzone: applyDeadzone,
    applyRecoil: applyRecoil, viewAngles: viewAngles,
    setEnabled: setEnabled, clearInputs: clearInputs, sample: sample,
    snapshot: snapshot, restore: restore, attach: attach,
    sensFromCm360: sensFromCm360, zoomSensScale: zoomSensScale,
    wrapYaw: wrapYaw
  };
});
