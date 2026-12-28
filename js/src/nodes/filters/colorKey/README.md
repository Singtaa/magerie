# Color Key

Turn one color into transparency. The everyday use is "drop the white background" on scanned or rasterized art; the same kernel is a chroma keyer for green and blue screens via the `chroma` metric.

Before this node existed the workflow was a three-node chain (Luminance `min` -> Levels inverted -> Alpha Merge), which could only key white or black and had no despill.

## Gotchas

- `out-image`: carries what `output` selects (legacy semantics)
- `out-matte`: always the matte (alpha as opaque grayscale), ignores `output` (#506), so image + matte no longer need two node instances
- `keyColor`: the row's eyedropper samples it straight off the screen

## Metrics

`max` and `rgb` are normalized so that black-to-white is a distance of exactly 1.0, which keeps `tolerance` meaning the same thing when you switch between those two. **`chroma` is on a different scale** (range 0 to 1.79, maximum at blue-to-yellow), so tolerance does not carry over to it.

| Metric | Distance | Use when |
|--------|----------|----------|
| `max` | Largest single-channel difference. For a white key this is exactly `1 - min(r, g, b)`. | Default. Flat white or black backgrounds. Strictest: saturated colors like pure yellow stay fully opaque. |
| `rgb` | Euclidean RGB distance over `sqrt(3)`. | Photographic keys where the background drifts across a few similar shades. |
| `chroma` | Distance in the Cr/Cb plane, which keys on hue and saturation rather than absolute RGB. | Lit green or blue screens, where shadow and highlight on the screen share a hue but not a value. |

`chroma` is not fully brightness-invariant (a chroma vector still shrinks as a color darkens toward black), but it absorbs shading far better than the RGB metrics: shading pure green down to 75% moves it 0.25 under `max` and only 0.21 under `chroma`, while black stays 0.83 away and safely opaque. Normalizing chroma by luma *would* be brightness-invariant, but it collapses black onto every hue, so this metric deliberately uses raw Cr/Cb.

**`chroma` requires a saturated key color.** Every neutral has chroma exactly `(0, 0)`, so a white, black, or gray key sits at distance 0 from every gray in the image and keys the whole thing out at any tolerance. In particular, leaving `keyColor` at its `#ffffff` default and switching `metric` to `chroma` erases everything but the saturated pixels. Use `max` or `rgb` for achromatic keys.

The practical difference: keying white, pure yellow `(1, 1, 0)` reads as distance `1.0` under `max` but `0.577` under `rgb`. `max` is the safe default because it will not quietly eat pale saturated colors.

## Alpha

```
straight = pixel.a > 0 ? pixel.rgb / pixel.a : 0   // stored RGB is premultiplied
d = distance(straight, keyColor)                   // per the metric, scale varies
a = clamp((d - tolerance) / softness, 0, 1)
a = invert ? 1 - a : a
a = a * pixel.a                                    // never resurrect a transparent pixel
```

## Despill

The fringe pixel around a keyed edge is the key color composited over the subject: `c = a*subject + (1-a)*key`. Despill inverts that to recover the subject, `(c - (1-a)*key) / a`, and blends toward it by the slider amount. On a white key this removes the pale halo; on a green screen it removes the green wrap on hair and edges.

Despill is a no-op where alpha is 1 (nothing of the key is mixed in) and is skipped below alpha `1/255` (the unmix divides by alpha).

It is also **skipped entirely when `invert` is on**. Under invert the region you are keeping *is* the key color, so the unmix runs backwards and washes it out (a mid-gray under a black key + full despill would blow out to white). The param is ignored rather than silently wrong.

## Recipe: unmultiply (smoke, fire or glow on black)

Key Color black, Match By `max`, Tolerance 0, Softness 1, Despill 1. Alpha is then `max(r, g, b)`, and despill unmixes the black, `c / a`, so a gray smoke pixel comes back straight white at alpha equal to its brightness. That is After Effects' Unmult; `color-key.test.tsx` pins it on a white-on-black ramp.

## Alpha handling

Stored RGB in this pipeline is premultiplied. Color Key unpremultiplies on read, keys on the straight color, and re-premultiplies on write (`rgb * a, a`).

That matters for any upstream node that emits partial alpha: Text, SDF Shape in transparent-background mode, Alpha Merge, Drop Shadow, and Color Key itself. Keying premultiplied bytes directly would read a half-covered white edge as mid-gray, so a white key would miss the halo it exists to remove *and* darken it. The unpremultiply is a no-op at alpha 1, so fully opaque images are unaffected.

Transparent regions therefore carry RGB = 0 on output, which is what drop shadow, compositing, and `exportTexture` -> PNG expect.

Consequence worth knowing: key late in the graph, not early. Once a region is keyed out its color is genuinely gone, not merely hidden, so painting or filtering downstream of the key cannot recover it.

## Discoverability

The node declares `searchAliases` ("remove background", "green screen", "chroma key", "transparent", "matte", "erase white", and for footage shot on black: "remove black", "black background", "unmultiply", "unmult", "luma key"). "Color Key" is the industry term, but the Omni menu only fuzzy-matches `displayName`, and a painter types what they want to do. Alias hits score at half a name hit, so they surface the node without ever outranking a real name match.

## Files

- `definition.ts` - schema, single-source `COLOR_KEY_KERNEL` (`defineFilterKernel`), CPU fallback

## Implementation

GPU-first via `compileAndRunShader` (`COLOR_KEY_KERNEL.forPlatform()`: one `defineFilterKernel` body, MSL + HLSL emitted). Params ride `b0` as `(tolerance, softness, metric, despill)`; the key color, `invert`, and output mode ride the `b1` user-uniform array. The matte port is a second dispatch of the same shader with output mode forced to matte. A CPU fallback mirrors the same math for unit tests where `context.gpu` is mocked as `undefined`.

Real-GPU coverage lives in `js/tests/filter-hlsl-gpu.test.tsx`; the semantics (metrics, ramp, despill, invert, matte) are pinned in `js/tests/color-key.test.tsx`.
