# Guides

## Start here

| Page | What it covers |
|---|---|
| [architecture.md](architecture.md) | Code sharing between macOS/Windows, architectural gotchas (Metal batch ordering, CSS transition pitfalls) |
| [adding-a-node.md](adding-a-node.md) | Node creation recipe + parameter migration |
| [troubleshooting.md](troubleshooting.md) | Common errors and fixes |
| [debugging.md](debugging.md) | Debug methodology, visualization mode, common debugging patterns |
| [testing-api.md](testing-api.md) | Full `magerie.*` native test API reference |
| [verification-playbook.md](verification-playbook.md) | Verification checklists per task type (what to test and when) |

## Topic guides

| Page | What it covers |
|---|---|
| [coordinate-system.md](coordinate-system.md) | Coordinate spaces (screen, container, offset), transforms, hit testing |
| [cursor-states.md](cursor-states.md) | The window cursor and the brush ring in every board state (mouse, pen, pan, Space, key switch), the cursor claims that decide them, and the test per row |
| [drag-patterns.md](drag-patterns.md) | Pointer coordinate selection, stale closures in handlers, preventing child interference during drags |
| [flexbox-patterns.md](flexbox-patterns.md) | Layout patterns, the `fill` prop, common flexbox recipes |
| [memoization.md](memoization.md) | React.memo patterns, stable callbacks via refs, profiling unstable props |
| [windows-notes.md](windows-notes.md) | Windows rendering, kernel parity, thread priorities and tests |
| [windows-pixel-e2e-gotchas.md](windows-pixel-e2e-gotchas.md) | Video readback, H.264 fixture sizes and test window dimensions |
| [port-types.md](port-types.md) | Port type system, compatibility matrix, auto-coercion between numeric types |
| [technical-insights.md](technical-insights.md) | CoreText rendering, SDF border radius, Metal batching, QuickJS reentrancy |
| [painting.md](painting.md) | Painting system architecture, stroke routing, layer compositing |
| [media-data-model.md](media-data-model.md) | Embedded media, linked video, relinking and storage |
| [brush-stamp-batch.md](brush-stamp-batch.md) | The fused brush-stamp kernel: the shared spec for `IRenderer::BrushStampBatch` / `BrushStampTexturedBatch` that Metal and D3D11 both implement |
| [stroke-input-pipeline.md](stroke-input-pipeline.md) | Pointer-event -> stroke pipeline, the macOS 26.2+ paced-delivery pathology, the live-poll invariant, diag toolkit field reference |
| [ui-capabilities.md](ui-capabilities.md) | Full UI engine feature inventory (ViewStyle, TextStyle, components) |
| [ui-components.md](ui-components.md) | Component catalog: every reusable component, key props, surface routing table, known gaps |
| [ui-guidelines.md](ui-guidelines.md) | UI standards: control selection, heights, radii, spacing, typography, icons |
| [ui-settings.md](ui-settings.md) | Settings surface shells, decision tree, recipe pointer, top mistakes |
| [ui-nodes.md](ui-nodes.md) | Node UI shells (NodeParamRow / NodeControlLabel / NodeSection), migration table for existing controls |
| [ui-toolbar.md](ui-toolbar.md) | Toolbar shells (Toolbar / ToolbarButton / ToolbarSeparator), migration table for the existing toolbars |
| [signal-design.md](signal-design.md) | Signal-driven parameters - the `signal` port type as a baked sampled channel, CLIP-carried subgraphs evaluated on the clip's clock |
| [script-api.md](script-api.md) | JS node `magerie.generators` / `magerie.ops` reference |
| [App Link](design/app-link.md) | Connecting apps and web pages to Voice Notes, message fields and the browser extension |
| [fixtures.md](fixtures.md) | `.mage` fixture builders: reproducible document artifacts via `make-fixture.sh` |
| [subgraphs.md](subgraphs.md) | How a Subgraph's inside runs, and the one rule: what reads or syncs the graph walks every level by path, not the level on screen |
| [instancing.md](instancing.md) | Node instancing: alt+drag to create, shared vs per-instance state, subgraph slot reconciliation, release/delete semantics |

## Runtime

[Asynchronous graph execution](async-graph-runtime.md) covers scheduling, caching and delivery of node outputs.
