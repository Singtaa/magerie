// Shape file for the JavaScript node's injected surface (magerie.generators
// / magerie.ops). See README.md.

import type { GPUContext } from "../../pipeline"
import type { NodeType } from "../types"
import type { ScriptResourceArena } from "./arena"

/** Script op results, `//@input image` handles and Canvas2D's
 *  DrawableSource share this shape, so they compose without conversion. */
export interface ScriptImageLike {
    textureId: string
    width: number
    height: number
    /** The picture repeats seamlessly, as a node output's `tiles`: a
     *  neighbour op on Edges Auto reads round the edge (nodes/_edges.ts). */
    tiles?: boolean
}

/** Owned by the node's resource arena: released on re-arm / node delete, or
 *  eagerly via dispose(). */
export interface ScriptImage extends ScriptImageLike {
    /** Ops reject disposed images instead of sampling a freed texture. */
    readonly disposed: boolean
    /** Release the GPU texture now instead of waiting for the next re-arm. */
    dispose(): void
}

/** A multi-output op result: one ScriptImage per output name, e.g.
 *  channelSplit's { r, g, b, a }. Members dispose independently; the memo
 *  entry for the call drops as soon as any member is released. */
export type ScriptImageRecord = Record<string, ScriptImage>

/** `magerie.ops.material({ albedo, normal, roughness, ... })`: the Material
 *  node's bundle as a value. It holds the images it was given (no copy, no
 *  texture of its own); a channel left out reads the node's slider, so it is
 *  a number. Only materialLight takes it. */
export interface ScriptMaterial {
    readonly kind: "material"
    albedo: ScriptImageLike
    normal?: ScriptImageLike
    roughness: ScriptImageLike | number
    metallic: ScriptImageLike | number
    height?: ScriptImageLike
    ao: ScriptImageLike | number
    emissive?: ScriptImageLike
    /** The glow's one colour, when emissive was given as a colour. */
    emissiveColor?: string
    opacity: ScriptImageLike | number
}

/** A callable op in the injected namespaces. Call convention (README.md):
 *  leading image arguments (spec.imageArity), then optionally a kind string
 *  (spec.kindParam), a primary scalar number (spec.primaryScalar), and an
 *  options object validated against the node's parameter schemas. Ops with
 *  spec.outputs return a ScriptImageRecord instead of a single image. */
export type ScriptOpFn = (...args: unknown[]) => ScriptImage | ScriptImageRecord | ScriptMaterial

export interface ScriptAPI {
    /** Image-producing generators (noise, gradient, ...). */
    generators: Record<string, ScriptOpFn>
    /** Image-consuming operations (blend modes, filters, ...). */
    ops: Record<string, ScriptOpFn>
    /** Pure motion-graphics helpers (easing, envelope, shake, typewriter). */
    anim: ScriptAnim
    /** Text measurement/layout helpers for per-char / per-word effects. */
    text: ScriptText
}

/** Each maps a clamped 0..1 progress to 0..1 (outBack/outElastic overshoot
 *  within a bounded range). */
export interface ScriptEase {
    linear(t: number): number
    inQuad(t: number): number
    outQuad(t: number): number
    inOutQuad(t: number): number
    inCubic(t: number): number
    outCubic(t: number): number
    inOutCubic(t: number): number
    outBack(t: number): number
    outElastic(t: number): number
}

/** A timed cue: a unit (word, caption line, ...) active from `start` to `end`
 *  seconds. Extra fields (e.g. `text`) pass through cueAt untouched. */
export interface ScriptCue {
    start: number
    end: number
    text?: string
}

/** `magerie.anim`: pure functions of the stepped clock, so bake == Play (no
 *  RNG, no wall clock). */
