# JavaScript Node Script API

<!-- GENERATED FILE - do not edit. Regenerate with `npm run docs:scriptapi` (from js/). -->

Inside a JavaScript node, `magerie.generators` and `magerie.ops` expose engine
image operations as synchronous functions. Results are plain
`{ textureId, width, height }` images: pass them to other ops, assign them to
an `image` output, or `ctx.drawImage(img, x, y)` them in a draw recipe.

Call convention: leading image arguments, then an optional kind string, an
optional primary scalar, and an options object validated against the node's
parameter schemas (unknown keys throw, selects validate). A number is drawn as
given, past the node's slider too, as the node draws it; only a script limit
(listed under the option, with why) throws.
Multi-output ops (signatures ending in `-> { ... }`) return one image per
output name; destructure the record (`let { r, g, b, a } = channelSplit(img)`).
Calls are memoized per node and every created texture is freed when the arm
ends (next Run, Stop then Play, node delete). Model details:
`js/src/nodes/scriptapi/README.md`.

## magerie.generators

### `noise(type?, seed?, opts?)`

Generates procedural noise, from soft clouds to ridged turbulence

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `type` | select | "simplex" | perlin, simplex, voronoi, white, turbulence, ridged | The kind of noise. Perlin and Simplex: soft, cloudy blobs (Simplex is a touch more organic). Voronoi: cells, like bubbles or cracked mud. White: pure static. Turbulence: the absolute value of each simplex layer, so zero crossings become dark creases that stack into licks and veins (fire, smoke, marble). Ridged: the same crease made bright and sharpened, for ridges and fibres. |
| `scale` | slider | 8 | 0.1..512 (unbounded above) | How many blobs fit across the image. Low = a few big soft shapes; high = fine grain. Around 300 on a 1024 px image reads as crisp texture. With the lock on, Scale Y follows this. Script limit: above 0 (it divides); at most 8192 (the node's cap for a typed value). |
| `scaleY` | slider |  | 0.1..512 (unbounded above) | How many blobs fit top to bottom. Locked (the default) it matches Scale X. Unlock and set it lower for vertical streaks (grass, wood grain), higher for horizontal bands (ripples, sediment). Script limit: above 0 (it divides); at most 8192 (the node's cap for a typed value). |
| `scaleLock` | checkbox | true |  | Keeps Scale Y equal to Scale X (the lock icon on the Scale Y row). |
| `voronoiMode` | select | "f1" | f1, f2, f2-f1, cell | What the cells look like. F1: soft bumps, one per cell. F2: bumps with dark seams. F2-F1: dark lines along the cell edges, like cracks in ice or dried mud. Cell: flat facets, one tone per cell, for scales, tiles and stone. |
| `fractal` | select | "standard" | standard, ridged, billow | The character of the detail. Standard: smooth clouds. Ridged: sharp creases and veins, like fibres or cracked rock. Billow: puffy lobes, like cumulus clouds, blotches, rust. |
| `warp` | slider | 0 | 0..2 | Twists the noise so round blobs become torn, swirly, capillary shapes. 0 is off. The single best control for grunge. |
| `tile` | checkbox | false |  | Makes the edges wrap seamlessly, so the noise repeats without a visible join. Use it for brush grains and anything that tiles. Scale snaps to whole blobs; Simplex renders as Perlin. |
| `seed` | number | 0 |  | Changes which random pattern you get. Same seed, same result; try a few to find one you like. |
| `offsetX` | number | 0 |  | Slides the noise sideways. Wire a Time node here to make it drift. |
| `offsetY` | number | 0 |  | Slides the noise up or down. Wire a Time node here to make it drift. |
| `octaves` | slider | 4 | 1..8 | How many layers of finer noise are stacked on top. 1 is plain blobs; 8 is rich, fine detail. More layers cost more time. Script limit: at most 8 (each octave is a loop per pixel; more is unmeasured on the GPU). |
| `persistence` | slider | 0.5 | 0..1 | How strong each finer layer is compared to the one before. Low keeps the big shapes smooth; high makes the surface rough and busy. Script limit: at least 0 (a negative one can sum the octaves to zero, which divides). |
| `lacunarity` | slider | 2 | 1.1..4 | How much smaller each finer layer is than the one before. 2 is the classic value. Lower blurs the layers into soft cloud; higher separates them into distinct scales. |
| `aspect` | select | "square" | square, stretch | Only matters when the output is not square. Square: blobs stay round on a wide or tall image. Stretch: they stretch with the image. |
| `bitDepth` | select | "8" | 8, 32 | 8-bit suits colour and masks. 32-bit float keeps a gentle height smooth, so Auto Levels, Ambient Occlusion and Curvature show no steps; it takes four times the memory |
| `width` | stepped | auto | 1..8192 | Output width in pixels (Auto uses document default) Script limit: at least 1, at most 8192 (the output texture). |
| `height` | stepped | auto | 1..8192 | Output height in pixels (Auto uses document default) Script limit: at least 1, at most 8192 (the output texture). |

### `gradient(type?, opts?)`

Draws a color gradient: linear, radial and more

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `type` | select | "linear" | linear, radial, angular | Gradient style |
| `colors` | gradient | stops |  | The gradient's colours and where they sit. Drag a stop to move it, double-click the strip to add one, up to 16. |
| `angle` | slider | 0 | 0..360 | Gradient angle in degrees (for linear) |
| `centerX` | slider | 0.5 | 0..1 | Horizontal center position (for radial/angular) |
| `centerY` | slider | 0.5 | 0..1 | Vertical center position (for radial/angular) |
| `bitDepth` | select | "8" | 8, 32 | 8-bit suits colour and masks. 32-bit float keeps a gentle height smooth, so Auto Levels, Ambient Occlusion and Curvature show no steps; it takes four times the memory |
| `width` | number | 1024 | 1..8192 | Output width in pixels. Script limit: at least 1, at most 8192 (the output texture). |
| `height` | number | 1024 | 1..8192 | Output height in pixels. Script limit: at least 1, at most 8192 (the output texture). |

### `solidColor(color?, opts?)`

Fills the canvas with one color

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `color` | color | "#808080" |  | Fill color |
| `width` | number | 1024 | 1..8192 | Output width in pixels. Script limit: at least 1, at most 8192 (the output texture). |
| `height` | number | 1024 | 1..8192 | Output height in pixels. Script limit: at least 1, at most 8192 (the output texture). |

### `sdfShape(shape?, size?, opts?) -> image with .image, .sdf`

Draws a crisp shape (circle, box, star, heart...) at any size, plus a distance field

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `shape` | select | "circle" | circle, box, roundedBox, ellipse, capsule, trapezoid, parallelogram, equilateralTriangle, pentagon, hexagon, octagon, pie, arc, ring, heart, cross, moon, egg, vesica | Which shape to draw. |
| `size` | slider | 1.5 | 0.01..2 | How big the shape is compared to the image. 1 fills about half the image; 2 fills it edge to edge. Script limit: above 0 (it divides). |
| `rotation` | slider | 0 | 0..360 | Turns the shape. |
| `offsetX` | number | 0 | -1..1 | Slides the shape sideways. -1 is the left edge, 1 the right. |
| `offsetY` | number | 0 | -1..1 | Slides the shape up or down. -1 is the top edge, 1 the bottom. |
| `shapeWidth` | slider | 0.5 | 0.1..1 | Width for rectangular shapes. Script limit: at least 0 (the ellipse has no shape below 0). |
| `shapeHeight` | slider | 0.5 | 0.1..1 | Height for rectangular shapes. Script limit: above 0 (it divides). |
| `capsuleLength` | slider | 0.6 | 0.1..1.5 | Total length of the capsule |
| `capsuleThickness` | slider | 0.3 | 0.05..1 | Thickness (diameter) of the capsule |
| `cornerRadius` | slider | 0.05 | 0..0.5 | Corner radius for rounded shapes |
| `angle` | slider | 270 | 0..360 | How much of the circle it covers, in degrees. 360 is the whole circle. |
| `thickness` | slider | 0.05 | 0.01..0.5 | Thickness for arc/ring shapes |
| `eggHeight` | slider | 0.45 | 0.1..2 | Height of the egg. Script limit: above 0 (it divides). |
| `eggBottomRadius` | slider | 0.3 | 0.05..1 | Width at the bottom of the egg |
| `eggTopRadius` | slider | 0.1 | 0.01..0.5 | Width at the top of the egg (smaller = pointier) |
| `eggBulge` | slider | 0.75 | 0.1..2 | Controls the curve smoothness. Script limit: above 0 (it divides). |
| `moonDistance` | slider | 0.2 | 0..2 | Distance between the two circles |
| `moonOuterRadius` | slider | 0.45 | 0.1..1.5 | Radius of the outer circle |
| `moonInnerRadius` | slider | 0.32 | 0.1..1.5 | Radius of the inner (cut-out) circle |
| `vesicaWidth` | slider | 0.5 | 0.1..2 | Width of the vesica |
| `vesicaHeight` | slider | 0.8 | 0.1..2 | Height of the vesica. Script limit: above 0 (it divides). |
| `fillColor` | color | "#ffffff" |  | Colour inside the shape. White on black is what brush shapes and masks want. |
| `edgeColor` | color | "#ff6b6b" |  | Colour of the outline band. Only shows when Edge Band is above 0. |
| `edgeBand` | slider | 0 | 0..0.1 | Width of the coloured outline just inside the edge. 0 = no outline. |
| `backgroundColor` | color | "#000000" |  | Colour outside the shape. |
| `transparentBackground` | checkbox | false |  | Cuts the shape out with nothing around it, so it can be stamped or layered over anything. |
| `width` | stepped | auto | 1..8192 | Output width in pixels (Auto uses document default) Script limit: at least 1, at most 8192 (the output texture). |
| `height` | stepped | auto | 1..8192 | Output height in pixels (Auto uses document default) Script limit: at least 1, at most 8192 (the output texture). |
| `bitDepth` | select | "8" | 8, 32 | 8-bit suits colour and masks. 32-bit float keeps a gentle height smooth, so Auto Levels, Ambient Occlusion and Curvature show no steps; it takes four times the memory |
| `stretch` | checkbox | false |  | Keeps the stretched look of a board saved before shapes kept their proportions: on a canvas that is not square, the shape stretches with it. |

### `pattern(type?, scale?, opts?)`

Draws checkerboards, stripes, dots and grids

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `type` | select | "checkerboard" | checkerboard, stripes, dots, grid | Pattern type to generate |
| `scale` | slider | 8 | 1..32 | Pattern scale / repeat count |
| `angle` | slider | 0 | 0..360 | Rotation in degrees |
| `thickness` | slider | 0.5 | 0.01..0.99 | Line or dot thickness (0-1) |
| `colorA` | color | "#ffffff" |  | First color |
| `colorB` | color | "#000000" |  | Second color |
| `bitDepth` | select | "8" | 8, 32 | 8-bit suits colour and masks. 32-bit float keeps a gentle height smooth, so Auto Levels, Ambient Occlusion and Curvature show no steps; it takes four times the memory |
| `width` | stepped | auto | 1..8192 | Output width in pixels (Auto uses document default) Script limit: at least 1, at most 8192 (the output texture). |
| `height` | stepped | auto | 1..8192 | Output height in pixels (Auto uses document default) Script limit: at least 1, at most 8192 (the output texture). |

### `scatter(stamp, layout?, count?, opts?) -> { image, id, random }`

Stamps copies of an image across the canvas, with random size, rotation and opacity

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `mask` | image | | | Controls where copies appear. |
| `maskMode` | select | "thin" | thin, place | Thin removes copies in darker areas. Place samples light areas in random layouts. |
| `angle` | image | | | Supplies a rotation map. |
| `rotationMode` | select | "random" | random, map, along | Map turns by brightness. Along follows lines in the map. Both use random rotation without a map. |
| `mapTurn` | slider | 90 | -360..360 | Clockwise degrees at white in map mode. |
| `atlasCols` | slider | 1 | 1..16 | Columns in the stamp sheet. |
| `atlasRows` | slider | 1 | 1..16 | Rows in the stamp sheet. |
| `spacing` | slider | 0 | 0..0.2 | Minimum centre separation as a fraction of the longer side. Crowded copies may be skipped. Place ignores spacing. |
| `layout` | select | "random" | random, grid | Where the copies land. Random: scattered anywhere, like thrown confetti. Grid: on a regular grid you can jitter, for bricks, tiles, rivets. |
| `count` | slider | 20 | 1..4096 | Native placement accepts up to 65536 copies in scripts. Grid uses `gridX` and `gridY` instead. |
| `gridX` | slider | 8 | 1..64 | Number of columns. Script limit: at most 64 (a grid is a count of gridX by gridY copies). |
| `gridY` | slider | 8 | 1..64 | Number of rows. Script limit: at most 64 (a grid is a count of gridX by gridY copies). |
| `positionJitter` | slider | 0.5 | 0..1 | Random nudge off each grid cell's centre. 0 keeps a perfect grid; 100% lets a copy wander up to half a cell. |
| `seed` | number | 42 | 0..99999 | Changes which random layout you get. Same seed, same result; try a few to find the arrangement you like. |
| `scaleMin` | slider | 0.5 | 0.1..2 | Smallest copy, as a multiple of the stamp's own size (100% = the stamp as-is). |
| `scaleMax` | slider | 1 | 0.1..2 | Largest copy, as a multiple of the stamp's own size. |
| `rotationRange` | slider | 360 | 0..360 | Each copy gets a random spin up to this many degrees. 0 keeps every copy upright; 360 is fully random. |
| `opacityMin` | slider | 0.5 | 0..1 | Faintest copy. |
| `opacityMax` | slider | 1 | 0..1 | Strongest copy. Each copy gets a random opacity between the two. |
| `softnessMin` | slider | 0 | 0..1 | Least blur any copy gets. 0 keeps the stamp crisp. |
| `softnessMax` | slider | 0 | 0..1 | Most blur any copy gets; each copy lands somewhere in between. Works best in the lower half: past the middle a bitmap stamp turns blocky. For strong, clean blur use the Particles node. |
| `edges` | select | "auto" | auto, clamp, wrap | Copies near the image's edge. Wrap carries a copy that runs off one edge round to the other, so the result tiles. Clamp cuts it at the edge. Auto wraps when the Mask repeats seamlessly (a Noise with Tileable on) |
| `bgColor` | color | "#00000000" |  | What fills the empty space between copies. Transparent by default so the scatter layers over anything. |
| `width` | stepped | auto | 1..8192 | Output width in pixels (Auto uses document default) Script limit: at least 1, at most 8192 (the output texture). |
| `height` | stepped | auto | 1..8192 | Output height in pixels (Auto uses document default) Script limit: at least 1, at most 8192 (the output texture). |

### `tileGrid(columns?, opts?) -> { image, random, uv }`

Bricks, tiles, slabs or planks: joints, bevels, per-piece variation. Always seamless.

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `columns` | slider | 4 | 1..64 | How many pieces across the image. 4 columns by 8 rows on a square image makes classic bricks, twice as long as they are tall. |
| `rows` | slider | 8 | 1..64 | How many rows down the image. |
| `rowOffset` | slider | 0.5 | 0..1 | How far each row slides along from the one below, as a share of a piece. 50% is running bond (each joint over the middle of the brick below); 0 lines the joints up for square tiles; 33% steps them in thirds. |
| `jointWidth` | slider | 0.06 | 0..0.5 | The gap between pieces (the mortar or grout), as a share of a piece's short side. 0 butts them together; around 6% reads as brick mortar. |
| `bevel` | slider | 0.08 | 0..0.5 | How wide the edge slopes from the joint up to the flat face, as a share of a piece's short side. 0 is a sharp step; 50% rises to a peak in the middle. |
| `round` | slider | 0 | 0..1 | Rounds the corners. 0 keeps them square; 100% gives fully round ends, like pebbles or capsules. |
| `seed` | slider | 0 | 0..9999 | Rolls a new set of random variations. Same seed, same grid. |
| `offsetJitter` | slider | 0 | 0..1 | Slides each row by a random extra amount, up to half a piece either way at 100%, so the joints stop lining up. |
| `lengthJitter` | slider | 0 | 0..1 | Makes pieces in a row longer and shorter than each other, the row staying whole. Good for old brick and stone courses. |
| `sizeJitter` | slider | 0 | 0..1 | Shrinks some pieces inside their place by up to half, so their joints open up. Good for cobbles and loose tiles. |
| `heightJitter` | slider | 0 | 0..1 | Sinks some pieces lower than others: each face's height drops by up to this much. Around 30% gives worn, uneven brick. |
| `bitDepth` | select | "8" | 8, 32 | 8-bit is fine for colour and masks. 32-bit float keeps a smooth bevel smooth when you light it, stretch its levels or take its AO. |
| `width` | stepped | auto | 1..8192 | Output width in pixels (Auto uses document default) Script limit: at least 1, at most 8192 (the output texture). |
| `height` | stepped | auto | 1..8192 | Output height in pixels (Auto uses document default) Script limit: at least 1, at most 8192 (the output texture). |

## magerie.ops

### `blend(a, b, mode?, opacity?, opts?)`

Mixes two images with a blend mode, like layer modes in Photoshop

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `mode` | select | "normal" | normal, multiply, screen, overlay, softLight, hardLight, add, darken, lighten, colorDodge, colorBurn, linearBurn, vividLight, linearLight, pinLight, difference, exclusion, subtract, hue, saturation, color, luminosity | How B combines with A. Multiply darkens (great for grain and shadows), Screen lightens (glows, sprays), Overlay adds contrast; the rest are the Photoshop set. |
| `opacity` | slider | 1 | 0..1 | How strongly B shows through. 0 is A alone; 100% is the full blend. |

### `mul(a, b, opacity?, opts?)`

Blend a and b with mode "multiply" (fixed: mode="multiply")

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `opacity` | slider | 1 | 0..1 | How strongly B shows through. 0 is A alone; 100% is the full blend. |

### `add(a, b, opacity?, opts?)`

Blend a and b with mode "add" (fixed: mode="add")

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `opacity` | slider | 1 | 0..1 | How strongly B shows through. 0 is A alone; 100% is the full blend. |

### `sub(a, b, opacity?, opts?)`

Blend a and b with mode "subtract" (fixed: mode="subtract")

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `opacity` | slider | 1 | 0..1 | How strongly B shows through. 0 is A alone; 100% is the full blend. |

### `screen(a, b, opacity?, opts?)`

Blend a and b with mode "screen" (fixed: mode="screen")

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `opacity` | slider | 1 | 0..1 | How strongly B shows through. 0 is A alone; 100% is the full blend. |

### `overlay(a, b, opacity?, opts?)`

Blend a and b with mode "overlay" (fixed: mode="overlay")

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `opacity` | slider | 1 | 0..1 | How strongly B shows through. 0 is A alone; 100% is the full blend. |

### `darken(a, b, opacity?, opts?)`

Blend a and b with mode "darken" (fixed: mode="darken")

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `opacity` | slider | 1 | 0..1 | How strongly B shows through. 0 is A alone; 100% is the full blend. |

### `lighten(a, b, opacity?, opts?)`

Blend a and b with mode "lighten" (fixed: mode="lighten")

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `opacity` | slider | 1 | 0..1 | How strongly B shows through. 0 is A alone; 100% is the full blend. |

### `difference(a, b, opacity?, opts?)`

Blend a and b with mode "difference" (fixed: mode="difference")

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `opacity` | slider | 1 | 0..1 | How strongly B shows through. 0 is A alone; 100% is the full blend. |

### `blur(img, radius?, opts?)`

Softens the image with a Gaussian blur

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `radius` | slider | 5 | 0..100 (unbounded above) | How far the blur spreads, in pixels. A few pixels softens edges; 30 or more melts shapes together. Type a larger number for more than the slider allows |
| `edges` | select | "auto" | auto, clamp, wrap | What happens at the image's edge. Auto wraps round when the image repeats seamlessly (a Noise with Tileable on), so the result does too. Clamp repeats the edge pixels. Wrap always reads round to the other side |

### `levels(img, gamma?, opts?)`

Sets the black point, white point and midtones, as in Photoshop's Levels

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `inputBlack` | slider | 0 | 0..1 | Everything this dark or darker becomes black. Raise it to deepen shadows and add contrast. |
| `inputWhite` | slider | 1 | 0..1 | Everything this bright or brighter becomes white. Lower it to brighten the image and add contrast. |
| `gamma` | slider | 1 | 0.1..10 | Brightens or darkens the midtones without touching black and white. Below 1 darkens, above 1 brightens. Script limit: above 0 (the kernel raises to 1 / gamma). |
| `outputBlack` | slider | 0 | 0..1 | The darkest the result can get. Raise it to lift the blacks to grey. |
| `outputWhite` | slider | 1 | 0..1 | The brightest the result can get. Lower it to dim the whites. |

### `colorAdjust(img, opts?)`

Adjusts brightness and contrast. For hue and saturation, use HSL Adjust

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `brightness` | slider | 0 | -1..1 | Brightness adjustment (-1 to 1) |
| `contrast` | slider | 1 | 0..2 | Contrast multiplier (0 to 2) |
| `saturation` | slider | 1 | 0..2 | Saturation multiplier (0 to 2). Prefer HSL Adjust for hue/saturation work. |
| `hue` | slider | 0 | -180..180 | Hue rotation in degrees (-180 to 180). Prefer HSL Adjust for hue/saturation work. |

### `sharpen(img, amount?, opts?)`

Crispens edge detail with an unsharp mask

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `amount` | slider | 0.5 | 0..2 | Sharpening strength (0 to 2) |
| `radius` | slider | 1 | 0.1..16 | Sharpening radius in pixels - the width of the detail band it enhances |
| `edges` | select | "auto" | auto, clamp, wrap | What happens at the image's edge. Auto wraps round when the image repeats seamlessly (a Noise with Tileable on), so the result does too. Clamp repeats the edge pixels. Wrap always reads round to the other side |

### `transform(img, opts?)`

Moves, rotates, scales or flips the image

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `translateX` | number | 0 |  | Horizontal offset in pixels |
| `translateY` | number | 0 |  | Vertical offset in pixels |
| `scale` | slider | 1 | 0.1..4 | Scale factor (1.0 = 100%) Script limit: not 0 (it divides). |
| `rotation` | slider | 0 | -180..180 | Rotation angle in degrees |
| `flipX` | checkbox | false |  | Flip horizontally |
| `flipY` | checkbox | false |  | Flip vertically |

### `invert(img, channels?, opts?)`

Inverts the colors to make a negative

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `channels` | select | "rgb" | rgb, r, g, b | Which color channels to invert |

### `threshold(img, threshold?, opts?)`

Turns the image into pure black and white at a brightness cutoff

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `threshold` | slider | 0.5 | 0..1 | Brightness cutoff (0-1) |
| `smooth` | checkbox | false |  | Enable anti-aliased transition |
| `smoothness` | slider | 0.02 | 0..0.2 | Width of smooth transition zone |

### `gradientMap(img, opts?)`

Recolors the image by brightness through a gradient, like Photoshop's Gradient Map

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `colors` | gradient | stops | | Palette to sample. |
| `luma` | select | "gradient" | gradient, stops, keep | Use the gradient as drawn, position stops by their brightness, or keep the input brightness. |
| `alphaFromInput` | select | "off" | off, luma, alpha | Take the output alpha from the input so the ramp foot outside a shape goes transparent instead of flooding the canvas. Off = opaque (default). |

### `hslAdjust(img, hue?, opts?)`

Adjusts hue, saturation and lightness, for every color or just one

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `hue` | slider | 0 | -180..180 | Hue rotation in degrees (-180 to 180) |
| `saturation` | slider | 0 | -1..1 | Saturation adjustment (-1 to 1, negative desaturates) |
| `lightness` | slider | 0 | -1..1 | Lightness adjustment (-1 to 1) |
| `targetHue` | slider | 0 | 0..360 | Center of targeted hue range (0-360 degrees) |
| `targetRange` | slider | 180 | 0..180 | Degrees either side of the target hue (180 = all hues) |
| `targetFalloff` | slider | 0.5 | 0..1 | Edge softness of hue range (0-1) |

### `tile(img, repeatX?, opts?)`

Repeats the image across the output

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `repeatX` | slider | 2 | 1..16 | Horizontal tile count. Script limit: at least 1 (the kernel draws no tile below one). |
| `repeatY` | slider | 2 | 1..16 | Vertical tile count. Script limit: at least 1 (the kernel draws no tile below one). |
| `offsetX` | slider | 0 | -1..1 | Slides the tiles right, in tile widths. Negative slides them left. |
| `offsetY` | slider | 0 | -1..1 | Slides the tiles down, in tile heights. Negative slides them up. |
| `mirror` | checkbox | false |  | Mirror alternate tiles for seamless patterns |

### `crop(img, opts?)`

Crops the image to a rectangle

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `left` | slider | 0 | 0..1 | Left edge position (0-1) |
| `top` | slider | 0 | 0..1 | Top edge position (0-1) |
| `right` | slider | 1 | 0..1 | Right edge position (0-1) |
| `bottom` | slider | 1 | 0..1 | Bottom edge position (0-1) |

### `warp(src, displacement, strength?, opts?)`

Distorts the image, pushing its pixels by a second image

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `strength` | slider | 10 | 0..100 (unbounded above) | Displacement strength in pixels |
| `edges` | select | "auto" | auto, clamp, wrap | What happens at the image's edge. Auto wraps round when the image repeats seamlessly (a Noise with Tileable on), so the result does too. Clamp repeats the edge pixels. Wrap always reads round to the other side |

### `mask(img, mask, opts?)`

Cuts an image with a grayscale mask: white shows, black hides

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `invert` | checkbox | false |  | Invert the mask (white becomes transparent) |

### `channelSplit(img) -> { r, g, b, a }`

Splits an image into its red, green, blue and alpha channels

### `colorSpaceDecompose(img, colorSpace?, opts?) -> { c1, c2, c3, a }`

Splits an image into HSL, HSV, LAB or OKLCH channels

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `colorSpace` | select | "hsl" | hsl, hsv, lab, oklch | Color space to decompose into |

### `normalMap(img, strength?, opts?)`

Turns a height map into a normal map, for lighting and depth

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `strength` | slider | 1 | 0.1..20 | Normal map intensity (higher = more pronounced surface detail) |
| `flipY` | checkbox | false |  | Flip green channel for DirectX normal map convention |
| `smoothRadius` | slider | 4 | 0..10 | Gaussian pre-smooth (px) before the derivative. Regularizes the Sobel so last-bit height noise doesn't become normal ripple. 0 = raw Sobel (sharp). Script limit: at most 10 (each step of radius is two taps per pass; more is unmeasured on the GPU). |
| `edges` | select | "auto" | auto, clamp, wrap | What happens at the image's edge. Auto wraps round when the image repeats seamlessly (a Noise with Tileable on), so the result does too. Clamp repeats the edge pixels. Wrap always reads round to the other side |

### `curvature(img, mode?, intensity?, opts?)`

Finds the ridges and valleys of a height map, for edge wear and grime

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `intensity` | slider | 1 | 0.1..10 | Curvature detection strength |
| `mode` | select | "both" | both, convex, concave | Which curvature to extract |
| `edges` | select | "auto" | auto, clamp, wrap | What happens at the image's edge. Auto wraps round when the image repeats seamlessly (a Noise with Tileable on), so the result does too. Clamp repeats the edge pixels. Wrap always reads round to the other side |

### `ambientOcclusion(img, radius?, opts?)`

Darkens the creases and corners of a height map, like soft contact shadows

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `radius` | slider | 16 | 2..64 | Search radius in pixels for occlusion testing. Script limit: above 0, at most 64 (its angle is undefined at 0, and each step is a loop per sample). |
| `intensity` | slider | 1 | 0.1..5 | Occlusion darkening strength |
| `samples` | slider | 16 | 4..64 | Number of directions to sample (higher = smoother, slower) Script limit: at least 1, at most 64 (it divides by the count, and each is a loop per pixel). |
| `edges` | select | "auto" | auto, clamp, wrap | What happens at the image's edge. Auto wraps round when the image repeats seamlessly (a Noise with Tileable on), so the result does too. Clamp repeats the edge pixels. Wrap always reads round to the other side |

### `histogramScan(img, position?, opts?)`

Picks out a band of brightness as a mask

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `position` | slider | 0.5 | 0..1 | Threshold centre in the input range. Values near here go to 1; values away go to 0. |
| `contrast` | slider | 1 | 0..1 | Transition sharpness. 1 = hard binary mask; 0 = soft S-curve across the full range. |

### `autoLevels(img, mode?, opts?)`

Stretches the image's tones to use the full range from black to white

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `mode` | select | "luminance" | luminance, perChannel | Luminance: stretch on luma min/max, preserves hue. Per-channel: independent R/G/B remap, can shift hue but maximises per-channel contrast. |

### `curves(img, preset?, opts?)`

Reshapes the image's tones with a curve, as in Photoshop's Curves

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `channel` | select | "rgb" | rgb, red, green, blue | Which channel(s) the curve applies to |
| `preset` | select | "linear" | linear, increase-contrast, decrease-contrast, brighten, darken, s-curve, inverse, custom | Curve shape; pick Custom to edit the curve directly |
| `points` | toneCurve | stops |  | Tone-curve control points over the 0..1 square |

### `pixelate(img, blockSize?, opts?)`

Turns the image into big square pixels, for mosaics and pixel art

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `blockSize` | slider | 8 | 2..64 (unbounded above) | Size of each block in pixels. The slider stops at 64; type a bigger value for slab-sized blocks (256 on a 512 image gives 2 x 2) Script limit: above 0 (it divides). |

### `slopeBlur(src, slope, mode?, intensity?, opts?)`

Smears the image along the slopes of a height map

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `intensity` | slider | 20 | 0..100 (unbounded above) | Distance the streak walks along the gradient, in pixels |
| `samples` | slider | 16 | 1..64 | Number of samples along the gradient (more = smoother streak, more GPU work) |
| `mode` | select | "blur" | blur, max, min | How samples combine |
| `edges` | select | "auto" | auto, clamp, wrap | What happens at the image's edge. Auto wraps round when the image repeats seamlessly (a Noise with Tileable on), so the result does too. Clamp repeats the edge pixels. Wrap always reads round to the other side |

### `directionalWarp(src, intensityMap, angle?, opts?)`

Pushes pixels in one direction, as far as a second image is bright

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `angle` | slider | 0 | 0..360 | Warp direction in degrees (0 = right, 90 = down) |
| `intensity` | slider | 20 | -200..200 (unbounded) | Displacement in source pixels where the map is white; negative reverses direction. Type a value past the slider for more |
| `bothWays` | checkbox | false |  | Mid-grey stays still: white pushes along the angle, black the other way. Ripples without drift |
| `edges` | select | "auto" | auto, clamp, wrap | What happens at the image's edge. Auto wraps round when the image repeats seamlessly (a Noise with Tileable on), so the result does too. Clamp repeats the edge pixels. Wrap always reads round to the other side |

### `channelMath(a, b, operation?, opts?)`

Adds, multiplies or otherwise combines two images channel by channel

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `operation` | select | "add" | add, subtract, multiply, screen, overlay, difference, divide | Arithmetic operation to apply per channel |
| `channels` | select | "rgb" | rgb, rgba, r, g, b, a | Which channels to process |

### `alphaMerge(rgb, alpha, alphaChannel?, opts?)`

Takes the color from one image and the transparency from another

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `alphaChannel` | select | "luma" | luma, red, alpha | Which channel of the Alpha input becomes the output alpha. |

### `channelShuffle(img, opts?)`

Swaps, copies or fills an image's color channels

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `outR` | select | "r" | r, g, b, a, 0, 1 | Source channel for red output |
| `outG` | select | "g" | r, g, b, a, 0, 1 | Source channel for green output |
| `outB` | select | "b" | r, g, b, a, 0, 1 | Source channel for blue output |
| `outA` | select | "a" | r, g, b, a, 0, 1 | Source channel for alpha output |

### `distance(img, mode?, maxDistance?, opts?)`

Measures how far each pixel is from a shape's edge, for bevels and glows

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `threshold` | slider | 0.5 | 0..1 | Luma threshold for binarisation. Pixels with luma >= threshold are foreground. |
| `maxDistance` | slider | 30 | 1..256 | Maximum distance in pixels. Distances beyond this clamp to 1 (white). |
| `mode` | select | "inside" | inside, outside | Inside: foreground pixels carry distance-to-background. Outside: background pixels carry distance-from-foreground. |
| `edges` | select | "auto" | auto, clamp, wrap | What happens at the image's edge. Auto wraps round when the image repeats seamlessly (a Noise with Tileable on), so the result does too. Clamp repeats the edge pixels. Wrap always reads round to the other side |

### `composite(base, ...more, opts?)`

Stacks images in order, each over the ones before it (Multi-Blend): mode2..mode8 and opacity2..opacity8 blend a layer another way

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `mode2` | select | "normal" | normal, multiply, screen, overlay, softLight, hardLight, add, darken, lighten, colorDodge, colorBurn, linearBurn, vividLight, linearLight, pinLight, difference, exclusion, subtract, hue, saturation, color, luminosity |  |
| `opacity2` | slider | 1 | 0..1 |  |
| `mode3` | select | "normal" | normal, multiply, screen, overlay, softLight, hardLight, add, darken, lighten, colorDodge, colorBurn, linearBurn, vividLight, linearLight, pinLight, difference, exclusion, subtract, hue, saturation, color, luminosity |  |
| `opacity3` | slider | 1 | 0..1 |  |
| `mode4` | select | "normal" | normal, multiply, screen, overlay, softLight, hardLight, add, darken, lighten, colorDodge, colorBurn, linearBurn, vividLight, linearLight, pinLight, difference, exclusion, subtract, hue, saturation, color, luminosity |  |
| `opacity4` | slider | 1 | 0..1 |  |
| `mode5` | select | "normal" | normal, multiply, screen, overlay, softLight, hardLight, add, darken, lighten, colorDodge, colorBurn, linearBurn, vividLight, linearLight, pinLight, difference, exclusion, subtract, hue, saturation, color, luminosity |  |
| `opacity5` | slider | 1 | 0..1 |  |
| `mode6` | select | "normal" | normal, multiply, screen, overlay, softLight, hardLight, add, darken, lighten, colorDodge, colorBurn, linearBurn, vividLight, linearLight, pinLight, difference, exclusion, subtract, hue, saturation, color, luminosity |  |
| `opacity6` | slider | 1 | 0..1 |  |
| `mode7` | select | "normal" | normal, multiply, screen, overlay, softLight, hardLight, add, darken, lighten, colorDodge, colorBurn, linearBurn, vividLight, linearLight, pinLight, difference, exclusion, subtract, hue, saturation, color, luminosity |  |
| `opacity7` | slider | 1 | 0..1 |  |
| `mode8` | select | "normal" | normal, multiply, screen, overlay, softLight, hardLight, add, darken, lighten, colorDodge, colorBurn, linearBurn, vividLight, linearLight, pinLight, difference, exclusion, subtract, hue, saturation, color, luminosity |  |
| `opacity8` | slider | 1 | 0..1 |  |

### `material(opts) -> material`

Bundle maps for `materialLight`. Supply an albedo image. Other channels are optional.

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `albedo` | image | required | | Base color map. |
| `normal` | image |  |  | Normal |
| `height` | image |  |  | Height |
| `roughness` | image or slider | 0.5 | 0..1 | Surface roughness when no Roughness map is connected (0 = mirror, 1 = matte) |
| `metallic` | image or slider | 0 | 0..1 | Metalness when no Metallic map is connected (0 = dielectric, 1 = metal) |
| `ao` | image or slider | 1 | 0..1 | Ambient occlusion when no AO map is connected (1 = unoccluded). Scales the ambient term only, never the key light |
| `opacity` | image or slider | 1 | 0..1 | Opacity when no Opacity map is connected (1 = solid) |
| `emissive` | image or color | "#00000000" | | Supply either a map or a single glow color. A map uses its own colors. |

### `materialLight(mat, lightAngle?, opts?)`

Lights a material and shows it, as an image you can wire on

| option | type | default | slider / options | notes |
|--------|------|---------|------------------|-------|
| `lightAngle` | slider | 135 | 0..360 | Where the light comes from, in degrees round the image: 0 from the right, 90 from the top. |
| `lightElevation` | slider | 45 | 0..90 | How high the light stands, in degrees: 0 grazes the surface and shows every bump, 90 shines straight on. |
| `lightStrength` | slider | 1 | 0..2 | How bright the light is: 1 is neutral, 2 doubles it. Script limit: at least 0 (a negative light overflows the shoulder into NaN). |
| `ambient` | slider | 0.15 | 0..1 | Fill light on the shadow side, so it stays readable: 0 leaves it black. Script limit: at least 0 (a negative light overflows the shoulder into NaN). |
| `edges` | select | "auto" | auto, clamp, wrap | What happens at the image's edge. Auto wraps round when the image repeats seamlessly (a Noise with Tileable on), so the result does too. Clamp repeats the edge pixels. Wrap always reads round to the other side |
## magerie.anim

Pure motion helpers for scripted animation. Every function is a pure function of the stepped clock, so an Image to Video bake reproduces Play exactly (no `Math.random` / `Date.now`). Read the clock from a draw recipe's `time` argument.

### `ease.<curve>(t)`

Easing curves, each mapping a clamped `0..1` progress to an eased value: `linear`, `inQuad`, `outQuad`, `inOutQuad`, `inCubic`, `outCubic`, `inOutCubic`, `outBack`, `outElastic` (the last two overshoot within a bounded range).

```javascript
const p = magerie.anim.ease.outCubic(time / 0.5)   // ease in over the first 0.5s
```

### `envelope(t, { fadeIn?, fadeOut?, duration }) -> 0..1`

An opacity ramp: fades up from 0 over `fadeIn` seconds, holds at 1, then fades back to 0 over the last `fadeOut` seconds ending at `duration`. `fadeIn` and `fadeOut` default to 0 (no ramp on that side).

### `shake(t, { freq?, amp?, seed? }) -> { x, y }`

Deterministic 2D jitter: per axis, the mean of three seeded, incommensurate sinusoids. Bounded by `amp` (default 1); `freq` sets the rate (default 15); distinct `seed`s stay out of phase so parallel shakes do not sync.

### `typewriter(text, t, { cps?, delay? }) -> string`

The leading substring of `text` visible at time `t`, revealing `cps` characters per second (default 20) after `delay` seconds (default 0).

### `spring(t, { frequency?, damping? }) -> number`

Analytic damped-spring step response: 0 at `t <= 0`, settling at 1. `damping` (default 0.55) below 1 overshoots and rings (bouncy entrances); 1 or above is critically damped (no overshoot). `frequency` (default 3) sets the oscillation rate in Hz. Closed-form, so it is a pure function of `t`.

```javascript
const p = magerie.anim.spring(time - 0.2, { frequency: 2.2, damping: 0.5 })
ctx.fillRect(40, 240, 420 * Math.max(0, p), 90)   // panel boings open at t=0.2
```

### `stagger(t, index, { each?, duration?, delay?, ease? }) -> 0..1`

Eased progress of item `index` in a staggered sequence: item `i` starts at `delay + i * each` (each default 0.06) and animates over `duration` (default 0.35) with `ease` (a curve name like `"outBack"`, default `"outCubic"`, or a custom `(t) => number`). THE primitive for per-char / per-word / per-line reveals - pair it with `magerie.text.layout` slot indices.

### `cycle(t, { period, mode? }) -> 0..1`

Normalized phase of a repeating cycle: `"loop"` (sawtooth, default), `"pingpong"` (triangle 0->1->0), `"sine"` (smooth 0->1->0). For pulsing underlines, looping accents, breathing panels.

### `cueAt(t, cues) -> { index, progress }`

The active cue at time `t` from an array of `{ start, end, ... }` spans: `index` into the array (-1 when no cue covers `t` - gaps count) and `progress` 0..1 inside the cue. The karaoke primitive: highlight word `cues[index]` while drawing all words.

### `spreadCues(text, { start?, duration, by? }) -> [{ start, end, text }]`

Split `text` into word (default) or char cues spread across `duration` seconds from `start`, each unit's share proportional to its character count (longer words hold longer). Word indices line up with `magerie.text.layout(..., { by: "word" })` slot indices, so `cueAt(...).index` maps straight onto layout slots. For real speech timing, pass hand-timed cues to `cueAt` instead.

## magerie.text

Measurement/layout helpers for text effects. Positions are computed with the ctx's CURRENT font - set `ctx.font` before calling. Per-unit widths ignore kerning between neighbours (each unit measured alone); use `letterSpacing` to tune rhythm.

### `layout(ctx, text, { x, y, by?, align?, letterSpacing?, wordSpacing?, maxWidth?, lineHeight? }) -> slots`

Measures and places each char (`by: "char"`, default) or word (`by: "word"`) of `text`, returning `{ text, x, y, width, index, line }` slots. Explicit `\n` breaks lines and `maxWidth` word-wraps (an over-wide single word keeps its own line; wrapping collapses runs of spaces). `x`,`y` anchor the FIRST line's baseline per `align` (`"left"` default, `"center"`, `"right"`, applied per line); further lines step by `lineHeight` (default 1.25x the px size parsed from `ctx.font`). Whitespace advances the cursor but produces no slot, so `index` is contiguous across the whole block and feeds `anim.stagger` / `anim.cueAt` directly; use `line` to stagger line-by-line (`anim.stagger(t, slot.line, { each: 0.25 })`). Draw a slot with `ctx.fillText(slot.text, slot.x + dx, slot.y + dy)`.

```javascript
ctx.font = "bold 56px sans-serif"
const slots = magerie.text.layout(ctx, "HELLO WORLD", { x: out.width / 2, y: 200, align: "center" })
for (const s of slots) {
    const p = magerie.anim.stagger(time, s.index, { each: 0.05, duration: 0.4, ease: "outBack" })
    ctx.globalAlpha = p
    ctx.fillText(s.text, s.x, s.y + 24 * (1 - p))   // rise-in, char by char
}
ctx.globalAlpha = 1
```

