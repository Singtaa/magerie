import type { NodeType, NodeParamsMap, WireConverterStep, NodeCategory, NodeFamily, FormerNodeType } from "../node-types"
import type { PortType, GraphNode, GradientStop, GrowingInputs } from "../graph-model"
import type { ExecutionContext, GPUContext, PortOutput } from "../pipeline"
import type { DirectiveOutputType } from "./sourceDirectives"
import type { KeyDeclaration, KeyTable } from "../commands"

export type { NodeType, NodeParamsMap } from "../node-types"
export type { PortType } from "../graph-model"

export type { NodeRegistryReader, WireConverterStep, FormerNodeType } from "../node-types"

export { NODE_CATEGORIES, NODE_CATEGORY_LABELS, NODE_FAMILIES } from "../node-types"
export type { NodeCategory, NodeFamily } from "../node-types"

export interface PortDefinition {
    /** Without the node prefix: "in-image". */
    id: string
    /**
     * The ids this port had before a rename, oldest first. A saved wire
     * (document, sidecar, package, clipboard) and a script or MCP call that
     * names one reaches this port (`currentPortId`). Never reuse one for
     * another port: the registry refuses a former id that is any port's id
     * now, or that two ports claim.
     */
    formerIds?: readonly string[]
    name: string
    type: PortType
    /** Aligns the port with the named param's row or its folded group header. */
    alignWithParam?: string
    /**
     * Display-only: the param keys this input's components mirror, x/y/z/w
     * order (a vector2 port with `["x", "y"]`). While wired those controls
     * render read-only. Unlike `alignWithParam` the port stays in the ports
     * section and never takes part in curve write-through or alt-click curve
     * creation.
     */
    alignWithParams?: string[]
    /** Default: "left" for inputs, "right" for outputs. */
    side?: "left" | "right"
    /** Visible when the param's value is in `values` (exact) or >= `min`;
     *  give at least one. */
    visibleWhen?: { param: string; values?: unknown[]; min?: number }
}

/**
 * A numeric input whose id is `in-param-<paramKey>` DRIVES that param: the
 * native scheduler merges the wired value into the executor's params
 * (MergeParamDrivingInputs in src/core/pipeline/PipelineDrivenParams.cpp, which mirrors
 * this prefix). The registry synthesizes these ports for `animatable` params.
 * The prefix is the whole cross-boundary contract, so never mint an
 * `in-param-*` id for a port that should NOT drive a param.
 */
export const PARAM_DRIVING_PORT_PREFIX = "in-param-"

/**
 * The graph's Seed: every node with a top-level `seed` param gets this
 * number input on its Seed row (the registry adds it). Unlike an
 * `in-param-*` port it does not replace the param, it ADDS to it: the
 * node runs with its own Seed plus the wired one (MergeParamDrivingInputs
 * in src/core/pipeline/PipelineDrivenParams.cpp, so native and JS
 * executors both read `params.seed` already summed). One Number node wired
 * into every Seed rolls the whole graph again, and each node stays apart
 * from the others by its own Seed. The id is the cross-boundary contract.
 */
export const SEED_INPUT_PORT_ID = "in-seed"

/** A GPU texture a node's sync core reads: an executor's GPU handle or a
 *  script image, both have this shape. `tiles` drives Edges Auto. */
export interface GPUOpInput {
    textureId: string
    width: number
    height: number
    tiles?: boolean
}

/** A node's sync core result: the texture it made (the caller owns it), its
 *  size and whether it tiles, or why it failed. */
export type GPUOpResult =
    | { textureId: string; width: number; height: number; tiles: boolean }
    | { error: string }

export type ParameterType = "number" | "slider" | "select" | "color" | "text" | "checkbox" | "toggle" | "image" | "stepped" | "button" | "gradient" | "curve" | "toneCurve"

interface ParameterSchemaBase {
    type: ParameterType
    /** To hide it, set `hideLabel`, not an empty string. */
    label: string
    hideLabel?: boolean
    description?: string
    /** An array means ALL conditions must hold. */
    visibleWhen?: { param: string; values: unknown[] } | Array<{ param: string; values: unknown[] }>
    /**
     * Retired control: never rendered, still a valid key. Saved documents
     * carry it and the script API validates option names against this table,
     * so deleting the entry would make existing scripts throw; leaving it
     * visible shows a control that does nothing. E.g. Blur's `quality`.
     */
    deprecated?: boolean
    /**
     * No row of its own, but live in every other sense (saved, scripted,
     * executed): for state another control owns the UI for, like a slider
     * pair's lock flag (`SliderParameterSchema.link`).
     */
    hidden?: boolean
    group?: string
    /** The heading the group shows, when it is not the key itself: a code
     *  node's [Header] group is keyed by its first input so it can never
     *  merge with the node's own groups, and shows the header's words. */
    groupLabel?: string
    default?: unknown
}

