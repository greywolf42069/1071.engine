// Greybox proof harness — NOT a game. Drives the SDK tick core with
// scripted bots over a loopback transport to prove server authority,
// prediction/reconciliation, interpolation and lag comp end to end.
// Run: node examples/proof-harness.cjs
'use strict';
const T = require('../tick-core.js');

const TICK = 64, SECONDS = 10, PLAYERS = 12;
const obstacles = [[-4, 0, -4, 4, 3, -3], [-12, 0, 6, -8, 3, 10], [8, 0, 6, 12, 3, 10]];
const worldOpts = { tickRate: TICK, seed: 1071, bounds: [-16, 16, -16, 16], obstacles };
const server = T.createServer(Object.assign({ maxRewindMs: 200 }, worldOpts));

// 12 clients, each with a predictor + interpolator, linked by loopback
// transports with ~47ms latency each way (3 pumps at 64 tick).
const clients = [];
for (let i = 0; i < PLAYERS; i++) {
  const id = 'p' + i;
  const angle = (i / PLAYERS) * Math.PI * 2;
  server.addClient(id, { x: Math.cos(angle) * 12, z: Math.sin(angle) * 12,
                         yaw: Math.atan2(Math.cos(angle), Math.sin(angle)), team: i % 2 });
  const link = T.createLoopback({ latencyPumps: 3 });
  const pred = T.createPredictor(Object.assign({ entityId: id }, worldOpts));
  pred.reset(server.makeSnapshot());
  const interp = T.createInterpolator({ tickRate: TICK, delayMs: 100 });
  const client = { id, link, pred, interp, seq: 0, errors: [] };
  link.a.onMessage(msg => {           // snapshot from server
    const r = pred.reconcile(msg);
    client.errors.push(r.error);
    interp.push(msg);
  });
  link.b.onMessage(msg => server.receiveInput(id, msg)); // input to server
  clients.push(client);
}

let kills = 0, shots = 0;
for (let tick = 0; tick < TICK * SECONDS; tick++) {
  for (const c of clients) {
    // Scripted bot: run toward centre-ish orbit, fire at intervals.
    // viewTick = what this client currently sees (interp delay behind).
    const me = c.pred.world.entities.get(c.id);
    const yaw = Math.atan2(-me.pos.x, -me.pos.z) + Math.PI; // face centre
    const cmd = { seq: c.seq++, tick, subTick: (tick % 7) / 7,
      moveZ: 1, moveX: Math.sin(tick / 30 + c.seq) * 0.5,
      yaw, pitch: 0,
      buttons: { fire: tick % 16 === 0, jump: tick % 200 === 0 },
      viewTick: Math.max(0, server.world.tick - 6.4) };
    c.pred.predict(cmd);
    c.link.a.send(cmd);
    c.link.pump();
  }
  const r = server.advance(1000 / TICK);
  for (const e of r.events) {
    if (e.type === 'damage' && e.killed) kills++;
    if (e.type === 'damage' || e.type === 'fire') shots++;
  }
  for (const c of clients) { c.link.b.send(r.snapshot); c.link.pump(); }
}

const allErrors = clients.flatMap(c => c.errors);
const avg = allErrors.reduce((a, b) => a + b, 0) / allErrors.length;
const max = Math.max(...allErrors);
console.log(`proof harness: ${PLAYERS} clients, ${TICK} tick, ${SECONDS}s, loopback latency 3 pumps`);
console.log(`server tick ${server.world.tick}, state hash ${T.hashState(server.world)}`);
console.log(`shots resolved server-side ${shots}, kills ${kills}`);
console.log(`inputs accepted ${server.stats.inputsAccepted}, dropped ${server.stats.inputsDropped}, rewinds clamped ${server.stats.rewindsClamped}`);
console.log(`prediction error avg ${avg.toFixed(4)}m max ${max.toFixed(4)}m over ${allErrors.length} reconciles`);
console.log('scores', JSON.stringify(server.world.scores));
