// Shape file for the demo-video system: the Shot a clip declares and the
// primitives it is built from. The recorder (../video-recorder.test.tsx) is
// generic and consumes these; nothing clip-specific belongs here.
//
// See ./README.md for how a clip is produced.

import type { Graph } from "../../src/node-graph"
import type { DesignTool } from "../../src/components"
import type { BrushSettings } from "../../src/brush"
import type { Motion } from "./human"

export interface BBox { minX: number; minY: number; maxX: number; maxY: number }

export type Ease = "linear" | "inOut" | "out" | "outCubic"

export interface ShotCtx {
    dispatch: (action: any) => void
    setCaption: (text: string | null) => void
}

export interface ShotEvent { at: number; label: string; run: (ctx: ShotCtx) => void }
export interface ShotTrack { from: number; to: number; ease?: Ease; run: (ctx: ShotCtx, u: number) => void }
export interface CamKey { at: number; dur: number; frame: string[]; pad: number; ease?: Ease }
export interface Caption { at: number; until: number; text: string }

/** A node the APP made during the take, named by what it is rather than by
 *  id: the omni menu's new Image node, the Subgraph a Cmd+G collapsed three
 *  nodes into. Its id is generated at runtime, so a shot cannot write it down.
 *
 *  `type` is the node type (`"image"`, `"subgraph"`); `nth` counts nodes of
 *  that type created during the take, from 0 (default), in the order they
 *  appeared. "Created" means ABSENT when the take's frame 0 began: everything
 *  `initialGraph` and `setup` put on the board is excluded, so the first
 *  image the menu makes is nth 0 even on a board that already holds one.
 *  Resolved live every frame (./created.ts); a node not made yet is simply
 *  unresolved, like any other target. */
export interface CreatedNode { created: string; nth?: number }

/** A node a step points at: an id the shot wrote into its graph, or one the
 *  app made during the take. */
export type NodeRef = string | CreatedNode

/** Where the cursor is headed. Ports resolve to a LIVE screen position every
 *  frame, so a move that happens while the camera is still travelling still
 *  lands on the port. Never hardcode a coordinate for something the graph
 *  already knows the position of. */
export type Target =
    | { kind: "port"; nodeId: NodeRef; portId: string }
    | { kind: "xy"; x: number; y: number }
    /** Centre of a node's paint area, in normalized [0,1] coords. */
    | { kind: "canvas"; nodeId: NodeRef; u: number; v: number }
    /** A point inside a node's whole rect (header and body), in fractions of
     *  it, default the centre. The target for gestures ON the node rather than
     *  in its paint area: a double-click to enter a subgraph, a click to
     *  select. Mostly useful with a `CreatedNode`, since a testId target
     *  (`node-<id>`) already covers a node the shot named. */
    | { kind: "node"; nodeId: NodeRef; u?: number; v?: number }
    /** A point inside any element, by testID (menu items, buttons, controls).
     *  `u`/`v` are fractions of the element's rect and default to its centre,
     *  so a plain `{ kind: "testId", testId }` is unchanged.
     *
     *  Name them when a step has to drag WITHIN one control: a slider track
     *  (press where the handle already is, pull it across) or the tone-curve
     *  canvas (press on the curve, pull it into an S). Both of those are
     *  zero-length drags against a centre-only target. Resolved live against
     *  the element's screen rect, so the shot never learns the camera's zoom. */
    | { kind: "testId"; testId: string; u?: number; v?: number
        /** For an element whose testID carries a node id the app generated -
         *  the Curve an Alt-click made (`curve-editor-{id}-points-canvas`),
         *  the Subgraph Cmd+G made. Write `{id}` where the id goes and name
         *  the node here; resolved live, like every target. */
        node?: NodeRef }

/** What a `paint` step expects of the Brush node it takes its brush from. */
export interface FromBrushNode {
    nodeId: string
    /** The Simple-mode category (`simpleCategory`) the node must hold when
     *  the brush is armed: "pencil", "ink", "watercolor"... */
    category: string
}

/** Modifier keys held during a step. `cmd` is the app's Cmd,
 *  `primaryModifier()`: Meta on the Mac, Ctrl on Windows, so one shot works
 *  on both. Pointer
 *  modifiers reach a handler as `altKey` / `shiftKey` / `ctrlKey` / `metaKey`
 *  (pinned in ../pointer-events.test.tsx). */
export interface StepMods { cmd?: boolean; shift?: boolean; alt?: boolean; ctrl?: boolean }

