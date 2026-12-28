# Filter Nodes

Image processing nodes that transform a single input image.

- **Category:** `FILTERS`

## Nodes

### Color & Tone

| Node | Type | Description |
|------|------|-------------|
| [Brightness/Contrast](./colorAdjust/) | `colorAdjust` | Brightness and contrast (legacy hue/saturation in a collapsed group; prefer HSL Adjust) |
| [Color Balance](./colorBalance/) | `colorBalance` | Shadow/midtone/highlight color balance |
| [HSL Adjust](./hslAdjust/) | `hslAdjust` | Hue, saturation, lightness with optional per-hue targeting |
| [Levels](./levels/) | `levels` | Input/output black/white points + gamma |
| [Curves](./curves/) | `curves` | Per-channel tonal curves with presets |
| [Invert](./invert/) | `invert` | Invert RGB or a single channel |
| [Threshold](./threshold/) | `threshold` | Binary cutoff with optional smoothing |
| [Posterize](./posterize/) | `posterize` | Reduce per-channel color levels |
| [Gradient Map](./gradientMap/) | `gradientMap` | Remap luminance to a gradient |
| [Luminance](./luminance/) | `luminance` | Convert to grayscale (multiple methods) |
| [Tonemap](./tonemap/) | `tonemap` | Compress HDR to display range (ACES, Reinhard, Filmic, AgX) |

### Geometry

| Node | Type | Description |
|------|------|-------------|
| [Transform](./transform/) | `transform` | Translate, scale, rotate, flip |
| [Crop](./crop/) | `crop` | Crop to a normalized sub-region |
| [Resize](./resize/) | `resize` | Resize by pixels or percentage |
| [Tile](./tile/) | `tile` | Tile / repeat with offset and mirror |
| [Make It Tile](./makeItTile/) | `makeItTile` | Any picture made seamless: a half-shifted copy blended in near its edges |
| [Warp](./warp/) | `warp` | Displace pixels via a displacement map |
| [Directional Warp](./directionalWarp/) | `directionalWarp` | Displace pixels along a global angle, magnitude per-pixel from a grayscale intensity map (SD parity) |
| [Slope Blur](./slopeBlur/) | `slopeBlur` | Directional blur driven by a slope/height map (natural-weathering, SD parity) |
| [Histogram Scan](./histogramScan/) | `histogramScan` | Brightness threshold with a soft transition |
| [Histogram Range](./histogramRange/) | `histogramRange` | Linearly remap a narrow input window to the full 0..1 output (position + range; SD parity) |
| [Flood Fill](./floodFill/) | `floodFill` | Connected-component labelling: unique random colour per component. Foundation of the per-instance variation chain (SD parity) |
| [Flood Fill to Random Grayscale](./floodFillToRandomGrayscale/) | `floodFillToRandomGrayscale` | Per-component random brightness (SD parity) |
| [Flood Fill to Position](./floodFillToPosition/) | `floodFillToPosition` | Per-component centroid as RG channels (SD parity) |
| [Flood Fill to BBox Size](./floodFillToBBoxSize/) | `floodFillToBBoxSize` | Per-component bounding-box size as RG channels (SD parity) |
| [Flood Fill to Random Color](./floodFillToRandomColor/) | `floodFillToRandomColor` | Per-component random HSL colour (SD parity) |
| [Flood Fill to Gradient](./floodFillToGradient/) | `floodFillToGradient` | Per-component linear gradient with random orientation (SD parity) |
| [Distance](./distance/) | `distance` | Distance-from-nearest-edge transform. Foundational for bevel + mask-edge work (SD parity) |
| [Bevel](./bevel/) | `bevel` | Pillowed height from binary mask (chamfer DT + clamp). For tile / brick / rivet height (SD parity) |
| [Non-Uniform Blur](./nonUniformBlur/) | `nonUniformBlur` | Per-pixel variable-radius blur driven by a grayscale map. For rock strata, brick pillow, dune crests, forest floor pre-smoothing (SD parity) |
| [Normal Combine](./normalCombine/) | `normalCombine` | Whiteout blend of two normal maps (Barré-Brisebois & Hill). For layering detail normals on base PBR normals (SD parity) |
| [Frequency Split](./frequencySplit/) | `frequencySplit` | Broad light (Base) and detail split at a radius and put back with each scaled; outputs the picture, Base and Detail (a high pass). GPU, no readback |
| [Match Histogram](./matchHistogram/) | `matchHistogram` | A picture given a reference picture's values (luma or each channel), or Low / Mid / High targets; table built on the GPU, no readback |
| [Auto Levels](./autoLevels/) | `autoLevels` | Auto-normalize input value range to full 0..1 (luminance or per-channel). Convenience after blur / mix (SD parity) |
| [Multi-Directional Warp](./multiDirectionalWarp/) | `multiDirectionalWarp` | Stacked Directional Warp passes at evenly spaced angles. For marble vein bifurcation, ice crack refinement (SD parity) |
| [Pixelate](./pixelate/) | `pixelate` | Block / pixelation effect |

### Channel Ops

