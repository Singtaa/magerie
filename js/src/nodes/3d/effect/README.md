# nodes/3d/effect/

The Effect node's definition (docs/design/effect-node.md, E1): one effect, a
fireball or a hit burst, its emitters and light. The effect lives in the
native engine (`magerie.effect`), one per node, kept by
`effect/effectDirectory.ts`, and is saved as an `effect` asset
(`app/effectPersistence.ts`). Params hold only `textures` and `frames`, how many Texture and Frames inputs show. The body is
`node-graph/effect/EffectNode.tsx`; its ops are one undo step each
(`effect-editor/`).

Its one output, **Effect** (`out-effect`, port type `effect`: the effect's
id and revision), wires into a Scene node's Objects input, where the effect
plays at the scene's time (`scene/wired.ts`). An edit is a new revision:
`app/useGraphPipelineSync.ts` re-runs the node, so the Scene takes it; the
preview's time moving is no edit.

Its **Texture 1** to **8** inputs (images; `effect/textureInputs.ts`) are
pictures a part draws its particles with. They grow one past the last
wired (`params.textures`; the node declares both families in
`capabilities.growingInputs`, `EFFECT_GROWING_INPUTS`, and the graph
reducer keeps each count in the wire's step). The executor hands
their GPU textures to the effect (`magerie.effect.setTextures`) before it
reads the revision, so a new picture is a new revision and the Scene
redraws; the output carries the handles (pass-through references), so a
picture lives while a Scene draws it.

Its **Frames 1** to **4** inputs (image arrays: a Flipbook's Frames) grow
the same way (`params.frames`). The executor composes
each into one sheet over clear paper (`effect/frameSheets.ts`: every frame
in a grid of cells up to 256 px, a held frame in as many cells as it is
held, at most 36) and hands it to the effect with its grid
(`magerie.effect.setFrames`). The sheet is composed again only when the
frames change (the Flipbook's revision or its frame list), so it costs one
blit per frame on a paint commit and nothing on an effect edit; the effect
module holds it until the input is unwired or the document goes.

## Files

| File | What |
|---|---|
| `definition.ts` | Type, the 3D category, sizing, the key table, the Texture and Frames inputs; the executor answers the effect's id, revision and pictures on Effect. |
| `keys.ts` | The keys it takes while selected: Enter (and a Space tap) plays or stops the preview. |
| `index.ts` | Entry. |