export interface ScriptAnim {
    ease: ScriptEase
    /** Opacity 0..1: ramp up over `fadeIn`, hold, ramp down ending at `duration`. */
    envelope(t: number, opts: { fadeIn?: number; fadeOut?: number; duration: number }): number
    /** Deterministic 2D jitter bounded by `amp`; distinct `seed`s stay out of phase. */
    shake(t: number, opts?: { freq?: number; amp?: number; seed?: number }): { x: number; y: number }
    /** The substring revealed at time `t` at `cps` chars/sec after `delay`. */
    typewriter(text: string, t: number, opts?: { cps?: number; delay?: number }): string
    /** Analytic damped-spring step response: 0 at t<=0, settles at 1. `damping`
     *  < 1 overshoots (bouncy); >= 1 is critically damped (no overshoot). */
    spring(t: number, opts?: { frequency?: number; damping?: number }): number
    /** Eased 0..1 progress of item `index` in a staggered sequence: item i
     *  starts at `delay + i * each` and animates over `duration`. THE
     *  primitive for per-char / per-word / per-line effects. `ease` is a
     *  curve name ("outBack") or a custom (t: 0..1) => number. */
    stagger(t: number, index: number, opts?: { each?: number; duration?: number; delay?: number; ease?: keyof ScriptEase | ((t: number) => number) }): number
    /** Normalized 0..1 phase of a repeating cycle: "loop" (sawtooth),
     *  "pingpong" (triangle), or "sine" (smooth 0->1->0). */
    cycle(t: number, opts: { period: number; mode?: "loop" | "pingpong" | "sine" }): number
    /** The active cue at time `t`: { index, progress } with progress 0..1
     *  inside the cue, or index -1 when no cue covers `t` (gaps count). */
    cueAt(t: number, cues: readonly ScriptCue[]): { index: number; progress: number }
    /** Split `text` into word (or char) cues spread across `duration` seconds
     *  starting at `start`, each unit weighted by its character count. Word
     *  splitting matches magerie.text.layout's "word" mode, so cue indices
     *  line up with layout slot indices. */
    spreadCues(text: string, opts: { start?: number; duration: number; by?: "word" | "char" }): Array<{ start: number; end: number; text: string }>
}

/** The measuring surface ScriptText needs - both canvas2d context classes
 *  (immediate + recorder) satisfy it structurally. `font` is read to derive
 *  the default multi-line lineHeight. */
export interface TextMeasurer {
    measureText(text: string): { width: number }
    font?: string
}

/** One positioned unit from magerie.text.layout: draw it with
 *  `ctx.fillText(slot.text, slot.x + dx, slot.y + dy)`. `index` is contiguous
 *  across the WHOLE block (whitespace advances the cursor but produces no
 *  slot), so it feeds anim.stagger / anim.cueAt directly; `line` addresses
 *  the slot's line for line-by-line effects. */
export interface TextSlot {
    text: string
    x: number
    y: number
    width: number
    index: number
    line: number
}

/** `magerie.text` - measurement/layout helpers for text effects. Positions
 *  are computed with the ctx's CURRENT font, so set `ctx.font` first. */
export interface ScriptText {
    /** Measure and place each char (default) or word of `text`. Explicit
     *  "\n" breaks lines; `maxWidth` word-wraps (an over-wide single word
     *  keeps its own line; wrapping collapses inter-word whitespace).
     *  `x`,`y` anchor the FIRST line's baseline per `align` ("left" |
     *  "center" | "right", applied per line); further lines step by
     *  `lineHeight` (default 1.25x the px size parsed from ctx.font).
     *  `letterSpacing` / `wordSpacing` add pixels between units. */
    layout(ctx: TextMeasurer, text: string, opts: {
        x: number
        y: number
        by?: "char" | "word"
        align?: "left" | "center" | "right"
        letterSpacing?: number
        wordSpacing?: number
        maxWidth?: number
        lineHeight?: number
    }): TextSlot[]
}

/** Everything an op's run() needs beyond its arguments. */
export interface OpRunContext {
    gpu: GPUContext
    /** Generator size fallback when width/height params are unset. Mirrors
     *  ExecutionContext.outputSize semantics (document output size). */
    defaultSize: { width: number; height: number }
}

/** One entry in the spec table: a node type exposed as a script function.
 *  The registry definition supplies defaults, clamping ranges, and select
 *  options (single source of truth with the node UI); the spec supplies the
 *  call convention and the synchronous GPU dispatch. */
