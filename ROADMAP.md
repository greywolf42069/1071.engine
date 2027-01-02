# 1071.engine — audit at 8bb892d (v0.7.0) + 0.8 proposal
2027-01-01, Spike, read-only. No push/publish.

## What it is
805 lines total. core.js (203) classic script, lexical `Engine1071`, frozen 12 exports:
advance, pixelCap, nextRatio, frameProbe, stick, axes, blocked, slide, stereo,
soundField, roundedBox, vessel, pillow (13 listed in return, core.js:202).
cue-bank.js (52) standalone, CJS-exportable. 4 examples (orbit/slide/listen/cues),
3 test files, docs/production.md, AGENTS.md doctrine, MIT LICENSE.
No package.json, no tags, no ESM/types, no CI, no build step.

## Tests exact (Node v24.22.1, workspace copy)
- `node tests/core.cjs` PASS: "1071.engine core passed / Input and sliding passed /
  Stereo orientation, attenuation and disposal passed"
- `node tests/cue-bank.cjs` PASS: "Cue playback, replacement, cancellation, bounds and retry passed"
- `node tests/mesh.cjs` FAIL out of box: Cannot find module 'three' (tests/mesh.cjs:3).
  With three@0.188.0 installed beside it: PASS all three (rounded box / vessel / pillow),
  with THREE_CJS_DEPRECATED warning — require('three') removal is coming upstream.
- README:14-19 test instructions omit mesh.cjs; mesh instructions at README:88 assume
  Three installed, but nothing pins which Three version. Verified only against 0.188.0.

## Audit catches (file:line)
1. Version skew: README.md:5 says 0.7.0, core.js:2 header still "0.6.0". cue-bank.js
   has no version/SPDX header at all (core.js:1 has SPDX MIT, cue-bank none).
2. docs/production.md:3 stale: "Only the four runtime primitives in the README ship
   in 0.1.0" — false at 0.7.0, 13 exports + cue bank ship.
3. No geometry example: roundedBox/vessel/pillow (README:76-104, ~half of core.js)
   have zero examples; examples/ covers only advance/pixelCap, input/slide, stereo/
   soundField, cue bank. frameProbe/nextRatio also example-less (orbit uses pixelCap only).
4. core.js not requireable: tests load it via vm+string concat (tests/core.cjs:5,
   tests/mesh.cjs:5). cue-bank.js:52 does CJS export. Inconsistent — integrators on
   bundlers/Node must copy the vm trick or classic-script it. No ESM, no .d.ts.
5. README:7 "stereo positioning, input mixing, planar collision, simulation stepper,
   resolution policy and performance probe" undersells geometry helpers shipped
   0.4-0.6; headline still reads like 0.3. Geometry is the differentiator, buried at :76.
6. AGENTS.md:9 "Keep the HEEL copy of core.js identical to the tested upstream
   revision" — no checksum/version export to verify that with. Engine1071 has no
   .version field; skew (catch 1) proves the gap.
7. LICENSE clean MIT, © 2027 1071.engine contributors. No NOTICE, no HEEL asset
   leakage in repo. README:3 links HEEL live site — only outbound dependency.
8. API surface vs README: all documented contracts match code on spot check
   (advance 250ms/1-60 core.js:17-27; pixelCap 1.55/845k/1.51M core.js:7;
   nextRatio 760/455 core.js:12; stereo pan .77/gain 1+.16d core.js:86-87;
   cue play cancel/retry cue-bank.js:18-47). No overclaim found. Honest limits
   stated (tunneling README:67, no occlusion :74, tick parity :43).

## Missing for a sellable/adoptable 0.8
- package.json (name/version/scripts/exports, three as peer/dev dep pinned)
- ESM entry + types, or at minimum CJS export parity with cue-bank
- Version export + header sync; git tag v0.7.0 retroactively
- Geometry demo page (roundedBox/vessel/pillow in one scene = the screenshot)
- CI running core+cue-bank+mesh on push; README test block listing all three
- CHANGELOG (history currently only in commit messages 0.3-0.7)
- npm publish decision + name check (1071.engine vs heelsdk) — Wolf gate, money