export interface NumberParameterSchema extends ParameterSchemaBase {
    type: "number"
    default: number
    min?: number
    max?: number
    step?: number
    /** Typed values may exceed the slider bounds. */
    allowUnbounded?: boolean | "above" | "below"
    /** Shares a row with the named sibling param. */
    rowWith?: string
    /** Drivable by a wire: the registry synthesizes an `in-param-<key>` input
     *  on the row, and a wired value REPLACES the static one at execute time
     *  (merged natively, MergeParamDrivingInputs in Pipeline.cpp, so native
     *  and JS executors see it through one seam). The control shows the driven
     *  value read-only while wired. The port follows its `parameterGroups`
     *  header when the control is folded. */
    animatable?: boolean
}

export interface SliderParameterSchema extends ParameterSchemaBase {
    type: "slider"
    default: number
    min: number
    max: number
    step?: number
    allowUnbounded?: boolean | "above" | "below"
    /** Cap for typed values above `max` (the slider stays min..max). Pairs
     *  with allowUnbounded "above". */
    entryMax?: number
    /** "log": each decade takes the same length of the track, for a wide
     *  range that needs fine control at the low end (Noise Scale 0.1..512).
     *  Only the drag and the fill move; typed values and the stored value
     *  are unchanged. Default linear. */
    curve?: "linear" | "log"
    /** The slider's top is the inputs the card shows
     *  (`capabilities.growingInputs`), at most `max`: Switch's Selection
     *  reaches only an input on the card. Read through `shownParamSchema`. */
    maxShownInputs?: boolean
    rowWith?: string
    /** See NumberParameterSchema.animatable. */
    animatable?: boolean
    /**
     * Lockable pair. While the boolean `lockParam` is true this row MIRRORS
     * `param` (shows it, and a drag writes `param`): one write, one undo entry.
     * Unlocking copies the shared value across first. The lock param should be
     * `hidden`: the icon on this row is its UI. With the lock param ABSENT (an
     * older doc) the pair reads as locked iff the two values are equal.
     */
    link?: { param: string; lockParam: string }
    /**
     * Range pair, declared on the MIN param naming the MAX: one two-handle
     * slider (label = `rangeLabel`, or this label minus a trailing " Min")
     * writes both keys. Presentation only; the partner renders no row.
     */
    rangeWith?: string
    rangeLabel?: string
    /** "percent" shows 0..1 as 0..100% (typed "45" or "45%"); storage is
     *  unchanged. */
    display?: "percent"
    /** Display suffix: "px", "°". */
    unit?: string
}

export interface SelectParameterSchema extends ParameterSchemaBase {
    type: "select"
    default: string
    options: Array<{ label: string; value: string }>
    /** Options resolved at render time (a fetched list). Gets the current value
     *  so a persisted value stays selectable; null falls back to `options`. */
    resolveOptions?: (currentValue: string) => Array<{ label: string; value: string }> | null
    /** Re-renders the row when `resolveOptions`' result changes; returns an
     *  unsubscribe. */
    subscribeOptions?: (cb: () => void) => () => void
    /** By option value: picking it also writes these params in the SAME
     *  commit (one undo entry). Fills, never locks. */
    alsoSet?: Record<string, Record<string, unknown>>
}

export interface ColorParameterSchema extends ParameterSchemaBase {
    type: "color"
    default: string  // hex
    /** Aligns several colour rows. */
    labelWidth?: number
    /** Offer None (fully transparent, "#00000000") in the picker: for a
     *  colour that may be absent, like a generator's background. */
    allowNone?: boolean
}

export interface TextParameterSchema extends ParameterSchemaBase {
    type: "text"
    default: string
    placeholder?: string
    multiline?: boolean
    readOnly?: boolean
    /** An inline "×" that clears to "". */
    clearable?: boolean
    hideWhenEmpty?: boolean
    /** A click copies the value and flashes "Copied". */
    copyOnClick?: boolean
    /** A readOnly value as wrapping prose. The boxed row pins the caret to the
     *  END, right for a path, wrong for a sentence: a status message would
     *  lose its first words. */
    plainMessage?: boolean
    /** The full value on hover, for readOnly rows wider than the node. */
    valueTooltip?: boolean
}

export interface CheckboxParameterSchema extends ParameterSchemaBase {
    type: "checkbox"
    default: boolean
}

export interface ToggleParameterSchema extends ParameterSchemaBase {
    type: "toggle"
    default: boolean
}

export interface ImageParameterSchema extends ParameterSchemaBase {
    type: "image"
    default: string
    /** File extensions a drop accepts. */
    accept?: string[]
}

export interface SteppedParameterSchema extends ParameterSchemaBase {
    type: "stepped"
    /** null = "Auto": the document default. */
    default: number | null
    /** Include null to offer "Auto". */
    steps: readonly (number | null)[]
    /** Default "Auto". */
    autoLabel?: string
    /** Bounds for typed values. */
    min?: number
    max?: number
    rowWith?: string
}

