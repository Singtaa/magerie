# effect/

The Effect node's data side (design: `docs/design/effect-node.md`). The
effect is native: `src/core/effect/`, reached as `magerie.effect`
(`magerie-effect.d.ts`) by an effect id. This folder keeps one effect per
Effect node; it has no UI (the ops as undo steps are `effect-editor/`).

## Contents

| File | What |
|---|---|
| `effectDirectory.ts` | One effect per Effect node, by node id: made on first use (`effectForNode`), looked up without making (`liveEffectForNode`), all released with the document (`releaseAllEffects`; a deleted node keeps its effect while an undo or a paste can use it, then `releaseEffect` frees it, called by app's `useRemovedModels` over `heldEffects`, #1490). An opened document parks each saved effect (`parkEffectJson`) and the first use loads it; one that does not load is kept as saved (`hasUnloadableEffect`). `copyEffectToNode` gives a duplicate its own copy. `onEffectChange` tells the body, the editor and the save; `noteEffectChanged` is how an edit says so, and how the node's run says its Texture inputs changed (`{ ran: true }`: the editor's stage takes them at once, and the pipeline does not run the node again). |
| `effectPlayback.ts` | Whether each node's preview plays: the one place that says so. Not saved, no undo; an opened document starts stopped. `previewRuns` is the one predicate for whether a playing body steps now: on screen, the window focused, its short side at least `PREVIEW_MIN_PX` (48). |
| `types.ts` | `EffectChange`: what a change note says (an edit, or the node's own run). |
| `textureInputs.ts` | The Effect node's Texture and Frames inputs: their ports and how many show (`EFFECT_GROWING_INPUTS`, the node's `capabilities.growingInputs`: one spare past the last wired, each family its own count; `effectTexturesChange` and `effectFramesChange` read one family). |
| `frameSheets.ts` | A Frames input's sheet (`effectSheet`): the Flipbook's frames composed into one grid over clear paper, kept by node and input, composed again only when the frames change; given back with the node's effect or the document (`releaseEffectSheets`). |
| `effectPreview.ts` | The body's picture: the effect drawn through the Scene's glow sprites (`magerie.scene.render` with `effects`) on one shared empty stage scene. One look over the loop per edit (24 moments of the deterministic sim) gives the still, `effectStill` (the moment with the most light; 40% of the loop for an empty effect), and the extent the camera frames (the 8th to 92nd percentile of where the particles go), so a burst does not rest on an empty box and a small effect fills its body. |
| `index.ts` | Entry. |

## Dependencies

The native `magerie.effect` and `magerie.scene` bindings only. The editor and the app depend on
this, not the other way.

## Usage

```ts
import { effectForNode } from "../effect"

const id = effectForNode(node.id)!
magerie.effect!.apply(id, { op: "preset", name: "Fireball" })
const { count, data } = magerie.effect!.particles(id, 0.5)!
```