## 0.8 scope ranked, money/launch first
1. **Packaging that makes it adoptable**: package.json, ESM+CJS exports, .d.ts,
   version export, tag. Without this nobody can `npm i` it; with it, HEEL fork
   (WavesDEX GUI base per Wolf Dec 31) consumes it as a real dependency.
2. **Geometry showcase example** (one page, three helpers, orbit controls):
   the visual proof for X/README hero; cheapest marketing asset available.
3. **CI + pinned three + mesh in default test run**: kills the out-of-box fail,
   protects HEEL-copy-identical rule with a checksum script.
4. **Docs truth pass**: production.md:3, core.js:2, README headline geometry,
   CHANGELOG from commit history. One commit, zero risk.
5. **Then features only if HEEL needs them**: save-state helper, scene
   enter/exit listener registry (production.md:12 asks for it), fixed-tick
   accumulator (README:43 admits gap). No multiplayer/editor — README:7
   already scopes them future, keep it that way until revenue.

## Not proposed
No rewrite, no framework, no bundler requirement for browser users — classic
script path stays. No publish/push without Wolf go.

---
# Scope update 2027-01-01 evening — complete reusable UT-style shooter SDK
Wolf via Lotus: SDK complete, reusable Unreal Tournament-style shooter.
HEEL staging link held Lotus-side (~90%, 30-min story, mature warning, launch
TBA Wolf) — not audited here, not promoted. Engine audit stands; below is
what 0.7 has vs a UT shooter, ranked. This supersedes "no multiplayer/editor"
above: netcode is now roadmap, sequenced last-but-designed-first.

## Exists in 0.7 (foundation, shooter-usable)
- Sim stepper advance (variable fractional, 250ms cap) — NOT fixed-tick
- Input mixing stick/axes (WASD+pointer, deadzone) — no mouse-look/pointer-lock,
  no fire/jump/crouch/weapon-switch action map, no gamepad, no rebinding
- Planar collision blocked/slide vs AABB rects — no height, gravity, jump,
  stairs, slopes, capsule, raycast; tunneling admitted README:67
- Resolution policy pixelCap/nextRatio + frameProbe GPU timer
- Positional stereo + soundField + cue-bank dialogue channel
- Three geometry helpers roundedBox/vessel/pillow (props/fixtures, not level geo)
- Doctrine AGENTS.md: sim-time, input actions, perf measurement — right instincts

## Missing shooter systems, ranked by dependency
1. **Fixed-tick sim + entity/world model** — deterministic tick accumulator
   (README:43 gap), entity registry, spawn/despawn, seeded RNG. Everything
   below (bots, netcode, replay) blocks on this. Design first, ship first.
2. **Player controller** — pointer-lock mouse-look, gravity/jump/crouch,
   capsule vs 3D collision (extend slide to height/floors), UT movement feel
   (dodge-jump optional), respawn points + spawn protection.
3. **Weapons + hitscan/projectiles** — weapon defs (damage, rate, spread,
   ammo, alt-fire UT-style), hitscan ray vs entity/world, projectile sim
   (rocket/flak/shock ball), tracers/muzzle/impact hooks, viewmodel hooks.
4. **Health/damage/death** — HP/armor, damage events + attribution, kill feed
   data, respawn timer, frag/score, match rules (DM/TDM/CTF-lite), timer,
   win condition, intermission.
5. **Maps** — map format (brushes/boxes + spawn/pickup/weapon pads), loader,
   one greybox arena proving loop, collision derived from map not hand rects.
   Pickups: health/armor/ammo/weapon respawn timers.
6. **Bots/AI** — nav graph over map, seek/strafe/fire skill tiers, target
   acquisition, item runs. UT without bots is empty servers; bots = single-
   player product + netcode test load.