/** Tools a `paint` step can be holding. The subset of ToolMode that paints. */
export type PaintTool = "brush" | "eraser" | "smudge" | "clone" | "heal"


export type PointerStep =
    | { kind: "move"; at: number; dur: number; to: Target; ease?: Ease }
    /** Press, travel, release. `mods` (gap C) is held on the press, on every
     *  move and on the release, which is what the app sees when a user holds
     *  Shift+Alt through a gesture - Material Lighting's light swing, and an
     *  Alt-drag that duplicates instead of moving. */
    | { kind: "drag"; at: number; dur: number; from: Target; to: Target; ease?: Ease; mods?: StepMods }
    /** A brush stroke across `node`. `path(s)` returns a point in normalized
     *  [0,1] coords of the node's paint area; the recorder maps it to the live
     *  screen rect each frame. Linear by default: a hand drawing a shape moves
     *  at a roughly even speed, unlike a flick at a target. */
    | { kind: "paint"; at: number; dur: number; node: NodeRef; path: (s: number) => { u: number; v: number; pressure?: number }; ease?: Ease; brush?: BrushSettings
        /** Which paint tool is in hand. Default "brush".
         *
         *  The recorder forces the tool every frame from the shot's own steps,
         *  so without this a shot that pressed `H` had it yanked straight back
         *  to the brush on the next frame and recorded a brush stroke. `heal`
         *  and `clone` also take an Alt-click mid-gesture to set their source
         *  anchor, which is why a click does not close THEIR window the way it
         *  closes a brush one. */
        tool?: PaintTool
        /** Opt in to human motion (./human.ts): minimum-jerk submovements,
         *  sub-frame samples, explicit timestamps, speed-derived pressure.
         *  Omitted = the legacy single-sample-per-frame path, so every shot
         *  written before this stays byte-identical. `path` becomes pure
         *  GEOMETRY when this is set: the speed along it comes from `feel`. */
        motion?: Motion
        /** Take the brush from a Brush node on the board instead of `brush`.
         *  Resolved when the brush is ARMED (at the reach), the way the app
         *  resolves a `node:<id>` preset: the node supplies the brush, the
         *  tool keeps `brush`'s (or the shot's) size, colour and opacity. So
         *  a category chip clicked before the reach really decides what the
         *  stroke paints, and a click that missed paints the previous brush
         *  instead of an authored stand-in. `category` is what the node must
         *  hold at that moment; anything else leads the take with
         *  BRUSH-MISMATCH (./brushNode.ts). */
        fromBrushNode?: FromBrushNode
        /** Seconds to HOLD the pen down and still at the path's end before
         *  lifting (gap D). What QuickShape snaps on: it recognizes a shape
         *  once the pointer has been still for `quickShapeDwellMs` (750 by
         *  default) while pressed, and a step without this lifts the moment
         *  its path ends. No samples are injected during the hold - a still
         *  pen - and the dwell is measured on the TAKE clock (`paintClock`),
         *  so a hold of 1.0 snaps on every machine and a hold of 0.5 never
         *  does. The step, and its brush window, run to `at + dur + hold`. */
        hold?: number }
    /** A press-and-release where the cursor already is. Pair it with a move
     *  step that arrives first, so the click reads as deliberate rather than
     *  teleporting. */
    | { kind: "click"; at: number; target: Target; mods?: StepMods }
    /** Two press-release pairs at the target, in ONE frame (gap E). Entering
     *  a subgraph, toggling a preview's minimal mode.
     *
     *  One frame and not two spread across the cut, because the app's
     *  detectors pair clicks on the WALL clock (`Date.now()`, 400ms in
     *  NodeGraph, DOUBLE_CLICK_MS on a preview): back-to-back injections are
     *  milliseconds apart on any machine, while two clicks a frame apart are
     *  50-250ms of wall time at record speed and would pair or not depending
     *  on how fast the take rendered. A double-click is one gesture on camera
     *  anyway. Keep an earlier single `click` on the same node at least a
     *  second of shot time before it, or the first half of this one can pair
     *  with THAT instead. */
    | { kind: "doubleClick"; at: number; target: Target; mods?: StepMods }
    /** A keystroke (gap A). Down then up, like a real press, fired by time the
     *  way `click` is.
     *
     *  `key` is what the event carries (`"b"`, `"Enter"`, `"."`, `"]"`); the
     *  recorder derives the `code` when it can and a shot overrides it with
     *  `code` for anything whose physical key is not `Key<UPPER>`. Keyboard
     *  events route to the FOCUSED element and bubble up from it, so a key
     *  step reaches NodeGraph's own handlers - which is every board shortcut -
     *  but not a control that has taken focus for itself.
     *
     *  Hold `mods` for the platform command key with `cmd`: it is
     *  `primaryModifier()`, Meta on the Mac and Ctrl on Windows, so one shot
     *  works on both platforms. */
    | { kind: "key"; at: number; key: string; code?: string; mods?: StepMods
        /** Focus this element (by testID) before the press, for a key a
         *  surface handles only while it holds focus and that does not take
         *  focus by itself here - the omni menu's search row, whose Tab
         *  switches Nodes / Library, is the case. Same contract as the `type`
         *  step's `focus`. */
        focus?: string }
    /** Text entry (gap B). Types `text` one character at a time ACROSS `dur`,
     *  not in one burst: a word that appears whole in a single frame reads as
     *  a paste, and half these clips exist to show someone using the app.
     *  Characters are evenly spaced strictly inside the step, so the word is
     *  complete a beat before the step ends and the cut has room to breathe.
     *
     *  Text goes to the FOCUSED element. Most surfaces focus themselves (the
     *  omni menu focuses its search row on open, a new text object focuses its
     *  editor), so `focus` is only for the ones that do not. */
    | { kind: "type"; at: number; dur: number; text: string; ease?: Ease; focus?: string }