export interface ButtonParameterSchema extends ParameterSchemaBase {
    type: "button"
    buttonLabel: string
    /** Param holding the button's status ("generating", "done"). */
    statusParam?: string
}

export type { GradientStop }

export interface GradientParameterSchema extends ParameterSchemaBase {
    type: "gradient"
    default: GradientStop[]
    /** Default 2. */
    minStops?: number
    /** Default 16. */
    maxStops?: number
}

/** Keyframe points over a time window: click to add, right-click to delete.
 *  Value `Array<{ t, v }>`, t-sorted (sanitized on commit). The window comes
 *  from sibling params named by the *Param fields, else 5 s / v 0..1.
 *  Sampling: pipeline-core/envelope. Editor: node-graph/controls/CurvePointsEditor. */
export interface CurveParameterSchema extends ParameterSchemaBase {
    type: "curve"
    default: Array<{ t: number; v: number }>
    /** Seconds. */
    durationParam?: string
    vMinParam?: string
    vMaxParam?: string
}

/** [[x, y], ...] control points over the 0..1 tone square, through the
 *  monotone spline in nodes/filters/curves/toneCurve.ts. Shares nothing with
 *  `curve` (keyframes over time) despite the look. */
export interface ToneCurveParameterSchema extends ParameterSchemaBase {
    type: "toneCurve"
    default: number[][]
}

export type ParameterSchema =
    | NumberParameterSchema
    | SliderParameterSchema
    | SelectParameterSchema
    | ColorParameterSchema
    | TextParameterSchema
    | CheckboxParameterSchema
    | ToggleParameterSchema
    | ImageParameterSchema
    | SteppedParameterSchema
    | ButtonParameterSchema
    | GradientParameterSchema
    | CurveParameterSchema
    | ToneCurveParameterSchema

/** A code node's language: its editor tokenizer and completions. */
export type CodeSourceLanguage = "javascript" | "plot" | "sl"

/**
 * How a declared input is presented while unwired (an SL uniform's
 * attributes): a bounded slider, a switch, a dropdown whose value is the
 * index, a heading that starts a group, the name shown, or no control.
 * Presentation only: the port exists either way.
 */
export interface CodeInputControl {
    range?: { min: number; max: number; step?: number }
    /** An SL `uniform int`: steps by 1, no decimals. */
    whole?: true
    toggle?: true
    options?: string[]
    header?: string
    label?: string
    hide?: true
}

/** What a code node's source declares; `syncCodeNodeManifest` reads it. */
export interface CodeSourceParse {
    inputs: ReadonlyArray<{ name: string; type: DirectiveInputType; default?: number[]; min?: number; max?: number; control?: CodeInputControl }>
    outputs?: ReadonlyArray<{ name: string; type: DirectiveOutputType }>
    errors: ReadonlyArray<{ line: number; message: string }>
    /** The source does not compile as a whole, so declares nothing reliable:
     *  keep the current ports and wires, report only the error. */
    keepPorts?: boolean
}

export interface CodeSourceDiagnostic {
    start: number
    end: number
    message: string
    /** 1-based, when the language reports it. */
    line?: number
    /** A replacement for `start`..`end`, only where the fix is certain. */
    fix?: { title: string; replacement: string }
}

export interface CodeSourceSpec {
    language: CodeSourceLanguage
    parse: (source: string) => CodeSourceParse
    /** Run only when `parse` reports no error. */
    probe?: (source: string) => { error: string }
    /** Declared outputs (JavaScript's `//@output`) become the output ports;
     *  otherwise the static outputs stay. */
    dynamicOutputs?: boolean
    /** Each non-image input gets a control while unwired, its value in
     *  `params.inputValues` by name. The body is then the editor alone; the
     *  controls and other params open from a gear in the pill, where a compile
     *  error shows as a chip (node-graph/CodeSettingsPanel.tsx). */
    inputControls?: boolean
    /** In source order, UTF-16 offsets, for the editor to underline; the
     *  pill's error chip offers a certain fix as one click. Empty when clean
     *  or when no error has a place in the text. */
    diagnose?: (source: string) => ReadonlyArray<CodeSourceDiagnostic>
}

/**
 * How `calculateNodeMinSize` (node-graph/nodeSizing.ts) sizes a node: resize
 * floor, plus height for a content-sized node. Kinds are layout rules, not
 * nodes: a new node picks the rule its body follows.
 */
