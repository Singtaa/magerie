# node-graph/effect/

The Effect node's body (docs/design/effect-node.md 2, E1b): the effect
drawn over a dark ground at the body's size, with play, the time and Loop
below it. An empty effect offers the presets instead; a preset is one undo
step (`effectOpStep`) and starts the preview playing. A double-click (or
Open Effect in its menu) opens the Effect editor (`effect-editor`, mounted
by the app).

The effect's edits as undo steps live here, for the body and the editor
alike: `effectOpStep` (any ops, one step in the document's journal, kind
"effect-edit", the node's scope: the model captured natively before and
after, so undo and redo put back exactly what the ops changed; a batch is
all or nothing; dump and time ops are no step) and `effectDragStep` (a
drag's live values with no step, one step from where it began at the
commit).

Cost: stopped, the body is one rendered frame at the loop's busiest moment
(`effectStill`),
drawn again only when the effect or the size changes, with no timer. While
playing, a 30 fps timer on the board clock (`boardNow`) steps it, and only
while `previewRuns` says so (effect/effectPlayback): off screen, with the
window in the back, or under 48 px on screen it holds its frame and stops
its timer, and goes on when that ends. The play state is effect's, not
this folder's.

## Files

| File | What |
|---|---|
| `EffectNode.tsx` | `EffectBody`: the preview, the presets, the transport, Enter and the Space tap (`effect.play`). |
| `effectOpStep.ts` | `effectOpStep` and `effectDragStep`. |
| `index.ts` | Entry: `registerEffectNodeBody`, the two step functions (node-graph's entry re-exports them). |

## Dependencies

`effect` (the effect, the play state, the preview render), `actions` (the
journal's type), node-graph's shell hooks, `NodePanelLayer`'s
`useNodePanelBoard` (where the body is on screen), `../windowFocus.ts` (the window's focus, from native).
