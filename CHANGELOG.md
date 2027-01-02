# Changelog
## 0.18.0
- Integration packaging: unified `index.js` (`Engine1071` / CJS root),
  TypeScript declarations, GitHub Actions CI definition in docs/ci.yml.example (Node 18/20/22; workflow path needs workflow-scoped credentials), examples hub,
  greybox end-to-end proof + integration test.
- Modules: tick, visibility, footfall, weapons, match, controller,
  bots/nav, lobby/transport, gore, world format. Zero dependencies,
  deterministic, transport-agnostic, classic-script + CJS.
- No hosting/publish in this slice; those remain owner gates.
## 0.17.0
- World format: 1071.world v1 JSON maps compiling to tick, visibility,
  footfall, match and bots shapes, tests 20/20.
## 0.16.0
- Gore: event-replicated spray, decals and ragdoll, tests 16/16.
## 0.15.0
- Lobby/transport: 12-player room codes, host migration, reliable and
  unreliable framing, tests 17/17.
## 0.7.0
- Prior public runtime (see ROADMAP.md audit).