export type NodeSizing =
    /** The generic body: header pad + port rows + parameter rows (folded
     *  groups as their header), plus the output preview, histogram and hue
     *  band strips when the definition has them. The default. */
    | { kind: "auto" }
    /** A user-resizable custom body: the floor is `minWidth` / `minHeight`,
     *  else `width` / `height`, never under the global minimums.
     *  `portManifestFloor`: the inputs `params.portManifest` declares stack
     *  down the side, and the floor grows to fit them (the code nodes). */
    | { kind: "resizable"; portManifestFloor?: boolean }
    /** A fixed stack: the floor IS `width` x `height`. */
    | { kind: "fixed" }
    /** The body's registration sizes it (registerNodeBody's `size`, node-graph):
     *  a domain's body and its floor live together (#926 A10). The Video
     *  Timeline's height is a function of its tracks; the Brush's, of its
     *  preview pad and its Simple chips or Advanced sections.
     *  `minimalPreview: "landscape"`: the body has its own landscape preview
     *  canvas (the Brush's), which minimal mode collapses to. */
    | { kind: "body"; minimalPreview?: "landscape" }
    /** Fixed width; the height grows with `params.filters` so every row
     *  fits (the Frame Baker). */
    | { kind: "filterChain" }
    /** The body IS its `params.width` x `params.height` (world units), never
     *  under `minWidth` / `minHeight`: a Frame's members are world-space, so
     *  the rect must equal its coordinate extent. */
    | { kind: "sizeParams" }
    /** A container with no header pad: rows for `params.portSlots` (the
     *  taller side) and `params.assetSlots`, or the empty placeholder row. */
    | { kind: "portSlots" }
    /** The floor is `minWidth` / `minHeight` exactly, unclamped by the global
     *  minimums (an Image shrinks to 64x64); without them, `width` /
     *  `height`, the height falling back to the side ports' stack. */
    | { kind: "floor" }

/** Behaviour opt-ins read from the definition, so no call site branches on a
 *  node type name. */
/** See `NodeCapabilities.growingInputs`. */
export type GrowingInputsSpec = GrowingInputs

export interface NodeCapabilities {
    /** The min-size rule; see NodeSizing. */
    sizing?: NodeSizing
    /** Ports float at the sides, vertically centred, instead of stacking under
     *  the header. */
    sideFloatingPorts?: boolean
    /** With sideFloatingPorts on an auto-sized node: its ports draw no label
     *  rows and take no height, the circles alone at its sides (the body
     *  nodes). Other side-floating nodes keep their rows. */
    noPortRows?: boolean
    /** Ports hidden until the node is hovered, selected, connected, or a valid
     *  drop target: less noise for thumbnail-like image nodes. */
    autoHidePorts?: boolean
    /** With `autoHidePorts` and `sideFloatingPorts`: a run of like inputs, in
     *  order (the Mesh's Materials). Hover and selection show the first
     *  `shown`; a later one shows only while it is wired or a wire that fits
     *  it is being dragged. Drawing only: agents and scripts see every port.
     *  node-graph reads it through isQuietInput, never by node type. */
    repeatedInputs?: { ids: readonly string[]; shown: number }
    /** The body draws its own header (or none): no HEADER_HEIGHT spacer. */
    suppressAutoHeader?: boolean
    /** User-resizable: no auto height recalc when visible rows change. */
    userSized?: boolean
    /** The body draws `node.rotation` (radians about its centre) and has a
     *  rotate handle. A node of any other registered type carries no rotation:
     *  loads drop one and rotateNode leaves it be, so no reader (ports,
     *  capture, Frame space) turns a body drawn straight (#999). */
    rotates?: boolean
    /**
     * With `userSized`: only the WIDTH is the user's. The height follows the
     * params (`calculateNodeMinSize`), applied on creation, on load and in the
     * same commit as each param change (`committedNodeHeight`), never by a body
     * effect: that would be a second, unasked-for undo entry. E.g. the Video
     * Timeline, whose height follows its track count.
     */
    heightFromParams?: boolean
    /**
     * Output varies with `context.time`: the cache is invalidated each playback
     * tick. A function decides per node from its params, so a node that only
     * sometimes reads the clock costs nothing when it does not (Particles:
     * Still never re-runs). Re-evaluated on add, on each param change, and
     * inside filter interiors.
     */
    timeDependent?: boolean | ((params: Record<string, unknown>) => boolean)
    /** Seconds the node's time-driven output runs before it repeats or ends
     *  (a loop period, a declared duration), or null when it runs on. Read
     *  through `naturalDurationOfNode`: a Timeline drop renders an animating
     *  picture at this length (#863). Only for time-dependent nodes. */
    naturalDurationSec?: (params: Record<string, unknown>) => number | null
    /** Its image ports also take a video, and carry one while any image
     *  input is fed a video: a filter on footage is footage (#1060). Each
     *  node with an image input and an image output sets it, true or false,
     *  whatever its menu category; port-follows.test.tsx lists the
     *  followers. Read through `followsInput`. */
    followsInput?: boolean
    /** A Skeleton's Character wires into this node's mesh inputs (port
     *  review B5): Scene's objects, and nothing else. */
    takesCharacter?: boolean
    /** What this node says when a Character is wired into its mesh input
     *  and it does not take one; the plain sentence when absent. */
    characterRefusal?: string
    /** "Reset to Defaults" on the node's right-click menu: every param of
     *  `getDefaultParams` back to its default, one undo step (the Creature
     *  family's dials). */
    resetToDefaults?: boolean
    /**
     * Inputs that grow as they are wired: `<prefix>1` to `<prefix><max>`
     * (or `ids` in order), the first `always` (default 1) shown from the
     * start and each later input n while `param` (a hidden count, not a
     * parameter) is at least n (`visibleWhen: { param, min: n }`). The
     * count keeps one spare past the highest wired input, with no history
     * entry of its own (the wire is the edit), and a write to it is
     * replaced by what the wires ask for. A board drag reaches only a shown
     * input; a script or MCP wire into a hidden one grows the count in the
     * same step. Several families (an Effect's Textures and Frames) are a
     * list, each with its own count param. Read through
     * `growingInputsChangeOf`, never by node type.
     */
    growingInputs?: GrowingInputsSpec | readonly GrowingInputsSpec[]
    /** The node's clock only plays what feeds it (a Renderer drawing a
     *  script's recipe at the current time), so its length is its feed's:
     *  a walk for a natural length passes through it (`timeDrivenUpstream`). */
    lengthFromInputs?: boolean
    /** The body is user-edited source (JavaScript, Plot, Shader). Read through
     *  `getCodeSource`, never by testing node types. */
    codeSource?: CodeSourceSpec
    /** The body renders its own preview: no auto preview offset. */
    hasOwnPreview?: boolean
    /** A mesh-building node's preview camera (nodePreviewsMesh), turn and
     *  height in degrees; absent members take the preview's three-quarter
     *  view from a little above. A terrain looks down more steeply. */
    meshPreview?: { yaw?: number; pitch?: number }
    /** A histogram strip of the INPUT above the rows. The engine publishes
     *  the 256 bins as instance state "histogram" a frame or so after each run
     *  (engine.histograms, #1308); the strip re-reads it when they land. */
    inputHistogram?: boolean
    /** Histogram handles to param keys. black/white are 0..1; gamma sits at
     *  the input that maps to 0.5 output (rel = 0.5^gamma, Photoshop's
     *  mid-tone). Writes go through the normal onChange, so curve-driven params
     *  keep THE-RULE playhead writes and wired params render read-only. */
    histogramHandles?: { black?: string; gamma?: string; white?: string }
    /** A hue-band strip above the mapped `hue` row: `hue` = band centre
     *  (0..360, wraps), `range` = half-width in degrees (>= 180 disables
     *  targeting), `falloff` = feather fraction (drawn, no handle). */
    hueBand?: { hue: string; range: string; falloff?: string }
    /** A gizmo over the output preview: body drag = translate (image px),
     *  corner = uniform scale, stalk knob = rotation (degrees). */
    transformGizmo?: { translateX: string; translateY: string; scale: string; rotation: string }
    /** A crop-window editor above the rows over four normalized 0..1 edge
     *  params: body drag moves, corners resize. */
    cropRect?: { left: string; top: string; right: string; bottom: string }
}

