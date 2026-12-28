# Magerie UI (JavaScript/React)

React-based UI layer that runs in QuickJS and controls native C++ elements.

## Setup

```bash
npm install
```

## Build

```bash
npm run build         # Production build → dist/bundle.js
npm run build:test    # Test bundle → dist/test-bundle.js
npm run build:bench   # Bench bundle (./bench.sh)
npm run build:example # Build example → dist/bundle.js (specify name after --)
npm run build:fixture # Fixture-builder bundle (./make-fixture.sh, see src/fixtures/README.md)
npm run watch         # Development build with watch mode
npm run watch:example # Watch mode for an example (name after --)
npm run typecheck     # TypeScript type checking (tsc --noEmit)
npm run lint          # ESLint (rules incl. the local eslint-plugin-magerie/)
npm run docs:scriptapi # Regenerate docs/script-api.md (scripts/gen-script-api-docs.sh)
```

`npm run build` only writes `dist/bundle.js`, which nothing copies into the app but the run scripts: `cmake --build` builds its own bundle from `src/` into the build dir and ships that, and `./run.sh` (root) copies its own build over it. Launch through `./run.sh` rather than the built binary after a bare JS build.

Other files here: `build.js` (esbuild driver behind every script), `.eslintrc.cjs` (lint config including file length limits), `tsconfig.json` / `tsconfig.tests.json`, `body-parts.js` + `tsconfig.body-parts.json` (the Creature body parts' switch, `MAGERIE_BODY_PARTS=1`), `eslint-plugin-magerie/` (project lint rules), `scripts/` (doc generators), `build-shims/` (one CommonJS wrap of React per bundle).

## Testing

See [tests/README.md](tests/README.md) for full documentation.

```bash
# Recommended: use the convenience script from project root
./test.sh
```

Tests output results to console and exit with code 0 (pass) or 1 (fail).

## Architecture

```
React Components (TSX)
        ↓
React Reconciler (hostConfig.ts)
        ↓
Native Bindings (magerie.*)
        ↓
C++ Elements (BoxElement, TextElement, etc.)
```

## Directory Structure

```
src/
├── index.tsx         # Entry point: icons, then createApp(<AppRoot />) (the App is app/App.tsx)
├── magerie-react.ts  # Main export (all components and APIs)
├── magerie.d.ts      # Native API declarations: element/UI surface + MagerieGlobal core
├── magerie-*.d.ts    # Native declarations, one file per binding domain (gpu, canvas, mesh, video, ...).
│                     #   Each merges into MagerieGlobal via module augmentation; types
│                     #   re-exported from ./magerie
├── globals.d.ts      # QuickJS runtime globals not covered by lib ES2020
├── api-target.ts     # Which backend this build talks to (auth, /share)
├── paint-tool-contract.ts # Per-tool paint settings contract
├── startup-timing.ts # Startup milestone timeline (always-on, logged after first render)
├── action-bar/       # Per-graph 10-slot Action Bar pinned to the board
├── actions/          # Unified undo/redo action log
├── addons/           # On-device model addons: download, verify, install, GC
├── animation/        # Animation hooks and SharedValue API
├── app/              # The App (App.tsx), the board surface (GraphContentArea.tsx), App-level hooks + bridges
├── assets/           # AssetRef + resolver abstraction
├── auth/             # Magic-link auth + token management
├── board/            # Shared graph-surface ops (Main / Subgraph / Image filter)
├── board-control/    # Demand store for the board's MCP server (leaf)
├── brush/            # Stroke processing (StrokeCoordinator, dynamics, wet mix), QuickShape
├── brush-library/    # Preset CRUD + preset↔settings converters
├── brush-simple/     # Brush Simple Mode
├── canvas/           # JS-side handles over the native canvas model
├── canvas2d/         # Canvas2D ctx wrapper + helpers (script nodes)
├── cloning/          # Pure clone helpers for cross-doc graph copy
├── commands/         # Command registry + dispatch (undo lives in actions/)
├── components/       # UI components (Pressable, TextInput, Select, etc.)
├── context/          # DocumentContext, InternalDragContext
├── determinism/      # What a recorded take mints (ids, random), the same on every run
├── devtools/         # In-app React inspector (F12)
├── distribution/     # What this build offers by channel (direct / Steam)
├── document/         # .mage I/O, session, migrations, NodePackage
├── editor/           # JS-driven text editing model
├── editor3d/         # Pieces the 3D editors share
├── effect/           # The Effect node's data side (native engine: src/core/effect)
├── effect-editor/    # The Effect editor over the board
├── examples/         # Development sandbox (prototype here)
├── extensions/       # The person's own commands: a folder of steps, run by key, slot or name
├── feedback/         # Bug reports and requests sent to us, by the person or their agent
├── fixtures/         # Reproducible .mage fixture builders (./make-fixture.sh)
├── frame-debugger/   # Snapshot/diff/record for LLM-friendly output
├── frame-hierarchy/  # Frame groups as real parents: member transforms through every group
├── frame-snap/       # Smart alignment for Frame members: snapping, guides, align, distribute
├── fs/               # Filesystem abstraction (mock + native)
├── graph-model/      # Shared graph types + validation
├── image-array/      # imageArray port descriptor (ordered image sequences)
├── inference/        # Typed wrapper over on-device inference (CoreML / ONNX+DirectML)
├── keybindings/      # Keybinding system
├── keycap/           # Keycap: the one key / count pill
├── lasso/            # Pixel selection tools
├── library/          # Polymorphic library surface (MAL + User Lib)
├── license/          # Settings "Account": magic-link sign-in + license status
├── live/             # Listener set with a live mode: native writes during a gesture, React after
├── lottie/           # Lottie / dotLottie import into a Frame node
├── mal/              # Magerie Asset Library (read-only)
├── mcp/              # Built-in MCP server
├── mesh/             # The Mesh node's data side (native engine: src/core/mesh)
├── mesh-editor/      # The 3D editor over the board, and the Skeleton editor
├── mesh-paint/       # Painting on a 3D model
├── node-graph/       # Node graph components, hooks, controls, layers
├── node-types/       # Pure-type NodeType / NodeParamsMap / NodeCategory
├── nodes/            # Node definitions (generators, filters, blend, io, video, ...)
├── notifications/    # Top-right notification card stack
├── number-drag/      # How a number control turns a pointer into a value
├── panels/           # App-level panels (TitleBar, ...) composed from components/
├── paste/            # What a paste becomes on the board
├── pipeline/         # Execution engine, cache, GPU executors
├── pipeline-core/    # Pure pipeline helpers (leaf; envelope sampling etc.)
├── primitives/       # Leaf UI elements: View, Text, BodyText (below components/)
├── progress/         # JS side of magerie.progress.* (progress registry UI)
├── reconciler/       # React reconciler host config
├── record/           # Record Mode: a take of everything that enters the app
├── scene/            # The Scene node's data side (native engine: src/core/scene)
├── scene-editor/     # The Scene editor over the board
├── settings/         # ~/.magerie/settings.json persistence
├── share/            # Client half of magerie.com/share publishing
├── sheet/            # The Spreadsheet node's data side (native engine: src/core/sheet)
├── signal/           # Signal channels: `signal` port payload + pure array math
├── sl/               # OneJS SL shader language glue (only importer of onejs-sl)
├── spreadsheet/      # The Spreadsheet node's UI
├── styles/           # StyleSheet, ViewStyle, TextStyle types
├── theme/            # Theme tokens + recipe hooks (Carbon)
├── timeline/         # The timeline the Scene and Skeleton editors share
├── tokenizers/       # Syntax highlighting (JS/SL/Python/JSON/Markdown)
├── tooltip/          # Single bottom-right tooltip HUD + registry
├── updater/          # magerie.updater bindings + "Update ready" notifier
├── user-library/     # Per-user library folder (~/.magerie/user-library)
├── utils/            # PathBuilder, color, fuzzy match, budgeted queues
├── vector/           # Vector authoring domain (fit, shapes, SVG import, bake)
├── video/            # Video domain types + descriptor / timeline math (leaf)
├── voice/            # Voice Notes: say what you mean while you point at the board
└── webvideo/         # YouTube and Vimeo links: recognise, poster, player page
```

## Components

Import everything from `magerie-react`:

```tsx
import { View, Text, Pressable, TextInput, ScrollView, Path, Image } from "magerie-react"
```

### `View`
Container component with flexbox layout and visual styling.

```tsx
<View style={{
    flex: 1,
    flexDirection: "column",
    backgroundColor: "#1a1a2e",
    padding: 16,
    borderRadius: 8,
}}>
    {children}
</View>
```

### `Text`
Text display component.

```tsx
<Text style={{ fontSize: 16, fontWeight: "bold", color: "#ffffff" }}>
    Hello World
</Text>
```

### `Pressable`
Touchable component with press states.

```tsx
<Pressable
    onPress={() => console.log("pressed")}
    style={({ pressed, hovered }) => ({
        backgroundColor: pressed ? "#444" : hovered ? "#333" : "#222",
    })}
>
    <Text>Click me</Text>
</Pressable>
```

### `TextInput`
Text input with focus/selection.

```tsx
<TextInput
    value={text}
    onChangeText={setText}
    placeholder="Enter text..."
    style={{ padding: 8, backgroundColor: "#333" }}
/>
```

### Other Components
- `ScrollView` - Scrollable container
- `FlatList` - Virtualized list for large datasets
- `Image` - Image display
- `Path` - SVG-style vector paths

## Animation

```tsx
import { useSharedValue, useAnimatedStyle, withSpring, withTiming } from "magerie-react"

function AnimatedBox() {
    const scale = useSharedValue(1)
    const animatedStyle = useAnimatedStyle(() => ({
        transform: [{ scale: scale.value }],
    }))

    return (
        <View
            style={animatedStyle}
            onPointerEnter={() => scale.value = withSpring(1.1)}
            onPointerLeave={() => scale.value = withSpring(1)}
        />
    )
}
```

## Native API

The `magerie` global provides low-level element creation and testing APIs. `src/magerie.d.ts` holds the element/UI surface and the `MagerieGlobal` core; every other domain lives in a `src/magerie-<domain>.d.ts` sibling that merges its member into `MagerieGlobal` by module augmentation. Import types from `./magerie` (the siblings are re-exported there), and add new native bindings to the matching sibling rather than back into `magerie.d.ts`.
