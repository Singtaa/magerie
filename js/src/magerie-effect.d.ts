// Effects (docs/design/effect-node.md, E1): the native effect::Registry
// (src/core/effect/). An effect is emitters simulated at a fixed 1/60 s,
// each particle seeded by its birth, so the particles at a time are the
// same whether the preview played there or jumped there. A failed call
// returns null / false and leaves its reason for `lastError()`.

import type { OwnedId } from "./magerie-handles"

/** A value a particle picks from: one number, or [low, high]. */
export type EffectRange = number | [number, number]
/** Straight RGBA (or RGB, alpha 1): one colour, or [low, high]. */
export type EffectColour = [number, number, number, number] | [number, number, number]
/** A ramp over a particle's life: 2 to 8 points, t 0 at birth to 1 at
 *  death, in order: [t, value] for size and speed, [t, r, g, b, a] for
 *  colour. */
export type EffectRamp = [number, number][] | [number, number, number, number, number][]

/** The fields `set` takes on the effect (part omitted or "effect"). */
export type EffectField = "name" | "length" | "loop" | "seed" | "light.colour" | "light.strength" | "light.reach" | "light.flicker" | "light.shown"
/** The fields `set` takes on an emitter. "shape" alone is the kind:
 *  "point", "sphere" or "cone". */
export type EmitterField =
    | "name" | "shown" | "rate" | "delay" | "duration" | "max" | "shape" | "shape.size" | "shape.angle" | "shape.surface"
    | "start.life" | "start.speed" | "start.size" | "start.spin" | "start.colour"
    | "life.size" | "life.colour" | "life.speed" | "life.erosion" | "gravity" | "blend" | "space" | "softness" | "stretch"
    | "texture" | "bursts"

/** What a part's particles are drawn as: the built-in soft dot, the
 *  built-in noise (a window of it a particle), the built-in flame sheet, the
 *  Effect node's Texture input by number (1 to EFFECT_MAX_TEXTURES), or its
 *  Frames input ({ frames: 1 to EFFECT_MAX_FRAMES }); its brightness is the
 *  particle's shape, the particle's colour its colour. A sheet (the flame, a
 *  Frames input) plays its frames once over each particle's life. */
export type EffectTexture = "dot" | "noise" | "flame" | number | { frames: number }

/** The editor's test motions: still at the origin, moving along +z at 4 m/s
 *  (back to the start each loop), or a hit (still, at the target). */
export type EffectMotion = "still" | "moving" | "hit"

/** A part: an emitter by name or by index. */
export type EffectPart = string | number

/** Section 5 of the design: the ops an editor, the Action Bar and an agent
 *  all send. */
export type EffectOp =
    | { op: "preset"; name: string }
    | { op: "add"; kind?: "emitter"; name?: string; from?: EffectPart }
    | { op: "remove"; part: EffectPart }
    | { op: "order"; part: EffectPart; before?: EffectPart | null }
    | { op: "burst"; part: EffectPart; at: number; count: number }
    | { op: "set"; part?: "effect"; field: EffectField; value: unknown }
    | { op: "set"; part: EffectPart; field: EmitterField; value: unknown }
    | { op: "time"; at?: number; motion?: EffectMotion }
    | { op: "dump"; part?: EffectPart }

/** What an op returns: `text` (dump), `time`/`motion`/`length`/`loop`
 *  (time), `name`/`parts` (preset), `part` (add), `bursts` (burst); {} for
 *  the rest. */
export interface EffectOpResult {
    text?: string
    time?: number
    motion?: EffectMotion
    length?: number
    loop?: boolean
    name?: string
    parts?: number
    part?: string
    bursts?: number
}

/** The particles at a time: 9 floats each (x y z size r g b a additive),
 *  in birth order; `steps` the simulation steps this call ran. */
export interface EffectParticles {
    count: number
    steps: number
    data: Float32Array
}

/** An effect at a glance; `revision` grows with each edit (a save skips
 *  an unchanged effect). time and motion: the preview's. */
export interface EffectInfo {
    name: string
    length: number
    loop: boolean
    parts: number
    light: boolean
    revision: number
    time: number
    motion: EffectMotion
    /** The node's Texture inputs up to its last wired one (setTextures). */
    textures: number
    /** Its Frames inputs up to the last wired one (setFrames). */
    frames: number
}

/** A Frames input's sheet: a texture holding its frames in a row-major
 *  grid from the top left, `frames` of the cells (default all). */
export interface EffectSheet {
    texture: string
    columns: number
    rows: number
    frames?: number
}

declare module "./magerie" {
  interface MagerieGlobal {
    effect?: {
      /** A new, empty effect ("effect_<n>").
       *  @owns magerie.effect.release */
      create(): OwnedId | null
      release(id: string): boolean
      count(): number
      apply(id: string, op: EffectOp): EffectOpResult | null
      /** The effect as text, one line a part (or one part by name). */
      dump(id: string, part?: string): string | null
      /** The saved form, and back (the effect replaced whole). */
      toJson(id: string): string | null
      load(id: string, json: string): boolean
      /** The model now, by number, for undo; released with the effect. */
      capture(id: string): number | null
      restore(id: string, capture: number): boolean
      releaseCapture(capture: number): boolean
      /** At `t` seconds (default the preview's time) along a test motion
       *  (default the preview's). */
      particles(id: string, t?: number, motion?: EffectMotion): EffectParticles | null
      info(id: string): EffectInfo | null
      /** The Effect node's Texture inputs now ((texture id | null) an
       *  input, at most 8): its parts' pictures in a Scene wired to it,
       *  taken on the next setWired. True when they changed (the revision
       *  moves). */
      setTextures(id: string, ids: (string | null)[]): boolean
      /** The Effect node's Frames inputs now (a sheet | null an input, at
       *  most 4): a part drawn with one plays its frames once over each
       *  particle's life. True when they changed (the revision moves). */
      setFrames(id: string, sheets: (EffectSheet | null)[]): boolean
      presets(): string[]
      lastError(): string
    }
  }
}