export interface OpSpec {
    /** magerie.<namespace>.<name> */
    name: string
    namespace: "generators" | "ops"
    /** Node type whose parameter schemas drive normalization. */
    nodeType: NodeType
    imageArity: number
    /** Further leading images after the first imageArity, any number: the
     *  node's image ports in order, unwired ones left out (composite). */
    restImages?: boolean
    /** Select param a bare positional string sets: noise("voronoi"). */
    kindParam?: string
    /** Numeric param a bare positional number sets: noise seed, blur radius. */
    primaryScalar?: string
    /** Options the call draws from others when left out (Noise's scaleY from
     *  scale): the OJPlay emitter writes one only where the node draws another. */
    derived?: Record<string, (params: Record<string, unknown>, size: { width: number; height: number }) => unknown>
    /** The params as the node draws them, for the OJPlay emitter, where the
     *  node resolves some from others (Noise's lock and Aspect into scaleY).
     *  `size` is the output's. */
    emitResolve?: (params: Record<string, unknown>, size: { width: number; height: number }, texOptions?: Record<string, unknown>) => Record<string, unknown>
    /** Why OJPlay's tex would draw these params differently, or undefined:
     *  the emitter then writes the node as a comment with the reason.
     *  `texOptions` is tex's own option table for the op. */
    emitBlocked?: (params: Record<string, unknown>, size: { width: number; height: number }, texOptions?: Record<string, unknown>) => string | undefined
    /** The params a build script's call gives its node, where the call
     *  means more than its options say (Noise: a scaleY with no lock
     *  unlocks it, as the op draws it). Absent: the options as given. */
    nodeParams?: (params: Record<string, unknown>, explicit: ReadonlySet<string>) => Record<string, unknown>
    /** Param values fixed by this spec (mode-bound aliases like mul). The
     *  options object may not override them. */
    pinned?: Record<string, unknown>
    /** One-line description for completions / docs. Defaults to the node
     *  definition's description. */
    summary?: string
    /** Display names for the image arguments in signatures / docs.
     *  Defaults to ["img"] / ["a", "b"] by arity. */
    imageArgNames?: string[]
    /** Output names for multi-output ops (channelSplit's ["r","g","b","a"]).
     *  Present = run() returns a Record keyed by these names and the op
     *  returns a ScriptImageRecord; absent = single-image op. Names mirror
     *  the node's output port ids without the "out-" prefix. */
    outputs?: readonly string[]
    /** The op was published returning one image, so it still does: that
     *  image (outputs[0]) also carries every output as a member, itself
     *  included (sdfShape's img.image, img.sdf), and old code that
     *  reads it as an image keeps working. The one exception to "a
     *  multi-output op is a record" (#1191 row 5): a new op is a
     *  record. Same shape as OJPlay tex's sdfShape. */
    imageWithMembers?: boolean
    /** An output's port id where it is not "out-" + its name (sdfShape's
     *  sdf is out-distance). */
    outputPorts?: Readonly<Record<string, string>>
    /** Option keys that take an image (Material's channels, named after its
     *  input ports): an image value goes to run()'s `named`, not to params;
     *  a number on a key the node also has as a param is that param. */
    imageOptions?: readonly string[]
    /** The input port whose tiles decide Edges Auto, where it is not the
     *  first image argument (Scatter's Mask). Unwired: Auto clamps. */
    edgesFrom?: string
    /** The leading argument is a ScriptMaterial (materialLight), handed to
     *  run() as `named.material`'s owner: `material`. */
    takesMaterial?: boolean
    /** run() returns a ScriptMaterial: no texture, nothing to adopt. */
    returnsMaterial?: boolean
    /** Synchronous GPU dispatch with validated, defaulted params. `explicit`
     *  holds the param names the caller actually passed (vs schema defaults).
     *  Returns the created texture(s); the builder adopts them into the
     *  arena. Multi-output specs (outputs set) return a Record keyed by the
     *  output names; on partial GPU failure run() must release any textures
     *  it already created before throwing or returning a failed record. */
    run(
        ctx: OpRunContext,
        images: ScriptImageLike[],
        params: Record<string, unknown>,
        explicit: ReadonlySet<string>,
        extra: OpRunExtra,
    ): ScriptImageLike | Record<string, ScriptImageLike> | ScriptMaterial
}

/** The arguments run() gets beyond images and params: imageOptions' images
 *  and a takesMaterial op's material. */
export interface OpRunExtra {
    named: Record<string, ScriptImageLike>
    material?: ScriptMaterial
}

export interface ArenaCaps {
    softBytes: number
    hardBytes: number
    hardEntries: number
}

export interface BuildScriptAPIOptions {
    /** Absent in CPU-only tests: ops then throw a clear error at call time. */
    gpu: GPUContext | undefined
    defaultSize: { width: number; height: number }
    /** Owns and memoizes every op result. */
    arena: ScriptResourceArena
}

/** A number a script may not pass (limits.ts): at least `min`, above
 *  `above`, at most `max`, not `not`; `why` goes in the error. */
