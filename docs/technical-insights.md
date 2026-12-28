# Technical Insights

Deep technical details about Magerie's rendering and scripting systems.

## Text Rendering (CoreText)

**CRITICAL**: Measurement and rendering MUST use the same CoreText API for consistent sizing.

```objc
// WRONG - causes centering issues:
// Measure: CTFramesetterSuggestFrameSizeWithConstraints
// Draw: CTLineGetTypographicBounds

// CORRECT - both use CTLine:
CTLineRef line = CTLineCreateWithAttributedString(...);
double width = CTLineGetTypographicBounds(line, &ascent, &descent, &leading);
```

- Both `Measure()` and `Draw()` use `CTLineGetTypographicBounds` for single-line geometry
- Multi-line: the framesetter is used only to discover line count + baselines; box height still comes from font metrics (`capHeight + 2*symPad + (N-1)*(ascent+descent)`), so single- and multi-line callers share one geometry rule (`CoreTextEngine.mm` `Measure` comment block)
- **A fallback run moves the line ascent, not the target.** `CTLineGetTypographicBounds` reports the LINE's ascent, the max over its runs, and CTLine draws the baseline there. A glyph SF Pro lacks (⌘ ⇧ ⌥, CJK, emoji) comes from a fallback font with a taller ascent. The cap-centered target is computed from the PRIMARY font, so the draw shift is `baselineTarget - lineAscent` (`GetHalfLeadingOffset(style, lineAscent)`). Subtracting the font's ascent instead dropped every such line by the difference, 2 pt at fs 13 ("⌘1" in the key pills, fixed 2026-09-23; pinned by `js/tests/keycap-ink.test.tsx`).
- Texture padding must be accounted for in draw position offset
- Minimal padding (1 pixel) for anti-aliasing safety

### Per-segment background fills

`TextSegment` carries an optional `Color backgroundColor` (gated by `hasBackgroundColor`) plus geometry knobs: `bgRadius` (0 = flat rect), `bgPaddingX`, `bgPaddingY` (inflate the rect around the glyph extent), and `bgEdge` (JS prop `backgroundEdge`). The text engine itself stays color-only; backgrounds are painted by `TextElement::Render` *before* the glyph draw, using `IRenderer::FillRect` when `bgRadius == 0` and `IRenderer::FillRoundedRect` otherwise.

**Two edge models** (`BackgroundEdge` in `TextElement.h`, picked per segment in `TextElement::Render`):

- **`Extent`** (default): natural trim-none text paints the `ascent..descent` band (balanced around the letter body, descender contained; NOT the symPad-inflated layout box, which pooled its slack above the ascenders and read top-padded - ui-audit TB5). Explicit `lineHeight` paints the full line slot (row-rhythm pills); `capTrim` paints the cap box (descenders poke - chips only).
- **`CapAlphabetic`**: cap line to baseline, positioned at the true cap-line Y via `GetSingleLineHalfLeadingOffset`. Hugs the visible letter mass; mirrors CSS `text-box-edge: cap alphabetic`. Use for chip-like inline highlights (`LinkPill`, mention chips). Descenders extend below by `descent` (~3px at fs 13); set `bgPaddingY` to match if the pill must contain them.

The math mirrors the existing selection-highlight loop so multi-line segments produce one rect per line:

- **Single-line case**: substring-measure on `[0, segStart)` and `[0, segEnd)` to get x extents; Y/height from the edge model above, then inflated by `bgPaddingX`/`bgPaddingY`.
- **Multi-line case**: walk `GetLineInfo()`, intersect each line's `[startIndex, endIndex)` with the segment's byte range, use `GetOffsetForIndex()` for the in-line endpoints, default to `line.endIndex`'s offset when the segment fully covers the line. Each line's rect is independently inflated.

Backgrounds and the geometry knobs are paint-only: they do **not** affect Yoga measurement. Vertical padding can overlap adjacent lines if `lineHeight` is tight; document that constraint at call sites.

### `getSegmentRects()`

`TextElement::GetSegmentRects(size_t segIdx)` returns the same per-line rect set, in element-local coordinates with `_textBoxTrim` and the segment's `bgPaddingX`/`bgPaddingY` baked in, so the rect matches the *visible* pill, not the glyph-tight extent. Bound to JS as `magerie.findElementByTestId(id).getSegmentRects(idx) -> Array<{x, y, width, height}>`. Lets JS overlay an absolutely-positioned `Pressable` exactly on top of a styled run for hit-testing: no duplicate text node, no `paddingVertical: fontSize * X` cap-trim heuristic. Useful for search-match highlights, mention chips, and other styled-run overlays.