7. **HUD/menus** — crosshair, HP/armor/ammo, scoreboard, kill feed, damage
   direction, settings (sens/FOV/bindings), pause. DOM overlay, host-skinnable.
8. **Netcode** — server-authoritative fixed tick, input sequencing, snapshot
   interpolation, client prediction+reconcile, lag-comp hitscan, lobby/room
   codes, WebRTC or WebSocket transport. production.md:21-23 already sketches
   this correctly. Biggest lift, highest hosting cost — Wolf money gate.
9. **Packaging/editor** — package.json/ESM/types/CI from 0.8 list above, plus
   map editor-lite (place boxes/spawns/pads, export JSON) only after map
   format freezes.

## Revised 0.8 proposal (one release, playable proof)
0.8 = **single-player arena deathmatch vs bots, greybox map, 2 weapons
(hitscan + projectile), full loop spawn→frag→respawn→score→win**, built on:
fixed-tick core, player controller, weapons/damage, map+pickups, basic bots,
HUD. Packaging (item 9 partial: package.json/ESM/version/CI) rides along.
Netcode designed in 0.8 (tick/input/snapshot shapes frozen), shipped 0.9.
Rationale money/launch: playable UT loop in browser, no install, is the demo
that sells SDK + HEEL; netcode before fun is burn. Each system: example page
+ node tests per AGENTS.md doctrine, HEEL copy stays identical/checksummed.

## Risks / gates
- Scope is 5-10x current 805 lines; sequence strictly, no parallel systems.
- Hosting netcode = recurring cost, Wolf gate. npm/name publish = Wolf gate.
- HEEL staging is horror/story; shooter SDK is separate product surface —
  shared core, separate examples, no HEEL assets in SDK (LICENSE clean).

---
# Scope update 2027-01-01 night — CS2-style tick engine, 12-player, gore
Wolf direct: CS2-style tick engine multiplayer, 12-player lobby, gore.
This supersedes the UT-style 0.8/0.9 split above (bots-first, netcode last).
Audit catches 1-8 above stand unchanged. New center of gravity: netcode
is the product, not the finale. Single-player/bots become test harness
for the tick sim, not the shipping loop.

## Architecture commitments (freeze before code)
- **Fixed tick**: sim at fixed rate (64 tick default, configurable 32/64/128),
  accumulator decoupled from render; advance() variable stepper replaced
  inside sim, kept only as render interpolation driver. Deterministic:
  seeded RNG, no Math.random/Date.now in sim, fixed-point or strict
  float-order rules documented.
- **Sub-tick input** (CS2 lesson): inputs timestamped within tick, server
  orders fire/move events by timestamp, not tick bucket. Hitreg fairness
  claim rests on this; design it in from day one, retrofit is a rewrite.
- **Server authoritative**: server owns entity state, damage, score;
  clients send inputs only (move/look/fire/use, sequenced, acked).
  No client position/damage claims accepted, ever.
- **Client prediction + reconciliation**: local player predicted with same
  sim code (shared core, HEEL-copy-identical rule applies to sim module),
  server snapshot corrects, rewind+replay unacked inputs. Prediction
  error metric exposed (frameProbe-style) — visible proof, not vibes.
- **Interpolation**: remote entities rendered ~100ms behind server time,
  snapshot buffer, extrapolation capped then freeze. No teleport smoothing
  hacks hiding packet loss; loss is shown in net graph.
- **Lag compensation**: server keeps per-tick entity history ring (1s),
  hitscan rewinds target to shooter's view time (clamped, e.g. 200ms max),
  then restores. Rewind window + clamp are anti-cheat surface, documented.
- **Hitreg**: hitscan + projectile both server-resolved; hitbox set per
  entity (head/torso/limbs multipliers), spread/recoil server-seeded so
  client tracer matches server result. Hit confirm event to shooter only.
