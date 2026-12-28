// CPU helpers too slow for QuickJS (src/core/imaging): on-device inpaint,
// the Circular Splatter's contour walk and a picture file's stored pixels.
// Absent in unit-test mocks, where the JS twins run (inference/ops/inpaint.ts,
// splatterCircular/core.ts).

declare module "./magerie" {
  interface MagerieGlobal {
    imaging?: {
      /** Single-channel. Undefined on bad dimensions. */
      dilateMask(mask: Uint8Array, w: number, h: number, r: number): ArrayBuffer | undefined
      /** Crop the [x0,y0)-[x1,y1) window of a w*h RGBA image plus its fill
       *  mask and resample both to s*s, laid out as LaMa expects. */
      lamaPack(
        rgba: Uint8Array, w: number, h: number, fill: Uint8Array,
        x0: number, y0: number, x1: number, y1: number, s: number,
      ): { image: ArrayBuffer; mask: ArrayBuffer } | undefined
      /** Paste the s*s prediction back into the window of a copy of the
       *  original, masked by `fill`. `lamaRange` says whether `pred` is in
       *  LaMa's [0,1] range or bytes. Returns the full w*h RGBA buffer. */
      inpaintComposite(
        rgba: Uint8Array, w: number, h: number, fill: Uint8Array,
        x0: number, y0: number, x1: number, y1: number,
        pred: Float32Array, s: number, lamaRange: boolean,
      ): ArrayBuffer | undefined
      /** The longest closed 0.5 contour of channel 0 of a w*h RGBA field,
       *  as Float64 x, y pairs (#1309): the Circular Splatter's contour
       *  walk (extractContour). Undefined on bad dimensions. */
      isoContour(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number): ArrayBuffer | undefined
      /** A w*h RGBA8 picture `factor` (1-16) times bigger, each pixel a
       *  factor x factor block (nearest; picture.sheet's zoomed crop, where
       *  the GPU resize is bilinear). Bytes copied as they are. Undefined on
       *  bad sizes or past 16384 a side. */
      zoomNearest(rgba: Uint8Array, w: number, h: number, factor: number): ArrayBuffer | undefined
      /** A picture file's pixels as it stores them, for a script's
       *  pixels({ file }) (design v2): straight RGBA, row 0 the top, decoded
       *  on the CPU with no colour conversion; grey and palette pictures
       *  expand to RGBA, 16 bits round to 8, the file's orientation is
       *  applied. `colorSpace` names the space of the numbers: "srgb" (an
       *  sRGB profile or none), "display-p3" or "other". `{ error }` in words
       *  past `maxSide` a side (read from the header, before any decode), for
       *  a file that is not a picture, a CMYK or Lab one, or a float one. The
       *  path must already have passed the path policy: nothing is checked. */
      decodeFileStraightRGBA8(path: string, maxSide: number): { width: number; height: number; colorSpace: "srgb" | "display-p3" | "other"; data: ArrayBuffer } | { error: string }
      /** Straight RGBA8 as a picture file's bytes, every sample as given
       *  (design v2: board.addPicture, add_picture, exportImage of pixels):
       *  nothing is premultiplied, so a colour under alpha 1 or 0 is kept,
       *  and decodeFileStraightRGBA8 reads the file back to the same bytes.
       *  png and tiff are 8-bit RGB (every alpha 255) or RGBA with
       *  unassociated alpha; webp is lossless and keeps the colour under
       *  alpha 0; jpeg takes opaque pictures only (`quality` 1-100, default
       *  92). `colorSpace` "srgb" (the default) writes no profile (a PNG
       *  its sRGB chunk), "display-p3" embeds Display P3's profile. `rgba` is width *
       *  height * 4 bytes; up to 16384 a side (a WebP 16383). `{ error }` in
       *  words for any refusal. Synchronous, on the CPU. */
      encodeStraightRGBA8(rgba: ArrayBuffer | Uint8Array, width: number, height: number, format: "png" | "jpeg" | "tiff" | "webp",
          options?: { quality?: number; colorSpace?: "srgb" | "display-p3" }): { bytes: ArrayBuffer } | { error: string }
      /** A script's picture check (core/imaging/PictureMeasure.h):
       *  stats, compare or edges of pictures[0], inside the
       *  request's mask, regions and bands. `pictures` is [source, compare's
       *  other picture or null, ...mask pictures], straight RGBA8, row 0 the
       *  top; the request is JSON (its keys in PictureMeasure.h). `{ json }`
       *  the answer as JSON text, or `{ error }` in words. Synchronous, on
       *  the CPU: no GPU, so a `magerie run --light` check may call it. */
      measurePicture(kind: "stats" | "compare" | "edges",
          pictures: Array<{ rgba: ArrayBuffer | Uint8Array; width: number; height: number } | null>,
          request: string): { json: string } | { error: string }
    }
  }
}

export {}