Caller pattern: query inside the Text's `onLayout` callback (so Yoga has run), cache rects in state, render absolute Pressables from cached rects. See [ui-capabilities.md](ui-capabilities.md#typography-textstyle) for the API row.

## SDF (Signed Distance Field) Rendering

For anti-aliased shapes, use SDF in fragment shader instead of geometric tessellation:

```metal
// SDF for rounded rectangle
float sdRoundedRect(float2 p, float2 center, float2 halfSize, float radius) {
    float2 d = abs(p - center) - halfSize + radius;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - radius;
}

// Anti-aliased edge
float alpha = smoothstep(1.0, -1.0, dist);

// For strokes
float innerDist = dist + borderWidth;
float alpha = smoothstep(aa, -aa, dist) * smoothstep(-aa, aa, innerDist);
```

**Benefits:**
- Pixel-perfect anti-aliasing at any scale
- Resolution-independent
- Single quad per shape (vs many triangles for tessellation)

## Metal Render Pass Ordering

**CRITICAL**: Flush batches in correct order to maintain z-ordering.

```cpp
void DrawTexturedQuad(...) {
    FlushBatch();          // regular geometry
    FlushSDFBatch();       // SDF geometry
    FlushGradientBatch();  // gradient geometry
    // ... render textured quad
}
```

