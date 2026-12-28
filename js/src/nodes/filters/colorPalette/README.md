# Color Palette Node

Extracts dominant colors from an image using k-means clustering in OKLCH perceptual color space, and paints them into one picture on its Image output.

## Gotchas

- `out-image`: at the input's size; empty when there is no input or the palette is empty
- `outputCount`: `paramsVersion` 2; v1 stored it as a select string, `migrateParams` converts (#508)
- `quality`: GPU path downsamples to 32²/64²/128² (1K/4K/16K pixels); JS fallback samples 5K/20K/50K pixels
- `ignoreTransparent`: skips pixels with alpha < 10%

## Algorithm

**Native GPU path** (production): the downsample, readback and k-means run natively; only the palette crosses to JS. The board's passes call `gpu.extractColorPaletteAsync` (#1307): the copy lands on a later frame and k-means runs on a worker, so an upstream drag never waits on the GPU here, and the node waits parked meanwhile. A pass run to answer a read that leaves the board (an export or a picture: `context.blockingAssetLoads`) calls the synchronous `gpu.extractColorPalette`, so the read gets this run's palette. Pinned by `js/tests/color-palette-async-1307.test.tsx`.

**JS fallback** (tests, or `extractColorPalette` unavailable), in `kmeans.ts`:

1. Read pixels via `gpu.readbackTexture()` or `handle.data`
2. Subsample by quality
3. Convert to OKLCH (perceptually uniform)
4. Deterministic initialization (#908): maximin weighted by colour population (16 levels per channel), ties to the lowest index, no randomness, so the same image always gives the same palette (the native twin does the same)
5. Iterative k-means (max 20 iterations) with circular hue averaging
6. Sort clusters by the selected criterion
7. Emit color port values

## Image output (`paletteImage.ts`)

Each style is one single-source GPU kernel (`defineFilterKernel`, one dispatch, no input texture). The kernels read the palette as uniforms: OKLab colours plus a display share per colour (square root of the cluster share, floored at 0.04 so a small accent still shows, normalised), and a seed hashed from the quantised colours and shares. Nothing else feeds the picture, so the same palette and style always give the same image, and a new palette gives a new one. Gradient anchors and the shape list are laid out once in JS from the same seed (a few dozen items) and passed as uniforms; everything per pixel runs on the GPU. The layout walks the colours in a fixed colour order, so **Sort By** does not reshuffle it; only Bands follows the palette order (band sequence).

| Style | Picture |
|-------|---------|
| Gradient | Soft blobs, one per colour (two for a colour over 22%), blended in OKLab over a gently warped position; each blob is its colour at its centre |
| Strokes | The gradient, then three layers of tapered strokes (big, medium, small) along a smooth flow field; a pixel takes the highest-priority stroke covering it |
| Shapes | The lightest colour as the ground, 7-16 translucent circles, rings and rounded rects sized by share, then one opaque shape per remaining colour |
| Bands | A three-pass domain warp, then the palette in order as bands along one seeded direction, each as wide as its share, repeated three times |

Coordinates are in units of the output's shorter side, so a wide output shows more picture rather than a stretched one. Cost at 4096x4096 on an M-series Mac: about 20 ms for Gradient, Shapes and Bands, about 175 ms for Strokes (each including a readback). Pinned by `js/tests/color-palette-image.test.tsx` (determinism, every colour present, the dropdown switches the picture, the engine path).

## Files

| File | Purpose |
|------|---------|
| `types.ts` | `PaletteImageStyle`, `PaletteImageColor` |
| `definition.ts` | Node definition (ports, params, execute) |
| `kmeans.ts` | JS k-means clustering (`extractPalette`, fallback path) |
| `paletteImage.ts` | The Image output: the four style kernels and their uniform layout (`renderPaletteImage`) |