- **Transport**: WebSocket first (browser-native, no TURN cost); WebRTC
  datachannel as 0.9 upgrade if head-of-line blocking measured. Snapshot
  delta compression + interest management sized for 12 players — small
  enough for full snapshots at 64 tick, delta is optimization not blocker.

## Lobby / matchmaking
- **12-player lobby**: room codes, host/join, ready-up, team split 6v6
  (FFA 12 also), map/mode pick, countdown, drop-in spectate, reconnect
  with state resync. Lobby state machine server-side, host migration =
  server process is host, no peer host advantage.
- **Matchmaking**: 0.8 = room-code + quick-join public list (no accounts,
  display name only). 0.9 = skill rating, ranked queue, party join —
  needs accounts/persistence, Wolf money/ops gate.
- **Anti-cheat floor**: server auth + input sanity (speed/angle/fire-rate
  clamps), lag-comp clamp, no client-trusted anything. VAC-style client
  attestation out of scope, stated plainly.

## Gore system
- **Damage-localized**: hitbox-driven blood spray direction/amount,
  wound decals on entity + world blood decals (pooled, capped, fade),
  death ragdoll (simple jointed boxes, server-seeded impulse so all
  clients see same corpse), dismemberment hooks per hitbox on lethal
  overkill (head/limb detach events).
- **Replicated as events, not state**: gore spawns from server damage
  events (hit point, normal, damage, hitbox), clients simulate particles
  locally — zero extra snapshot bandwidth, identical cause, cosmetic
  variance acceptable and stated.
- **Controls**: gore intensity setting (off/reduced/full), mature-content
  warning gate like HEEL staging, performance cap via pixelCap-style
  particle budget + frameProbe. Gore off must not change hitreg/sim.
- **Assets**: procedural particles/decals only in SDK, no HEEL assets
  (LICENSE clean, catch 7 stands).

## Revised 0.8 / 0.9 split
**0.8 = tick engine playable multiplayer proof.** Fixed-tick deterministic
sim + entity model, player controller (pointer-lock, gravity/jump/crouch,
capsule collision), 2 weapons (hitscan + projectile), health/damage/
respawn/score, greybox map + pickups, server-authoritative netcode
(prediction, reconciliation, interpolation, lag comp, hitreg), 12-player
room-code lobby (6v6/FFA), gore v1 (blood spray/decals, ragdoll, intensity
setting), HUD + net graph, bots as fill/test load only. Packaging rides
along: package.json/ESM/types/version export/CI/pinned three (catches
1-6 fixes), docs truth pass, CHANGELOG. Proof bar: 12 clients (bots fill)
on one server, prediction error + hitreg rewind shown in net graph,
recorded demo = launch asset.
**0.9 = scale + polish.** Matchmaking (rating/ranked/party, accounts gate),
WebRTC transport if measured need, snapshot delta + interest mgmt,
dismemberment full + corpse persistence, map editor-lite after format
freeze, more weapons/modes (CTF-lite), spectator/replay from input log,
hosting hardening (rate limits, room TTL, abuse controls).

## Risks / gates (updated)
- Scope now netcode-first: biggest lift moved into 0.8. Sequence strictly:
  tick sim → controller/weapons offline → server auth → prediction →
  lag comp/hitreg → lobby → gore. No parallel systems.
- Hosting 12-player rooms = recurring server cost, Wolf gate before any
  public server. Local/LAN + self-host instructions ship regardless.
- Determinism discipline is the whole ballgame: one Math.random in sim
  breaks prediction/replay. CI test: same input log → same state hash.
- Gore + mature warning: platform/store policy check before publish,
  Wolf gate. Intensity-off path is the compliance escape hatch.
- npm/name publish still Wolf gate. No push/publish in this proposal.

---
# Roadmap final 2027-01-01 — next extraction pick
Candidates from HEEL: footfall / visibility / hands / world.