/** How an agent awaits a button's async work (MCP triggerButton with
 *  awaitCompletion): "param-change" = that param differs from its
 *  pre-trigger value (bakes write `lastBakeAt`); "pipeline-idle" = the
 *  pipeline is idle again. Absent = fire-and-forget. */
export type NodeButtonCompletion =
    | { kind: "param-change"; paramKey: string }
    | { kind: "pipeline-idle" }

/** A custom body's button, described for agents. `key` is the `buttonKey`
 *  dispatched via `nodeButtonPress` / MCP triggerButton. */
export interface NodeAgentButton {
    key: string
    label: string
    /** Including whether the work finishes later (bakes, exports). */
    description: string
    completion?: NodeButtonCompletion
}

export interface NodeAgentSurface {
    /** Params a custom body reads that `parameters` lacks. Doc-only. */
    params?: Record<string, { type: string; label: string; description?: string; default?: unknown }>
    buttons?: NodeAgentButton[]
}

// An imageOp is an async image -> image operation run OUTSIDE the pipeline:
// the Frame Baker dispatches it per frame, and can await freely where a
// runFilterGraph interior cannot park on real async I/O. Declaring `imageOp`
// is what makes a node droppable onto a Frame Baker chain, runnable per frame
// and counted in the pre-bake estimate; the addon model nodes implement it.

/** Satisfied by both the raw `magerie.gpu` binding and GPUContext. Optional
 *  like the raw binding: implementations guard and throw actionable errors. */
