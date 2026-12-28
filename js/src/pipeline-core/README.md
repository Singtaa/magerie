# pipeline-core - Pure Pipeline Helpers

Leaf module (#316): pure algorithms shared by node executors (nodes/) and
the pipeline engine (pipeline/) - output coercion, FNV-1a hashing, the
noise generators, and the pure
anim / envelope / Frame animation (States + Keyframes) evaluators. No upward
value-imports; type imports into pipeline/ are erased at build.

pipeline/ re-exports the coercion, hash and noise helpers for
back-compat, so app-side callers of those keep importing from "../pipeline";
pipeline/ does not re-export the anim / envelope / Frame animation helpers. Node
executors import from "../pipeline-core" directly to keep the value-import DAG acyclic.

## Files

- `types.ts` - `EaseName`, `SpringPresetName`, `EaseFn`, `EnvelopePoint`, `MeshPictures` (the frame files' types have not moved yet)
- `coercion.ts` - `coerceOutput` (port-type coercion of node outputs)
- `meshPictures.ts` - `meshPictures`: a mesh output's pictures and glows by material slot, slot 0's first; `gpuTextureId`, `slotTextureIds`
- `hash.ts` - `fnv1aHash` (renderable ids for JS generator nodes)
- `transientError.ts` - `TransientError`, `isTransientError`: an executor failure for now (#947); the engine re-runs the node on the read-retry waits
- `envelope.ts` - `sampleEnvelope`, `setEnvelopePointAt`, `EnvelopePoint`
- `anim.ts` - easing/spring helpers shared by `magerie.anim` script nodes and UI (`animEase`, `springStep`, `SPRING_PRESETS`, `envelope01`, ...)
- `frameStateSchedule.ts` - Frame element state schedules (`buildStateSchedule`, `evaluateStates`, `evaluateHold`, `transitionAt`, `rebasePivot`, `DEFAULT_STATE_TRANSITION`)
- `bezierEase.ts` - CSS-style cubic-bezier easing for Frame Keyframes (`cubicBezierEase`, `easeProgress`, `EASE_IN_OUT`, `EaseFn`; #631)
- `keyframeTracks.ts` - Frame Keyframes evaluator (`evaluateTracks`, `sampleKeys`, `resolveMemberTracks`, `keyframesDuration`, `keyframesHaveKeys`, `keyframesClock`, hex-colour lerp helpers; an `arc` channel lerps Start, Sweep and Ratio each on its own, docs/frame-arc-design.md)
- `frameHierarchy.ts` - Frame groups as real parents (#993): 2x3 affines (`Affine`, `affineMultiply`, `affineInvert`, `trsAffine`), the group chain an element is drawn under (`parentChainAffine`, `elementAffine`, `parentChainOpacity`, `ancestorIds`), `groupAnimationPivot`, and the identity switches that keep a folder-only Frame on its pre-#993 path (`chainIsIdentity`, `frameHasGroupTransforms`)
- `frameAnimation.ts` - the one States/Keyframes mode seam (`frameAnimationMode`, `isKeyframesMode`, `frameIsAnimated`, `frameAnimationDuration`, `keyframePlayhead`, `resolveFrameAnimation`)
- `noise/` - perlin / simplex / voronoi / white noise + shaping (own README)