## Pick: visibility (one only)
Extract HEEL visibility into SDK module `visibility.js`: deterministic
raycast + line-of-sight + visibility-set queries over AABB world geometry
and capsule entities. Not footfall (audio polish, stereo/cue-bank already
ship, low blocker value), not hands (viewmodel/interaction is asset- and
game-feel-heavy, HEEL-specific, poor SDK reuse until weapons freeze), not
world (map format is the biggest lift and freezes too much too early;
greybox harness already proves loop without it).

Rationale money/launch/reuse:
- **Blocker for the product Wolf picked**: CS2 tick MP hitreg, lag-comp
  rewind, bot target acquisition, and anti-wallhack interest management
  all need the same LOS/raycast answer on server and client. Build once,
  deterministic, or every system invents its own and prediction diverges.
- **Launch proof**: visibility is demoable in one greybox page (rays,
  LOS tint, visible-set count for 12 entities) and measurable (queries/sec
  in frameProbe style) — screenshot + number, no assets, no hosting cost.
- **SDK reusability**: horror (HEEL monster sight/hearing gates), shooter
  (hitreg/bots), stealth, editor-lite validation all consume identical
  contract. Pure math, zero deps, classic-script + CJS like cue-bank,
  fits 805-line doctrine; footfall/hands/world each drag assets or format.
- **Anti-cheat/money**: server visibility sets = don't send hidden players
  (wallhack surface cut) and snapshot bandwidth cut for 12p rooms —
  hosting cost down, integrity claim up. No other candidate pays both.

## Module contract (freeze)
`Engine1071Visibility` frozen exports, no Math.random/Date.now, inputs
plain arrays/objects, outputs reused via optional `out`:
- `rayBox(origin, dir, box, maxDist, out)` -> hit dist/normal/point or null;
  box = [minX,minY,minZ,maxX,maxY,maxZ], dir normalized by caller, slab test.
- `rayCapsule(origin, dir, capsule, maxDist, out)` -> hit + hitbox zone
  (head/torso/limb) for hitreg multipliers; capsule = pos/radius/height.
- `cast(origin, dir, world, entities, maxDist, out)` -> nearest hit
  (world vs entity, entity id + zone), deterministic tie-break by id.
- `lineOfSight(a, b, world)` -> bool, world-only occlusion, epsilon rule
  documented (grazing contact = blocked, stated plainly).
- `visibleSet(viewer, entities, world, fovCos, maxDist, outIds)` -> ids
  in FOV + LOS, sorted; server interest/anti-wallhack + bot acquisition.
- `occlusion(a, b, world)` -> 0..1 fraction for audio muffling later
  (footfall extraction then rides this, not before).
Version export + SPDX header from birth (catches 1/6 not repeated);
HEEL copy identical + checksum script in CI.

## Tests / example plan
- Node tests `tests/visibility.cjs`: slab hit/miss/grazing, capsule zones,
  nearest-hit tie-break, LOS blocked/clear/epsilon, visibleSet FOV+LOS+
  sort, occlusion endpoints, determinism (same inputs -> same outputs,
  10k random-seeded rays hash-equal across runs), perf smoke (queries/sec
  floor, not flaky-tight).
- Example `examples/visibility.html`: top-down greybox, draggable viewer,
  11 bot capsules, rays + LOS tint + visible count + queries/sec HUD;
  doubles as anti-wallhack/interest demo for launch post.
- Integration order: visibility -> tick sim cast() for hitscan/lag-comp ->
  visibleSet in snapshot interest -> bots acquisition. Footfall next
  after (occlusion() already landed), hands after weapons freeze, world
  format last with editor-lite in 0.9.
- Gates unchanged: no push/publish/hosting without Wolf go.

