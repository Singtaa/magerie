# Text node (`textImage`)

Renders text as a first-class **image** source: an RGBA texture with a
transparent background (colored glyphs, transparent everywhere else). Because the
output is an ordinary `image` port it composes with every image node - filters,
transforms, blend, paint - and bakes through **Image to Video** into a two-stream alpha clip for text
overlays (the transparency is detected, #1066).

## Gotchas

- `fontFamily`: options come from a process-lifetime font cache
- `content`: empty / whitespace-only -> empty output; a wired `in-text` overrides it (#506)
- `fontSize`: points; the raster is 1 px per point
- `color`: baked into the glyphs
- `bold`: font weight 700
- `align`: only matters once the text wraps
- `padding`: transparent margin in pixels, per side

## Implementation

The executor is pure + native-backed: it calls `context.gpu.renderTextToTexture`,
which rasterizes via the platform text engine (`ITextEngine::RenderToTexture`).
Both platforms implement it: CoreText (macOS) and DirectWrite (Windows,
`DirectWriteEngine.cpp`). If the binding returns `undefined` the node outputs empty.

Output is **premultiplied** RGBA (the pipeline's image convention - the Image to
Video bake un-premultiplies on readback). Category is `GENERATORS` so the node
gets the standard live preview + auto-generated param controls.

## Files

- `definition.ts`: params, font-option resolver, execute