export interface Shot {
    name: string
    fps: number
    duration: number
    /** Brush used by `paint` steps. Sized in CANVAS pixels (radius), so it is
     *  a property of the shot's canvas, not of the recorder. */
    brush: BrushSettings
    /** The DESIGN tool the shot holds for its whole take, as opposed to the
     *  paint `toolMode` the recorder derives from the shot's own paint steps.
     *
     *  `"pointer"` is what makes a Frame's members draggable: NodeGraph passes
     *  `interactive={activeDesignTool === "pointer"}` to the board vector
     *  layer, and when that is false the members render with
     *  `pointerEvents: "none"` and the drag handlers are never attached at
     *  all. So a frame clip that omits this records a cursor sliding over a
     *  member that does not move.
     *
     *  Omitted = null, which is every clip that touches no vector content. */
    designTool?: DesignTool | null
    /** Mount the app's real TitleBar over the board (gap F). Omitted = no
     *  title bar, which is every clip recorded before it existed: turning it
     *  on changes every frame, so it is opt-in rather than a new default.
     *
     *  What it brings, all of it the production component:
     *   - the TRANSPORT. Play / Pause / Stop / the time readout drive the
     *     BOARD CLOCK, which the take advances in shot time - one frame per
     *     frame, the `seekTime` bake pattern - never the wall clock
     *     `usePipeline.play()` runs on. So a Time node's image spins by the
     *     same angle at the same frame on every machine.
     *   - the SUBGRAPH BREADCRUMB. The Stage navigates subgraphs with the
     *     app's own `useSubgraphNavigation`; a double-click on a Subgraph node
     *     enters it and the breadcrumb (`titlebar-breadcrumb-<depth>`, the
     *     root is `titlebar-breadcrumb-0`) brings the board back out.
     *   - the tool pill and the colour swatch, wired to the tool and brush
     *     colour the take is holding.
     *  The board is inset below it (`topInset`), as in the app. The macOS
     *  traffic-light spacer is dropped: a capture has no window chrome to
     *  leave room for. */
    titleBar?: boolean
    /** Fraction of the node rect kept clear on each side when mapping a
     *  normalized paint path to screen. A dab outside the letterboxed texture
     *  is silently dropped, so this is per-shot: it depends on how the canvas
     *  sits inside its node. */
    paintInset: number
    /** Nodes whose cached output must NOT be uniform at the end of a take. A
     *  uniform output downstream of a painted canvas means the pipeline served
     *  a stale pre-paint cache, which is invisible on screen. */
    verifyOutputs: string[]
    /** How much ink the take must leave on each painted canvas (#667). A take
     *  that truncated its strokes passes every OTHER check the recorder makes,
     *  including `verifyOutputs`, because one surviving dab is not a uniform
     *  canvas. Declare it and a short take says INK-SHORTFALL; leave it off
     *  and the take line says INK-UNVERIFIED instead of quietly checking
     *  nothing. Numbers come from a take you have LOOKED at - coverage
     *  depends on stroke width, dynamics, taper and overlap, so there is
     *  nothing to derive them from. See ./ink.ts. */
    verifyInk?: Record<string, { minFrac: number; minSpanU: number; minSpanV: number }>
    /** Params the take must END on, per node. For any beat whose whole point
     *  is a value changing: a dropdown pick, a slider drag, a toggle.
     *
     *  The failure it catches is silent: a `click` target RENDERED outside the
     *  camera's frame still resolves, so the press lands past the composition
     *  and hits nothing, and the take reports `unresolvedTargets=0` with every
     *  other number green (a `generators` Type menu that opened below the
     *  crop picked nothing; only the frames showed it).
     *
     *  Compared by `String(...)`, so a shot writes the value the param holds,
     *  not the label the menu shows. */
    verifyParams?: Record<string, Record<string, string | number | boolean>>
    layout: Record<string, { x: number; y: number; w: number; h: number }>
    initialGraph: Graph
    /** Canvas seed. OMITTED by a clip that paints nothing (a board clip of
     *  wires and params has no Image node to seed; pointing it elsewhere
     *  reports a false `seeded=false`). A clip that DOES paint must declare
     *  it (pinned in video-shot-tool.test.tsx): a filled texture is the anchor
     *  a stroke starts from; `nodeId`/`width`/`height` stay required.
     *
     *  `rgba` defaults to `CANVAS_WHITE` (./defaults.ts), the series look.
     *  Name `CANVAS_DARK` only when the clip's SUBJECT needs a dark ground (a
     *  glow reads bright-on-dark and nowhere else). */
    canvasSeed?: { nodeId: string; width: number; height: number; rgba?: [number, number, number, number]
        /** Build the seed as a TEXTURE instead of a flat fill: return a GPU
         *  texture id of `w` x `h`, which the take then owns. For a clip whose
         *  subject needs real pixels under the stroke - heal is tone-preserving
         *  (`healed = sharp(src) - blur(src) + blur(dest)`), so on flat paper
         *  a blemish heals to itself (docs/video-demos/retouch.md). Make it
         *  with Magerie's own kernels (a generator, a filter) so the ground is
         *  something the app produced, and deterministically: it is part of
         *  every frame. `rgba` is ignored when this is set, and a null return
         *  reports `seeded=false`. */
        texture?: (w: number, h: number) => string | null }
    /** Patches to sample off the FINAL frame's output texture, reported with
     *  the take. For a clip whose subject is what the engine does to pixels,
     *  "it looks right" is not a result: a plausible violet at a crossing is
     *  produced just as well by plain src-over as by pigment mixing, and the
     *  two are told apart only by arithmetic on measured values. Declaring
     *  the patches here keeps the numbers reproducible across takes and
     *  re-measurable after a change, instead of hand-sampled once. */
    inspect?: Array<{ name: string; nodeId: string; u: number; v: number }>
    setup: (ctx: ShotCtx) => void
    events: ShotEvent[]
    tracks: ShotTrack[]
    camera: CamKey[]
    captions: Caption[]
    pointerHome: { x: number; y: number }
    pointer: PointerStep[]
    /** Lasso sub-mode while the lasso tool is active. Default "freeform".
     *
     *  `"rect"` because a freeform LOOP is not expressible today: a `drag`
     *  step is one press-move-release, and the recorder releases when a step
     *  ends, so chained drags are separate gestures rather than one path. A
     *  rectangular marquee is one drag, and is a real selection gesture
     *  rather than a workaround. */
    lassoMode?: "freeform" | "rect"
    /** Windows during which NodeGraph's `isPlaying` prop is up. Video-domain
     *  node bodies (Monitor, Timeline) key their playback UI off it, so a
     *  timeline beat without one renders as a frozen strip.
     *
     *  It does NOT advance the pipeline's clock: a Time node under a play
     *  window still outputs its paused value, so an image it drives does not
     *  move. The board clock runs off the title-bar TRANSPORT (`titleBar`),
     *  pressed by a click like any other control. */
    playWindows?: Array<{ from: number; to: number }>
    /** Held end card. Shown from `at` to the end of the take, over everything.
     *  No CTA and no price NUMBER on purpose: the page has real clickable
     *  buttons directly below, and a dollar figure dates the video while the
     *  "one-time purchase" claim does not. */
    closeCard?: { at: number; title: string; sub: string; small: string }
}