- The same regular -> SDF -> gradient flush must precede a textured batch-KEY change inside `AddTexturedQuadUV` (texture / luminance / filter); see [architecture.md](architecture.md#metal-renderer-batch-types) for the #619 field bug
- Each flush creates render pass with `MTLLoadActionLoad` to preserve previous content
- First flush uses `MTLLoadActionClear`
- Track with `_frameCleared` flag

## Metal Compositing Layers (Group Opacity)

When a parent has `opacity < 1` with children, the subtree must be rendered as a group: otherwise overlapping children produce visible seams where alpha is applied twice.

**Metal implementation** (D2D uses native `PushLayer`):

1. **Push**: Flush all batches, acquire offscreen texture set (MSAA + resolve + stencil) from pool, save all render state, redirect `_msaaTexture`/`_stencilTexture` to offscreen, apply transform offset, set opacity to 1.0, clear to transparent.
2. **Render subtree**: All existing draw code (regular, SDF, gradient, textured) works unchanged: the transform offset makes vertices relative to the offscreen texture origin.
3. **Pop**: Flush remaining batches, MSAA-resolve to the resolve texture, restore all saved state, draw the resolve texture as a textured quad at the group opacity.

**Key pitfalls encountered:**
- **`std::vector` invalidates pointers**: The texture pool uses `std::list` because nested compositing acquires multiple textures, and `vector::push_back` can relocate existing entries.
- **GPU sync for `readPixel`**: `EndFrame()` must call `waitUntilCompleted` on the command buffer, otherwise `ReadPixel` reads stale data from the readback texture.
- **`MTLStorageModePrivate` is undefined**: Offscreen textures must be explicitly cleared to transparent before use: without this, nested compositing composites over garbage.
- **Child effect bounds**: The compositing texture bounds must include children's shadows/glows, not just the parent's layout rect. `BoxElement` iterates direct children to expand bounds.

## Coordinate Systems (Retina)

- **Layout coordinates**: Logical points (e.g., 800x600)
- **Render coordinates**: Physical pixels (e.g., 1600x1200 at 2x)
- **Mouse coordinates**: Use logical points to match layout rects

```objc
// WRONG - scales mouse coordinates:
return CGPointMake(location.x * scale, (height - location.y) * scale);

// CORRECT - use logical points:
return CGPointMake(location.x, self.bounds.size.height - location.y);
```

## Event Bubbling

Click events bubble up to parent elements:

```cpp
void Element::HandleClick() {
    Element* current = this;
    while (current) {
        if (current->_onClick && current->_enabled) {
            current->_onClick();
            return;
        }
        current = current->_parent;
    }
}
```

## QuickJS Callback Lifetime

When storing JS callbacks in C++ lambdas, use shared_ptr:

```cpp
::JSValue callback = JS_DupValue(ctx, argv[0]);  // Prevent GC

struct CallbackData {
    JSContext* ctx;
    ::JSValue callback;
    ~CallbackData() { JS_FreeValue(ctx, callback); }
};
auto data = std::make_shared<CallbackData>();
data->ctx = ctx;
data->callback = callback;

element->SetOnClick([data]() {
    JS_Call(data->ctx, data->callback, JS_UNDEFINED, 0, nullptr);
});
```

## QuickJS Callback Reentrancy (CRITICAL)

**Problem:** JS callbacks can trigger React re-renders that replace the callback handler *during execution*, causing use-after-free crashes.

**The bug sequence:**
1. User clicks element -> C++ calls `JS_Call(data->callback)`
2. JS callback updates React state -> React re-renders
3. React calls `SetOnClick` with new callback -> old `CallbackData` destroyed
4. `~CallbackData` calls `JS_FreeValue` on callback we're still inside
5. `JS_Call` returns to freed memory -> **CRASH**

**The fix:** Use `magerie::SafeJSCall` (declared in `src/core/scripting/JSCallSafe.h`, defined in `JSCallSafe.cpp`) instead of `JS_Call`. It dups the callback before the call and frees it after, so a free from inside the call is harmless:

```cpp
::JSValue dup = JS_DupValue(ctx, callback);
::JSValue result = JS_Call(ctx, dup, thisVal, argc, argv);
JS_FreeValue(ctx, dup);
```

Each call passes a name, `SafeJSCall(ctx, fn, JS_UNDEFINED, 1, &arg, "onClick")`: a throw is taken and logged under it (#1096), since an exception left pending is a root that can keep a whole runtime alive (#1092). `SafeJSCallPropagating` is the one variant that leaves it pending, for a binding that returns the throw to its own JS caller.

`#include "scripting/JSCallSafe.h"` gives you the declaration; binding files inside `namespace magerie` resolve bare `SafeJSCall(...)` to it.

**Red flags:**
- Intermittent SIGSEGV in `JS_CallInternal`
- Crashes only when callback triggers state updates
- Works in isolation but crashes during normal UI interaction

**Rule:** ALWAYS use `SafeJSCall` for stored callbacks in any binding file. Do not redefine it locally; the single source of truth lives in `JSCallSafe.{h,cpp}`.

## Threading

- `CVDisplayLink` callback does NOT `dispatch_async` to main (that gets starved during mouse-event floods). It sets an atomic `_vsyncPending` flag and `CFRunLoopWakeUp(CFRunLoopGetMain())`; the main thread checks the flag after processing events (`MetalView.mm`)
- Window cleanup in `windowWillClose` (`Window.mm`), not `applicationWillTerminate`

### Async Image Loading (TaskQueue)

Image loading uses a decode/upload split to avoid blocking the main thread:

1. **Worker thread**: `IRenderer::DecodeImageFromFile()` decodes the file to raw RGBA pixels (`DecodedImage`). This uses NSImage/CGBitmapContext (macOS) or WIC (Windows). Thread-safe: no GPU or JS calls.
2. **Main thread**: `IRenderer::UploadTexture()` creates the GPU texture from raw pixels. Metal: `MTLTexture` + mipmap generation. D2D: `ID2D1Bitmap`.

The `TaskQueue` manages worker threads and marshals completions back to the main thread via `ProcessCompletions()`, called each frame in `App::Update()`.

**Lifetime safety:** Each `ImageElement` holds a `CancelToken` (shared `atomic<bool>`). On element destruction or source change, the token is set to `true`, causing the completion callback to be silently skipped. This prevents use-after-free without requiring element ref-counting.

**Key constraint:** `DecodeImageFromFile`/`DecodeImageFromData` must NOT call any GPU APIs. On macOS, `NSImage` + `NSBitmapImageRep` are safe to use from background threads. On Windows, WIC factory creation + decode are thread-safe when using `CLSCTX_INPROC_SERVER`.

## ARC (Automatic Reference Counting)

- Objective-C++ files require `-fobjc-arc` compile flag
- `(__bridge void*)` for casting between ObjC and C++ types
- `(__bridge_retained void*)` when transferring ownership to C++
- `CFRelease()` for cleanup of retained references

## Yoga Layout

- Yoga 3.x requires C++20 (uses concepts, std::bit_width)
- TextElement uses `YGNodeSetMeasureFunc` for intrinsic sizing
