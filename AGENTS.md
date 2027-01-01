# Engineering doctrine

- Reproduce failures with a small input trace and keep a regression test. Fix the underlying cause. Report unavailable measurements explicitly.
- Keep the core independent of DOM controls, asset paths, character identity, saves and level rules. Prove additions in a small example and a real integration.
- Advance gameplay from simulation time. Inject random choices or record them. Verify pause, long frames and equal travel at different refresh rates.
- Map pointer, keyboard and touch to shared actions. Test movement while aiming, pointer cancellation and focus loss.
- Run node tests/core.cjs and open examples/orbit.html. Verify pause, resume and resizing. Test changed WebGL paths on hardware before reporting GPU performance.
- Record device, browser, viewport, render ratio, scene, session age, frame time, CPU simulation and submission, GPU timing, draw calls, triangles, geometry and texture counts. Measure memory separately. Record before and after using the same scene and camera.
- Update the API contract and integration notes with behavior changes. Keep the HEEL copy of core.js identical to the tested upstream revision.
