# lottie

Lottie (`.json`) and dotLottie (`.lottie`) import into a Frame node (K-P2,
#633; `docs/frame-keyframes-design.md` § 6). Pure TypeScript, no DOM.

- `parseLottieSource(text | bytes)` resolves the animation JSON: a `.lottie`
  is a Deflate ZIP (`zip.ts`, a minimal reader with an RFC 1951 inflate)
  whose `manifest.json` names the animations; the active or first one is
  taken from `a/` (v1) or `animations/` (v2).
- `importLottie(anim, { newId, frameId, maxSide })` returns members
  (`VectorPath`s with the composition's (0,0) at the world origin,
  `VectorGroup`s per layer / shape group) plus frame-local Keyframes
  `tracks`, the composition size / fps / duration, stats and a `lossy` flag.
  Mapping: layer transforms + opacity + in/out points become v1 tracks
  (translate / scale / rotation about the member's bbox centre, opacity,
  visible) on every path of the layer, expressed as overrides relative to
  the base geometry (the shapes at the composition's first frame): O(t) =
  M(t) * M(ip)^-1. Bezier easing maps 1:1 (`o` -> `i` handles), holds 1:1,
  spatial tangents and split positions are sampled into sub-keys. Parent
  chains compose; precomps nest with time stretch / start offset.
- A precomp whose transform is plain (no skew, a still anchor, a straight
  position, no time remap or stretch, no masks) and whose comp sits in a
  group's own space is kept as its group (#995): a still transform is the
  group's rest transform, a keyed one (on the precomp, or on a null it is
  parented to, which is how the exporter writes rest and keys together)
  the group's own track, keys and eases 1:1. Its layers import in its own
  space; its opacity and in / out are the group's.
- Also imported (frame-owned imports only, i.e. `frameId` set): trim paths
  (`tm` -> `trim` track, #635), animated fill / stroke colour and stroke
  width (`fill` / `stroke` / `strokeWidth` tracks, #635), animated shape
  geometry as a path morph (`anchors` track, #636), layer masks onto the
  layer's group (`stats.masks`, #637 P6a), and precomp time remap (the
  layer clock, below).
- Multi-contour runs import as one compound path (`stats.compoundPaths`),
  with or without a `frameId`.
- Everything else is COUNTED in `stats.skipped`, never silently dropped:
  mattes, sequential trim, repeater, merge paths, round corners, offset,
  zig-zag, pucker, text, image layers, effects, animated group transforms,
  skew, mask expansion, morphs whose layout cannot key. A `gf` / `gs` gradient is now
  IMPORTED as a `VectorGradientPaint` (#639 A1) - colour ramp, the separate
  alpha ramp, angle or centre - and still counted in `flattenedPaints`
  wherever a consumer draws it flat. `describeLottieImportLoss(stats)` is the
  drop toast's copy.
- `exportLottie(input)` is the other direction (K-P3, #634): one shape layer
  per path member, tracks mapped back 1:1. Gradients export as `gf` / `gs`
  (#639 A5). Lottie's gradient geometry is two POINTS projected isotropically,
  while the model's is an angle or a centre over the member's paint box, so
  the mapping is exact on a square box (and on an axis-aligned linear ramp)
  and a near miss otherwise - counted as `approximatedGradients` and named by
  `describeLottieExportLoss`. Opacity rides the STOPS and the shape's `o`
  stays 100, because the importer folds `o` into the stop colours.
  Line-end heads (#847) export as a filled group in the stroke's paint,
  with the stroke cut back under them as the board draws it; a head on a
  trimmed, morphed or width-keyed path cannot follow in Lottie and is
  counted as skipped.
  An ellipse's arc keys (docs/frame-arc-design.md) export as one held `sh`
  per frame, since a tween can change the vertex count (a pie to a ring).
- Frame groups as real parents (#993, #995): a group with a rest
  transform or a track that moves is a precomp (`groups`, with each
  member's `parentId`). Its ks is the group's own: anchor = pivot,
  position = pivot + translate, rotation, scale, keys 1:1 with their
  eases. Magerie composes a group as its animation over its rest (A R)
  and a Lottie parent acts after its child, so with both the precomp
  holds R under a null that holds A. Opacity (rest times keys) rides the
  precomp, since a null's is not inherited; a translucent group of two or
  more is named in the toast (`groupOpacity`), as a player that
  composites the precomp blends its members as one where they overlap.
  A player clips a precomp to its w x h, so its box holds its content at
  every frame: content left of or above the Frame shifts everything
  inside by d and the anchor takes d back. Folder groups flatten, so a
  Frame without such a group exports byte for byte as before. Pivot-less
  group tracks turn about `groupAnimationPivots`, the board's rule.
  `lottie-export-groups.test.tsx` pins two scenes against lottie-web's
  svg renderer (fixtures/lottie/export-groups).

Consumers: `node-graph/hooks/useGraphFileDrop.ts` (the `.lottie` / `.json`
drop -> a new Frame in Keyframes mode), `app/useLottieExport.ts` (Frame ->
`.json` export via `exportLottie` + `sampleAnimationToTracks`). Tests:
`js/tests/lottie-import.test.tsx`, `lottie-export.test.tsx`,
`lottie-drop-e2e.test.tsx`, `lottie-fidelity.test.tsx`.

## Time (the layer clock)

Lottie samples a layer's properties at `(compFrame - st) / sr` (start
offset + time stretch, lottie-web's `offsetTime`), while `ip` / `op` are in
COMP frames; a precomp maps its children the same way. `layerClock` in
`lottieImport.ts` carries both directions (`local` for sampling, `toRoot`
for key times) and every key the importer writes goes through `toRoot`. A
precomp's time remap (`tm`, seconds of the child comp) folds into the same
clock: `local` samples it, `toRoot` inverts it from a per-root-frame table
(monotonic remaps; a reversed remap maps to its first crossing).
Field 2026-09-10: demo-happy2016 has `st < 0` on 40 of 44 layers and every
shape sat wrong from the second frame on before this. Pinned in
`lottie-import.test.tsx` ("layer start time + stretch").

## Fidelity against lottie-web

`js/tests/lottie-fidelity.test.tsx` renders `demo-gatin` two ways at eight
frames (lottie-web's painted SVG through the SVG importer, and our Lottie
import at the same playhead) and pins the pixel mismatch under 1 percent.
Regenerate the reference frames with `scripts/lottie-ref/` when lottie-web
semantics are in question; run `ref.js` there to dump per-layer world
matrices when a mismatch needs attributing.

## Sampling rules (learned against lottie-web, 2026-09-11)

- **Legacy end marker.** A keyframe without `s` (`{ t: N }`, Bodymovin v4)
  is the end of the previous segment: its value is the previous key's `e`.
  Reading the previous key's START put every layer back at its first pose
  on the last frame, and dropping it from the opacity emitter left a fade
  never finishing (gatin's closed eyes over the open ones).
- **Spatial position.** A position segment with `to` / `ti` is a cubic
  walked at constant speed (arc-length table, 32 samples), the lottie-web
  semantics; the chord was wrong by up to a third of the tangent length.
- **Adaptive sampling.** Layer transform keys are the union of the layer's
  and its ancestors' key times. When a straight lerp of our channels cannot
  reproduce the world path (spatial / split position, a rotating or scaling
  ancestor, one channel's segment cut by another's key), whole frames are
  inserted where the decomposed transform is farther than 0.75 px (plus
  rotation and scale terms) from the chord, until every gap is within
  tolerance. A channel keeps its bezier ease only on an intact segment.
