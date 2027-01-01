# Production playbooks

These are development plans. Only the four runtime primitives in the README ship in 0.1.0.

## From a short brief to a release

1. Describe the player's first action, goal, failure, recovery and ending. Record duration, supported devices, camera, controls and the visual reference.
2. Build a greybox with one complete loop. Record inputs and visit choices. Make replay and restart reliable before decorating it.
3. Separate simulation, presentation and persistence. Choose a world scale, coordinate convention, ownership of time and pause policy. Define save migration before shipping state.
4. Implement the smallest representative scene with final lighting, sound, input and animation. Compare fixed camera views with the reference. Profile on the slowest target.
5. Build content from verified primitives. Add scene entry and exit checks for listeners, sounds, render targets and references to old entities.
6. Run cold starts, repeated visits, interrupted sessions and a complete playthrough. Validate controls on phones and desktop. Record performance after thermal warmup.
7. Release a versioned build with asset permissions, a known-good rollback and a save compatibility test. Smoke-test the deployed URL in a fresh profile and a returning profile.

## Psychological horror

Build one route that can change on a return visit. Store the chosen variation once. Give each puzzle a discoverable clue, a clear response and a recovery route. Treat silence as part of the mix. Track one-shot voice cues across pause and reload. Verify a player can finish with audio muted and that every clue is reachable at normal eye height. Time a blind playthrough separately from a developer speedrun.

## Tactical first-person multiplayer

Start with an original two-team map, one objective, one weapon and a full round reset. Measure travel time from each spawn to the objective. Define a fixed server tick and sequence inputs. Let the server own movement validation, damage, inventory, objective state and round results. Reconcile locally predicted movement and interpolate remote snapshots. Test latency, loss, repeated inputs, reconnect and simultaneous round-ending actions before adding matchmaking. Replay a recorded match and compare authoritative results. Keep host and client frame budgets separate.

## Third-person action

Block out a corridor, a stairway and a tight corner. Resolve camera obstruction before tuning animation. Test turning while stationary, foot planting, shoulder swaps and target loss. Replay at multiple refresh rates and inspect ground contact frame by frame.

## Platformer

Define jump apex, travel distance, input buffer and ledge grace in seconds and world units. Test the same jump from standing, running and a moving platform. Sweep collision through thin platforms. Verify that a missed jump restores the last valid checkpoint.

## Open world

Start with three adjacent cells. Assign each persistent entity a stable identifier and define ownership at boundaries. Cancel stale loads after backtracking. Cross the same seam repeatedly while recording frame time and resident resources. Reload on either side and verify that persistent entities appear exactly once.

## Dialogue playback

In HEEL a player can hang up before the phone recording finishes decoding. The standalone cue bank generalizes that cancellation pattern. Keep a channel per conversation, route it through the game's mix bus and stop it whenever the conversation closes. The host owns captions, mute, loading errors and visibility events. Treat a false play result as cancellation so obsolete lines never appear as captions. Test rapid switching during a slow load, replay after a failed request and hiding the page mid-line.
