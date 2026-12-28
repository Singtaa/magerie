# layout/

Flexbox layout engine. Currently wraps **Yoga** (Meta's flexbox implementation): vendored under `yoga/`.

## Why Yoga

Yoga is the same engine React Native uses. It implements CSS Flexbox faithfully (including edge cases like `aspectRatio`, `flexBasis: auto`, percentage resolution, absolute positioning within flex containers), is battle-tested in production, and ships as a standalone C++ library with no external dependencies.

## Usage

Each `Element` (`core/elements/`) owns a `YGNode` and mirrors style changes through `YGNodeStyle*` setters as the bindings apply props. On each frame, `YGNodeCalculateLayout()` computes positions and sizes for the entire tree in one pass. Results are read via `YGNodeLayoutGet*` and applied to `BoxElement`/`TextElement`/etc. before rendering.

Style props on the JS side (`ViewStyle`, `TextBoxStyle`) that map to flexbox (`flexDirection`, `justifyContent`, `alignItems`, `flex`, `padding`, `margin`, `width`/`height`, `minWidth`/`maxWidth`, `position: "absolute"`) all flow through Yoga. Non-flex props (background, border, shadow, transform) bypass Yoga and go directly to the renderer.

## Vendored source

`yoga/` is a copy of Yoga from Meta (MIT licensed) with the local patches listed in [`YOGA_PATCHES.md`](YOGA_PATCHES.md). The root `CMakeLists.txt` globs `yoga/**/*.cpp` (`YOGA_SOURCES`) straight into the Magerie executable; upstream's `yoga/CMakeLists.txt` (`yogacore` target) ships with the copy but is not used. Update by dropping in a newer release; patch files in place only when unavoidable, mark each change with a `MAGERIE MODIFICATION` comment and list it in `YOGA_PATCHES.md`, so the next upgrade can re-apply them.

## Files

| Path | Purpose |
|------|---------|
| `yoga/` | Vendored Yoga source (YGNode, YGConfig, YGEnums, algorithm/, node/, style/, etc.) |
| `yoga/CMakeLists.txt` | Upstream `yogacore` target; unused by our build |
