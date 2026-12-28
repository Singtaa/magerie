# Verification Playbook

**What to verify and when.** This is prescriptive: follow it, don't treat it as optional. For API details, see [testing-api.md](testing-api.md).

## Pre-Delivery Checklist

Before considering ANY task complete:

1. **Tests exist**: New behavior gets behavioral tests. Visual changes get layout tests. Bug fixes get regression tests.
2. **`auditLayout()` passes**: Every test file with visual components must include this.
3. **`./test.sh` passes**: All tests green. No exceptions.
4. **`./golden-path.sh` passes before any merge to main and before any build handed out to try** (Windows: `.\golden-path.ps1`): it drives the REAL built app the way a person does (drop files, a two-layer flip with undo/redo, Save As and File > Save through the platform's document path, quit, reopen three times, then an image-only board in a fresh process) and checks names, layers and pixels. About 20 s on top of the build on the Mac, about 2 min on Windows (each CLI call starts PowerShell). The suite tests pieces in a harness and never boots the App or goes through the platform's own paths; on 8 Oct that let Save, drop naming and flip undo break past a green suite. A check that fails on main today is listed, with its owner, in `scripts/golden-path-known.json` and prints KNOWN; any other failure fails the run, and the list only shrinks. Windows has no native File menu: there it presses the title bar's own items, and Save As has the save dialog answer the path (#754).

Use `./test.sh --filter <test-file-name>` while iterating (file mode: that file only, ~3s, tsc-gated). Run full `./test.sh` before delivery: it is the only run that executes lint and the static check scripts.


A full run red in one shard: `./test.sh --no-build --shard i/N` (Windows: `.\test.ps1 -NoBuild -Shard i/N`) reruns that shard alone, same plan and order, to tell an order leak from a load failure.

## What to Verify by Task Type

### New UI Component

```typescript
// 1. Mount and verify structure
mountTestHarness(<MyComponent />)

// 2. Key elements visible (not just "exists")
expectElement("header").toBeVisible()
expectElement("content").toBeVisible()
expectElement("action-btn").toBeVisible()

// 3. Text is readable
expectElement("title").toMeetWCAG("AA")
expectElement("description").toMeetWCAG("AA")

// 4. Layout relationships
expectElement("content").toBeBelowOf("header")
expectElement("icon").toBeInsideOf("toolbar")
expectElement("icon").toBeAlignedWith("label", "centerY")

// 5. Sizing
expectElement("action-btn").toHaveRect({ height: { min: 32 } })

// 6. Audit catches anything you missed
const errors = auditLayout("root").filter(i => i.severity === "error")
expect(errors).toHaveLength(0)

// 7. Interactions actually work
click("action-btn")
expect(getElement("result").getText()).toBe("clicked")
```

### Layout Fix

Always test-first. Never guess from code.

```typescript
// 1. Write test that reproduces the bug
mountTestHarness(<BrokenComponent />)
// This SHOULD fail before your fix:
expectElement("overflowing-child").toBeInsideOf("container")

// 2. Fix the code

// 3. Verify test passes + no collateral damage
const errors = auditLayout("container").filter(i => i.severity === "error")
expect(errors).toHaveLength(0)
```

### Interaction Change (drag, click, keyboard)

```typescript
// 1. Happy path: verify both state AND visual
click("toggle")
expect(getElement("toggle").getStyle("backgroundColor")).not.toBe(inactiveColor)
expectElement("toggle").toBeVisible()

// 2. Edge cases: modifier keys, rapid clicks, boundary conditions
click("toggle") // toggle off
expect(getElement("toggle").getStyle("backgroundColor")).toBe(inactiveColor)

// 3. Audit after interaction
const errors = auditLayout("root").filter(i => i.severity === "error")
expect(errors).toHaveLength(0)
```

### Overlay / Popup / Dropdown

```typescript
// 1. Not visible before trigger
expect(elementExists("color-picker-panel")).toBe(false)

// 2. Opens on trigger
click("color-swatch")
expectElement("color-picker-panel").toBeVisible()
expectElement("color-picker-panel").toHaveNonZeroSize()

// 3. Positioned correctly (not off-screen, contained in viewport)
const errors = auditLayout("color-picker-panel").filter(i => i.severity === "error")
expect(errors).toHaveLength(0)

// 4. Dismisses correctly
click("color-picker-backdrop")
expect(elementExists("color-picker-panel")).toBe(false)
```

### Node Graph Change

Use the helpers: don't reimplement connection/selection logic in tests.

```typescript
import { connectPorts, selectNode, getNodeGraphDebugState, connectionExists } from "./node-graph-utils"

// Connection
const connected = connectPorts("source", "output", "target", "input")
expect(connected).toBe(true)
expect(connectionExists("conn-source-target")).toBe(true)

// Selection
selectNode("node-1")
const state = getNodeGraphDebugState()
expect(state.selectedNodeIds).toContain("node-1")
```

### Node Definition (new/modified)

See `js/tests/node-execution-gpu.test.tsx` for the full pattern. Copy the helper functions (`createGPUMockContext`, `createGPUSolidInput`) from that file: they are local helpers, not framework exports.

```typescript
// Setup: copy helpers from node-execution-gpu.test.tsx
const gpu = createGPUContext()!
const input = createGPUSolidInput(gpu, 16, 16, 0.4, 0.8, 0.2, 1)
const ctx = createGPUMockContext(gpu, {
    getInput: (id: string) => id === "in-image" ? input : null,
})

// 1. Registration + type safety: handled by ./test.sh automatically

// 2. Execute directly on the node definition, verify output
const result = await sharpenNode.execute({ amount: 1.0, radius: 2 }, ctx)
expect(result[0].output.type).toBe("image")

// 3. Pixel-level verification (colors are 0-255, not 0-1)
const texId = result[0].output.handle.textureId
assertGPUPixel(texId, 8, 8, { r: 102, g: 204, b: 51 }, 3)

// 4. Edge cases: identity (amount=0 should match input)
const identity = await sharpenNode.execute({ amount: 0, radius: 2 }, ctx)
const idTexId = identity[0].output.handle.textureId
assertGPUPixel(idTexId, 8, 8, { r: 102, g: 204, b: 51 }, 3)

// 5. Always release textures
gpu.releaseTexture(texId)
gpu.releaseTexture(idTexId)
```

### Animation Work

```typescript
// 1. Initial state before animation
mountTestHarness(<FadeInComponent />)
expect(getElement("target").getOpacity()).toBe(0)

// 2. Mid-animation checkpoint
magerie.advanceTime(100)
advanceFrames(1)
const midOpacity = getElement("target").getOpacity()
expect(midOpacity).toBeGreaterThan(0)
expect(midOpacity).toBeLessThan(1)

// 3. Animation completes
await waitForAnimations()
expect(getElement("target").getOpacity()).toBeCloseTo(1, 1)

// 4. Element still properly laid out after animation
expectElement("target").toBeVisible()
expectElement("target").toHaveNonZeroSize()
```

### Serialization / .mage Format Change

A `.mage` file is a SQLite store holding a JSON manifest (meta, graph, workspace) plus its assets. The load path is `openDocumentCore` in `js/src/document/io.ts`: read the manifest, `validateDocument`, `migrateDocument` (schema), then `migrateDocumentNodes` (per-node `migrateParams`, and the `_unknownType` flag on node types this build lacks). Test through that path, not a parallel one: `js/tests/document.test.tsx` ("document roundtrip preserves data") for save and reopen, `js/tests/node-migration.test.tsx` ("migrateDocumentNodes") for migration and unknown types.

```typescript
import { createDocument, openDocument } from "../src/document"
import { migrateDocumentNodes } from "../src/document/mage-format"

// 1. Round-trip fidelity: save through the real store, reopen, compare
const created = createDocument(docPath, "Roundtrip")
created.value.updateGraph(graph); created.value.save(); created.value.close()
const opened = openDocument(docPath, nodeRegistry)
expect(opened.ok).toBe(true)
expect(opened.value.document.graph.nodes[0].params).toEqual(graph.nodes[0].params)

// 2. Migration: old params roll forward (openDocument runs this when given a registry)
const warnings = migrateDocumentNodes(oldDoc, nodeRegistry)
expect(oldDoc.graph.nodes[0].params.blurRadius).toBe(5) // migrated field

// 3. Unknown node types preserved: no data loss
expect(oldDoc.graph.nodes[1]._unknownType).toBe(true)
expect(oldDoc.graph.nodes[1].params.foo).toBe(42)
```

### Pipeline / Node Execution Change

See `js/tests/native-pipeline-engine.test.tsx` for comprehensive patterns. Key real APIs:

```typescript
// Setup: NativePipelineEngine with graph
engine.setGraph(nodes, connections)
await engine.execute()

// 1. Verify cache: source stays clean when only downstream changes
engine.updateNodeParams("blur", { radius: 10 })
const state = engine.getState()
expect(state.nodeStates.get("source")).toBe("clean")
expect(state.nodeStates.get("blur")).toBe("dirty")

// 2. Verify incremental execution: only dirty nodes re-run
await engine.execute()

// 3. Read output after execution
const output = engine.getNodeOutput("blur", "out-image")
expect(output).not.toBeNull()

// 4. GPU texture lifecycle: NEVER pass through upstream textures directly
// Always create owned copy via gpu.blendTextures()
```

### Performance-Sensitive Change

```typescript
// 1. Run benchmarks before and after
// Before: ./bench.sh --save-baseline
// After:  ./bench.sh --compare   (fails when a row moves past its own threshold, 20% or more)

// 2. Check render stats in test
magerie.forceRender()
const stats = magerie.getRenderStats()
expect(stats.drawCalls).toBeLessThan(50)

// 3. For frame-by-frame analysis
const diff = captureAndDiff(() => {
    click("expensive-button")
})
// diff shows exactly what changed: elements added/removed/modified
```

### Scrollable Content

```typescript
const state = getScrollState("scroll-container")
expect(state.isScrollable.y).toBe(true)
expect(state.visibleChildTestIds).toContain("item-0")

scroll("scroll-container", 0, 500)
const after = getScrollState("scroll-container")
expect(after.visibleChildTestIds).toContain("item-10")
```

### Responsive Layout

```typescript
// Test at different viewport sizes using fixtures
import { VIEWPORT } from "./fixtures"

magerie.setWindowSize(VIEWPORT.small.width, VIEWPORT.small.height)
magerie.flushLayout()
expect(elementExists("sidebar")).toBe(false) // hidden on small screens

magerie.setWindowSize(VIEWPORT.large.width, VIEWPORT.large.height)
magerie.flushLayout()
expectElement("sidebar").toBeVisible()
expectElement("sidebar").toHaveRect({ width: { min: 200 } })
```

## Tool Selection

### Layout & Style Assertions

| I need to... | Use this |
|---|---|
| Check if element renders (conditional) | `elementExists(id)` |
| Assert element is actually visible | `expectElement(id).toBeVisible()` |
| Check why something is hidden | `getVisibility(id)`: returns `.reasons`, `.occludedBy` |
| Assert layout dimensions/position | `expectElement(id).toHaveRect(...)` |
| Assert text is readable | `expectElement(id).toMeetWCAG("AA")` |
| Get detailed contrast info | `getTextReadability(id, bgId?)`: ratio, AA/AAA, large text |
| Assert style properties | `expectElement(id).toHaveStyle({ backgroundColor: "#..." })` |
| Assert containment | `expectElement(child).toBeInsideOf(parent)` |
| Assert alignment | `expectElement(a).toBeAlignedWith(b, "centerY")` |
| Assert position relative to sibling | `expectElement(a).toBeRightOf(b)` / `.toBeBelowOf(b)` |
| Assert a label is not ellipsized | `expectElement(id).toNotBeTruncated()` |
| Assert two elements do not overlap | `expectElement(a).toNotOverlapWith(b)`; all sibling overlaps: `auditOverlaps(root)` |
| Catch all layout problems at once | `auditLayout("root")` |
| Get layout + style in one call | `getComputedLayout(id)` |
| Check scroll position & visible items | `getScrollState(id)` |
| Test responsive layout | `magerie.setWindowSize(w, h)` + `magerie.flushLayout()` |

### User Interactions

| I need to... | Use this |
|---|---|
| Click an element | `click(id)` |
| Double-click an element | `doubleClick(id)` |
| Right-click (context menu) | `rightClick(id)` or `rightClickAt(x, y)` |
| Type text into input | `type(id, "text")` |
| Clear a text input | `clearInput(id)` |
| Press a key | `pressKey("Enter", "Enter")` or `pressKey("a", "KeyA", modifiers)` |
| Hover over element | `hover(id)` |
| Drag element | `drag(id, deltaX, deltaY)` |
| Scroll element | `scroll(id, deltaX, deltaY)` |
| Simulate file drop | `fileDrop(id, ["/path/to/file.png"])` |

### Visual & GPU Verification

| I need to... | Use this |
|---|---|
| Detect what changed after an action | `captureAndDiff(() => click("btn"))` |
| Verify pixel color on screen | `assertElementColor(id, {r,g,b})` |
| Read raw pixel at coordinates | `assertPixelColor(x, y, {r,g,b}, tolerance)`, or `pixelAt(x, y)` |
| Read an element's pixels | `readRegion(id)` + `expectPixel(p, x, y).toBeNear(rgba)`, `inkBounds(p)` |
| Verify GPU texture output | `assertGPUPixel(texId, x, y, {r,g,b})` |
| Read full GPU texture data | `readTexture(texId)` + `.at(x, y)`, `diffTextures(a, b)` |
| Check hit target at coordinates | `magerie.hitTestAt(x, y)` |
| Save screenshot to file | `magerie.captureScreenshot(path)` |

### Animation & Timing

| I need to... | Use this |
|---|---|
| Wait for animations to finish | `await waitForAnimations()` |
| Test at specific animation time | `magerie.advanceTime(ms)` + `advanceFrames(1)` |
| Check if animations are running | `magerie.hasActiveAnimations()` |

### Debug & Inspection

| I need to... | Use this |
|---|---|
| Read component debug state | `getElement("debug-...").getText()` |
| Get node graph internal state | `getNodeGraphDebugState()` |
| Calculate port positions | `getPortCenter(nodeId, portId)` |
| Find connection click target | `getConnectionMidpoint(connId)` |
| Capture full element tree | `magerie.snapshotElementTree()` |
| Check render performance | `magerie.getRenderStats()`: draw calls, vertices |
| Capture console errors | `captureConsole()` + `expectNoConsoleErrors()` |
| List all registered testIDs | `magerie.getRegisteredTestIds()` |

## Common Mistakes to Avoid

1. **Testing existence only.** `getElement("btn")` proves it rendered, not that it's visible or usable. Use `expectElement("btn").toBeVisible()`.

2. **Skipping layout tests.** Behavior can work perfectly while the element is invisible (zero-size, occluded, off-screen). Always pair behavioral tests with layout assertions.

3. **Not running `auditLayout()`.** One call catches collapsed elements, contrast failures, off-screen issues, text overflow. Always include it.

4. **Hardcoding coordinates.** Use `getRect(id)`, `getPortCenter()`, `getConnectionMidpoint()` instead of magic numbers. Layouts shift.

5. **Forgetting text contrast.** `expectElement("label").toMeetWCAG("AA")` is one line. Use it for every text element you add.

6. **Not using node-graph-utils.** `connectPorts`, `selectNode`, `boxSelect`, `getNodeGraphDebugState` exist. Don't rewrite connection drag logic in tests.

7. **Checking state but not visuals.** After an interaction, verify both the data state AND that the visual change happened (element appeared/moved/changed style).

8. **Asserting an absence without a liveness gate.** "No undo entry", "only one control re-rendered" pass for free when the trigger never fired. Assert the trigger happened first (a version counter bumped, N sliders rendered), then the claim. Confirm a new regression test goes RED with the fix stashed (`git stash push <source file>`, re-run, restore).

# More


### Autonomous Development

You have full capability to verify UI correctness without human feedback.

**Workflow:** understand (existing hooks/infra; `./test.sh --explore` with `describeUI()` / `act()` / `screenshot()`, see `js/tests/explore.test.tsx`; or `--dev-ui` on the live app) → types first (`types.ts`: action union + props) → implement incrementally → test real user flows → verify layout → `--filter <file>` while iterating, full `./test.sh` before delivery.

**Principles:** big picture first (ask "what's the general class?" of a bug); simple solutions first; test incrementally; don't assume code works, verify.