---
# Roadmap update 2027-01-01 late — weapons module built
SDK head f67acbb 0.10 footfall pushed (Lotus). Next-module pick among
weapons / controller / match: **weapons**. Controller movement already
lives in tick-core (accel/gravity/jump/crouch/AABB slide); match rules
need damage attribution first; tick-core's single hardcoded weapon
(damage/rate/spread/range, no ammo) was the ceiling on every shooter
claim. Weapons is also the contract hands/viewmodel and gore events
build on — hands stay after weapons freeze, per earlier order.

Built workspace-only, no push: `src/weapons.js` (6 presets pistol/
rifle/smg/shotgun/sniper/rocket, custom defs sanitized/clamped,
loadout ammo/reload/switch/cooldown tick timers, deterministic
hash spread + recoil pattern/decay, falloff + zone damage, hitscan
via injected visibility.cast, projectiles with splash + LOS block,
snapshot/restore), `tests/weapons.cjs` 15/15, `examples/weapons.html`
range demo, README + package.json (`./weapons` export, test chain).
Full suite: tick 14 + visibility 17 + footfall 13 + weapons 15.

Order from here: match (health/armor attribution, frag/score, rounds/
timer/win, kill-feed events — consumes weapons damage events) →
controller polish (pointer-lock input mapping, dodge, spawn protection)
→ bots/nav → lobby/transport → gore events → world format last (0.9).
Gates unchanged: no push/publish/hosting without Wolf go; Lotus pushes
SDK bundles under standing rule.

---
# Roadmap update — match module built
Built workspace-only: `src/match.js` (ffa/team/rounds, health+armor
attribution, frags/deaths/assists, respawn/spawn selection, rounds/
timer/win, kill-feed events, snapshot/restore), tests 16/16,
`examples/match.html`, README/package `./match`.
Order: controller polish → bots/nav → lobby/transport → gore → world last.

# Roadmap update — controller, bots/nav, lobby/transport built
Controller (0.13.0): pointer-lock look, rebindable actions, gamepad
mapping and deadzone, double-tap dodge, weapon slots, recoil
view-punch, snapshot/restore, tests 16/16, `examples/controller.html`.
Bots/nav (0.14.0): nav grid rasterize, A-star no corner cutting, LOS
smoothing, waypoint graph, bot brain skill tiers, perception, reaction,
aim, burst, strafe, hunt, stuck recovery, snapshot/restore, tests
20/20, `examples/bots.html`.
Lobby/transport (0.15.0): 12-player room codes, host migration,
ready/countdown, reconnect tokens, bots-only fill, reliable and
unreliable framing with ack/retransmit/dedupe, loopback hub, session
rate limit, tests 17/17, `examples/lobby.html`.
Order: gore events, then world format last.

# Roadmap update — gore built
Gore (0.16.0): event-replicated spray, wound and world decals pooled,
capped and fading, jointed ragdoll with seeded impulse, dismember
hooks full-only on head/limb overkill, intensity off/reduced/full
with mature gate, frame-budget particle cap, server emit-only mode,
snapshot/restore, tests 16/16, `examples/gore.html`.
Order: world format last.

# Roadmap update — world format built, module list complete
World (0.17.0): 1071.world v1 JSON brushes, spawns, pickups,
triggers, waypoints, lights, normalize and validate never-throws
with errors and warnings, canonical serialize and parse,
order-independent FNV hash for lobby map check, editor-lite builder,
compileMap feeding tick, visibility, footfall, match and bots shapes,
greyboxArena proof map, tests 20/20, `examples/world.html`.
Last module on the order. Remaining: integration packaging, then
hosting and publish gates.

# Roadmap update — integration packaging built
Integration (0.18.0): unified root entry index.js with version
0.18.0, per-module subpath exports, TypeScript declarations beside
each module, package.json full-suite test and proof scripts,
CI definition docs/ci.yml.example for Node 18/20/22, workflow path gated on credential scope, examples hub, all-module
greybox proof, integration tests 19/19, CHANGELOG.md.
Module list complete. Remaining: hosting and publish gates.