| Node | Type | Description |
|------|------|-------------|
| [Channel Split](./channelSplit/) | `channelSplit` | Split RGBA into 4 grayscale outputs |
| [Channel Merge](./channelMerge/) | `channelMerge` | Combine 4 grayscale inputs into RGBA |
| [Channel Shuffle](./channelShuffle/) | `channelShuffle` | Remap input channels to output channels |
| [Channel Mix](./channelMix/) | `channelMix` | 3x3 weighted channel mixing |
| [Channel Math](./channelMath/) | `channelMath` | Per-channel arithmetic between two images |
| [Channel Clamp](./channelClamp/) | `channelClamp` | Clamp each channel to a min/max range |
| [Color Space Decompose](./colorSpaceDecompose/) | `colorSpaceDecompose` | Split into HSL/HSV/LAB/OKLCH channels |
| [Color Space Compose](./colorSpaceCompose/) | `colorSpaceCompose` | Recombine HSL/HSV/LAB/OKLCH channels into RGBA |
| [Premultiply Alpha](./premultiplyAlpha/) | `premultiplyAlpha` | Premultiply or unpremultiply alpha |
| [Alpha Merge](./alphaMerge/) | `alphaMerge` | Combine RGB from one input with alpha from another (SD parity) |
| [Color Key](./colorKey/) | `colorKey` | Turn one color into transparency (drop a white background, key a green screen) |
| [Color Palette](./colorPalette/) | `colorPalette` | k-means color extraction (1-12 swatches), plus an Image output that paints the palette (Style: Gradient / Strokes / Shapes / Bands) |

### Detail & Surface

| Node | Type | Description |
|------|------|-------------|
| [Blur](./blur/) | `blur` | Separable Gaussian blur (the old `quality` select is deprecated, #569) |
| [Sharpen](./sharpen/) | `sharpen` | Unsharp-mask edge sharpening |
| [Edge Detect](./edgeDetect/) | `edgeDetect` | Sobel / Prewitt / Laplacian edge maps |
| [Drop Shadow](./dropShadow/) | `dropShadow` | Colored, blurred shadow behind the image |
| [Inner Shadow](./innerShadow/) | `innerShadow` | Soft shadow just inside the alpha edge (recessed / glass-depth look) |
| [Inner Glow](./innerGlow/) | `innerGlow` | Additive soft glow just inside the alpha edge |
| [Normal Map](./normalMap/) | `normalMap` | Heightmap → tangent-space normal map |
| [Curvature](./curvature/) | `curvature` | Convex/concave curvature from a heightmap |
| [Light From Height](./lightFromHeight/) | `lightFromHeight` | A height map lit from one direction: grey light and shade, for painted form |
| [Paint Planes](./paintPlanes/) | `paintPlanes` | A grey value cut into a few flat planes with crisp borders, so form reads from far off |
| [Paint Mottle](./paintMottle/) | `paintMottle` | Painted dabs of light and dark at two sizes, smeared along a slow flow: breaks up a clean surface |
| [Hue Patches](./huePatches/) | `huePatches` | Soft patches of two tints laid in without moving the value: the hue drift of a painted surface |
| [Ambient Occlusion](./ambientOcclusion/) | `ambientOcclusion` | Horizon-based AO from a heightmap |
| [Stamp](./stamp/) | `stamp` | One landform on a height (peak, crater, mesa, flat): a shape, a footprint, an absolute span, a combine and one falloff whose rim wanders |
| [Path](./path/) | `path` | A line over a picture (a road, a river) as a field: distance, distance past the edge, the line's graded height, its width |
| [Biome Map](./biomeMap/) | `biomeMap` | Color a map by height and wetness |
| [Run-off](./runOff/) | `runOff` | Make rain streaks and deposits from height |
| [Fill Hollows](./fillHollows/) | `fillHollows` | Fill depressions to their spill points |
| [Flow](./flow/) | `flow` | Show drainage over a height map |
| [Route](./route/) | `route` | Find a low-cost path between two points |

### Image Arrays

| Node | Type | Description |
|------|------|-------------|
| [Frame Grid](./frameGrid/) | `frameGrid` | Contact sheet: composite an `imageArray` into one grid image |
| [Frame Baker](./frameBaker/) | `frameBaker` | Run a filter-subgraph chain on every frame of an `imageArray`, bake results as document assets |

For lit material preview (formerly `pbrPreview`), see the [Material Preview node](../materialPreview/).

## Files

- `index.ts` - registers every filter node; also re-exports the tone-curve math from `curves/` (shared with the ToneCurveEditor control)
- `_innerEffect.ts` - shared engine (`executeInnerEffect`) for Inner Shadow + Inner Glow
- `<node>/` - one directory per node (`definition.ts` + `index.ts`, plus helpers such as `curves/toneCurve.ts`, `colorPalette/kmeans.ts`)

## Common Pattern

Most filters take `in-image` and produce `out-image`. Use `waitingFor` to return an empty output while a required input is missing. Some filters have a CPU fallback for tests. Without a GPU, individual GPU-only filters can return an error or an empty result, as Frame Grid does.
