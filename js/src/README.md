# js/src

The JS application: React/TSX rendered through `reconciler/` onto native C++ elements inside QuickJS. Every subdirectory (except the `examples/` sandbox) is a module with its own `index.ts` entry point, a shape file (`types.ts`) and a README; import through entry points only (`scripts/check-deep-imports.mjs` gates it).

**Test-only entry points.** A suite-only hook (reset a process-global cache, seed state the headless harness cannot produce, swap a dependency, read a counter) is named `_xForTests` (the native `magerie.*` spelling) and re-exported from the module's `testing.ts`, never `index.ts`. Only `js/tests` imports a `testing.ts`: `js/.eslintrc.cjs` refuses it in `js/src` (and any `_xForTests` import outside a `testing.ts`); `scripts/check-deep-imports.mjs` lets tests reach `<module>/testing` with no allowlist entry. Modules with one: `app`, `canvas2d`, `graph-model`, `keybindings`, `mcp`, `node-graph`, `nodes`, `pipeline`, `share`, `video`.

## Root files

| File | Purpose |
|------|---------|
| `index.tsx` | The binary's entry: registers the icon bundles, then `createApp(<AppRoot />)`. `App()` itself (document, session, auth, settings and tool state, the provider stack) is `app/App.tsx`. |
| `GraphContentArea.tsx` | The board surface below the titlebar: `NodeGraph` plus the tool UI around it (brush library, PaintToolbar, design/lasso toolbars) and the context-menu wrapper. Receives everything as props from `App`. |
| `magerie-react.ts` | The `magerie-react` package entry (`View`, `Text`, `createApp`, animation API) for examples. App code imports the real modules; nothing below the app tier imports it (`check-module-dag.mjs`, #926 A17). |
| `magerie.d.ts` + `magerie-*.d.ts` | Hand-written declarations of the native `magerie` global, one sibling per domain (gpu, video, testing, mcp, imaging, blobstore, ...). Index comment in `magerie.d.ts`; `scripts/check-binding-decls.mjs` gates that every native binding is declared here and that no source file shadows the global locally. |
| `globals.d.ts` | Runtime globals that are not under `magerie` (timers, requestAnimationFrame). |
| `api-target.ts` | Which backend the build talks to (`process.env.MAGERIE_API`, set by `build.js --api`). |
| `paint-tool-contract.ts` | The paint-tool set and the settings contract shared by the toolbars, the brush library and the node graph. |
| `startup-timing.ts` | `startupMark()` for the boot timeline printed at launch. |

## Modules

`ls` the directory: names are self-describing (`node-graph` is the board, `nodes` the node definitions, `pipeline` execution, `document` the `.mage` model, `mcp` the board API and the `magerie` CLI, `video`, `brush`, `lasso`, `components`, `theme`, ...). Each module's README says what it owns and what it depends on.