export interface ImageOpGPU {
    readbackTexture?(textureId: string): { data: Uint8Array; width: number; height: number } | null | undefined
    createTextureFromRGBA?(data: Uint8Array, width: number, height: number): string | null | undefined
    createBlankTexture?(width: number, height: number, r: number, g: number, b: number, a: number): string | null | undefined
    blendTextures?(baseId: string, topId: string, blendMode: number, opacity: number): string | null | undefined
    encodeTextureToPng?(textureId: string): ArrayBuffer | Uint8Array | null | undefined
    loadImageFromBytes?(bytes: ArrayBuffer): { textureId: string; width: number; height: number } | null | undefined
    releaseTexture?(textureId: string): void
    getTextureSize?(textureId: string): { width: number; height: number } | null | undefined
    hasTexture?(textureId: string): boolean
    /** All of `srcId` into the (dstW x dstH) rect at (dstX, dstY). */
    blitTextureAffine?(destId: string, srcId: string, dstX: number, dstY: number, dstW: number, dstH: number, scaleX: number, scaleY: number, rotation: number, blendMode: number, opacity: number): void
    /** Into a NEW texture. NORMALIZED 0..1 CORNERS, not pixel insets; native
     *  rejects right <= left / bottom <= top. */
    applyCrop?(textureId: string, left: number, top: number, right: number, bottom: number): { textureId: string; width: number; height: number } | undefined
}

export interface ImageOpContext {
    gpu: ImageOpGPU
    /** One of the op node's OWN inputs (short id), from the live engine. */
    getInput(portId: string): import("../pipeline").NodeOutput | null
    /** Poll between long steps. */
    isCancelled(): boolean
    /** Intermediate textures as they stream. Callee creates, CALLER releases. */
    onPartial?(textureId: string): void
    /** This op's output for the previous frame (absent on frame 1 and outside
     *  chain runs), a reference for continuity. BORROWED: never release. */
    previousResult?: { textureId: string; width: number; height: number }
}

export interface ImageOpEstimate {
    /** min..max */
    secondsPerRun?: [number, number]
    /** Runs ONCE per bake (a batch-active op), not per frame. */
    singleRun?: boolean
}

export interface ImageOpSpec {
    /**
     * `input.textureId` is BORROWED; the returned texture is the caller's.
     * null = intentional pass-through; THROW with an actionable message to
     * fail the bake.
     */
    apply(
        node: GraphNode,
        input: { textureId: string; width: number; height: number },
        ctx: ImageOpContext,
    ): Promise<{ textureId: string } | null>
    /**
     * ONE run over every frame (sheet-mode generation keeps frames
     * consistent). When `batchActive(node)`, the entry is a BARRIER: every
     * frame's texture is collected (BORROWED), this runs once, and the
     * returned textures (the caller's, one per input, same order) feed the
     * rest of the chain per frame. null = pass-through; THROW to fail.
     */
    applyBatch?(
        node: GraphNode,
        inputs: Array<{ textureId: string; width: number; height: number }>,
        ctx: ImageOpContext,
    ): Promise<{ textureIds: string[] } | null>
    /** For the CURRENT params; drives chain segmentation and single-run
     *  estimates. Without it, apply runs per frame. */
    batchActive?(node: GraphNode): boolean
    estimate?(node: GraphNode): ImageOpEstimate
}

/** The keys a node takes while selected (NodeDefinition `keyTable`), kept
 *  data-only in a `keys.ts` beside the definition: commands' KeyTable,
 *  whose keys live in node:<type>. */
export type NodeKeyTable = KeyTable

/** One key a node takes while selected (NodeKeyTable `keys`). */
export type NodeKeyDeclaration = KeyDeclaration

export interface NodeDefinition<T extends NodeType = NodeType> {
    type: T

    displayName: string

    /** Extra Omni menu matches for jargon names: Color Key is right, people
     *  type "remove background". Phrases someone would type, not tags. */
    searchAliases?: string[]

    description: string

    /** One line ON THE BODY while nothing is wired in: what to feed it. For
     *  nodes whose emptiness reads as broken (Audio Level with no audio looks
     *  like a working one). Not a description, not an error. */
    bodyHint?: string

    /** A port's hover note for this node's params: why it carries nothing,
     *  say (a Webpage node showing a YouTube video). Null: no note. */
    portNote?: (params: Record<string, unknown>, portId: string) => string | null

    category: NodeCategory

    /** Folds the node into a family row in the Omni menu and tags it with
     *  the family name in search (NODE_FAMILIES). Its category must be the
     *  family's; the registry throws otherwise. */
    family?: NodeFamily

    icon?: string

    /** Hidden from the Omni menu (subgraph-internal nodes). */
    internal?: boolean

    /** A stand-in for a known type whose real definition is inactive (an
     *  addon node with its addon off). Out of the menu like `internal`, but
     *  saved instances resolve with ports and wires intact. Registering the
     *  real definition upgrades live instances. */
    placeholder?: boolean

    /** The output depends on state outside the node's params and inputs (a
     *  Mesh node's mesh, kept by node id). The pipeline's cache is by content
     *  and leaves the node id out, so without this every such node shares one
     *  entry: the first to run answers for all, and an edit's
     *  `invalidateNodeOutput` misses. Set it and each node keeps its own
     *  entry; refresh it with `invalidateNodeOutput` when the state changes. */
    ownState?: boolean

