# Testing API Reference

Native test bindings available on the global `magerie` object. Tests run in the same process as the app with direct C++ calls (no IPC), making them very fast (~5ms per test).

## Test-only surface (#528)

Most of this page exists only when the binary was launched with `--test` (`./test.sh` / `.\test.ps1` / `--explore` do that) or `--dev-ui`. Each test-only binding registers through `SetTestOnlyProperty` (`TestOnlyBindings.h`), so a shipped build has no `injectClick`, `flushLayout`, `setWindowSize`, `forceRender`, `readPixel`, `captureScreenshot`, `hitTestAt`, `snapshotElementTree`, `getRenderStats`, `runGC`, any `*ForTests` hook, etc. The golden path proves it: a run without either flag finds none of those names under `magerie` (#922 M1). Production APIs that live in the same file stay: the clipboard family, `getenv`, `exitApp`, `setGlobalKeyHandler`, focus get/set, `advanceTime`, `injectPointerEvent` (ContextMenu re-dispatches through it). Rule: production code under `js/src/` (outside `examples/` and `frame-debugger/`) must not call a test-only binding; a new one registers through `SetTestOnlyProperty`.

Under `--test` the text clipboard is process-local (#590): `magerie.clipboardIsProcessLocal()` is true, so parallel shards never race on the system pasteboard.

## Input Injection

```typescript
// Click, hover, drag by testID
magerie.injectClickOnElement(testId, options?)
magerie.injectHoverOnElement(testId, { modifiers? }?)
magerie.injectDragOnElement(testId, deltaX, deltaY, options?)
magerie.injectScrollOnElement(testId, deltaX, deltaY)
magerie.injectFileDrop(testId, filePaths)   // Simulate file drop on element center
magerie.injectFileDrop(null, filePaths, { x, y })   // ...or at a screen point

// Click at coordinates (useful for context menus, empty canvas areas)
magerie.injectClick(x, y, options?)  // options: { button: 0|1|2 }

// Low-level pointer events (for testing drag thresholds, hover states)
magerie.injectPointerEvent("down", x, y, options?)
magerie.injectPointerEvent("up", x, y, options?)
magerie.injectPointerEvent("move", x, y, options?)
magerie.injectPointerEvent("cancel", x, y, options?)
// options: { button?, buttons?, modifiers?, pointerType?, pressure?, tiltX?, tiltY?, twist?, eraser?, timestamp? }
// modifiers is a bitmask: Shift 1, Ctrl 2, Alt 4, Meta 8 (src/core/input/PointerEvent.h).
// button 0 left, 1 middle, 2 right: a down or move holds it in `buttons` (left 1,
// right 2, middle 4), an up holds none; `buttons` overrides ({ buttons: 0 } is a hover
// with no button held, the Alt+hover measure). pointerType "pen",
// tilt or eraser marks the event as a pen. (injectClick / injectClickOnElement also accept
// shiftKey/ctrlKey/altKey/metaKey booleans; injectPointerEvent does not.)
magerie.injectPointerCaptureLoss()          // OS-initiated capture loss (alt+tab)
magerie.injectModifierState(modifiers)      // Set held modifiers without a key event

// Coordinate / no-element variants
magerie.injectDrag(fromX, fromY, toX, toY, { steps?, button?, modifiers? }?)
magerie.injectScroll(x, y, deltaX, deltaY)  // returns whether a handler CONSUMED it
magerie.injectHover(x, y, { modifiers? }?)

// Board zoom (pinch). See the caveats below: the arg is a DELTA.
magerie.injectMagnifyOnElement(testId, magnification)

// Keyboard
magerie.injectType(text)           // One key per code point into the focused element; US-layout code + Shift for ASCII ("!" is Shift+Digit1), "Unidentified" beyond
magerie.injectKey(key, code, options?)  // Single key press; options: { modifiers?, repeat? } (repeat: held-key repeats before the up)
magerie.injectKeyboardEvent("down"|"up", key, code, modifiers?, isComposing?)  // one half of a press; isComposing = IME
magerie.setFocusByTestId(testId)   // Focus an element
```

**The app's Cmd is `primaryModifier()`** (`./framework`): `Meta` on the Mac, `Ctrl` on Windows.
Inject it for every Cmd-click, Cmd-drag and Cmd+key. A bare `magerie.Modifier.Meta` is the Windows
key on Windows: a Cmd-drag reads Ctrl there, so the test fails, and keybindings also take the
Windows key, so a key test on Meta passes without ever pressing Ctrl (seven Cmd-drag tests went red
on Windows this way, main d06cbd678). For a click option or a mock key event's flag, spread
`primaryKeyFlag()`: `{ metaKey: true }` on the Mac, `{ ctrlKey: true }` on Windows. A macOS caret
chord (Cmd+Arrow or Cmd+Backspace for the line) is not the Cmd of Windows, where Ctrl is the word
key: its test runs only on macOS, in a `describeIf` with `{ platformGated: isWindowsPlatform() }`,
and a test that only needs the caret at a line end presses Home or End, the same on both.
`scripts/check-bare-meta.mjs` fails a bare `Modifier.Meta`, a local name for `magerie.Modifier`
used as `.Meta`, or `metaKey: true` in `js/tests`. A line that means the Meta key itself (a test
of Meta) says why, as `// bare Meta: <why>` on that line or the line above.

**`injectMagnifyOnElement` has three sharp edges:**

1. **The argument is a DELTA, not a scale factor.** `0.35` zooms IN by about
   35%, it does not scale to 35%.
2. **Calls ACCUMULATE.** Measured on a 132px element from one mount:
   132 -> `0.35` -> 178 -> `0.6` -> 285 -> `1.0` -> 570. A loop that zooms per
   iteration compounds instead of resetting; issue one call per mount.
3. **Zoom is anchored on the board centre**, so a target placed near an edge is
   pushed OFF SCREEN. At `0.35` a node at x=60 landed at screen x = -34, where
   a drag silently hits nothing and the test fails with a confusing assertion
   rather than "your target is off screen". Place targets centrally, and gate
   on the target still being reachable:

```typescript
magerie.injectMagnifyOnElement("node-graph", 0.35)
flushAll(); advanceFrames(2)
const r = magerie.findElementByTestId("my-widget")!.getScreenRect()
expect(r.width).toBeGreaterThan(baseWidth + 20)   // the zoom took
expect(r.x).toBeGreaterThan(0)                    // ...and it is reachable
```

**Anything that maps pointer coordinates must do it in SCREEN space under
zoom.** `e.containerX / containerY` are screen pixels (`Element.cpp` computes
them as `event.x - screenRect.x`), while layout constants are not. Mapping one
against the other works at zoom 1 and breaks everywhere else: capture the
element's live `getScreenRect()` at pointer-down and map against that.

**A gesture by hand: `gesture()`** (#922 M15; from `./framework`). A test that calls `magerie.injectPointerEvent` itself is ratcheted (`rawPointerEvents` in `scripts/test-quality-baseline.json`): it drops what a hand sends, the held button, the pen's fields, time between frames.
```typescript
const rect = getRect("port-node1-out")
const x = rect.x + rect.width / 2
const y = rect.y + rect.height / 2

// down -> past the 5px threshold -> to the target -> up
gesture().down(x, y).moveTo(x + 10, y + 10).moveTo(targetX, targetY, { steps: 4 }).up().run()

// A right-button drag with Shift held, a pen stroke, and one with a frame between samples
gesture({ button: 2, modifiers: magerie.Modifier.Shift }).down(x, y).moveTo(x + 40, y, { steps: 3 }).up().run()
gesture({ pointer: "pen" }).down(x, y, { pressure: 0.3 }).moveTo(x + 40, y, { steps: 8, pressure: 0.8, tiltX: 0.2 }).up().run()
gesture({ frameMs: 16 }).down(x, y).moveTo(x + 40, y, { steps: 5 }).up().run()   // timers run inside
```
Above 0: one frame of that many ms after each sample but the last, so timers run inside the gesture; `drag` and `paintStroke` use `FRAME_MS` (16) by default (#922 M15c). `0`: a flush after each, no time. Omitted or `null`: samples back to back, one flush at the end (a burst; pass `frameMs: null` to `drag` / `paintStroke` only when the test is about a burst). `run()` without `up()` leaves the pointer down for a mid-gesture assertion.

## The OS Key Path

`injectKey` and `injectKeyboardEvent` hand `App::OnKeyboardEvent` a ready-made
`KeyboardEvent`. Everything the platform does before that is skipped: on the Mac,
the menu's key equivalents, `performKeyEquivalent:`, `keyDown:`, the input method
(`interpretKeyEvents:`) and the window losing the keyboard; on Windows, the
window procedure's `WM_KEYDOWN` / `WM_CHAR` / `WM_KILLFOCUS`. These two run that
part, in the app's own process, so they need no OS permission and never take the
keyboard from the person at the computer.

```typescript
// One key, as the OS builds it from a key code. type: "press" (down then up,
// the default), "down" or "up". modifiers: the Modifier bits held with it.
// The characters come from a keyboard layout, as a real press's do. On the
// Mac a test host types on U.S. (or the layout _setOSKeyLayoutForTests names),
// never the input source selected at the Mac (#1112); --dev-ui types on the
// current one. On Windows the window procedure translates the key with the
// window's own layout. False if the platform could not build or send
// it: never fall back to injectKey. deferred: post the key to the OS's main
// queue and return at once (true = posted); it runs with no JS on the stack.
// The dev UI's `magerie ui oskey` always defers: Cmd+Q's quit waits in a
// nested loop for the JS prompt, and run inside the call it hung the app (#1067).
magerie._sendOSKeyForTests(code: string, modifiers?: number, type?: "press" | "down" | "up", deferred?: boolean): boolean

// Mac: the layout the key path types on, by input source id, e.g.
// "com.apple.keylayout.PinyinKeyboard"; null restores U.S. False for an id
// with no layout, and on Windows.
magerie._setOSKeyLayoutForTests(layoutId: string | null): boolean

// What Cmd+Tab or Alt+Tab away (false) and back (true) sends, app and window
// both, through the handlers the OS calls, without switching apps. modifiers:
// the Modifier bits the OS reports held as the window comes back (default
// none), e.g. an Option pressed while another app was in front.
magerie._sendOSFocusForTests(focused: boolean, modifiers?: number): boolean
```

The focus call never reads the real keyboard: a key held by whoever sits at
the machine would decide the test (#1097: an Option held at the desk turned the
brush into the eyedropper in cursor-states C2). On Windows the key senders
pin Shift, Ctrl, Alt and Win to what the tests hold, and while the message
dispatches the key route reads them from that pin, not from GetKeyState:
Windows syncs a modifier pressed or released on the real keyboard in another
app into the test thread's key state at the thread's next GetKeyState of it
(with Alt held at the box every typed letter read as Alt+letter; a Ctrl
released there lost a test's Ctrl+/). Nor does the Mac's key path
read the input source selected at the desk: with Pinyin selected there, its
layout types 【 】 on the bracket keys, and two full runs lost the bare
brackets at once (#1112).

The Mac and Windows both have these, so a test on them asserts the call
returned true and declares `mustRun` (`test(name, { mustRun: "..." }, fn)`): a
broken sender then fails the test, and the merge refuses a skip, instead of
the test skipping green.

`code` is a `KeyboardEvent.code` (`"KeyA"`, `"KeyM"`, `"Space"`, `"Enter"`). Each
platform maps it to its own key code and builds the event its OS sends:

| | Mac | Windows |
|---|---|---|
| key | an `NSEvent` key event, characters from `UCKeyTranslate`, handed to `[NSApp sendEvent:]`, so AppKit routes it: the menu's key equivalents, `performKeyEquivalent:`, then `keyDown:` and the input method | `WM_KEYDOWN` / `WM_KEYUP` (`WM_SYSKEYDOWN` with Alt) through the window procedure, and the `WM_CHAR` that `TranslateMessage` makes from it |
| focus | what Cmd+Tab posts, in its order: away, `NSApplicationWillResignActive`, `NSWindowDidResignKey`, `NSApplicationDidResignActive`; back, `NSApplicationWillBecomeActive`, `NSWindowDidBecomeKey`, `NSApplicationDidBecomeActive`. Each goes through the notification center to every observer, the window's delegate among them. Under `--test` the window becoming key re-seeds the modifiers from `modifiers`, not `[NSEvent modifierFlags]` | what Alt+Tab sends: `WM_ACTIVATEAPP`, `WM_ACTIVATE` and `WM_KILLFOCUS` away, `WM_ACTIVATEAPP`, `WM_ACTIVATE` and `WM_SETFOCUS` back, through the window procedure. Coming back, the thread's keyboard state holds only `modifiers` |

A test app is never made active (it would take the keyboard from the person at
the Mac), so it has no key window. `[NSApp sendEvent:]` still brings a plain
key to `keyDown:`, but drops a key equivalent: AppKit asks only the key window
for those. So with no key window the Mac sender runs AppKit's order on the
window itself: `performKeyEquivalent:` (the board's Edit chords and the main
menu's, as the view asks the menu), then the main menu's pass, then
`sendEvent:` for `keyDown:`. A background app's menu finds no target for an
item's action, so the sender's menu pass finds it through this window's
responder chain, as AppKit does for a key window: a press the keybindings pass
on reaches the menu bar's items here as in the active app (#1033). The main
menu's first pass, the one `performKeyEquivalent:` makes before the
keybindings, runs through the window the same way
(`MetalView performMainMenuKeyEquivalent`, a test host or a dev-UI app only),
so an item that closes the window (Close, Cmd+W) runs inside
`performKeyEquivalent:` as it does for a person's key (golden step 10b).

From outside a test, a `--dev-ui` app takes the same two as `magerie ui oskey
<code> [modifiers] [press|down|up]` and `magerie ui osfocus <on|off>` (the
`ui_os_key` and `ui_os_focus` tools, `js/src/mcp/uiTools.ts`). `ui_os_key`
answers `{ sent, deferred: true }` and runs the key after the call returns;
its `cmd` is the platform's command key (Ctrl on Windows), `meta` the Meta key
(#1067). `ui_os_focus` answers `{ sent: boolean }`.

## State & Layout

```typescript
magerie.flushLayout()              // Force synchronous layout recalculation
magerie.advanceTime(ms)            // Advance animation time
magerie.setAnimationClockMs(ms)    // Drive animations from a host clock (#676); null restores the wall clock
magerie.setCaretClockMs(ms)        // Absolute caret-blink phase from a host clock (#675); null restores
magerie.hasActiveAnimations()      // Check if animations are running
magerie.findElementByTestId(testId) // Get native element reference
magerie.getFocusedTestId()         // Get currently focused element's testID
magerie.setWindowSize(w, h)        // Set window dimensions (responsive layout testing)
magerie.forceRender()              // Force synchronous Update+Render (call before readPixel)
magerie.hitTestAt(x, y)            // Returns testID of deepest element at point (or null)
magerie.hitTestPath(x, y)          // Named testIDs along the root→deepest hit chain, outermost first
```

## Element Methods

Methods available on elements returned by `findElementByTestId`:

```typescript
const element = magerie.findElementByTestId("my-button")

// Layout
element.getScreenRect()  // { x, y, width, height }
element.getLocalRect(ancestor?)  // rect relative to ancestor (or root)
element.convertPointFromScreen(sx, sy)  // screen → element-local
element.getScrollOffset()  // scroll containers
element.getZIndex() / element.isHidden() / element.getHitSlop()

// Content
element.getText()        // Text content (Text and TextInput)
element.getSelection()   // { start, end } selection range (TextInput)
element.getCursorPosition()  // caret index (TextInput)
element.getSegmentRects(i)   // one element-local rect per line segment i occupies (Text)

// Styles
element.getStyle(property)  // Get any style property
element.getTransform()      // Full transform object
element.getOpacity()        // Opacity value
```

## Style Properties

Available via `element.getStyle(property)`:

**Layout:**
- `opacity`, `width`, `height`, `flexGrow`, `flexShrink`, `flexBasis`
- `flexDirection`, `justifyContent`, `alignItems`
- `paddingTop`, `paddingBottom`, `paddingLeft`, `paddingRight`
- `gap`, `rowGap`, `columnGap`

**Transform:**
- `translateX`, `translateY`, `scaleX`, `scaleY`, `rotation`, `skewX`, `skewY`

**Other:** `cursor`, `maskTextureId`

**Visual (BoxElement only):**
- `backgroundColor` - Hex string (e.g., `"#3fc7eb"` or `"#ffffff40"` with alpha)
- `borderColor` - Hex string
- `borderWidth` - Number
- `borderRadius` / `cornerRadius` - Number
- `hasBoxShadow` - Boolean
- `boxShadow` - `{ offsetX, offsetY, blurRadius, spreadRadius, color: { r, g, b, a, hex } }` or `null`
- `hasGlow` - Boolean
- `glow` - `{ radius, color: { r, g, b, a, hex } }` or `null`
- `blurRadius` - Number (0 = no blur)
- `backdropBlurRadius` - Number (0 = no backdrop blur)
- `hasLinearGradient` - Boolean
- `linearGradient` - `{ angle, stops: [{ position, color }] }` or `null`
- `hasRadialGradient` - Boolean
- `radialGradient` - `{ centerX, centerY, radiusX, radiusY, stops }` or `null`

## Frame Debugger

Native bindings for capturing structured UI snapshots. Used by the `js/src/frame-debugger/` module.

```typescript
// Snapshot the entire element tree
magerie.snapshotElementTree(opts?)
// opts: { depth?: number, testIdOnly?: boolean, colors?: boolean }
// Returns: nested ElementSnapshot with type, testId, rect, opacity, visible, hovered, pressed,
//          clipsChildren, scroll?, style, paintIndex, transform, text, colors?, children
// style (#922 M20), colours "#rrggbbaa": a Box { bg, border: { width, color } | null, radius },
// a Text or TextInput { fg }. paintIndex: draw order, depth first, siblings by zIndex.

// GPU pipeline stats for the last completed frame
magerie.getRenderStats()
// Returns: { drawCalls, drawCallsRegular, drawCallsSDF, drawCallsGradient, drawCallsTextured,
//            totalVertices, totalIndices, verticesRegular, verticesSDF, verticesGradient, verticesTextured,
//            primitiveCount, clipOperations, maxClipDepth, layoutTimeUs, renderTimeUs, fps } or null

// Layout and render timing
magerie.getFrameTiming()
// Returns: { layoutUs, renderUs }

// Heap blocks the JS runtime has allocated since startup, cumulative (#684).
// Frees never lower it, so the difference across a call counts what the call
// allocated, short-lived blocks included. Deterministic under any load: use it
// instead of a wall-clock budget to pin "this must not allocate per step".
const before = magerie.jsAllocationCount()
work()
const allocations = magerie.jsAllocationCount() - before
```

**In tests**, use the higher-level `captureAndDiff` utility:

```typescript
import { captureAndDiff } from "./framework"

test("clicking button changes text", () => {
    mountTestHarness(<Counter />)
    const diff = captureAndDiff(() => click("increment"))
    expect(diff.changed.some(c => c.property === "text")).toBe(true)
})
```

Full frame debugger docs: [js/src/frame-debugger/README.md](../js/src/frame-debugger/README.md)

## Screenshot & Pixel Reading

```typescript
magerie.forceRender()            // Force synchronous render (populates readback texture)
magerie.captureScreenshot(path)  // Save frame to PNG, returns boolean
magerie.readPixel(x, y)          // Read pixel color, returns { r, g, b, a } or null
magerie.readDevicePixel(px, py)  // Same at a PHYSICAL framebuffer pixel (resolves sub-point offsets on 2x)
magerie.readScreenRegion(px, py, pw, ph)  // A device-pixel region, RGBA rows, in one call; RangeError past the frame
```

In a test, read through `framework/pixels` rather than these bindings (#922 M16):

```typescript
const box = readRegion("my-box")              // one pixel per point; { device: true } for every device pixel
expectPixel(box, 10, 4).toBeNear({ r: 255, g: 0, b: 0 }, 2)
expect(inkBounds(box)).toEqual({ x: 60, y: 50, width: 40, height: 20 })
const tex = readTexture(textureId)            // a texture's texels, same Pixels shape
expect(maxAdjacentStep(tex.channel("a"), tex.width)).toBeLessThan(40)
expect(diffTextures(before, after).count).toBe(0)
pixelAt(x, y)                                 // one screen pixel, as readPixel reads it
```

Every read throws on a miss (a missing texture, no frame) instead of returning null, and a read past the window names the frame's size.

**Important:** In test mode, call `magerie.forceRender()` before `readPixel()` to ensure the readback texture contains valid pixel data. Without it, `readPixel` may return stale or zero values because tests run synchronously and may not have completed a render pass.

```typescript
magerie.forceRender()
const pixel = magerie.readPixel(100, 100)
expect(pixel).not.toBeNull()
expect(pixel!.r).toBeGreaterThan(0)
```

## Hit Testing

```typescript
// Returns testID of the deepest element at screen coordinates, or null
magerie.hitTestAt(x, y)
```

Useful for verifying that the correct element is hit-testable at a given position: for example, checking that a button is not obscured by an overlay:

```typescript
magerie.forceRender()
const hit = magerie.hitTestAt(100, 200)
expect(hit).toBe("my-button")  // Button is the hit target, not an overlay
```

## Window Size

```typescript
// Set window dimensions for responsive layout testing
magerie.setWindowSize(width, height)
```

Changes root element dimensions and triggers layout recalculation. Use for testing responsive layouts:

```typescript
magerie.setWindowSize(400, 300)   // Small viewport
magerie.flushLayout()
expect(elementExists("sidebar")).toBe(false)  // Sidebar hidden (getElement would throw)

magerie.setWindowSize(1200, 800)  // Large viewport
magerie.flushLayout()
expectElement("sidebar").toBeVisible()        // Sidebar visible
```

## TestID Registry Debugging

For diagnosing element lifecycle and cleanup issues:

```typescript
magerie.getRegisteredTestIds()   // All testIDs in registry
magerie.isTestIdInTree(testId)   // True if element is connected to tree
magerie.debugTestIdRegistry()    // Comprehensive diagnostic:
  // { registered: string[], inTree: string[], orphaned: string[] }
```

Example debugging workflow:
```typescript
const debug = magerie.debugTestIdRegistry()
if (debug.orphaned.length > 0) {
    console.error("Orphaned testIDs found:", debug.orphaned)
    // Indicates removeChild didn't properly unregister testIDs
}
```

## Test Framework

Imported from `./framework`:

```typescript
import { describe, test, expect, beforeEach, afterEach } from "./framework"
import { mountTestHarness, advanceFrames, getElement, getRect } from "./framework"

describe("MyComponent", () => {
    beforeEach(() => { /* setup */ })
    afterEach(() => { /* teardown */ })

    test("renders correctly", () => {
        mountTestHarness(<MyComponent />)
        const element = getElement("my-element")
        expect(element).toBeTruthy()
        expect(getRect("my-element").width).toBe(100)
    })
})
```

**Framework functions:**
- `describe(name, fn)` - Group related tests
- `describeIf(cond, name, fn, { platformGated?: boolean })` - Run the block only when `cond` holds; `platformGated` reports the skip as deliberate so it does not trip the #437 capability under-coverage guard. It names the platform the skip is by design on, never a literal: a Windows suite closes with `{ platformGated: magerie.platform !== "windows" }`, a Mac one with `!== "macos"`, and a suite meant for both passes none. Then a suite that skips on its own platform (a seam missing or registered late, as #899's Mac suite did) counts as a missing capability, and that platform's full run goes red; `check-test-quality` fails a literal `true` or `false`. A `cond` that reads the platform (`isWindowsPlatform()`, `isMacOSPlatform()`, `magerie.platform`, or a const set from one) must pass it, as `{ platformGated: !WINDOWS }`: `check-test-quality` fails one that doesn't, because the other platform's full run would go red
- `test(name, fn)` or `test(name, { timeout: 5000 }, fn)` - Define a test case (with optional per-test timeout; `{ mustRun: "why" }` marks a test an instrumented run may skip but a normal full must pass, see the GPU validation paragraph; a test that runs on one platform only declares mustRun on that platform, `...(WINDOWS ? { mustRun: "why" } : {})`, since the other platform's full can never pass it); `it` is an alias, `test.only(...)` runs only the marked tests, `test.skip(name, fn)` skips
- `expect(value, label?)` - Assertion (matchers below). Label leads the failure: "the save landed: Expected false to be true"
- `expectRejects(promise, match?, label?)` - Promise must reject, message matching `match` (string or RegExp) if given; returns the error
- `beforeEach(fn)` / `afterEach(fn)` - Setup/teardown hooks
- `mountTestHarness(<Component />)` - Mount React component (~5ms)
- `releaseTestHarness(keep?)` - Unmount the harness and release every native canvas but `keep` (what `mountTestHarness` and the runner's per-suite teardown run)
- `advanceFrames(n)` - Advance n animation frames
- `settle(what, check, { budgetMs?, pump?, intervalMs?, diagnose? })` - The wait for a condition (`framework/settle.ts`); `check` may be async. A throwing check is "not yet" (no `try`/`catch` needed). Timeout throws `settle("what") timed out after N ms (pump wall) | stage snapshot: ... | counters over the wait: ... | last error: ...`; the counters (#961) say how far frames, timers, the task / eval / history lanes (submitted, ran, completed; queued, running, awaiting main) and the pipelines (epochs, slices, parked executors) moved, so a timeout says which side stopped. Pumps: `"wall"` (default; native frames, timers, workers run, then flush), `"frames"` (`forceRender` per check), `"clock"` (`advanceTime`; no wall time, blind to native threads), `"none"`. Wall budget (default 4000) x shard count, cut short at the running test's timeout, so a wait the test would outlive still names itself (`timed out after N ms, at the test's timeout (budget M ms)`, #901). No local `pollUntil`: ratcheted
- `waitFor(condition, { timeout?, interval?, label? })` / `waitForAnimations(timeout?)` - `settle` on pump `"clock"`
- `waitForStable(opts?)` - Animations idle and no rect, opacity, visibility, transform or text change across frames; timeout names the still-changing testIDs
- `getElement(testId)` - Typed `Element`; throws if not found, with a "did you mean"
- `getText(testId)` - Text or TextInput text; throws for other elements. Not `getElement(id).getText()` (does not type-check)
- `getTextElement(testId)` / `getTextInputElement(testId)` - Typed for text and selection (`selectAll`, `getSelectedText`) / TextInput (`getSelection`, `setCursorPosition`); throws for another kind
- `findText(testId)` - `getText`, or null when nothing has the testID
- `getRect(testId)` - Get element's screen rect
- `elementExists(testId)` - True if testID resolves
- `getComputedLayout(testId)` - Combined `{ x, y, width, height, opacity, backgroundColor, borderWidth, borderRadius, visible }`
- `createSpy(impl?)` - Create a spy/mock function (see below)
- `getVisibility(testId)` - Check if element is actually visible (opacity, occlusion, clipping, off-screen)
- `getTextReadability(testId, bgTestId?)` - WCAG contrast ratio and readability metrics
- `getScrollState(testId)` - Scroll viewport, content size, visible children, progress
- `expectResolved(promise)` - Await a promise, convert rejection to test failure
- `watchSettle(what, diagnose?, slowAfterMs?)` - Stage diagnostics for a compound settle wait (#665): `tick(elapsed)` inside the poll, `throw watch.expired(elapsed, cap)` on give-up names the stuck stage (`settle-diagnostics.ts`)
- `paintStroke(fromX, fromY, toX, toY, options?)` - Simulate brush stroke (from `node-graph-utils`)
- `paintStrokeOnNode(nodeId, deltaX, deltaY, options?)` - Brush stroke across a node's center

**Interaction helpers** (all flush React + layout for you; from `./framework`):

| Helper | Description |
|--------|-------------|
| `click(testId)` / `doubleClick(testId)` / `rightClick(testId)` | Pointer clicks on an element's centre |
| `clickAt(x, y, options?)` / `rightClickAt(x, y)` / `moveTo(x, y, options?)` | Pointer at screen coordinates |
| `hover(testId)` | Hover an element |
| `gesture(setup?)` | One pointer gesture: `.down(x, y, pen?)`, `.moveTo(x, y, { steps, ...pen })`, `.up()`, `.run()`; setup `{ pointer, button, modifiers, frameMs }` (above) |
| `drag(testId, dx, dy, options?)` | Drag from element centre by a delta (`gesture()`, `{ steps, button, modifiers, frameMs }`; a frame between samples by default) |
| `dragFromTo(fromX, fromY, toX, toY, options?)` | Drag between screen points (crosses the threshold for you) |
| `pointerSequence(events)` | Replay a scripted `{ type, x, y, button?, buttons?, modifiers?, pointerType?, pressure?, tilt*, twist?, eraser?, timestamp? }[]` pointer sequence, every field passed through (`buttons: 0` on a move is a hover); `{ flush: "all" | "layout" | "none" }` picks what runs after the last event (flushAll by default) |
| `scroll(testId, dx, dy)` | Scroll a container |
| `type(testId, text)` / `clearInput(testId)` | Focus an input and type / clear it |
| `pressKey(key, code, modifiers?, { expectTaken?, repeat? }?)` | Key press on the focused element; `repeat` adds held-key repeats |
| `fileDrop(testId, filePaths)` / `fileDropAt(x, y, filePaths)` | OS file drop on an element / at a screen point |

**Other helpers** (from `./framework` unless noted):

| Helper | Description |
|--------|-------------|
| `flushAll()` / `flushAndRender()` | Flush React + native layout; the second also runs a real render pass (use before `readPixel` and in benches) |
| `getText(testId)` | Text content of a Text / TextInput element |
| `getPathBounds(testId)` / `getEffectiveRect(testId)` | A Path's painted bounds (the geometry grown by half the stroke and a 1 px fringe) in the element's LOCAL space, not on screen; a rect that falls back to those bounds for zero-size Path/Icon elements |
| `pathScreenPoint(testId)` / `clickPath(testId, opts?)` / `dragPath(testId, dx, dy, opts?)` | Gestures on a Path (`framework/paths`, #922 L1): a screen point of the path's own shape that a press reaches, through every ancestor transform (board pan and zoom, a rotated parent); throws naming what is on top when nothing reaches it. `click(id)` / `drag(id)` aim at the layout rect, which is not a Path's shape |
| `getTextTruncation(testId)` | Structured result behind `toNotBeTruncated()` / the `truncated` audit |
| `assertPixelColor(x, y, expected, tolerance?)` / `assertElementColor(testId, expected, tolerance?)` | Screen colour assertions (they render first); the message names the pixel and the channels that are off |
| `readTexture(id)` / `readRegion(testId \| rect, { device? })` / `pixelAt(x, y)` | Pixel reads (`framework/pixels`): a `Pixels` (`.at(x, y)`, `.channel(k)`) or an `RGBA`; `expectPixel`, `inkBounds`, `diffPixels` / `diffTextures`, `diffCounts` (several tolerances, one pass), `maxAdjacentStep` work on them |
| `readFloatImageFile(path)` | A picture file decoded to straight RGBA floats (a `FloatPixels`, `.row(y, k)`), for an EXR past 8 bits (#1250). macOS only: throws where the platform has no float decode |
| `assertGPUPixel(textureId, x, y, expected, tolerance?)` | One texel within a tolerance |
| `assertKernelOutput(textureId, name, { tolerance?, maxFailingBytes? })` | Byte-diff a kernel's output against `js/tests/fixtures/kernel-parity/<name>` (record vs verify mode); import from `./framework/kernel-parity` |
| `captureConsole()` / `expectNoConsoleErrors(captured)` | Intercept `console.warn/error` for a block and assert none fired |
| `installMockTimers()` / `uninstallMockTimers()` / `withMockTimers(fn)` / `flushTimers()` | Deterministic `setTimeout` mock (`pending`, `fireNext()`, `fireAll()`); install in `beforeEach`, uninstall in `afterEach` |
| `wallSleep(ms)` | Wait until `ms` of wall time has passed, on `magerie.setRealTimeout`. A `setTimeout` sleep runs on the timer clock: `advanceTime` moves it (it ends early, #671) and a take's `setTimerClockMs` freezes it (it never ends, #708). Use it when a test lets real time pass for vsyncs, native threads, decode or audio |
| `repoPath(rel)` | Repo-relative path from any binary cwd (`build/` on the Mac, `build\Release` on Windows). Throws when the root is not found, so a tracked fixture never skips |
| `scratchFolder(label)` / `removeScratchFolder(dir)` | A fresh folder path the MCP path policy accepts on both platforms (`build/test-output/scratch-folders`), for a test that writes a `.json`, `.mage` or video where `magerie.fs.tempDir` will not do (Windows' temp is under AppData). Never the real home: a run that leaves a new entry there is red `home-entries`. `removeScratchFolder` throws when the folder survives, naming what is left |
| `stubNative(obj, key, value)` | Replace a native binding for the test (`stubNative(magerie.dialog, "showAlert", fake)`); the runner puts it back after afterEach, also when the test throws. Returns an early restore, for teardown that needs the real binding first |
| `withAppProviders(node, opts?)` / `mountWithProviders(node, opts?)` | Wrap in the standard Theme + Commands + Keybindings provider stack |
| `shardCount()` / `pollBudget(serialMs)` | Under `--parallel N`, scale an e2e poll budget by N (contention on one GPU / codec) |
| `TEST_SETTINGS_PATH` | Per-run scratch settings file the framework redirects the native settings store to (never the real `~/.magerie/settings.json`) |
| `getNodeGraphDebugState()`, `connectPorts`, `selectNode`, `boxSelect`, `openOmni`, ... | NodeGraph drivers in `js/tests/node-graph-utils.ts` (see that file's exports) |

**Process-global state is reset between suites** by the runner, not by you (#922 M14). The module that owns a global registers it at module scope with `registerSuiteGlobal(name, { capture, restore, describe? })` (`js/src/utils`); the native knobs with no JS owner register in `js/tests/framework/suite-globals.ts`. The runner captures every global before any test, restores each before every suite, and after each suite fails it for any global its restore does not bring back (`(runner) leaves every process-wide global restorable`, naming the global with its startup and current value). What each suite changed is recorded in `TestOutput.suiteGlobalChanges` (`suiteGlobalChanges()`). Registered today: window size, the node clipboard, cursor claims, the custom cursor, the share-HTTP stub, auth token and live-network opt-in, publish sources, the root graph shadow's content, the agent server mode, the text raster scale (a zoomed board sets it 500 ms after the zoom stops and it outlives the board; since #737 it only changes how glyphs rasterize, not what a Text measures), the canvas history and timelapse knobs, the blobstore delays, the stroke engine switches, and the node registry. A global nobody registered is invisible to all of this: add a new one's registration beside it. The root GraphCore handle and the mirrored child GraphCores are deliberately NOT on that list: `NativePipelineEngine` binds to `getRootGraphHandle()`, and releasing it between suites hung a serial run; the suites that own those handles reset them in their own `beforeEach`. The runner also tears down after every suite what its tests left: the harness the last test mounted, and every canvas the suite made and never released (`releaseTestHarness`, the teardown `mountTestHarness` runs before each mount; canvases made at import time stay), as it disposes the pipeline engines a suite made. Each canvas keeps its history in tiers all canvases share, so a leftover one skews the next suite's byte counts (pinned by `suite-globals-harness.test.tsx`). Anything else a suite sets on `magerie.*` and forgets leaks into whichever suite the shard order puts next; serial runs hide it, `--parallel` exposes it. Video e2e polls scale their patience with the shard count (`js/tests/framework/utils.ts`), and the serial-run budget in `test.sh` is 600s (`MAGERIE_TEST_TIMEOUT`).

**Assertion matchers** (`expect(value).matcher()`):

| Matcher | Description |
|---------|-------------|
| `.toBe(v)` | Strict equality (`===`), and NaN is NaN |
| `.toEqual(v)` | Structural deep equality, Jest semantics: key order and undefined-valued keys ignored, Sets/Maps by content, NaN equals NaN. The failure names the first differing path (`framework/deepEqual.ts`) |
| `.toMatchObject(v)` | Partial object match: asserts all keys in `v` match, extra keys in actual are ignored |
| `.toBeTruthy()` / `.toBeFalsy()` | Boolean coercion |
| `.toBeNull()` / `.toBeUndefined()` / `.toBeDefined()` | Nullish checks |
| `.toBeGreaterThan(n)` / `.toBeLessThan(n)` | Numeric comparison |
| `.toBeGreaterThanOrEqual(n)` / `.toBeLessThanOrEqual(n)` | Numeric comparison |
| `.toBeCloseTo(n, precision?)` | Floating point comparison |
| `.toBeWithin(n, tolerance)` | `\|actual - n\| <= tolerance`; reports the difference |
| `.toMatch(pattern)` | Contains a string, or matches a RegExp |
| `.toContain(v)` | Array includes value |
| `.toHaveLength(n)` | Array/string length |
| `.toThrow(msg?)` | Function throws error |
| `.toHaveBeenCalled()` | Spy was called at least once |
| `.toHaveBeenCalledTimes(n)` | Spy call count matches exactly |
| `.toHaveBeenCalledWith(...args)` | Spy was called with matching args (any call) |

All matchers support `.not` prefix: `expect(value).not.toBe(other)`

**Spy system:**

```typescript
import { createSpy } from "./framework"

const spy = createSpy()              // No-op spy
const spy2 = createSpy((x) => x * 2) // Spy with implementation

spy("hello", 42)
spy.callCount   // 1
spy.calls       // [["hello", 42]]
spy.lastCall    // ["hello", 42]

expect(spy).toHaveBeenCalled()
expect(spy).toHaveBeenCalledTimes(1)
expect(spy).toHaveBeenCalledWith("hello", 42)

spy.reset()     // Clear call history
spy.callCount   // 0
```

## Full suite: serial vs `--parallel 4`

Measured 2026-09-23 on one sha (`817221ca`), Mac, runs alternated. Wall time is the whole `./test.sh`, build and gates included.

| Mode | Wall time, 3 runs | Totals |
|------|-------------------|--------|
| `./test.sh` | 406s, 403s, 361s | 10817 passed / 164 skipped each; run 1 also failed one timing ratio (base64 "scales linearly", 6.74 vs < 6) |
| `./test.sh --parallel 4` | 109s, 105s, 82s | 10817 passed / 0 failed / 164 skipped each |

Both modes ran the same 10,981 tests with the same statuses (diffed per test name from the results JSON) and the same 14 gates. The Mac was shared: headless Chrome's GPU helper sat at 400-680% CPU through the first pair, Unity briefly during the third, and parallel stayed about 4x faster throughout. The shards wait on the GPU and timers more than they compute, so four overlap well.

`--repeat N` (Windows `-Repeat N`) runs a filtered run N times, each a fresh process over the one bundle, and prints each run's counts before the summary adds them up: "3x alone" in one call, without N bundle builds and N tsc runs (about 3 s each on the Mac, 8 s on Windows). On the Mac it also repeats a `--shard i/N`.

So a full `./test.sh` (no `--filter`) now runs 4 shards by default; `--serial` (or `--parallel 1`) runs the whole suite in one process, and a filtered run stays one process. A red sharded run falls through to the same summary a serial one prints: the totals line, the `Failed tests:` block with every `Error:` line, all the gate lines, and `SUITE RED` naming each reason. Until that fix, a failing test took an early exit that printed the failures but no totals and no gate lines. Only a shard that emits no results (a crash, an abort, a timeout) still stops early, with that shard's last 30 lines and, on a timeout, the last test it started.

Every run, early stops included, also writes its verdict as data: `build/test-verdict.json`, named at the end of the SUITE line (`scripts/run-verdict.mjs`; the merge reads it, not the line).

A red run keeps its log past the next run (#964): `build/test-logs/red/<time>/`, named on the line above `SUITE RED`, holds what the summary read (every `--repeat` run and every shard, stderr included; on Windows the merged `magerie_test_output.txt`), a timed-out run's dump and the verdict. The newest 20 stay.

GPU validation (#934). `./test.sh --metal-debug` runs every test process under Metal's API validation (errors logged, warnings off; about free on a full). API validation sees, at dispatch, a buffer bound shorter than the kernel's argument (a short `setBytes`), a missing binding, and read-only bytes on a writable argument; Metal logs each as a `Compute Function(<kernel>): ...` line. It is red (`metal-debug`) on any validation error, or on a process that did not print `[metal-debug] Metal validation api=on` (with `shader=on` under `--shader-validation`; MetalRenderer reads it off the device's layer chain). `--shader-validation` adds Metal's shader validation, which sees what dispatch cannot: a load or store out of bounds inside a kernel (`Invalid device load at offset N`). It costs about 1.2x a full. A test whose claim is wall time skips under it with `skip(runState("shader validation", ...))` and declares `test(name, { mustRun: "why" }, fn)`. The verdict lists every mustRun test with its status, and the merge refuses an instrumented run's skip unless a normal full of the same tree passed that test. Windows: `.\test.ps1 -D3DDebug`.



## Timing and advanceFrames

**A click's time is the test clock's** (#1202). Under `--test`, `click()`, `doubleClick()`, `clickAt()` and the native `injectClick` / `injectClickOnElement` stamp each press from a clock that moves 50 ms a click and by `magerie.advanceTime`, never by wall time, so a double press is judged the same however loaded the machine is. Two clicks are a double click unless the test puts `advanceTime` past the window between them. A pointer event injected by hand (`injectPointerEvent`, `pointerSequence`) carries only the `timestamp` it is given; give one to a hand-made double tap. Pinned by `js/tests/click-clock.test.tsx`.

The `advanceFrames(n)` function advances animation time and flushes all pending updates. Understanding when to use it is crucial for reliable tests.

**When to use advanceFrames:**

| Scenario | Frames | Why |
|----------|--------|-----|
| After click on interactive element | 1-2 | Allow React state update + layout |
| After triggering animation | 2-3 | Allow animation to start + first visible frame |
| After keyboard navigation | 2 | Focus change + visual update |
| After scroll event | 1 | Layout recalculation |
| After drag operation | 1 | State update + layout |

**How it works:**
```typescript
// advanceFrames(2) is equivalent to:
magerie.advanceTime(16)  // Advance 16ms (one frame at 60fps)
flushAll()               // Flush React + native layout
magerie.advanceTime(16)  // Advance another 16ms
flushAll()               // Flush again
```

**Quick reference, recommended frame counts by context:**

| Context | Recommended Count | Why |
|---------|-------------------|-----|
| After `mountTestHarness()` | 2 | Frame 1: React renders, Frame 2: Layout settles |
| After `click()`/`hover()`/`drag()` | 0 (auto-flushed) | Framework utilities call `flushAll()` internally |
| After raw `magerie.injectClickOnElement()` | 1 | Need manual flush for state + layout |
| After triggering animation | varies | Use `waitForAnimations()` or specific ms with `magerie.advanceTime()` |
| After `magerie.advanceTime(ms)` | 1 | Flush the time advance into layout |
| After debounced handler | `magerie.advanceTime(debounceMs)` then 1 | Must advance past debounce period |

**Rule of thumb:** If your assertion fails unexpectedly, try adding `advanceFrames(1)` before it. If that fixes it, leave a comment explaining why.

```typescript
// Blur handler has 100ms debounce
magerie.advanceTime(150)
advanceFrames(1)  // Flush after debounce timer fires
```

## Common Testing Patterns

### Testing Drag-and-Drop

```typescript
import { mountTestHarness, drag, getRect, advanceFrames } from "./framework"

test("dragging node moves it", () => {
    mountTestHarness(<NodeGraph initialGraph={graph} />)

    const before = getRect("node-1")
    drag("node-1", 50, 30)  // Drag 50px right, 30px down
    const after = getRect("node-1")

    expect(after.x).toBe(before.x + 50)
    expect(after.y).toBe(before.y + 30)
})
```

**For complex drag operations (connection wires):**
```typescript
test("dragging from port to port creates connection", () => {
    mountTestHarness(<NodeGraph initialGraph={graph} />)

    const fromPort = getRect("port-source-out")
    const toPort = getRect("port-target-in")

    // Start drag from center of source port
    const startX = fromPort.x + fromPort.width / 2
    const startY = fromPort.y + fromPort.height / 2

    // End at center of target port
    const endX = toPort.x + toPort.width / 2
    const endY = toPort.y + toPort.height / 2

    magerie.injectPointerEvent("down", startX, startY)
    magerie.injectPointerEvent("move", startX + 10, startY)  // Cross threshold
    magerie.injectPointerEvent("move", endX, endY)
    magerie.injectPointerEvent("up", endX, endY)
    magerie.flushLayout()

    // Verify connection was created
    expect(getElement("connection-source-target")).toBeTruthy()
})
```

### Testing Keyboard Navigation

```typescript
import { mountTestHarness, pressKey, getElement, advanceFrames } from "./framework"

test("arrow keys navigate list", () => {
    mountTestHarness(<List items={["A", "B", "C"]} />)

    // Focus the list
    magerie.setFocusByTestId("list-container")
    magerie.flushLayout()

    // Navigate down
    pressKey("ArrowDown", "ArrowDown")
    advanceFrames(2)

    expect(getElement("item-1").getStyle("backgroundColor")).toBe("#selected")
})
```

### Testing Animations

```typescript
import { mountTestHarness, waitForAnimations, advanceFrames } from "./framework"

test("modal fade-in animation completes", async () => {
    mountTestHarness(<Modal open={true} />)

    // Initial state (just mounted)
    expect(getElement("modal").getOpacity()).toBe(0)

    // Wait for animation
    await waitForAnimations()

    // Final state
    expect(getElement("modal").getOpacity()).toBe(1)
})

// For testing mid-animation states:
test("animation is at 50% after half duration", () => {
    mountTestHarness(<FadeIn duration={200} />)

    magerie.advanceTime(100)  // Half of 200ms
    magerie.flushLayout()

    expect(getElement("target").getOpacity()).toBeCloseTo(0.5, 1)
})
```

### Testing Scroll + Interaction

```typescript
test("scrolling to item and clicking selects it", () => {
    mountTestHarness(<VirtualList items={items} />)

    // Scroll to bring item into view
    scroll("list-container", 0, 500)  // Scroll down 500px
    advanceFrames(1)

    // Now click the item
    click("item-20")

    expect(selectedId).toBe("item-20")
})
```

### Testing Native Dialogs

Under `--test` no native dialog is shown: an alert is answered with its default button, an Open or Save panel as cancelled. A test that raises one says so first with `expectDialog` (#922 M22):

```typescript
expectDialog({ kind: "alert", title: "Export failed", answer: 1 })   // press button 1
expectDialog({ kind: "save", answer: "/tmp/out.mp4" })               // the Save panel's path
expectDialog({ kind: "open", title: "Import" })                      // no answer: cancelled, as before
```

- **Matching:** by kind (`alert` / `open` / `save`) and a substring of the title, the first fitting expectation first. An expectation with an `answer` answers the dialog on a later frame, as a click would; without one the provider answers as for any dialog under `--test` (on Windows that includes an armed Save As answer, `injectDocumentCommand("saveAs", path)`).
- **The runner's check, at every test's end:** a dialog raised with no expectation, and an expectation never met. It also looks at each test's START, so a dialog raised after a test ended is reported against that test, never the next. Either fails the test, naming the dialog and the `expectDialog` line that would expect it; the run's summary also lists them as `DIALOG` lines. A dialog raised after its test ended is listed, not failed (that test's result is already counted).
- **A native window the app shows without `magerie.dialog`**: NSDocument's save sheet, a system panel, an app-modal window (macOS; `AppleForeignWindowWatch`). It is kind `native`, titled `<sheet|panel|modal|window> <class>[ "<title>"]`, and `[native-window]` goes to stderr. Unexpected, it fails the test and is closed as its Cancel would close it; an app-modal one is aborted when found, since it holds the main thread. A test that shows the real sheet on purpose says so: `expectDialog({ kind: "native", title: "sheet" })` (`js/tests/close-prompt.test.tsx`). Windows has no watch yet.
- **A test about the unexpected path itself** takes its own record, `magerie.dialog._takeUnexpected()` (`js/tests/test-mode-modals.test.tsx`).

### Testing Context Menus

```typescript
test("right-click shows context menu", () => {
    mountTestHarness(<FileExplorer files={files} />)

    const file = getRect("file-1")
    magerie.injectClick(file.x + 10, file.y + 10, { button: 2 })  // Right click
    magerie.flushLayout()
    advanceFrames(2)

    expect(getElement("context-menu")).toBeTruthy()
    expect(getElement("menu-item-delete")).toBeTruthy()
})
```

## Diagnostic Logging During Tests

When pinning a hard bug with refcount tracing, pipeline state dumps, or
texture lifecycle audits, sprinkle `fprintf(stderr, ...)` in C++ or
`console.log(...)` in JS, but be aware of how output flows:

| Source | Flows where | Visible via |
|--------|-------------|-------------|
| C++ `fprintf(stderr, ...)` | binary stderr | run binary directly (see below) |
| C++ `printf(...)` | binary stdout | run binary directly |
| JS `console.log(...)` | binary stdout | run binary directly |
| JS `console.warn/error(...)` | captured per-test by `console-capture.ts` | shown in fail summary |
| `throw new Error("…")` in a test | shown in fail summary verbatim | `./test.sh` output |

**`./test.sh` filters output** (the summary `grep -E "^(  ✓|  ✗|  ○|  ⚡|    Error:|…)"` near the end of `test.sh`). Custom diagnostic lines that don't match those prefixes are dropped from the displayed summary, even though they reach the captured temp file. That result stream is also cut at 200 lines, so on a full run most failures land past the cut; the `Failed tests:` block after the summary line is the uncapped record: every failed test with its `Error:` block (up to 20 continuation lines each), same in `test.ps1`. The temp file itself is deleted when the run ends. Two ways to see the dropped lines:

1. **Force-fail with the trace inline.** Bake the diagnostic into the thrown error: failed tests print `Error: <message>` verbatim. Works for ad-hoc dumps:
   ```typescript
   const trace: string[] = []
   trace.push(`[STEP-1] noise=${noiseTexId} alive=${gpu.hasTexture(noiseTexId)}`)
   // … more steps
   throw new Error("FORCED FAIL ::: " + trace.join(" ::: "))
   ```

2. **Run the binary directly.** Bypasses the filter so every stderr/stdout line lands in your terminal:
   ```bash
   # macOS
   build/Magerie-harness.app/Contents/MacOS/Magerie --test 2>&1 | grep "MY-DIAG"
   # Windows (PowerShell): do NOT pipe. Test mode dups stdout and stderr onto
   # <exeDir>\magerie_test_output.txt (#663), so `2>&1 |` is empty. Run, then read the log.
   build\Release\Magerie.exe --test
   Select-String "MY-DIAG" build\Release\magerie_test_output.txt
   ```
   A direct run has no muted audio tap, so its sound is silenced and a test that plays sound fails the run (#1004); `MAGERIE_TEST_AUDIBLE=1` to hear it on purpose.
   Run from the repo root (it loads js/dist/test-bundle.js). To narrow to one test, bake a filtered bundle first (`./test.sh --no-build --filter "pattern"`), then run the binary. Do NOT pass a test name as a bare arg (`--test my-test`) - it is parsed as the bundle PATH, so tests never load.

   This is the same mechanism used during the snapshotTextureId bug hunt: temporary `fprintf(stderr, "[DIAG-RET-CPP] ...")` in `TextureRegistry::RetainTexture` + `ReleaseTexture` made the refcount imbalance visible in 5 minutes once we knew where to look.

**Always strip the diagnostics before committing**: they're noisy and add overhead to a hot path. A `git grep "DIAG-"` sweep before committing catches leftovers.

## Debug State Pattern

Complex components expose internal state via hidden `<Text>` elements at `left: -9999` for test inspection. Read them with `getText("debug-...")` and parse with `JSON.parse()` for structured data.

**Components with debug state:**

| Component | Debug testIDs |
|-----------|--------------|
| **NodeGraph** (`NodeGraphDebugState.tsx`) | `debug-selected-nodes`, `debug-selected-connections`, `debug-selected-strokes`, `debug-drag-state`, `debug-hovered-port`, `debug-valid-drop-targets`, `debug-viewport`, `debug-tool-mode`, `debug-render-count`, `debug-history-cursors`; also paint/brush state (`debug-paint-target`, `debug-brush-cursor`, `debug-brush-stroking`, `debug-native-canvas-ids`, `debug-history-preview`, `debug-history-display-textures`, `debug-floating-pixel-drag`, `debug-action-bar`, `debug-show-hidden-nodes`). Read the selection/drag/viewport ones at once with `getNodeGraphDebugState()` from `node-graph-utils.ts` |
| **PaintToolbar** | `debug-active-preset`, `debug-dropdown-open` |

NodeGraph render counts: `getNodeGraphRenderCount()` (`js/src/node-graph`), every body call, bailouts included. `debug-render-count` shows it only as of the probe's last commit, so a call React bails out of (a same-value set) is missing until the next commit: a "no render" pin reads the function.

```typescript
// Example: check NodeGraph selection state
selectNode("node-1")
const { selectedNodeIds, dragType } = getNodeGraphDebugState()
expect(selectedNodeIds).toEqual(["node-1"])
expect(dragType).toBe("idle")
```

**Adding debug state to new components:** Follow the same pattern: add hidden `<Text>` elements with serialized state at the end of the component's JSX. This is preferred over exposing refs because it works with the existing `getElement`/`getText` test utilities.

## AI Agent Autonomy Utilities

Utilities that help AI agents verify UI correctness without visual inspection.

### getVisibility(testId)

Determines if an element is actually visible. Checks: zero dimensions, opacity through parent chain, off-screen position, overflow clipping, and occlusion via hit testing.

```typescript
const result = getVisibility("my-element")
// result.visible      : true if actually visible to user
// result.reasons      : ["occluded by 'overlay'"] or [] if visible
// result.effectiveOpacity: product of opacity through parent chain
// result.isOffScreen  : entirely outside viewport
// result.isClipped    : clipped by ancestor overflow
// result.isOccluded   : another element covers center
// result.occludedBy   : testID of occluding element
```

### getTextReadability(testId, bgTestId?)

Computes WCAG contrast ratio and readability metrics. If `bgTestId` is omitted, walks up the tree to find the nearest ancestor with `backgroundColor`.

```typescript
const result = getTextReadability("label", "container")
// result.contrastRatio: WCAG ratio (1.0 to 21.0)
// result.meetsAA      : true if >= 4.5:1 (or 3:1 for large text)
// result.meetsAAA     : true if >= 7:1 (or 4.5:1 for large text)
// result.isLargeText  : >= 18pt or >= 14pt bold
// result.textColor    : { r, g, b } in 0-255
// result.backgroundColor: { r, g, b } in 0-255
// result.fontSize     : font size in points
// result.isClipped    : text overflows its container
```

### getScrollState(testId)

Queries scroll container state including visible children.

```typescript
const state = getScrollState("scroll-container")
// state.scrollOffset      : { x, y }
// state.viewportSize      : { width, height }
// state.contentSize       : estimated from children bounding box
// state.scrollProgress    : { x, y } normalized 0-1
// state.isScrollable      : { x, y } booleans
// state.visibleChildTestIds: testIDs visible in viewport
// state.canScrollUp/Down/Left/Right: directional availability
```

### Per-Test Timeout

Tests can specify a custom timeout (default: 30s). Async tests that exceed the timeout are failed with an actionable error message naming the test.

```typescript
test("slow operation", { timeout: 10000 }, async () => {
    await settle("the export to finish", () => someCondition(), { budgetMs: 8000 })
})
```

### expectResolved(promise)

Converts promise rejection to a test failure. Use for fire-and-forget async operations.

```typescript
await expectResolved(someAsyncOperation())
// Throws: "Promise rejected unexpectedly: <error message>"
```

### paintStroke / paintStrokeOnNode

Simulate brush strokes in paint mode (from `node-graph-utils`). Built on `gesture()` with a frame between samples by default (`{ frameMs }` as for `drag`).

```typescript
// Raw coordinates
paintStroke(100, 200, 300, 200, { steps: 15, pressure: 0.8 })

// Relative to node center
paintStrokeOnNode("image-1", 100, 0)  // horizontal stroke across node
```

## AI Agent Exploration

The same injection surface is reachable from OUTSIDE a test run: launch with `./run.sh --dev-ui` (or `MAGERIE_DEV_UI=1` on a development build: a release build ignores it, CMake `MAGERIE_DEV_BUILD`) and, from the app's Terminal node or any MCP client, use `magerie ui tree | element | click | drag | type | key | screenshot | pixel` (the `ui_*` tools, `js/src/mcp/uiTools.ts`). Tens of milliseconds per look against the live app; use it to iterate on UI before writing the pinning test here. To paste by keyboard there without touching the clipboard of the person at the Mac, launch with `MAGERIE_PASTEBOARD=<name>` beside the dev UI: the app reads and writes that named pasteboard instead of the general one (macOS only; `AppleClipboard.mm`).

Interactive exploration utilities for AI agents who lack visual sense. Edit `js/tests/explore.test.tsx`, run `./test.sh --explore`, and read the output. All functions are in `js/tests/framework/explore.ts`.

```typescript
import { describeUI, describeElement, act, screenshot, listInteractive } from "./framework"

mountTestHarness(<MyComponent />)
describeUI()              // Hierarchical tree of all testID elements with positions, text, annotations
describeUI("panel")       // Subtree rooted at a specific element
describeElement("btn")    // Deep inspect: layout, visibility, readability, interactivity, children
act("click btn", () => click("btn"))  // Interact and see what changed (added/removed/changed/focus)
screenshot("label")       // Save PNG to build/explore-screenshots/, print path
listInteractive()         // Hit-test every element, list those that receive pointer events
```

`describeUI` shows a tree with box-drawing characters, marks focus (`★focus`), scroll state (`↕scroll`), collapsed elements (`⚠collapsed`), and appends an `auditLayout()` summary. `act()` returns the `FrameDiff` for programmatic inspection.

## Layout & Style Assertions

Ergonomic assertions for verifying element layout, style, visibility, and accessibility. Built on top of the autonomy utilities above.

### expectElement(testId)

Returns an `ElementExpectation` with chainable layout/style matchers. All matchers support `.not` negation.

**Important:** The element must exist in the tree, even when using `.not`. To test that an element is NOT rendered (conditional rendering), use `elementExists(testId)` instead.

```typescript
import { expectElement } from "./framework"

// Visibility: checks opacity chain, clipping, occlusion, off-screen, zero size
expectElement("btn").toBeVisible()
expectElement("overlay").not.toBeVisible()

// Rect constraints: exact values (±0.5 tolerance) or { min?, max? }
expectElement("card").toHaveRect({ width: 200, height: 100 })
expectElement("sidebar").toHaveRect({ width: { min: 150, max: 300 } })

// Non-zero size: catches flex collapse bugs
expectElement("content").toHaveNonZeroSize()

// Style properties: hex colors compared case-insensitively
expectElement("btn").toHaveStyle({ backgroundColor: "#3fc7eb", borderRadius: 6 })

// Containment: child rect fully inside parent rect
expectElement("icon").toBeInsideOf("toolbar")

// Alignment: center-to-center comparison with tolerance (default: 1px)
expectElement("icon").toBeAlignedWith("label", "centerY")       // vertically centered
expectElement("icon").toBeAlignedWith("label", "centerY", 2)    // custom tolerance

// Positional relationships: optional gap constraint (exact or { min?, max? })
expectElement("right-box").toBeRightOf("left-box")              // right edge check
expectElement("right-box").toBeRightOf("left-box", 12)          // with exact 12px gap
expectElement("content").toBeBelowOf("header", { min: 8 })      // with minimum gap

// Geometric overlap: catch z-order/occlusion bugs (parent/child are intentionally NOT inside-of)
expectElement("tooltip").not.toNotOverlapWith("trigger-button")  // tooltip must overlap trigger
expectElement("modal").toNotOverlapWith("sibling-toolbar")       // modal must NOT cover sibling

// WCAG contrast: "AA" (default) or "AAA"
expectElement("label").toMeetWCAG("AA")
expectElement("heading").toMeetWCAG("AAA", "header-bg")  // explicit background element

// Text truncation: single-line label clipped/ellipsized ("Some long lab...")
// because its container is too narrow. The rendered rect stays inside its
// parent, so toBeVisible/toBeInsideOf/auditLayout("overflow") all stay green:
// this is the matcher that catches it. Detects numberOfLines:1 text only.
expectElement("file-name").toNotBeTruncated()
```

### auditLayout(rootTestId?, options?)

Crawls the element tree and returns all layout issues found. Catches entire categories of bugs in one call.

**Checks performed:**
- **collapsed** (error): Elements with testID that have zero width or height (Path/Icon elements excluded: they use SVG coordinates)
- **offscreen** (warning): Elements positioned entirely outside the viewport
- **contrast** (error): Text elements with testID failing WCAG contrast requirements
- **overflow** (warning): Text extending beyond container bounds
- **truncated** (warning): Single-line text (numberOfLines:1) ellipsized/clipped because its container is too narrow: invisible to the overflow check (the rendered rect stays inside the container). Use `expectElement(id).toNotBeTruncated()` to gate it as a hard failure.
- **captrim** (warning): Wrapped multi-line Text still in default cap-trim mode: the last line's descender paints below the layout box. Use `BodyText` for multi-line copy.
- **border-clearance** (warning): Text ink within 2px of a bordered ancestor's bottom border (#485). `borderWidth` is paint-only (never insets children) and trim-none boxes have zero slack below the descender on macOS, so the descender renders under the border. Fix: vertical padding on the bordered wrapper. Only bordered ancestors WITH testIDs participate (style lookup needs a testID).
- **clipped** (error, opt-in with `checkClipped`, #922 M19): an element with a testID cut off by an `overflow: "hidden"` ancestor that does not scroll. The message names the ancestor and how much shows.
- **unreachable** (error, opt-in with `checkClipped`): an element past the end of its nearest scroller's content (`contentSize`, or the viewport when none is set), so no scroll brings all of it into view. Content below a scroller's viewport but inside its content is fine. What clips the scroller itself is the scroller's own check.
- **audit-error** (error, always): a check threw for that element, so it did not run there. The message names the check and the error. Before #922 M19 these were swallowed.

**Behavior:** Throws if `rootTestId` is provided but not found in the tree (catches typos). Returns `[]` for a clean tree.

```typescript
import { auditLayout } from "./framework"

// Audit entire tree
const issues = auditLayout()

// Audit a subtree
const issues = auditLayout("my-panel")

// Filter to errors only
const errors = issues.filter(i => i.severity === "error")
expect(errors).toHaveLength(0)

// Each issue has:
// { severity: "error"|"warning", category: string, testId: string|null, message: string }
```

**Options:**
```typescript
auditLayout("root", {
    skipPatterns: [/^debug-/],   // Skip testIDs matching these (default: /^debug-/)
    wcagLevel: "AA",             // WCAG level to enforce (default: "AA")
    checkContrast: true,         // Check text contrast (default: true)
    checkCollapsed: true,        // Check for zero-size elements (default: true)
    checkOffscreen: true,        // Check for off-screen elements (default: true)
    checkOverflow: true,         // Check for text overflow (default: true)
    checkTruncation: true,       // Check for single-line truncated text (default: true)
    checkCapTrim: true,          // Check for wrapped cap-trim text (default: true)
    checkBorderClearance: true,  // Check text-vs-border clearance (default: true)
    checkClipped: false,         // Check clipped / unreachable elements (default: false)
})
```

**Window sizes:** `forEachWindowSize(sizes, fn)` runs `fn(width, height)` at each size with the layout settled, then puts the window back, also when `fn` throws (the error then names the size). On Windows the window grows for layout and hit-testing only; `readPixel` still stops at 800 px.
```typescript
forEachWindowSize([[1024, 640], [1280, 800], [1600, 1000]], () => {
    expect(auditLayout("panel", { checkClipped: true }).filter(i => i.severity === "error")).toHaveLength(0)
})
```

**Pre-flight pattern**: run after mounting any new component:
```typescript
beforeEach(() => mountTestHarness(<MyComponent />))

test("layout has no issues", () => {
    const errors = auditLayout("root").filter(i => i.severity === "error")
    expect(errors).toHaveLength(0)
})
```

### auditOverlaps(rootTestId?, options?)

Returns all sibling pairs (excluding ancestor/descendant) whose rects geometrically overlap. Catches z-order bugs that individual `toBeInsideOf`/`toBeBelowOf` matchers miss: tooltip covering its trigger, modal partially covering a sibling toolbar, etc. Advisory by design: returns a list, not an assertion. Each issue: `{ a, b, overlapArea, aRect, bRect }`. Filter intentional overlaps in user code:

```typescript
const overlaps = auditOverlaps("toolbar")
const unexpected = overlaps.filter(o => o.a !== "tooltip" && o.b !== "tooltip")
expect(unexpected).toHaveLength(0)
```

## Test Quality Rules

1. **Fresh mounts per test.** Always call `mountTestHarness()` in `beforeEach`. Never rely on state from a previous test: tests must be independent and runnable in any order.

2. **Meaningful assertions.** Never write `expect(true).toBe(true)`. At minimum, assert that a container element rendered: `expect(getElement("...")).toBeDefined()`. Better: assert specific state changes from the interaction being tested.

3. **Use spies for callbacks.** When testing that an `onAction` fires, use `createSpy()` and assert with `toHaveBeenCalledWith()` instead of tracking state manually.

4. **No silent skips.** Never use a bare `if (!magerie.gpu) return` to leave a test when a capability is unavailable: the runner counts that as PASSED with zero assertions. Wrap the suite in `describeIf(cond, ...)`, or inside the test write `return skip(missing("gpu"))` (`skip` and the reason kinds from `./framework`) so it is reported as skipped with the reason. `scripts/check-test-quality.mjs` fails a bare environmental return in a test body. For a behavioural null, use `expect(result).not.toBeNull()` to fail explicitly. A failed read, write or `createDocument` is the test failing, not a missing capability: throw with its error (`if (!r.ok) throw new Error(...)`), never `return skip(...)` (ratcheted per file: `resultSkips`).

5. **An absence needs a liveness gate.** A test that performs an interaction and then has exactly one negative expect (`.not.`, `toBeNull`, `toHaveLength(0)`, ...) passes for free when the interaction never fired. Assert the trigger happened first (an `await settle(...)` after the interaction counts), then the absence. `scripts/check-test-quality.mjs` ratchets the per-file count (78 pre-existing on 2026-09-10); a file may not gain any.

6. **Shared mock builders and scaffolding.** `createMockContext` / `createMockGPU` from `./test-helpers`, not a local `makeContext` / `createMockGpu` (ratchet, 37 pre-existing files). Same for `testGraph()`, `pipelineSyncTestOptions(...)` and the framework's `repoPath(rel)`: local `makeGraph` / `makeImageNode` / `connect` / `sameBytes` (`toEqual` compares typed arrays by kind and element; `deepEqual` from `./framework` is its boolean), repo-root probes (a `"", "../"` prefix list or a `"../"`-relative repo path) and hand-built options blocks are ratcheted (`localScaffolding` in `scripts/test-quality-baseline.json`). An assignment to a `magerie` binding is a hand-written stub whose restore never ran when the test threw first: use `stubNative` (ratchet `nativeStubs`, per file). A `.type === "..."` filter over a loosely typed log (`Array<{ type: string }>`) compiles a misspelt type and matches nothing: `actionLog<NodeGraphAction>()` from `./test-helpers` and `.ofType("...")` (ratchet `looseLogs`, per file).

7. **Wait with `settle` and `wallSleep`.** A local `pollUntil` returns false on a timeout ("Expected false to be true", or a later failure on the wrong line); a setTimeout sleep can end early (#671). Ratcheted: files with a local wait, and ignored `await pollUntil(...)` statements per file (`scripts/test-quality-baseline.json`).

8. **Console errors fail tests.** The runner auto-captures `console.error` during each test. If your test intentionally triggers console errors (e.g., testing error boundaries), wrap the error-producing code in its own `captureConsole()` to intercept before the runner sees it.

9. **Read pixels through `framework/pixels`.** `readTexture`, `readRegion` and `pixelAt` throw on a missed read where a local reader returned null (and a `>` check or an `if` passed it), and name the frame's size for a read past the window. Use `expectPixel`, `inkBounds`, `diffPixels` / `diffTextures` and `maxAdjacentStep` rather than a copy. `scripts/check-test-quality.mjs` rule 17 ratchets the files that still define their own reader (`localPixelReaders`); a file may not gain one.

## Troubleshooting

### "Element not found" errors

**Symptom:** `getElement("my-id")` throws "Element with testID not found"

**Causes and fixes:**
1. **Element not yet rendered** - Add `advanceFrames(1)` after mounting or state change
2. **Typo in testID** - Check spelling matches component's `testID` prop exactly
3. **Element conditionally hidden** - Check component logic, may not be rendered yet
4. **Wrong timing** - Element may have been removed by time assertion runs

**Debugging:**
```typescript
// List all registered testIDs
console.log(magerie.getRegisteredTestIds())

// Check if specific ID exists
console.log(magerie.findElementByTestId("my-id"))  // undefined if not found
```

### State not updating after interaction

**Symptom:** Clicked button but state didn't change

**Causes and fixes:**
1. **Missing flush** - Use framework utilities (`click()`) instead of raw `magerie.injectClickOnElement()`
2. **Stale closure** - If checking state in callback, use refs: a handler keeps the values of the render that made it
3. **Async state** - Some state updates are async; add `advanceFrames(1-2)` after interaction

### Flaky timing in drag/scroll tests

**Symptom:** Test passes sometimes, fails other times

**Fixes:**
1. **Use deterministic timing** - Never rely on real wall-clock time; use `advanceFrames()`
2. **Increase frame count** - Try `advanceFrames(3)` instead of `advanceFrames(1)`
3. **Check for debounce** - Some handlers debounce; use `magerie.advanceTime(debounceMs)` first

### Animation never completes

**Symptom:** `waitForAnimations()` times out

**Causes:**
1. **Infinite animation** - Some animations loop forever; check if you're testing the right thing
2. **Animation not started** - Ensure the trigger fired (check render happened)

**Fix:** For looping animations, test intermediate state instead:
```typescript
// Instead of waitForAnimations(), test specific progress
magerie.advanceTime(100)
magerie.flushLayout()
expect(getElement("spinner").getStyle("rotation")).toBeGreaterThan(0)
```

## Skip Test Policy

**When to skip a test:**

1. **Blocked by missing feature** - Feature not implemented yet
2. **Blocked by framework limitation** - e.g., async tests in QuickJS
3. **Temporarily broken by refactor** - With plan to fix

**Runtime skips (capability missing on this box):**

```typescript
import { describeIf, test, expect, skip, missing } from "./framework"
import { isGPUAvailable } from "../src/pipeline"

describeIf(isGPUAvailable(), "blur kernel", () => { ... })   // whole suite

test("exports H.264", () => {
    if (!magerie.video.capabilities().export) return skip(missing("video-export"))
    ...
})
```

`skip(reason)` throws a `TestSkipped` signal: the test is counted as skipped, the reason's key is tallied in the run summary (`Skipped via skip(reason): missing: video-export x12`), and test.sh prints the skip count in yellow. On a fully capable box a full run should tally none. A full run holds the tally against `scripts/skip-baseline.<mac|win>.json` (red on a new reason or more of one). A reason is a kind from `js/tests/framework/skips.ts` (`missing`, `optIn`, `diagnostic`, `notBuilt`, `pending`, `platform`, `notInRun`, `progress`, `runState`), never a string (check-test-quality rule 16): its key is stable, its note prints beside it untallied. `runState`, `notInRun` and `notBuilt` depend on the launch or the box: reported, never held. A failure the test should catch (a write that fails) throws.

**How to document tests skipped by policy:**

```typescript
// SKIPPED: <one-line reason>
// <optional multi-line explanation of what's needed to enable>
test.skip("keyboard nav works", () => {
    // BLOCKED: Requires useKeyboardNav hook implementation
})
```

**Always include:**
- Clear reason why it's skipped
- What would need to change to enable it

**Do not skip:**
- Tests that are "too hard" (refactor the code to be testable)
- Tests that are "too slow" (optimize them instead)
- Tests that fail intermittently (fix the flakiness)

**Reviewing skipped tests:**
Skipped tests should be reviewed periodically. If a feature is implemented but tests remain skipped, update the tests. If a test has been skipped for >3 months with no progress, consider removing it or converting to a TODO comment.

## Test Fixtures

Shared test constants are in `js/tests/fixtures/`:

```typescript
import { TITLEBAR_HEIGHT, TRAFFIC_LIGHT_WIDTH, VIEWPORT } from "./fixtures"

// Use constants instead of magic numbers
expect(titlebar.height).toBe(TITLEBAR_HEIGHT)
mountTestHarness(
    <View style={{ width: VIEWPORT.medium.width, height: VIEWPORT.medium.height }}>
        ...
    </View>
)
```

Available constants:
- `TITLEBAR_HEIGHT` (40) - Mock titlebar row for the titlebar-tabs layout test (matches `TABS_BAR_HEIGHT`). The production titlebar is 56; import `TITLEBAR_HEIGHT` from `panels/TitleBar.tsx` when asserting on the real one
- `TRAFFIC_LIGHT_WIDTH` (70) - macOS window controls width
- `VIEWPORT.small` (800x600), `VIEWPORT.medium` (1200x800), `VIEWPORT.large` (1920x1080)
- `TAB_MIN_WIDTH` (50), `TAB_MAX_WIDTH` (180) - Tab size constraints
