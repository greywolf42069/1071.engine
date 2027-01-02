# 1071.engine

Browser game runtime extracted from [HEEL](https://heel-8711-hall.pluckyperch45.chatgpt.site), a psychological horror game made for the MDINU community.

**0.18.0 · MIT · optional Three.js geometry helper**

This SDK contains stereo positioning, input mixing, planar collision, the simulation stepper, resolution policy and performance probe used by HEEL. The renderer, character rigs, audio, story and assets still live in the game. 0.8 added the multiplayer tick core, 0.9 added deterministic visibility, 0.10 added footfall surface audio, 0.11 added weapons, 0.12 added match state and ROADMAP.md, 0.13 added controller input, 0.14 added bots and navigation, 0.15 added lobby and transport framing, 0.16 added event-replicated gore, 0.17 added the world format, 0.18 adds integration packaging. Editor tools are future work.

## Run it

Open [examples/orbit.html](examples/orbit.html) locally after cloning. The point completes a revolution every six seconds of simulation time. Pause freezes the clock. Resize the window to see how the drawing buffer scales.

From the repository root, run the tests with Node 18 or newer.

```sh
node tests/core.cjs
node tests/cue-bank.cjs
node tests/tick.cjs
node examples/proof-harness.cjs
node tests/visibility.cjs
node tests/footfall.cjs
node tests/weapons.cjs
node tests/match.cjs
node tests/controller.cjs
node tests/bots.cjs
node tests/lobby.cjs
node tests/gore.cjs
node tests/world.cjs
node tests/integration.cjs
```

## Integrate

Load core.js as a classic script before your game. The browser exposes a shared lexical binding named Engine1071. Store elapsed time in milliseconds and express motion in units per second.

```html
<body>
<script src="core.js"></script>
<script>
let previous = performance.now()
let distance = 0
function move(dt) { distance += 3 * dt }
function frame(now) {
  Engine1071.advance(now - previous, move)
  previous = now
  document.body.textContent = distance.toFixed(2) + ' metres'
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
</script>
```

| API | Contract |
| --- | --- |
| advance(elapsedMs, step) | Consume up to 250 ms in steps no longer than 1/60 second. Pass seconds to step. Return false from step to interrupt. Returns the step count. |
| pixelCap(width, height, dpr, coarse) | Pass positive CSS dimensions and device pixel ratio. Caps ratio at 1.55 and targets at most 845,000 coarse-pointer pixels or 1,510,000 desktop pixels before rounding. |
| nextRatio(ratio, cap, elapsedMs) | Call once per 24 active frames. Reduce above 760 ms, raise below 455 ms. The lower bound is the smaller of 0.65 and the cap. |
| frameProbe(renderer) | Supply a renderer with getContext() for optional WebGL 2 timer queries. Call start before simulation, draw before rendering and end after submission. summary() returns text and resets the CPU averages. |

Reset the previous timestamp on resume. The stepper discards long stalls and allows fractional steps. A networked simulation requiring exact tick parity needs its own fixed tick accumulator.

## Development

Read [the production playbooks](docs/production.md) and [contributor guidance](AGENTS.md). Preserve the [MIT notice](LICENSE) when redistributing. HEEL creative material is outside this repository.

## Input and collision

Open [Slide](examples/slide.html) and steer through three barriers with WASD or a pointer drag. Hold a diagonal against a wall to test sliding. Release the pointer outside the canvas to check capture cleanup.

- **stick(dx, dy, travel, out)** converts pixel displacement into x and z axes, preserving partial deflection and limiting full travel to a unit circle. Use positive travel.
- **axes(keys, x, z, deadzone, out)** adds WASD key states to the stick. Forward is negative z. The default radial dead zone is 0.105. Divide speed by Math.max(1, m) using the returned magnitude m to cap diagonals without losing analog speed.
- **blocked(rects, x, z, padding)** tests a point against rectangles ordered [minX, maxX, minZ, maxZ]. Padding expands each side. Exact edge contact is legal.
- **slide(position, dx, dz, rects, padding)** tests x then z and mutates the supplied position. Height is preserved. This is discrete planar collision. Keep displacement per step below the thinnest obstacle or subdivide long moves to avoid tunneling. Stairs and floor selection belong to the scene.

Reuse the optional output objects in hot paths. The application owns pointer capture, cancellation and binding choices. Run node tests/core.cjs after changing the helpers.

## Positional sound

Open [Listen](examples/listen.html) in a browser. Press Play, turn from 0° to 180° and increase distance. The mono air sample is generated locally. Pan changes from right to left and gain drops with distance.

- **stereo(dx, dz, yaw, volume, out)** returns pan and gain for a horizontal source offset from the listener. Yaw is in radians. Zero faces negative Z. The first world unit softens panning near the listener. Gain is volume divided by 1 + 0.16 times distance, with distance clamped to at least one.
- **soundField(context, bus)** uses a Web Audio context and an output node. Call play(buffer, x, z, volume, listener, yaw) with a decoded AudioBuffer and a listener with x and z properties. The result is an AudioBufferSourceNode. Use addEventListener for additional ended callbacks so the field retains its cleanup handler.
- Call update(listener, yaw) after movement. Changed parameters approach their targets with a 25 ms time constant. Ended sounds disconnect automatically. Check size for the active count and call clear() when leaving the scene. Handle autoplay permission, pause policy and long voice playback in the host.

The model uses stereo balance and distance. It does not simulate elevation, occlusion or room reflections.

## Rounded furniture and surface meshes

Pass your Three.js namespace to roundedBox. It returns a unit BoxGeometry with loops concentrated near edges. Scale the mesh to the same width, height and depth you passed in. The normals compensate for that scale so narrow slabs catch light around a world-space radius.

```js
const dimensions = [2.86, 0.085, 1.13]
const geometry = Engine1071.roundedBox(THREE, ...dimensions, 0.012, 2)
const island = new THREE.Mesh(geometry, material)
island.scale.set(...dimensions)
scene.add(island)
```

Use a positive radius below half the smallest dimension and an integer segment count from 1 to 12. Two segments produce 300 triangles. Cache by dimensions, radius and segments when instancing. Dispose geometry after its last user leaves. Run node tests/mesh.cjs with Three.js installed or pass an absolute path to a compatible CommonJS build. The test checks bounds, normals, curvature and texture coordinates.

## Hollow fixtures

Engine1071.vessel(THREE, profile, segments, exponent) sweeps a sequence of cross sections around a shared vertical axis. Each row holds half-width, height and half-depth. Trace the outside upward, cross the rim and descend to the drain. The first and last rings stay open. The default 48 segments and exponent 2 produce ellipses. Higher exponents approach rounded rectangles. Use a solid-color material because the planar UVs overlap inside and outside.

```js
const basin = Engine1071.vessel(THREE, [
  [.29, 0, .14], [.49, .15, .25], [.46, .15, .22],
  [.32, .03, .12], [.035, .019, .035]
], 48, 3)
```

Use a separate fitting for the drain and a simple collision footprint for the cabinet. Check mesh winding, rim highlights and player clearance independently.

## Pillows

Use `Engine1071.pillow(THREE, 'y', 14)` for a static unit cushion with pinched edges and face UVs. Choose x, y or z for the thickness axis. Share the geometry and scale individual meshes. The default 14 segments produce 1,008 triangles. The supported range is 6–48. Folds are fixed at construction.

## Cue bank · 0.7.0

Open [Cues](examples/cues.html) to switch between two tones in one generated buffer. Load cue-bank.js as a classic script, or require it in CommonJS. It works independently of core.js.

```js
const dialogue = cueBank1071(context, masterGain, async () => {
  const response = await fetch('dialogue.wav')
  if (!response.ok) throw Error('Audio HTTP ' + response.status)
  return context.decodeAudioData(await response.arrayBuffer())
})
// Inside a user gesture, resume the context and request a region.
await context.resume()
await dialogue.play(0.5, 2.25)
```

play(start, end) uses seconds and an exclusive end. One channel caches one decoded AudioBuffer. A new request replaces playback and cancels pending starts. Call stop() on pause, scene exit or focus loss. It is safe to repeat. A play promise resolves true on start or false on cancellation. Invalid regions and current load errors reject. Failed loads retry on the next request. Use separate channels for overlapping voices.

## Multiplayer tick core

Load tick-core.js as a classic script, browser binding Engine1071Tick, or require it in Node. Zero dependencies, transport agnostic: hosts move plain object inputs and snapshots over WebSocket, WebRTC, or the bundled loopback.

Fixed tick simulation at 32, 64, or 128 tick, deterministic from seed, no wall clock or Math.random in the step. Server authority with input sanitization, dedupe by sequence, accumulator with 250 ms clamp, per client input acks. Client prediction replays unacked inputs after reconcile. Remote entities render from a 100 ms interpolation buffer with capped extrapolation. Lag compensation rewinds targets to the shooter view tick, clamped at 200 ms. Hitscan resolves against capsule hitboxes in sub-tick order, head times 3, limb times 0.75, with death, respawn, and score events.

Proof harness, not a game: node examples/proof-harness.cjs runs 12 scripted clients at 64 tick for 10 seconds over loopback latency. Observed: tick 640, state hash 9f53fe8a, 7668 inputs accepted, 0 dropped, 251 shots, 34 kills, prediction error averaging 0.1022 m. examples/greybox-harness.html shows predicted local player and interpolated bots on canvas.

Not in this slice: transport, lobby and matchmaking, delta snapshots, projectiles, gore replication, HUD and menus. The input and snapshot shapes are the frozen contracts those build on.

## Visibility

Load visibility.js as a classic script, browser binding Engine1071Visibility, or require it in Node. Zero dependencies, deterministic, same AABB obstacle and capsule entity shapes as tick core.

rayBox and rayCapsule return hit distance in world units, point, normal, and zone for capsules, head, torso, limb matching tick core damage zones. cast finds the nearest hit across boxes and capsules with deterministic tie breaking, box before capsule then id, so server and client agree on what occludes what. lineOfSight answers clear or blocked with endpoint epsilon. visibleSet returns sorted visible entity ids honoring occlusion, field of view cone, max distance, dead and self exclusion, with head sampling over low cover. occlusion measures how buried a point is behind geometry. dirFromYawPitch matches the tick core fire convention.

This is the shared truth layer for hit registration, lag compensation validation, bot perception, and anti wallhack server culling: the server only sends what visibleSet says a client can see.

Tests: node tests/visibility.cjs, 17 checks including 5000 mixed casts identical across runs and a performance floor of 20000 casts against a 12 entity scene under 2 seconds. Example: examples/visibility.html.

## Footfall audio

Load footfall.js as a classic script, browser binding Engine1071Footfall, or require it in Node. Zero dependencies, deterministic, surfaces are AABB tops with material ids matching tick core obstacles.

surfaceAt picks the highest surface under the feet within drop tolerance, so stairs and platforms resolve cleanly and airborne entities emit nothing. Materials carry gain and pitch character, concrete loud, carpet quiet, custom registries merge over defaults. Stride tracking emits step cues as entities move, feet alternating, sprint fewer and louder, crouch more and quieter, idle silent, jump and land cues included, teleport produces no step burst. Cues are JSON safe plain objects the host plays through the cue bank or positional sound.

cueForListener applies distance attenuation, radius cutoff, stereo pan, and self silence. With visibility loaded, occlusion through walls muffles gain and lowpass, so a player behind a corner sounds buried, not just quieter. audibleSet filters per listener interest, the server only sends footstep cues a client can actually hear.

Tests: node tests/footfall.cjs, 13 checks including determinism, material change mid walk, occlusion integration. Example: examples/footfall.html.

## Weapons

Load weapons.js as a classic script, browser binding Engine1071Weapons, or require it in Node. Zero dependencies, deterministic spread from seeded state, snapshot and restore JSON roundtrip.

Presets plus custom registry with sanitized clamped definitions. Loadouts filter unknown weapons. tryFire enforces cooldown and ammo, emits dry-fire events, spread grows moving and airborne, shrinks crouched. Hitscan resolves through visibility: wall block, self ignore, headshot zone damage by pitch, damage falloff by range and zone. Reload timer refills from reserve and blocks fire, weapon switch timer cancels reload and resets recoil, recoil accumulates and decays. Projectiles spawn, step, direct impact and splash, splash blocked by walls, expire by life. addAmmo for pickups.

Tests: node tests/weapons.cjs, 15 checks including 200 shot determinism hash. Example: examples/weapons.html.

## Match

Load match.js as a classic script, browser binding Engine1071Match, or require it in Node. Zero dependencies, deterministic, snapshot and restore roundtrip.

Modes and sanitized config, join cap with auto-balance teams, ready check and countdown to live, rounds freeze/live/round-end/next. Damage with armor absorb and attribution, assist credit, kill frag/death/respawn, suicide penalty, friendly fire blocked or allowed, spawn protection. Frag limit and time limit end match with winner, team score and standings order, spawn pick farthest with team filter.

Tests: node tests/match.cjs, 16 checks. Example: examples/match.html. Roadmap: ROADMAP.md.

## Controller

Load controller.js as a classic script, browser binding Engine1071Controller, or require it in Node. Zero dependencies, deterministic event script to tick-core command shape.

WASD sampling with opposing keys cancel, key repeat not an edge, mouse look with pitch clamp and invertY, sensitivity helpers cm360 and zoom scale. Buttons fire jump crouch sprint reload use held state, weapon slots digit and wheel cycle wrap, double-tap dodge direction with cooldown, dodge key held move. Rebind steals code, import export roundtrip junk dropped. Gamepad deadzone analog move look per tick. Recoil view punch decays, command aim clean by default. Disabled and clearInputs nothing stuck, snapshot restore angles seq bindings, attach detach listeners with pointer lock gate.

Tests: node tests/controller.cjs, 16 checks. Example: examples/controller.html.

## Bots and navigation

Load bots.js as a classic script, browser binding Engine1071Bots, or require it in Node. Zero dependencies, deterministic seeded behavior, snapshot restore identical continuation.

Grid rasterizes obstacles with clearance inflation, world cell conversions roundtrip. A star pathfinding straight compress, around walls through gaps, never cuts corners diagonally, unreachable null, goal inside obstacle snaps walkable, LOS smoothing reduces waypoints. Waypoint graph LOS edges only.

Skill presets monotonic, numeric skill interpolates with clamps. Acquire ignores teammate dead behind wall behind FOV, reaction delay then burst fire pattern, aim converges within turn rate, strafe flips on period and damage notify, path following, stuck detection jump repath, lost target hunts last known without firing. Commands pass tick-core sanitize, dead neutral, team updateMany sorted shared perception.

Tests: node tests/bots.cjs, 20 checks. Example: examples/bots.html.

## Lobby and transport

Load lobby.js as a classic script, browser binding Engine1071Lobby, or require it in Node. Zero dependencies, deterministic from seed and tick, no random or wall clock. Host owns sockets; this owns lobby state and wire shape.

12-player room codes with unambiguous alphabet, team auto-balance, spectator overflow, host migration human first, reconnect tokens with expiry, bots-only fill, ready and countdown gate, settings and kick host-only. Message framing with type allowlist and size cap, reliable channel with sequence, ack, dedupe and retransmit, unreliable latest-wins stale drop, loopback hub for tests, per-client session rate limit. Snapshot strips reconnect tokens.

Tests: node tests/lobby.cjs, 17 checks. Example: examples/lobby.html. Not included: real socket server, accounts, ranked matchmaking, NAT or TURN, delta snapshots.

## Gore

Load gore.js as a classic script, browser binding Engine1071Gore, or require it in Node. Zero dependencies, procedural only, no assets. Damage-localized gore replicated as events, not state: the server damage event is the only wire traffic, clients derive identical spray, decals and ragdoll deterministically from hash seed and tick timers. Intensity never changes hit registration or simulation.

Intensity off, reduced, full, with full clamped to reduced without mature confirmation. Sanitized damage input emits spray and wound events, ragdoll on lethal, dismember hook full only on head or limb overkill. Server emit-only mode available. Deterministic cone spray, pooled world decals oldest-evicted with fade, wounds per entity cleared on respawn, jointed-point ragdoll with seeded impulse and floor rest, frame-budget particle cap, snapshot and restore with caps re-enforced.

Tests: node tests/gore.cjs, 16 checks. Example: examples/gore.html.

## World format

Load world.js as a classic script, browser binding Engine1071World, or require it in Node. Zero dependencies, deterministic. One plain JSON map document, format 1071.world v1, compiling into every other module input shape. Normalization id-sorts and rounds to 1e-4, so equal maps hash identically regardless of authoring order, the lobby map-mismatch check. Caps are a wire DoS floor. No assets or characters.

Brushes are AABBs with material, solid, visible and tags. Spawns carry position, yaw and team, minus one meaning any team. Pickups cover health, armor, ammo, weapon, powerup and key with amount and respawn. Triggers cover zone, damage, heal, teleport, objective, kill and sound. normalizeMap and validateMap never throw: closest valid map plus errors and warnings for duplicate ids, degenerate boxes, caps and bad kinds. Canonical serialize and parse roundtrip byte-identical, bad JSON returns ok false. hashMap is FNV-1a over canonical JSON, order-independent and content-sensitive. Editor-lite builder add and remove by id runs the same normalization as file load. compileMap feeds tick-core, visibility, footfall, match and bots directly, integration tested. Non-solid brushes stay in the map, excluded from compile. greyboxArena is the shared proof arena, not a shipped level.

Tests: node tests/world.cjs, 20 checks. Example: examples/world.html.

## Integration packaging

Unified entry index.js: require the package root in Node for tick, visibility, footfall, weapons, match, controller, bots, lobby, gore and world under one object with version 0.18.0, or load the module classic scripts in a browser then index.js for the Engine1071 binding. Per-module subpath exports and TypeScript declarations sit beside each root module. package.json test runs the full suite, proof runs the tick proof harness. CI definition in docs/ci.yml.example runs both on Node 18, 20 and 22 once moved to .github/workflows with workflow-scoped credentials. Examples hub: examples/index.html. All-module greybox proof: examples/greybox-proof.html, headless twin tests/integration.cjs, 19 checks. Changelog: CHANGELOG.md. No hosting or publish in this slice, those remain owner gates.
