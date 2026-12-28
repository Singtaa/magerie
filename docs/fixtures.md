# Document fixtures (`.mage` artifact builders)

Design rationale for the `js/src/fixtures/` subsystem. **[`js/src/fixtures/README.md`](../js/src/fixtures/README.md) is canonical** for anything operational: the fixture table, the add-a-fixture recipe, `--out` overrides, populators (scripts that edit an existing `.mage` in place, e.g. the MAL brush library), and the async-populator boot rules. This document only keeps what the README does not: why the subsystem is shaped the way it is.

## What a fixture is

A **fixture** is a reproducible `.mage` document produced by a pure builder function. The builder constructs a graph (nodes + connections + per-node params) in memory; runner glue persists it to disk via the engine's canonical save path. The result is a SQLite-backed `.mage` indistinguishable from one a user might save by hand in the GUI.

Fixtures exist for three reasons:

1. **Validation artifacts for the SD-parity story.** "Can Magerie make a dirt texture from scratch?" is meaningful only if we can show a concrete `.mage` that does. The fixture is the proof: open it in the app, see the graph, judge the result.
2. **Regression targets.** A dirt-texture fixture exercises Noise, Blend, SlopeBlur, GradientMap, NormalMap, Material in a realistic graph. If any of those nodes' params interfaces drift, the round-trip schema-drift test fails. Catches regressions in a way unit tests miss because it tests the whole chain.
3. **Demos for new features.** When a new node lands (NormalCombine → `painted-metal-rivets`, NonUniformBlur → `glacial-ice`), a fixture using it lets the team see the feature in real-graph context, not just in a unit test. Non-material uses exist too: `painted-image-stress` (open-doc perf), `text-stress` (text-cost measurement), `steam-showcase` (store-page board).

## Why fixtures need engine cooperation

`.mage` writes go through `magerie.blobstore`, a native C++ binding only present inside the running Magerie binary. From a plain Node script there's no path to a valid `.mage` without re-implementing the SQLite schema in JS, which would drift the moment the engine changes its schema, blob refcount semantics, or asset-type enum.

The engine already has the right primitive: headless test-mode boot (`--test=<bundle-path> --headless`). The fixture subsystem layers on top of that: no new C++ surface, no new CLI flag, just a JS-side concern that uses an entry point that already exists.

## Workflow

```
Author writes builder           User runs make-fixture.sh
─────────────────────           ─────────────────────────
src/fixtures/dirt-texture.ts   →  npm run build:fixture -- dirt-texture
  exports buildDirtTexture()      →  esbuild bundles index.ts
  exports dirtTextureSpec             with __FIXTURE_NAME__="dirt-texture"
  (pure, no side effects)       →  cmake --build (incremental)
                                  →  Magerie --test=fixtures-bundle.js --headless
                                       index.ts dispatches via fixtureRegistry
                                       runner.runFixture(spec):
                                         createDocument → updateGraph → save → exit
                                  ←  fixtures/dirt-texture.mage on disk

Tests run on every ./test.sh run (no CI by design)
─────────────────────────────────────────────────
js/tests/fixtures-roundtrip.test.tsx
  for each fixtureSpec:
    build() in-memory → write to tempDir → openDocument → assert structural match
    + per-fixture params spot-check
```

On Windows, use `.\make-fixture.ps1 <name>`: a sibling of `make-fixture.sh` with the same behavior (keep flag sets aligned when adding flags to either).

## Design choices

**Pure builders, side-effect-free modules.** The fixture file exports a builder function and a spec object. Importing the module doesn't run the fixture. This lets the round-trip test import the spec and call the builder in-memory without ever touching disk, and avoids the test bundle accidentally triggering `magerie.exitApp(...)` mid-test.

**Port IDs are prefixed with the node ID in saved documents.** At runtime, `createGraphNode` rewrites every port ID from its registry-bare form (`out-image`) to a node-scoped form (`n001-noise-out-image`); the GUI's save path persists the prefixed form. `FixtureBuilder.addNode` and `FixtureBuilder.connect` produce the prefixed form so saved fixtures match what the GUI would write. Skipping this prefixing was the source of a silent rendering bug on first ship: pipeline ran end-to-end (it matches connections by node + bare port name) but no wires drew because the wire layers (`DragConnectionsLayer.tsx`) look up ports by their runtime ID. The fix lives in `helpers.ts`. New builders that emit `.mage` documents should follow the same pattern.

**Counter-based IDs, not GUIDs.** A builder run twice produces identical IDs (`n001-noise`, `n002-noise`, …, `c001`, `c002`, …). Round-trip tests assert specific IDs survive, which catches a broader class of regressions than just node-count parity.

**Params merge over registry defaults.** A fixture spelling out every parameter for every node would be brittle to default-value tweaks. Instead the fixture overrides only what it cares about (e.g. `params: { type: "perlin", scale: 8 }` for a Noise node); everything else flows from the registry default.

**Ports resolved from the registry.** Fixtures never hand-declare `inputs: [...]` / `outputs: [...]`. The registry knows the canonical port shape for each node type; `FixtureBuilder.addNode` looks it up. Port renames don't break fixtures; only port removals (which would break user docs too).

**One fixture per bundle build.** `make-fixture.sh dirt-texture` and `make-fixture.sh grass-texture` are separate invocations. Keeps each build small and the failure surface obvious. A future enhancement could bundle all fixtures and let an env var pick at runtime, but there's no current pain that warrants it.

**Fail-fast posture.** Builder throws, createDocument fails, save fails: any of them exits the engine with code 1 so `make-fixture.sh` surfaces the failure. No silent "wrote an empty / broken .mage" path.

## Embedding assets

`build()` stays pure (graph only). A fixture that needs embedded pixels implements the optional `FixtureSpec.embedAssets?(handle: DocumentHandle)` hook (`runner.ts`); the runner calls it after `updateGraph` and before `save`, and the hook calls `handle.writeAsset(...)`. `painted-image-stress` (12 embedded PNGs) and `steam-showcase` (headless-painted layers via `headlessPainter.ts`) are the worked examples. The round-trip test still only exercises `build()`.

## What fixtures can't do

- **Use random / non-deterministic input.** Builders should be pure: same call, same graph. Random seeds in noise nodes are fine (they're parameters, not randomness in the builder); JS-side `Math.random()` is not.
- **Edit an existing `.mage`.** That is a populator (`openDocumentForEdit`, `populatorRegistry`), invoked through the same `make-fixture.sh <name>`; see the README.

## Relationship to other testing surfaces

| Surface | Purpose |
|---------|---------|
| Unit tests (`js/tests/*.test.tsx`) | Individual function / component behavior. |
| Integration tests | Multi-component flows (paint stroke → layer compositing → save). |
| Round-trip schema test (`fixtures-roundtrip.test.tsx`) | Every registered fixture survives save → load with no structural or param drift. |
| Visual fixture in app | User / agent opens `fixtures/<name>.mage` and judges the rendered result. |
| Benchmarks (`bench.sh`) | Performance gating. |

Fixtures sit between integration tests (which assert behavior) and benchmarks (which assert performance). They assert **content correctness**: does the build-saved-loaded document still represent the graph the author intended?

## Related

- [`js/src/fixtures/README.md`](../js/src/fixtures/README.md): subsystem layout and recipe for adding a fixture.
- [`js/src/document/README.md`](../js/src/document/README.md): `.mage` format and `DocumentHandle` API.
- #146 (closed 2026-07-06): Material SD-parity tracker; the first fixture (`dirt-texture`) was its validation artifact. #173: filter-library phases each fixture validates.