    /** The node's work is an effect on state kept by its id (the Scene's
     *  `setSceneWired`), not its outputs. A cache entry from an earlier run
     *  brings no such state back, so the pipeline answers it from the cache
     *  only on its own last run's key: a wire from A to B and back to A runs
     *  it again, where any other node takes A's entry (#1431). */
    sideEffect?: boolean

    /** `execute()` reads its inputs' node labels (`context.getInputName`):
     *  the Scene names a wired object for the node wired in. The labels are
     *  in no cache key, so a label edit changes no key: the engine re-runs
     *  such a node itself when a node wired into it is renamed, and nothing
     *  else. */
    readsInputLabels?: boolean

    /** A cache hit (an undo, a dial put back) shows an output this node made
     *  before and runs no `execute()`: state the node keeps from its own runs
     *  follows that output here, before the board hears of it. A body part
     *  copies the shown mesh back into its engine mesh, so a Skeleton wired
     *  to it fits and poses the body on screen. */
    recall?(nodeId: string, outputs: readonly PortOutput[]): void

    /**
     * May return an input's GPU handle from `execute()`, and then MUST take its
     * own refcount (`passThroughGPUHandle()` in `nodes/imageHandles`) or a
     * downstream eviction frees the texture under the upstream.
     * `js/tests/passthrough-refcount.test.tsx` checks every flagged definition.
     */
    isPassThrough?: boolean

    /** Default NODE_WIDTH. */
    width?: number

    /** Default: the calculated min height. */
    height?: number

    /** The resize floor; wins over the content width and `MIN_NODE_WIDTH`, so
     *  a node may shrink below the global minimum. Creation still uses
     *  `width`. */
    minWidth?: number

    /** See `minWidth`. */
    minHeight?: number

    capabilities?: NodeCapabilities

    /**
     * Output size when `params.width` / `params.height` are absent:
     * - `"inherit"` (default): the first connected input's, right for filters.
     * - `"canvas"`: the document's `defaultOutputSize`, for generators whose
     *   inputs are data, not templates: Scatter would otherwise take its tiny
     *   stamp's size.
     */
    outputSizeMode?: "inherit" | "canvas"
    /**
     * The inputs (short ids) whose picture sets the size under "inherit".
     * Absent: any connected input, the first that has a size. A Stamp names
     * its Height: its Shape is a footprint, never the canvas.
     */
    sizeInputs?: readonly string[]
    /**
     * Pointwise: each output pixel reads only the same pixel of its inputs
     * (Levels, Gradient Map, a Blend), so a seamless input stays seamless.
     * The engine marks the image outputs `tiles` when every image input with
     * a size of its own tiles (`mixTiles`, pipeline/nativePipelineHelpers.ts),
     * so a neighbour filter after it on Edges Auto reads round the edge. An
     * executor that sets `tiles` itself is left alone.
     */
    keepsTiles?: boolean
    /** Output pixels when they are NOT params.width x params.height (a Frame:
     *  world size != output pixels). "inherit" nodes resolve through it. */
    outputSize?(params: Record<string, unknown>): { width: number; height: number } | null

    ports: {
        inputs: PortDefinition[]
        outputs: PortDefinition[]
    }

    parameters: Record<string, ParameterSchema>

    /**
     * For agents, what `parameters` can't describe: a custom body's buttons
     * (the `nodeButtonPress` switch in useGraphPipelineSync) and the params it
     * reads without a schema entry (an entry would change auto-UI sizing:
     * calculateNodeMinSize counts entries). Feeds the MCP catalog and validates
     * triggerButton keys; no UI reads it.
     */
    agentSurface?: NodeAgentSurface

    /**
     * The keys this node takes while selected (hotkeys review 6.2): each is
     * a command in the one registry, in the `node:<type>` scope, listed on
     * the Shortcuts page and remappable unless `fixed`. The node component
     * binds each one's handler (node-graph `useNodeKey`). Import it from the
     * node's data-only `keys.ts`.
     */
    keyTable?: NodeKeyTable

    /**
     * A group listed here is COLLAPSIBLE (chevron header, NodeSectionHeader),
     * `collapsed` by default; fold state is transient, never saved, and a
     * collapsed group counts as one row in `calculateNodeMinSize`. Unlisted
     * groups keep a flat SectionLabel header.
     *
     * A group's params must be contiguous in `parameters` order. Its aligned
     * ports anchor to the header while it is folded.
     */
    parameterGroups?: Record<string, { collapsed?: boolean }>
    /** Opening one collapsible group folds the others (a plain click does
     *  what Alt-click does elsewhere), so a node with long sections stays
     *  one section tall: its lower dials stay on screen beside its preview. */
    parameterGroupsSolo?: boolean