export interface ScriptLimit {
    min?: number
    above?: number
    max?: number
    not?: number
    why: string
}

export interface NormalizedParams {
    params: Record<string, unknown>
    /** Param names the caller actually passed (vs schema defaults). */
    explicit: Set<string>
}

export interface ScriptOpParamDoc {
    name: string
    /** Schema type: number, slider, select, color, checkbox, toggle, stepped, gradient, ... */
    type: string
    default: unknown
    /** The node's slider, "0..100" (plus an unbounded note when the schema
     *  allows exceeding): a guide, not a limit for a script. */
    range?: string
    /** What a script may not pass, with why (limits.ts, entryMax). */
    limit?: string
    options?: string[]
    description?: string
}

export interface ScriptOpDoc {
    namespace: "generators" | "ops"
    name: string
    /** e.g. `noise(type?, seed?, opts?)` or `mul(a, b, opacity?, opts?)` */
    signature: string
    summary: string
    /** Settable options (pinned params excluded). */
    params: ScriptOpParamDoc[]
    /** Values fixed by this op (mode-bound aliases). */
    pinned?: Record<string, unknown>
    nodeType: string
}

/** One op in OJPlay tex's node table (tex-nodes.json, from onejs-play's tex). */
export interface TexNodeSpec {
    /** Leading image arguments. */
    images: number
    /** Up to this many more images may follow (composite's layers). */
    optionalImages?: number
    /** Takes a material first (materialLight). */
    material?: boolean
    /** The option a leading string names. */
    kind?: string
    positional: readonly string[]
    /** Every option tex accepts, with its default; null: the canvas's, or none. */
    options: Readonly<Record<string, unknown>>
    /** The call is itself the image, carrying the outputs as members (an op
     *  first published as an image: sdfShape). */
    imageFirst?: boolean
    /** An output's Magerie port id where it is not "out-" + its name. */
    ports?: Readonly<Record<string, string>>
    /** Options that take a picture (Scatter's mask). */
    imageOptions?: readonly string[]
    /** "image" for one picture, else the record's keys. */
    outputs: readonly string[]
}

/** OJPlay tex's node table, format 2. */
export interface TexNodeTable {
    format: number
    /** What tex.canvas() gives a call that does not say: a null option's value. */
    canvas: { width: number; height: number; tile: boolean; bitDepth: string }
    /** material(...)'s maps: no default is required; `takes` "image" or "image or number". */
    material: { maps: Readonly<Record<string, { default?: unknown; takes: string }>> }
    nodes: Readonly<Record<string, TexNodeSpec>>
}

/** A board node as the OJPlay emitter reads it (GraphNode's fields). */
export interface OJPlayGraphNode {
    id: string
    type: string
    label: string
    params?: Record<string, unknown>
}

/** A wire, short port ids ("in-image"), as on the board. */
export interface OJPlayConnection {
    fromNodeId: string
    fromPortId: string
    toNodeId: string
    toPortId: string
}

export interface EmitOJPlayOptions {
    nodes: readonly OJPlayGraphNode[]
    connections: readonly OJPlayConnection[]
    /** The nodes to copy; everything upstream comes too. Absent: the board. */
    selection?: readonly string[]
    /** For the header: "grass.mage". */
    sourceName: string
    /** tex.canvas's size: a generator at Auto takes it. */
    canvas: { width: number; height: number }
    /** OJPlay tex's node table, every call checked against it: a node tex
     *  lacks, an option it has no key for, an output it does not return are
     *  comments with the reason (and in `skipped`); an option is left out only
     *  where it equals both tex's default and the node's. Absent: the vendored
     *  table (texNodeTable.ts). */
    tex?: TexNodeTable
    /** Whether a node's output tiles, from the run: Edges Auto is then
     *  written as the wrap or clamp it resolves to. */
    outputTiles?: (nodeId: string, portId: string) => boolean | undefined
    /** A wired param's value from the run (a Number node into Angle). */
    wiredValue?: (nodeId: string, portId: string) => unknown
}

export interface EmitOJPlayResult {
    code: string
    /** The module's export names. */
    exports: string[]
    /** Each node written as a call, and its const, in the file's order. */
    bindings: { nodeId: string; name: string }[]
    /** Nodes written as a comment, and why. */
    skipped: { nodeId: string; type: string; label: string; reason: string }[]
}
