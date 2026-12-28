// TypeScript declarations for magerie.gpu — texture lifecycle, image
// loading, shader compile/dispatch, and the native `Apply*` kernels.
//
// Split out of magerie.d.ts per the #315 ratchet's "split per-domain"
// guidance (#491), following the magerie-video.d.ts pattern. Merges into
// MagerieGlobal via module augmentation, so consumers keep using the plain
// `magerie.gpu.*` global. Native side:
// src/core/scripting/bindings/GPUBindings.cpp + IRenderer.h.

import type { OwnedTexture } from "./magerie-handles"

declare module "./magerie" {
  interface MagerieGlobal {
    // GPU API (available when GPU context is initialized)
    gpu?: {
      // Texture queries & lifecycle
      /** RGBA8, premultiplied as stored. Undefined when missing or on failure. */
      readbackTexture(textureId: string): { width: number; height: number; data: Uint8Array } | undefined;
      /** Texels as floats, 4 per texel in RGBA order: a 16F or 32F texture
       *  exactly (readbackTexture rounds those to 8 bits), an 8-bit one as
       *  byte / 255. For verifying a float intermediate such as the Shader
       *  node's RGBA16F history. Undefined for any other format. */
      readbackTextureFloat(textureId: string): { width: number; height: number; data: Float32Array } | undefined;
      /** A picture's pixels as straight RGBA bytes, row 0 the top, for a build
       *  script's pixels() (design v2): the numbers exportImage writes into a
       *  PNG (alpha 0 reads 0, 0, 0, 0; low alpha rounds the colour). `size`
       *  scales it down on the GPU first. Borrows `textureId`: never released.
       *  `{ error }` in words for no GPU, no such texture, a size bigger than
       *  the picture, or past 4096 a side. Synchronous: one GPU wait. */
      readStraightRGBA8(textureId: string, size?: { width: number; height: number }): { width: number; height: number; colorSpace: "srgb"; data: ArrayBuffer } | { error: string };

      /** A complete platform-native compute kernel (MSL on Mac, HLSL on
       *  Windows; pick via magerie.gpu.backend). Pipeline state cached by
       *  source hash. `inputTextureId` binds at texture slots 0-1,
       *  `additionalTextureIds` at 3+; params.xyzw are uniforms (x usually
       *  time in s, y aspect, z / w free); `userUniforms` packed floats at
       *  buffer slot 1, 4 per declared slot. `outputFormat`: 0 RGBA8
       *  (default), 1 RGBA16F, 2 MatchInput, 3 RGBA32F
       *  (nodes/shaderOutputFormat.ts). textureId "" on a compile error; no
       *  compute backend: reported in `error`.
       *  @owns releaseTexture */
      compileAndRunShader(
        source: string,
        inputTextureId: string,
        width: number,
        height: number,
        paramsX: number,
        paramsY: number,
        paramsZ: number,
        paramsW: number,
        additionalTextureIds?: string[],
        userUniforms?: number[],
        outputFormat?: number,
      ): { textureId: OwnedTexture; error: string } | undefined;
      /** A mipmapped copy of a texture, same size and format, for a read at a
       *  mip level (the Shader node's tex2Dlod). Levels 1..N are generated
       *  from level 0 as stored; `authoredLevelIds` then replace levels 1..k,
       *  each exactly its level's size and the same format. "" on failure.
       *  @owns releaseTexture */
      buildMipChain(textureId: string, authoredLevelIds?: string[]): OwnedTexture;
      /** The texture's storage as a ShaderOutputFormat: 0 RGBA8 (every 8-bit
       *  format), 1 RGBA16F, 3 RGBA32F. Undefined when the texture is not
       *  registered. Auto Levels takes an exact min / max on a float input
       *  (docs/design/height-precision.md rule 3). */
      getTextureFormat(textureId: string): number | undefined;
      /** Undefined when the texture is not registered. */
      getTextureSize(textureId: string): { width: number; height: number } | undefined;
      /** Refcounted: release drops one (the pipeline cache releases on
       *  eviction), retain adds one. */
      releaseTexture(textureId: string): void;
      retainTexture(textureId: string): void;
      hasTexture(textureId: string): boolean;
      getTextureCount(): number;

      // Image loading
      /** Absolute path; PNG, JPEG, ... Undefined on failure.
       *  @owns releaseTexture */
      loadImageFromFile(path: string): { textureId: OwnedTexture; width: number; height: number } | undefined;

      /** An image file's pixel size from its header, no pixels decoded
       *  (#1084: a drop sizes its node). The size loadImageFromFile gives
       *  the same file; undefined when it is not an image. */
      probeImageSize?(path: string): { width: number; height: number } | undefined;

      /** Decode PNG/JPEG/etc. bytes directly into a GPU texture, bypassing the
       *  filesystem. Pass an `ArrayBuffer`; for a `Uint8Array` pass `.buffer`.
       *  Used by the Image node for `assets/...` references whose bytes come
       *  from the .mage BlobStore (no temp-file extraction needed).
       *  @owns releaseTexture */
      loadImageFromBytes(bytes: ArrayBuffer): { textureId: OwnedTexture; width: number; height: number } | undefined;
      /** Decode a MULTI-FRAME image (animated GIF / WebP / APNG) into one GPU
       *  texture per frame with per-frame display delays (ms). A single-frame
       *  image yields frames.length === 1; undefined = not an image or the
       *  platform decoder is absent (Windows: WIC port pending).
       *  @owns releaseTexture */
      decodeAnimatedImage(bytes: ArrayBuffer, maxFrames?: number): { width: number; height: number; frames: Array<{ textureId: OwnedTexture; delayMs: number }> } | undefined;

      /** Async, deduped variant of `loadImageFromBytes` (AGR P4.4b, #319). The
       *  decode runs on a worker thread and the GPU upload on the main thread,
       *  so opening a paint-heavy document does not stall the frame budget
       *  per Image node. `cacheKey` (the assetRef) dedups: a recently-decoded
       *  asset is served from the decode cache and concurrent same-key requests
       *  coalesce onto one decode. Pass `""` to skip caching. `callback` runs on
       *  the main thread (a later frame, or synchronously on a cache hit) with
       *  the texture on success or `null` on failure.
       *  @owns releaseTexture */
      loadImageFromBytesAsync(
          bytes: ArrayBuffer,
          cacheKey: string,
          callback: (result: { textureId: OwnedTexture; width: number; height: number } | null) => void,
      ): void;
      /** `loadImageFromBytesAsync` for an asset in a document file:
       * the worker reads asset `assetId` from `docPath` (read-only,
       *  as the timelapse segment copy does) and decodes it only when its bytes
       *  hash to `hash` (SHA-256 hex, as the document lists it). Cached and
       *  coalesced by the asset and its hash. `callback` gets null when the
       *  read, the hash or the decode fails.
       *  @owns releaseTexture */
      loadImageFromDocumentAsync(
          docPath: string,
          assetId: string,
          hash: string,
          callback: (result: { textureId: OwnedTexture; width: number; height: number } | null) => void,
          /** `cache: false`: no decode cache, the result is the caller's only
           *  reference (a picture copied out and let go). */
          options?: { cache?: boolean },
      ): void;

      // Texture creation
      /** Solid-color texture. RGBA are **0–1 floats** (not 0–255) and STRAIGHT color: the native fill premultiplies (r*a, g*a, b*a, a); don't pre-premultiply (the #476 trap).
       *  @owns releaseTexture */
      createBlankTexture(w: number, h: number, r: number, g: number, b: number, a: number): OwnedTexture;
      /**
       * Create a noise texture on the GPU.
       * @param scale  X-axis frequency.
       * @param scaleY Y-axis frequency. When omitted, defaults to `scale` (isotropic).
       *               Set scaleY != scale for anisotropic stretched-along-one-axis
       *               content (wood grain, grass blades, sand ripples, snow streaks).
       * @param voronoiMode Voronoi sub-mode (noiseType=2 only, ignored otherwise). `0` = F1
       *               (nearest cell point; default). `1` = F2 (second-nearest). `2` = F2-F1
       *               (gap, black at cell boundaries, brighter at centres -- ice/concrete "cracks").
       *               `3` = Cell (the nearest cell's own random value: flat facets for scales,
       *               tiles, crystal shards).
       * @param lacunarity fBm frequency multiplier per octave. Defaults to `2` (the classic
       *               value, and what every pre-#588 call baked in). Values <= 1 are rejected
       *               natively and fall back to 2, since they stop the sum converging.
       * @param warp   Domain-warp strength in noise-space units; `0` (default) skips the warp
       *               entirely. Displaces the sample position by a second noise field sampled
       *               at half the base frequency - the grunge lever.
       * @param fractal Per-octave shaping. `0` = standard (default), `1` = ridged
       *               (`(1-|2n-1|)^2`: veins, creases, fibres), `2` = billow (`|2n-1|`: puffed
       *               lobes, clouds, rust). Applied per octave, so it is NOT reproducible with
       *               a downstream Levels / Curves node.
       * @param float32 RGBA32F, unrounded (Bit Depth 32); default RGBA8.
       * @owns releaseTexture
       */
      createNoiseTexture(w: number, h: number, noiseType: number, scale: number, seed: number, octaves: number, persistence: number, offsetX?: number, offsetY?: number, scaleY?: number, voronoiMode?: number, lacunarity?: number, warp?: number, fractal?: number, tile?: boolean, float32?: boolean): OwnedTexture;
      /** `gradientType` 0 linear, 1 radial, 2 angular; `angle` radians
       *  (linear); `centerX` / `centerY` 0..1 (radial, angular). `stops`: flat
       *  [pos, r, g, b, a, ...], 5 per stop, straight colours 0..1, positions
       *  sorted 0..1, max 16. "" on failure.
       *  `geometry` (#125), a Canvas 2D gradient's own: 6 user-space numbers
       *  by kind (linear x0, y0, x1, y1, -, -; radial x0, y0, r0, x1, y1, r1,
       *  the spec's two circles; angular cx, cy, startAngle, -, -, -), then
       *  the canvas transform a, b, c, d, e, f into canvas pixels, then
       *  (#794) an optional whole-pixel origin x, y: the canvas pixel the
       *  texture's (0, 0) stands for, so a rect-sized texture holds, byte for
       *  byte, the canvas-sized texture's pixels there ("" for a fractional
       *  origin). It replaces angle / centerX / centerY; pixels the gradient
       *  paints nothing at (coincident points, equal circles, outside the
       *  cone, a transform with no inverse) stay transparent.
       *  `float32`: an RGBA32F output, undithered (Bit Depth 32); default RGBA8.
       *  @owns releaseTexture */
      createGradientTexture(w: number, h: number, gradientType: number, angle: number, centerX: number, centerY: number, stops: number[], geometry?: number[], float32?: boolean): OwnedTexture;
      /** `cellSize`-px cells alternating lightColor / darkColor. "" on failure.
       *  @owns releaseTexture */
      createCheckerboardTexture(w: number, h: number, cellSize: number, lightColor: { r: number; g: number; b: number; a: number }, darkColor: { r: number; g: number; b: number; a: number }): OwnedTexture;
      /** Pair: grayscale SDF + coloured image. `shapeType` 0-24; `size`
       *  overall scale; `edgeWidth` softness; `rotation` radians;
       *  `paramA`-`paramD` shape-specific; fill inside, edge on the boundary,
       *  bg outside. Undefined on failure. The SDF is RGBA16F; the image is
       *  RGBA8, or RGBA32F with `float32` (Bit Depth 32). The shape lives in one
       *  isotropic space, the long side spanning -1..1; `stretch` lays each axis
       *  -1..1 across its own side instead (boards saved before #1213).
       *  @owns releaseTexture */
      createSDFShapeTexture(w: number, h: number, shapeType: number, size: number, edgeWidth: number, rotation: number, offsetX: number, offsetY: number, paramA: number, paramB: number, paramC: number, paramD: number, fillColor: { r: number; g: number; b: number; a: number }, edgeColor: { r: number; g: number; b: number; a: number }, bgColor: { r: number; g: number; b: number; a: number }, float32?: boolean, stretch?: boolean): { sdfTextureId: OwnedTexture; imageTextureId: OwnedTexture } | undefined;
      /** Transparent bg, PREMULTIPLIED (the pipeline's image convention),
       *  `opts.color` (0-1) baked in, 1 px per point. Wrapped at
       *  `opts.maxWidth` when > 0, aligned per `opts.align`, `opts.padding` px
       *  per side; `opts.weight` CSS-like (>= 700 bold, >= 600 semibold, else
       *  regular). Backs the Text image-source node. Undefined on empty text
       *  or failure.
       *  @owns releaseTexture */
      renderTextToTexture(text: string, opts: { fontSize: number; color: { r: number; g: number; b: number; a: number }; fontFamily?: string; weight?: number; italic?: boolean; align?: "left" | "center" | "right"; maxWidth?: number; lineHeight?: number; padding?: number }): { textureId: OwnedTexture; width: number; height: number } | undefined;
      /** Rasterize an ordered list of styled vector paths into a standalone
       *  premultiplied RGBA texture (transparent background), `width` x
       *  `height` pixels at `scale` pixels per user unit. Honours even-odd
       *  fills (holes), caps, joins and dashes via the platform's own path
       *  rasterizer (CoreGraphics / Direct2D). Backs the Frame node's image
       *  output (#619). Colours are {r,g,b,a} in 0-1; `transform` is a 2x3
       *  affine [a,b,c,d,e,f] applied to the geometry before `scale`.
       *  Undefined on bad arguments or failure (the caller falls back to
       *  canvas2d).
       *  @owns releaseTexture */
      renderVectorPathsToTexture(paths: ReadonlyArray<{
          d: string
          fill?: { r: number; g: number; b: number; a: number }
          fillRule?: "nonzero" | "evenodd"
          stroke?: { r: number; g: number; b: number; a: number }
          strokeWidth?: number
          strokeCap?: "butt" | "round" | "square"
          strokeJoin?: "miter" | "round" | "bevel"
          strokeDash?: number[]
          opacity?: number
          transform?: [number, number, number, number, number, number]
          /** Gradient paints (#639 A2): the GenerateGradientTexture parameters
           *  with a flat [pos, r, g, b, a] stop array. A ramp replaces the
           *  matching solid colour and spans `paintBounds`. */
          fillGradient?: { type: 0 | 1 | 2; angle?: number; centerX?: number; centerY?: number; stops: number[] }
          strokeGradient?: { type: 0 | 1 | 2; angle?: number; centerX?: number; centerY?: number; stops: number[] }
          /** [x, y, w, h] in the path's own units, before `transform`. */
          paintBounds?: [number, number, number, number]
      }>, width: number, height: number, scale: number): { textureId: OwnedTexture; width: number; height: number } | undefined;

      // Blending & compositing. `blendMode` below: a BLEND_MODE_MAP code
      // (nodes/blend/blendUtils.ts), 0 normal, 1 multiply, 2 screen,
      // 3 overlay, 4 add, 5 subtract, 6 erase, 7-22 the rest through
      // linearBurn. `opacity` (0-1) applies to the top texture.
      /** New texture, top over base; "" on failure. Also clones a pipeline
       *  texture: blendTextures(src, transparent, 0, 1.0).
       *  @owns releaseTexture */
      blendTextures(baseId: string, topId: string, blendMode: number, opacity: number): OwnedTexture;
      /** The mask's alpha gates the top: clipping masks (mask = the layer
       *  below's alpha), alpha lock (mask = the layer's alpha before the
       *  stroke). `maskMode` 0 clip (default; base kept where the mask is 0),
       *  1 alphaLock, 2 clip by the mask's luma instead of its alpha (the
       *  Blend node's Mask). New texture, "" on failure.
       *  @owns releaseTexture */
      blendTexturesMasked(baseId: string, topId: string, maskId: string, blendMode: number, opacity: number, maskMode?: number): OwnedTexture;
      /** In-place blendTexturesMasked over the rect of `destId` at (x, y) the size of
       *  `topId` (and `maskId`, the same size): each pixel is the whole-texture
       *  op's pixel there. False when the renderer can't write `destId` in place
       *  (then use blendTexturesMasked). #452. */
      blendTexturesMaskedRegion(destId: string, topId: string, maskId: string, blendMode: number, opacity: number, maskMode: number, x: number, y: number): boolean;
      /** blendTextures into `destId` in place, over the rect (x, y, w, h) only. */
      blendTexturesRegion(destId: string, baseId: string, topId: string, blendMode: number, opacity: number, x: number, y: number, w: number, h: number): void;
      /** Composite a layer stack into a single output texture in one pass.
       *  Replaces the JS-side N-call blendTextures loop. Layer entries are
       *  bottom-to-top; see CompositeLayers in IRenderer.h for the per-entry
       *  contract. Returns the output texture id, or empty string on failure
       *  (missing texture, dims, a clipping layer whose base lands in another
       *  batch). Any layer count: both renderers chunk above the kernel's 16
       *  (16, then the accumulator + 15 per batch; #199 step 7).
       *  @owns releaseTexture */
      compositeLayers(layers: ReadonlyArray<{
          textureId: string
          opacity: number
          blendMode: number
          clippingMask: boolean
          clipBaseIdx: number
      }>, width: number, height: number): OwnedTexture;
      /** Porter-Duff over: overlay + base * (1 - overlay.a). "" on failure.
       *  @owns releaseTexture */
      applyComposite(baseId: string, overlayId: string): OwnedTexture;
      /** Alpha times the mask's luminance; `invert` 1 inverts the mask.
       *  @owns releaseTexture */
      applyMask(textureId: string, maskId: string, invert: number): OwnedTexture;

      /**
       * Region-to-region blit: copies a `w × h` rect from `srcId` at
       * `(srcX, srcY)` into `destId` at `(dstX, dstY)`, blended in-place.
       * Independent src and dst rects (unlike `blendTexturesRegion` which
       * requires base/top to match dest dims). Off-canvas portions are
       * silently dropped. Phase 5 (lasso V-key pixel translation).
       */
      blitTexture(destId: string, srcId: string, dstX: number, dstY: number, srcX: number, srcY: number, w: number, h: number, blendMode: number, opacity: number): void;
      /**
       * Like `blitTexture` but pre-multiplies the source by the mask sampled
       * at the matching src coords. Used by the lasso lift step to extract
       * `(sourceLayer × per-node-mask)` into a piece texture.
       */
      blitTextureMasked(destId: string, srcId: string, maskId: string, dstX: number, dstY: number, srcX: number, srcY: number, w: number, h: number, blendMode: number, opacity: number): void;
      /**
       * Affine src→dst-rect blit: renders the entire `srcId` into the
       * `(dstW × dstH)` rect at `(dstX, dstY)` on `destId`, with per-axis
       * `scaleX` / `scaleY` and `rotation` (radians) around the dst rect's
       * centre, bilinear-sampled so rotated edges are not aliased.
       * Used by the lasso commit step when a source node is rotated AND/OR
       * when the user transformation is non-uniform (per-axis corner drag),
       * and the primitive for a rotated rect / transformed drawImage in the
       * Canvas2D ctx wrapper. Pass scaleX === scaleY for uniform-scale callers.
       */
      blitTextureAffine(destId: string, srcId: string, dstX: number, dstY: number, dstW: number, dstH: number, scaleX: number, scaleY: number, rotation: number, blendMode: number, opacity: number): void;
      /** blitTextureAffine with each dst pixel scaled by `clipId` (dest-sized,
       *  read as applyMask reads a mask), in the kernel: a clipped Canvas 2D
       *  fillRect in one call (#1078). False when it did not run (a clip of
       *  another size, no compute path); the caller stages and masks then. */
      blitTextureAffineClipped(destId: string, srcId: string, clipId: string, dstX: number, dstY: number, dstW: number, dstH: number, scaleX: number, scaleY: number, rotation: number, blendMode: number, opacity: number): boolean;
      /**
       * Replay a recorded Canvas2D display list into `destId` in a single native
       * pass (Direct2D / CoreGraphics; #348). `ops` is the ArrayBuffer of a
       * Float64Array `[opcode, ...args]` stream (see canvas2d/commandList.ts);
       * `opCount` is its element count; `srcIds[i]` is the DRAW_IMAGE source
       * texture id for ref index `i`. `pixelRatio` is applied as a base
       * transform so the recipe records in user space.
       */
      drawCanvas2D(destId: string, width: number, height: number, pixelRatio: number, ops: ArrayBuffer, opCount: number, srcIds: string[]): void;
      /**
       * Upload a single-channel alpha buffer as a GPU texture (RGB=0, A=byte).
       * Returns the new texture's id, or empty string on failure. Used by the
       * lasso pipeline to upload per-node selection masks for use as GPU mask
       * textures in `applyMask` / `blitTextureMasked` / `blendTexturesMasked`,
       * and by the Canvas2D ctx wrapper for polygon-rasteriser output
       * (`rasterizeOpsToMask`) as a fill / clip mask.
       * @owns releaseTexture
       */
      createMaskTexture(alphaBytes: Uint8Array, w: number, h: number): OwnedTexture;
      /**
       * Upload a `width * height * 4` premultiplied RGBA byte buffer as a GPU
       * texture. Returns the new texture's id, or empty
       * string on failure. Used by CPU-only node executors
       * (`scatter`, the Flood Fill chain) to surface their pixel data as a
       * GPU texture so the pipeline preview registers it and downstream
       * GPU-input nodes can read it without per-execute readback.
       * @owns releaseTexture
       */
      createTextureFromRGBA(rgbaBytes: Uint8Array, w: number, h: number): OwnedTexture;

      // Filter operations. Each returns a new texture id, "" on failure.
      /** Gaussian blur: `radius` in pixels (0-50), `quality` 0 = low (5x5),
       *  1 = medium (9x9), 2 = high (15x15). `wrap` reads round the image
       *  edge instead of clamping at it (a tiling image; default false).
       *  @owns releaseTexture */
      applyBlur(textureId: string, radius: number, quality: number, wrap?: boolean): OwnedTexture;
      /** Unsharp mask: `amount` 0-2, `radius` 0.1-16. `wrap` reads round
       *  the image edge instead of clamping at it (a tiling image; default
       *  false).
       *  @owns releaseTexture */
      applySharpen(textureId: string, amount: number, radius: number, wrap?: boolean): OwnedTexture;
      /** `brightness` -1..1 (0 = none), `contrast` and `saturation` 0..2
       *  (1 = none), `hue` rotation in degrees (-180..180).
       *  @owns releaseTexture */
      applyColorAdjust(textureId: string, brightness: number, contrast: number, saturation: number, hue: number): OwnedTexture;
      /** Translate (px), scale, rotate (degrees); `flipX` / `flipY` 0 or 1.
       *  @owns releaseTexture */
      applyTransform(textureId: string, translateX: number, translateY: number, scale: number, rotation: number, flipX: number, flipY: number): OwnedTexture;
      /** Input / output black and white points in 0..1, `gamma` 0.1-10
       *  (1 = none).
       *  @owns releaseTexture */
      applyLevels(textureId: string, inputBlack: number, inputWhite: number, gamma: number, outputBlack: number, outputWhite: number): OwnedTexture;
      /** 1 - colour per channel, alpha kept. `channels` 0 = RGB, 1 = R,
       *  2 = G, 3 = B.
       *  @owns releaseTexture */
      applyInvert(textureId: string, channels: number): OwnedTexture;
      /** Black / white by luminance: `threshold` 0-1, `smoothness` the
       *  transition width (0 = hard).
       *  @owns releaseTexture */
      applyThreshold(textureId: string, threshold: number, smoothness: number): OwnedTexture;
      /** Crop to the NORMALIZED rect (left,top)-(right,bottom), all 0..1
       *  CORNERS (not pixel insets); undefined when right <= left or
       *  bottom <= top after clamping.
       *  @owns releaseTexture */
      applyCrop(textureId: string, left: number, top: number, right: number, bottom: number): { textureId: OwnedTexture; width: number; height: number } | undefined;
      /** Crop or extend to newWidth x newHeight, the source placed at the
       *  pixel offset; outside the source is transparent black.
       *  @owns releaseTexture */
      cropExtendTexture(textureId: string, newWidth: number, newHeight: number, offsetX: number, offsetY: number): { textureId: OwnedTexture; width: number; height: number } | undefined;
      /** Tile / repeat, mirrored when `mirror` is 1.
       *  @owns releaseTexture */
      applyTile(textureId: string, repeatX: number, repeatY: number, offsetX: number, offsetY: number, mirror: number): OwnedTexture;
      /** Luminance remapped through a gradient: `stops` is a flat
       *  [pos, r, g, b, ...] array, 4 per stop, all in 0..1; `alphas` one
       *  alpha per stop (absent: opaque). The stops interpolate
       *  premultiplied, and the output is scaled by the input's alpha (#1212).
       *  @owns releaseTexture */
      applyGradientMap(textureId: string, stops: number[], alphas?: number[]): OwnedTexture;
      /** Flood Fill to Random Grayscale: per pixel hash (R,G,B) with seed, write
       *  gray in [bias - range/2, bias + range/2] clamped to [0,1]. Alpha==0
       *  becomes transparent black. Preserves "same RGB in -> same gray out".
       *  @owns releaseTexture */
      applyFloodFillRandomGrayscale(textureId: string, bias: number, range: number, seed: number): OwnedTexture;

      /** Color Drop's bottleneck map (#1392): per pixel, the least threshold
       *  that reaches it from the seed through 4-connected pixels (RGBA
       *  Euclidean colour distance / 2, in [0, 1]), a 16-bit value in R (low
       *  byte) and G (high byte) of an RGBA8 texture. Exact at any size: a
       *  minimax fill on the CPU (core/imaging ImagingBottleneckMap says why
       *  it is not a GPU pass). Synchronous, about 20 ms at 1024, 0.1 s at
       *  2048, 0.4 s at 4096: the headless MCP fill's. A gesture uses
       *  computeBottleneckMapAsync. "" on failure.
       *  @owns releaseTexture */
      computeBottleneckMap(srcTextureId: string, seedX: number, seedY: number): OwnedTexture;
      /** computeBottleneckMap off the main thread: an async read of the
       *  source, the fill on a worker, the upload on a later frame. `done`
       *  gets the map, or null on failure. Returns the job for
       *  cancelBottleneckMap, or 0 when it could not start (`done` never
       *  runs). The source is read as it is when this is called: later
       *  writes to it do not reach the map.
       *  @owns releaseTexture */
      computeBottleneckMapAsync(srcTextureId: string, seedX: number, seedY: number, done: (map: OwnedTexture | null) => void): number;
      /** Drops a computeBottleneckMapAsync job: its `done` is never called.
       *  A job already landed or unknown is a no-op. */
      cancelBottleneckMap(job: number): void;
      /** Fill Hollows and Flow's drainage, exact at any size: a priority
       *  flood from the outlets on the CPU (core/imaging ImagingDrainage says
       *  why it is not a GPU pass). `srcTextureId` is RGBA8: R and G the
       *  height in 16 bits (high byte first), B the rain (255 = one spot's
       *  worth). The outlets are every spot at or below `seaLevel` (0..1) and
       *  the border when `edgesDrain`; with neither, the lowest spot. Returns
       *  R and G the height with every hollow filled to where it spills, B
       *  the water through each spot as log(1 + water) / log(1 + w*h), A
       *  255. Synchronous: for a read that leaves
       *  the board. "" on failure.
       *  @owns releaseTexture */
      computeDrainage(srcTextureId: string, seaLevel: number, edgesDrain: boolean): OwnedTexture;
      /** computeDrainage off the main thread: an async read, the flood on a
       *  worker, the upload on a later frame. `done` gets the result, or null
       *  on failure. Returns the job for cancelDrainage, or 0 when it could
       *  not start (`done` never runs).
       *  @owns releaseTexture */
      computeDrainageAsync(srcTextureId: string, seaLevel: number, edgesDrain: boolean, done: (result: OwnedTexture | null) => void): number;
      /** Drops a computeDrainageAsync job: its `done` is never called. */
      cancelDrainage(job: number): void;
      /** Route's least-cost path, exact, on the CPU (core/imaging
       *  ImagingRoute): `srcTextureId` holds the cost in 16 bits (R high byte,
       *  G low). Start and end in pixels; `base` a step's cost on free ground;
       *  `block` the cost (0..1) at or past which a spot is a wall, above 1
       *  none; `smooth` 0..1: 0 keeps the search's 8-direction corners, more
       *  straightens and rounds the route where that costs at most smooth x
       *  10% more and crosses no wall. An ArrayBuffer of float32 x, y pairs
       *  in pixels, start to end (160 at most when smoothed; empty when walls
       *  cut the end off), or null on failure. */
      computeRoute(srcTextureId: string, startX: number, startY: number, endX: number, endY: number,
                   base: number, block: number, smooth: number): ArrayBuffer | null;
      /** computeRoute off the main thread: an async read, the search on a
       *  worker. `done` gets the ArrayBuffer, or null on failure. Returns the
       *  job for cancelRoute, or 0 when it could not start (`done` never runs). */
      computeRouteAsync(srcTextureId: string, startX: number, startY: number, endX: number, endY: number,
                        base: number, block: number, smooth: number, done: (points: ArrayBuffer | null) => void): number;
      /** Drops a computeRouteAsync job: its `done` is never called. */
      cancelRoute(job: number): void;
      /** Particles (2026-09): N analytic particles (disc / ring / streak) into an
       *  outW×outH image plus a per-particle ID buffer. `particles`: flat, 12
       *  floats/particle — `[cx, cy, radius_px, softness, opacity, rotation_rad,
       *  extra, idR_01, idG_01, idB_01, pad, pad]`. `shapeType` 0 disc / 1 ring /
       *  2 streak. `col*` / `bg*` 0..1. `blendMode` 0 over / 1 max / 2 add. No cap
       *  (storage buffer, tile-culled). A Float32Array is read in place.
       *  @owns releaseTexture */
      applyParticles(outW: number, outH: number, particles: Float32Array | number[], shapeType: number,
                     colR: number, colG: number, colB: number,
                     bgR: number, bgG: number, bgB: number, bgA: number, blendMode?: number):
                     { imageId: OwnedTexture; idId: OwnedTexture } | undefined;
      /** Scatter: compose N instances of `stampId` into an outW×outH image plus a
       *  per-instance ID buffer. `instances`: flat, 16 floats/instance (#432 P1b +
       *  softness): `[cx, cy, scaleX, rot_rad, opacity, idR_01, idG_01, idB_01,
       *  scaleY, tintR, tintG, tintB, softness_01, keepRand_01, cell, pad]`; softness > 0
       *  mip-samples the stamp (per-instance blur), 0 is the exact point read.
       *  `bg*` 0..1. `blendMode` 0 over / 1 max / 2 add. No instance cap
       *  (#1146): the kernel culls the list per 16 x 16 tile, in order. A
       *  Float32Array is read in place. `wrap`: a copy runs off one edge and
       *  back in at the other. `maskId`: a copy is kept only where the mask's
       *  luma at its centre beats its keepRand. `angle` (#1396): before the
       *  composite, each copy's rotation gains `angleId`'s angle at its
       *  centre: "value" adds luma x `angleTurn` degrees, "along" the angle
       *  of the map's contour through the centre (the stamp's up axis along
       *  the line; a flat map adds nothing). The map's reads wrap with `wrap`.
       *  `atlas`: the stamp is `cols` x `rows` equal cells (default 1 x 1, the
       *  whole stamp; an uneven split leaves the right and bottom remainder
       *  out), and each copy draws the cell its float 14 names, row by row
       *  from the top left, clamped. The cell is the stamp's size for the
       *  cull, the angle and the softness.
       *  Or `instances` is Scatter's layout recipe: built natively
       *  (ScatterLayout.cpp); its `place` + `maskId` lands copies on the light.
       *  @owns releaseTexture */
      applyScatter(stampId: string, outW: number, outH: number,
                   instances: number[] | Float32Array | {
                       grid: boolean; seed: number; count: number; gridX: number; gridY: number; jitter: number
                       scaleMin: number; scaleMax: number; rotationRange: number; rotationCentred: boolean
                       opacityMin: number; opacityMax: number; softnessMin: number; softnessMax: number
                       atlasCols: number; atlasRows: number; place: boolean
                   },
                   bgR: number, bgG: number, bgB: number, bgA: number, blendMode?: number,
                   wrap?: boolean, maskId?: string,
                   angle?: { angleId: string; angleMode: "value" | "along"; angleTurn?: number },
                   atlas?: { cols: number; rows: number }):
                   { imageId: OwnedTexture; idId: OwnedTexture } | undefined;
      /** HSL adjust with optional hue targeting: `hue` shift in degrees,
       *  `saturation` / `lightness` -1..1, `targetHue` the centre of the hue
       *  range (0-360), `targetRange` degrees either side of it (0-180, 180 = all hues),
       *  `targetFalloff` its edge softness (0-1).
       *  @owns releaseTexture */
      applyHSLAdjust(textureId: string, hue: number, saturation: number, lightness: number, targetHue: number, targetRange: number, targetFalloff: number): OwnedTexture;
      /** Displace by a map: R = X offset, G = Y offset, 0.5 = none. `wrap`
       *  reads a source pixel pushed past one edge from the other (a tiling
       *  image; default false).
       *  @owns releaseTexture */
      applyWarp(sourceId: string, displacementId: string, strength: number, wrap?: boolean): OwnedTexture;

      // Brush painting (in-place). `hardness` 0 = soft falloff, 1 = hard edge;
      // r, g, b, a and `opacity` in 0..1; `blendMode` 0 = normal, 1 = erase,
      // 2 = stroke layer (max-alpha); `rotation` in radians.
      // `renderingMode` (optional, default 0 = lightGlaze) controls how overlapping
      // dabs compose within a single stroke when blendMode == 2. See BrushRenderingMode
      // in js/src/brush/types.ts and WATERCOLOR.md for the taxonomy.
      // `maskTexId` (optional, last arg): R8 alpha texture sized to the canvas — when
      // provided, per-fragment output alpha is multiplied by mask.r at the same
      // texCoord. Used by the lasso tool to clip dabs to the active selection at
      // sub-pixel fidelity. Mask dimensions must match the destination canvas.
      brushStamp(textureId: string, x: number, y: number, radius: number, hardness: number, r: number, g: number, b: number, a: number, opacity: number, blendMode: number, renderingMode?: number, grainTexId?: string, grainDepth?: number, grainScale?: number, grainMode?: number, grade?: number, maskTexId?: string, buildup?: number, grainApply?: number, grainDetail?: number, grainDepthMin?: number): void;
      /** brushStamp with `shapeTexId` as the dab's alpha mask, turned by `rotation`;
       *  `roundness` (0..1, 1 = as drawn) squashes it, `flipX` / `flipY` (0 or 1)
       *  mirror it. */
      brushStampTextured(canvasId: string, shapeTexId: string, x: number, y: number, radius: number, hardness: number, r: number, g: number, b: number, a: number, opacity: number, blendMode: number, rotation: number, renderingMode?: number, grainTexId?: string, grainDepth?: number, grainScale?: number, grainMode?: number, grade?: number, maskTexId?: string, roundness?: number, flipX?: number, flipY?: number, buildup?: number, grainApply?: number, grainDetail?: number, grainDepthMin?: number): void;
      /** Batch stamp multiple procedural dabs in a single GPU command buffer.
       *  dabData is a flat array: [x0, y0, size0, opacity0, x1, y1, size1, opacity1, ...]
       *  maskTexId: same selection mask applies to every dab in the batch. */
      brushStampBatch?(textureId: string, hardness: number, r: number, g: number, b: number, a: number, blendMode: number, count: number, dabData: number[], renderingMode?: number, grainTexId?: string, grainDepth?: number, grainScale?: number, grainMode?: number, grade?: number, maskTexId?: string): void;
      /** Batch stamp multiple textured dabs in a single GPU command buffer.
       *  dabData is a flat array: [x0, y0, size0, opacity0, ...], rotations: [rot0, rot1, ...]
       *  maskTexId: same selection mask applies to every dab in the batch. */
      brushStampTexturedBatch?(canvasId: string, shapeTexId: string, hardness: number, r: number, g: number, b: number, a: number, blendMode: number, count: number, dabData: number[], rotations: number[], renderingMode?: number, grainTexId?: string, grainDepth?: number, grainScale?: number, grainMode?: number, grade?: number, maskTexId?: string): void;
      /** Smudge dab: samples canvas around (prevX, prevY) and blends the sampled color into the
       *  circular region at (curX, curY). Reads and writes the same texture in-place; each call
       *  submits its own command buffer so successive dabs observe prior writes.
       *  strength: 0 = no effect, 1 = full pickup. opacity: per-dab moderator.
       *  maskTexId: clips both the write site and the read site so smudge inside a
       *  selection never pulls in pixels from outside. */
      brushSmudge(textureId: string, curX: number, curY: number, prevX: number, prevY: number, radius: number, hardness: number, strength: number, opacity: number, maskTexId?: string): void;

      // Watercolor post-stroke effects
      /** Apply wet edges effect in-place: redistributes alpha from interior to edges.
       *  strength: 0-1 controls intensity. */
      applyWetEdges(textureId: string, strength: number): void;
      /** Apply burnt edges effect in-place: darkens self-intersection boundaries.
       *  blendMode: 0=multiply, 1=colorBurn, 2=linearBurn. */
      applyBurntEdges(textureId: string, strength: number, blendMode: number): void;
      /** Create a blurred copy of a texture using separable Gaussian blur.
       *  sigma: blur sigma in pixels.
       *  @owns releaseTexture */
      blurTexture(textureId: string, sigma: number): OwnedTexture;

      // Texture operations
      /** Any texture, a fresh pipeline output included (copy-texture-pipeline.test.tsx). "" on failure.
       *  @owns releaseTexture */
      copyTexture(textureId: string): OwnedTexture;
      /** In place; r, g, b, a in 0..1. */
      clearTexture(textureId: string, r: number, g: number, b: number, a: number): void;
      /** Clockwise when 1; dimensions swap.
       *  @owns releaseTexture */
      rotateTexture90(textureId: string, clockwise: number): OwnedTexture;
      /** Bilinear. "" on failure.
       *  @owns releaseTexture */
      resizeTexture(textureId: string, width: number, height: number): OwnedTexture;
      /**
       * Per-key stats over an RGB-keyed ID map (#503): one GPU atomic-hash
       * dispatch, then only the tiny table crosses back to JS. Parallel
       * arrays, one entry per distinct 24-bit key ((r<<16)|(g<<8)|b); pixels
       * with alpha 0 are ignored; sums are exact (u64 native, < 2^53).
       * Entry ORDER is unspecified — key by `keys[i]`, never by index.
       * Returns null on key-count overflow or unsupported backend — callers
       * fall back to readbackTexture + CPU scan.
       */
      computeKeyStats(textureId: string): {
        keys: number[]; counts: number[]; sumX: number[]; sumY: number[];
        minX: number[]; minY: number[]; maxX: number[]; maxY: number[];
      } | null;
      /** 256-bin histogram (#508). channel: 0 = luma (default), 1/2/3 = R/G/B
       *  of the straight color, 4 = alpha (#835). Channels 0-3 SKIP fully
       *  transparent pixels; channel 4 counts EVERY pixel, a transparent one
       *  in bin 0, so its bins always sum to width x height. Null on
       *  failure. */
      computeHistogram(textureId: string, channel?: number): number[] | null;
      /** Auto Levels' stats as a 2x1 RGBA8 texture, built on the GPU from
       *  the histogram (#1305): texel 0 the first non-zero bin, texel 1 the
       *  last, as bin / 255. mode 0: the luma histogram in R, G and B; 1: the
       *  R, G and B histograms; 2: the alpha histogram over every pixel
       *  (computeHistogram channel 4) in R, G and B, so texel 0 is the
       *  lowest alpha present (#1309). The same bytes as computeHistogram's
       *  range, with no readback. "" on failure.
       *  @owns releaseTexture */
      computeHistogramRange(textureId: string, mode: number): OwnedTexture;
      /** Match Histogram's table, built on the GPU from the histograms with
       *  no readback: a 256x1 RGBA16F texture whose texel i is the value an
       *  input of i / 255 becomes, in R, G and B. mode 0: one table from the
       *  luma histograms, in all three; 1: R, G and B apart. Each bin goes to
       *  the value at its quantile in `referenceId`'s histogram, or, with
       *  referenceId "", on the lines through (10%, low), (50%, mid) and
       *  (90%, high), the points stats() reads as p10 and p90; past those
       *  two, on in value at that side's slope, so the tails keep their spread. Transparent pixels are skipped, as computeHistogram
       *  skips them. "" on failure.
       *  @owns releaseTexture */
      computeHistogramMatch(textureId: string, referenceId: string, mode: number, low: number, mid: number, high: number): OwnedTexture;
      /** Flood Fill's region labels: foreground is the Rec.601 luma of the
       *  stored rgb at or above threshold; each foreground pixel gets its
       *  region's smallest raster index + 1, packed R | G<<8 | B<<16 | A<<24,
       *  background 0, in an RGBA8 texture the input's size. connectivity 4
       *  or 8. Union-find, so three GPU passes at any size and shape, and no
       *  readback. "" on failure.
       *  @owns releaseTexture */
      labelComponents(textureId: string, threshold: number, connectivity: number): OwnedTexture;
      /** Flood Fill to Position (mode 0), BBox Size (1) and Gradient (2) on
       *  the GPU (#1306): each pixel of an RGB-keyed region map (alpha 0 is
       *  background) gets its region's centroid, its box's size, or a grey ramp
       *  across its box at an angle hashed from `gradientSeed` (the JS's
       *  `(seed * 0xF3A1) >>> 0`) and the key. Output the input's size, float
       *  when the input is float. Up to 49152 regions: past that the answer is
       *  `{ overflow: true }` and no texture. null on failure. Waits for the
       *  GPU's verdict on the regions: the board's passes use the Async form.
       *  @owns releaseTexture */
      applyKeyRegions(textureId: string, mode: number, gradientSeed: number): { textureId: OwnedTexture } | { overflow: true } | null;
      /** applyKeyRegions without the wait: the verdict's copy lands on a later
       *  frame, and `callback` gets the same answer on the main thread.
       *  @owns releaseTexture */
      applyKeyRegionsAsync(
          textureId: string,
          mode: number,
          gradientSeed: number,
          callback: (result: { textureId: OwnedTexture } | { overflow: true } | null) => void,
      ): void;
      extractColorPalette(textureId: string, downsampleSize: number, k: number, sortMode: number, ignoreTransparent: number): Array<{ r: number; g: number; b: number; a: number; weight: number; lightness: number; chroma: number; hue: number }> | undefined;
      /** extractColorPalette without the wait (#1307): the downsample's copy
       *  lands on a later frame and k-means runs on a worker; `callback` gets
       *  the same palette on the main thread, or null on failure. A float
       *  source reads synchronously, so its callback may run before this
       *  returns. */
      extractColorPaletteAsync(
          textureId: string, downsampleSize: number, k: number, sortMode: number, ignoreTransparent: number,
          callback: (palette: Array<{ r: number; g: number; b: number; a: number; weight: number; lightness: number; chroma: number; hue: number }> | null) => void,
      ): void;
      /** Four grayscale images, one per channel. Undefined on failure.
       *  @owns releaseTexture */
      splitChannels(textureId: string): { r: OwnedTexture; g: OwnedTexture; b: OwnedTexture; a: OwnedTexture } | undefined;
      /** An empty id takes the channel's default (0 for RGB, 1 for A).
       *  @owns releaseTexture */
      mergeChannels(rId: string, gId: string, bId: string, aId: string, width: number, height: number): OwnedTexture;

      // Export
      /** `format` "png", "jpeg", "tiff", "webp" or "exr" (Mac only); `quality`
       *  0-100 for JPEG and WebP. `straight`: the texture's RGB is already
       *  straight (the Image Exporter's Alpha pack), written as it is, colour
       *  kept at alpha 0; absent or false, it is premultiplied and divided by
       *  alpha. True on success. */
      exportTexture(textureId: string, path: string, format: string, quality: number, straight?: boolean): boolean;
      /** PNG bytes (core/renderer/PngEncoder) ready for handle.writeAsset;
       *  undefined when the texture is missing or the encode fails. */
      encodeTextureToPng(textureId: string): Uint8Array | undefined;
      /** Read a texture and encode it to the requested format in memory:
       *  "png" (lossless, alpha) or "jpeg"/"jpg" (lossy, no alpha, far smaller
       *  for high-entropy content). `quality` (1..100, default 80) applies to
       *  JPEG. Returns the bytes as a Uint8Array, or undefined when the texture
       *  is missing or the platform has no encoder. */
      encodeTextureToBytes(textureId: string, format: string, quality?: number): Uint8Array | undefined;
      /** How this device's float texture stores round, measured once at init
       *  (#767). `half`: the RGBA16F store's rounding ("unprobed" on a
       *  renderer without the probe; "failed" or "other" keep the fused dab
       *  stamp's texture round trip). `values`: each probe input with what the
       *  16F store returned, the shader's two emulations, and what the 32F
       *  store returned. */
      storeRoundingProbe(): {
          half: "unprobed" | "failed" | "toward-zero" | "nearest-even" | "other"
          float32Exact: boolean
          device: string
          detail: string
          values: Array<{ input: number; stored16: number; towardZero: number; nearestEven: number; stored32: number }>
      } | undefined;
      /** Tests: the fused dab stamp rounds through the texture whatever the
       *  probe said, so kernel parity judges both paths. */
      _forceFusedRoundFenceForTests(on: boolean): void;
      /** Tests: in-place GPU writes refused since start (a D2D bitmap with
       *  no UAV, so the op fell back to the CPU or returned false; #801).
       *  Always 0 on Metal. */
      _computeWriteRefusalsForTests(): number;
      /** Tests (#1250): a picture file decoded to straight RGBA floats, 4 per
       *  pixel. Undefined where the platform has no float decode (Windows). */
      _readFloatImageForTests?(path: string): { width: number; height: number; data: Float32Array } | undefined;
    };
  }
}

export {}