    /** The schema a param's row shows for these params, when the node's own
     *  params change it (the Number node's Range turns Value into a slider
     *  from Min to Max). Read through `shownParamSchema`; the stored schema
     *  is unchanged. */
    shownParam?(key: string, schema: ParameterSchema, params: Record<string, unknown> | undefined): ParameterSchema

    getDefaultParams(): NodeParamsMap[T]

    /** Default 1. Bump on a breaking params change. */
    paramsVersion?: number

    /** Must handle ANY older version. */
    migrateParams?(fromVersion: number, params: Record<string, unknown>): Record<string, unknown>

    /**
     * For params a WIRE drives, where rewriting the saved value changes
     * nothing. Runs after `migrateParams` with the wired keys; returns the
     * params (values whose migration depended on a wired value may change)
     * and, per wired key, the Math steps the loader inserts on that wire so the
     * node receives the value in its new meaning.
     */
    migrateWiredParams?(
        fromVersion: number,
        oldParams: Record<string, unknown>,
        migratedParams: Record<string, unknown>,
        wired: ReadonlySet<string>,
    ): { params: Record<string, unknown>; convert: Record<string, WireConverterStep[]> }

    /**
     * Neutral params that FILL KEYS a loaded node lacks (after migration and
     * on every load). Default `getDefaultParams()`. Declare it when those are a
     * curated preset: the Brush opens on Pencil, and filling an older brush's
     * missing keys with Pencil values re-tuned every shipped MAL brush.
     */
    getMigrationDefaults?(): Record<string, unknown>

    /**
     * Node types folded into this one, by the removed type: a node saved
     * under one (a document, its sidecars, a package, the clipboard) or an
     * MCP add naming one becomes this node, its wires and params mapped so
     * the picture stays the same. A former type is never a type again; the
     * registry refuses one that is registered or that two nodes claim.
     */
    formerTypes?: Readonly<Record<string, FormerNodeType>>

    execute(
        params: NodeParamsMap[T],
        context: ExecutionContext
    ): Promise<PortOutput[]>

    /** Makes the node droppable onto a Frame Baker chain: see ImageOpSpec. */
    imageOp?: ImageOpSpec

    /**
     * State a source node pushes to its instances (on `setPipelineGraph` sync
     * and when an instance is added), overwriting their keys. Instancing types
     * only (subgraph); return {} when there is nothing yet.
     */
    getInstanceSharedState?(
        sourceNode: GraphNode,
        getSourceState: <S = unknown>(key: string) => S | undefined,
    ): Record<string, unknown>

    /**
     * Marks an "exportable primitive": with `exported: true` inside a subgraph
     * it becomes an I/O port of the parent subgraph node. Mode-dependent nodes
     * pick the active port pair from `params`; null = not exportable now.
     * Whether it is an input or output comes from its connections
     * (`classifyExportedPrimitive`, `board/exportedPrimitives.ts`).
     */
    getExportablePortInfo?(params: NodeParamsMap[T]): ExportablePortInfo | null

    /**
     * The node's content for a chat pill (a Text node's prose, a Color's hex),
     * content only: the caller wraps it as `[<type> "<label>": <summary>]`.
     * Override when the generic params dump
     * (`document/nodePackage/package.ts:genericInlineSummary`) reads poorly.
     */
    getInlineSummary?(node: GraphNode, params: NodeParamsMap[T]): string
}

export interface ExportablePortInfo {
    /** Short id, "in-value". */
    inputPortId: string
    /** Short id, "out-value". */
    outputPortId: string
    portType: PortType
}

export type ExportClassification = "input" | "output" | "ignored"

// "error" carries a message the button shows persistently, so a fast failure
// is a clear message rather than a 1-frame flash.
export type GenerationStatus = "generating" | "idle" | "error"

export interface DefaultDestination {
    nodeType: NodeType
    /** Default: the first compatible visible input. */
    inputPortId?: string
    /** Merged over the defaults; needed where params gate the visible ports
     *  (Number's `mode`). */
    initialParams?: Record<string, unknown>
}

export interface DefaultSource {
    nodeType: NodeType
    /** Default: the first compatible visible output. */
    outputPortId?: string
    /** As `DefaultDestination.initialParams`. */
    initialParams?: Record<string, unknown>
}

/** A board node, as far as the time questions below read it. */
export interface TimeQueryNode { id: string; type: string; params?: unknown; subgraph?: unknown }

/** `frames`: a Flipbook's frame list (an imageArray port), JavaScript only. */
export type DirectiveInputType = "image" | "frames" | "float" | "vec2" | "vec3" | "vec4" | "color"

export interface DirectiveInput {
    /** The port id and the variable name in the source. */
    name: string
    type: DirectiveInputType
    /** float/vec/color only, packed to 4 floats (RGBA for color). */
    default?: number[]
    /** float only. */
    min?: number
    max?: number
}

export interface DirectiveParseError {
    line: number
    message: string
}
