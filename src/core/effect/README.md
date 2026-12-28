# effect

The Effect node's native core (docs/design/effect-node.md, E1): an effect's
model (emitters in draw order, a light), its deterministic simulation, the
ops and the dump. One public header, `Effect.h`.

- **Model:** `EffectModel` / `Emitter` (rate, bursts, delay, duration, max;
  point, sphere or cone; start ranges; size, colour and speed ramps over
  life; gravity; additive or alpha; World or Local space; softness (0 a
  hard disc, 1 a glow); stretch, drawn long along its motion; texture, the
  picture a particle is drawn as: the dot, the built-in noise
  (`MeshSpriteNoise.h`), the built-in flame frames (`MeshSpriteFlame.h`),
  the node's Texture input k or its Frames input n (a sheet); erosion over
  life, which eats that picture from its faint end; shown, its eye in the
  Parts panel: off, it is born nothing, so the rest stay exactly as they
  were). The light's `shown` off is no light. Saved as JSON (`ToJson` /
  `FromJson`; `shown` written only when off), the same field paths as the
  `set` op. A part is found by its name, so `set name` refuses one another
  part has.
- **Simulation:** `Sim` steps at a fixed 1/60 s. Every particle is seeded by
  its birth, so the state at a time is exact from any start: a cold start
  the longest life back, a checkpoint (each half second it passed), or a
  play give the same floats. A looping effect has always been playing: its
  steps before 0 are the loop before's (floor division), so a cold start
  at 0 reaches back a life's span into them and time 0 shows the loop going,
  not a first spark (the editor's Still, a Scene with nothing keyed, the
  board's body). A one-shot starts at 0. The cap (`max`) thins each step's births by
  max / the most due in any span of the emitter's longest life holding
  that step: no span holds more than `max`, and it is a function of the
  schedule alone, so it too is the same from any start.
  Each step rounds its thinned births down, so a steady rate past the cap
  holds a little under it (rate 600/s, life 1 s, max 250: 240 alive).
  A World particle is born along the path's segment over its step, the
  j-th of a step's births at (j + 1) / due of the way, so a fast effect
  leaves a continuous trail rather than a clump a step (a step longer than
  1 m is a jump, a path's loop starting again: births are where it lands).
  This rule replaces the plan's (the old cap starved a saturated emitter to
  nothing).
- **Drawing:** `ToSprites` gives the Scene's glow sprites (`MeshView.h`:
  the existing sprite pass, no new renderer path); a scene
  render takes `effects` (`magerie.scene.render`), and `PreviewPath` is
  the editor's test motion. The sprites add into a float glow target of
  their own, so a stack past white keeps its gradient; the resolve lays it
  over the scene and rolls its bright end off (a shoulder from 0.5) keeping
  hue: the brightest channel rolls off and the others keep their ratio to
  it, so orange stays orange; only a stack past 2.5 times white burns
  through yellow to white, a small hot centre with no flat clamped disc.
  Faint glow (under 1 to 2 times white) rolls off channel by channel
  instead, and never below what is under it, so an ember adds over a
  bright sky rather than tinting it. A stretched sprite is long
  along its `streak`: a World particle's motion is its own plus the path's
  at its birth (`carry`), a Local one's its own plus the path's now.
  A sprite's picture: `ToSprites` maps a part's texture through the draw's
  `PictureSlots` (`AddPictures` gathers the effect's wired texture ids, as
  a Scene row carries albedos); the draw site resolves the ids to GPU
  textures and binds them all (`MeshViewSpec::spriteTextures`, 8) for the
  one sprite draw. A Frames input is a picture with a grid
  (`MeshSpritePicture`: `MeshSpriteSheet` columns, rows, frames), in the
  same slots; the sprite's `age` (0 at birth, 1 at death) picks the frame,
  each fading into the next, so a sheet plays once over a particle's life.
  The flame frames are one more slot the renderer makes itself (512 px, 16
  frames of 128, made on the CPU in about 25 ms the first time a draw
  uses them). A particle's noise window, start turn and spin are
  drawn from its birth seed after the older draws, so old effects keep
  their floats.
- **Ops:** `ApplyOp` (preset, add, remove, set, burst, order, time, dump);
  a failed op changes nothing. An edit replaces the model whole
  (`Entry::model`, immutable), so undo keeps the old pointer.
- **Presets:** Fireball and Hit burst, our numbers (tuned in E1c).
- **JS:** `magerie.effect` (`scripting/bindings/EffectBindings.cpp`,
  `js/src/magerie-effect.d.ts`): create, release, apply, dump, toJson,
  load, capture / restore for undo (`js/src/effect-editor`), particles,
  setTextures (the node's Texture inputs, texture ids; never saved),
  setFrames (its Frames inputs: a sheet's texture id and grid; never
  saved).
  The registry lives in `BindingServices::effects` (App's), each id in the
  runtime's ledger.
- **In a Scene:** a wired effect object (`scene::EffectKind::Wired`,
  src/core/scene) holds an entry's model (immutable, so the Scene keeps
  drawing the one it took until the next wire hands it the new one) and a
  `Sim` of its own, at the scene's time, along the object's keyed path (so
  World particles are left behind a flight); its light joins the Scene's
  point lights.
- **Status:** E1a done (`js/tests/effect-core.test.tsx`); the node E1b
  (`effect-node.test.tsx`); the Scene wire (`effect-scene.test.tsx`).

Dependencies: `json`, `MeshView.h` (the sprite form).
