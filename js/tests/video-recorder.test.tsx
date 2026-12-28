// Video demo recorder.
//
// Renders a demo clip from the app on a virtual clock: no screen capture, no
// NLE, no post. Per frame: apply the shot's state at t, advance the clock by
// exactly 1/fps, force a synchronous render, capture the framebuffer. Frame N
// is always virtual time N/fps however slow the render, so a take is
// reproducible after a code change.
//
// Gated behind MAGERIE_RECORD (a no-op in the normal suite):
//
//   MAGERIE_RECORD=1 ./test.sh --filter "video recorder"
//
// Then encode with scripts/encode-demo.sh.
//
// Capture geometry: App::SetWindowSize resizes only the logical root, not the
// OS window or the drawable (platform code owns renderer->Resize()). The UI
// lays out at 1280x720 logical = 2560x1440 physical, top-left of the real
// buffer; the encode crops 2560x1440 at 0,0 and scales to 1280x720 (a free 2x
// supersample). captureScreenshot works under ./test.sh, not with the binary
// run directly.

import React, { useCallback, useEffect, useReducer, useRef, useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    flushAll,
    TEST_SETTINGS_PATH,
    wallSleep,
    pointerSequence,
} from "./framework"
import { View, Text } from "magerie-react"
import { Svg, registerUiIcons, registerAppIcons } from "../src/components"
import { defaultVectorStyle } from "../src/vector"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction, GraphCommandBridge, ToolMode } from "../src/node-graph"
import type { DesignTool } from "../src/components"
import type { ActiveTool } from "../src/document"
import type { BrushSettings } from "../src/brush"
import { setStrokeIdSource, nextBrushSize } from "../src/brush"
import { livePointerCatchup } from "../src/node-graph/hooks/paintLivePointer"
import { setLayerIdSource } from "../src/nodes"
import { usePipeline, syncSingleNodeSharedState } from "../src/pipeline"
import { getPaintSession, brushSettingsToCanvasStrokeOpts } from "../src/canvas"
import { ActionLog } from "../src/actions"
import { CommandProvider } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { TitleBar, TITLEBAR_HEIGHT } from "../src/panels"
import type { TitleBarAction } from "../src/panels"
import { useSubgraphNavigation, useLassoTransformMode, boardKeysReducer, INITIAL_BOARD_KEYS } from "../src/app"
import type { SubgraphFrame } from "../src/app"
import { createEmptyActionBar } from "../src/action-bar"
import { MalProvider } from "../src/mal"
import { UserLibraryProvider, setUserLibraryDirOverride, resetUserLibrarySingletons } from "../src/user-library"
import type { ActionBarData } from "../src/action-bar"
import {
    cameraBoxAt, applyEase, SHOTS, DEFAULT_SHOT, strokeDriver, legacyDriver, applyActionToPipeline,
    CANVAS_WHITE, brushWindows, brushArms, checkInk, inkReport, keyCode,
    testIdPoint, checkParams, paramReport, modifierMask, typedCount, settlePipeline, settleVideoClock, engineVideoClock, settleVideoReads,
    stepSpan, toolBrush, createRecorderRegistry, recorderCommandContext, activeToolFor, toolModeFor, designToolFor,
    resolveNodeBoundBrush, armedLabel, armMismatch, CreatedNodes, nodeRefName, paintedRefs,
} from "./video"
import type { StrokeDriver, RecorderPipelineSink, SettleTarget, ArmedBrush } from "./video"
import type { Shot, ShotCtx, Target, StepMods, InkExtent, NodeRef } from "./video"

const RECORD = magerie.getenv?.("MAGERIE_RECORD") === "1"

/** Record the Frame States preview on the WALL clock, the way it behaved
 *  before #670. Only useful for proving the seam does something: with it set,
 *  two takes of an animated shot diverge. */
const PREVIEW_WALLCLOCK = magerie.getenv?.("MAGERIE_PREVIEW_WALLCLOCK") === "1"

/** Output dir, relative to build/ (the binary's CWD). */
const OUT_DIR = "video-out"

/** Where a take looks for the USER library: a directory that does not exist,
 *  which the loader reads as success-with-empty. Relative to build/. */
const NO_USER_LIBRARY = `${OUT_DIR}/.no-user-library`

/** The settings store a take reads (#689): emptied before the Stage mounts,
 *  so every setting is its default. Relative to build/. */
const TAKE_SETTINGS = `${OUT_DIR}/.take-settings.json`

/** Logical composition size. Physical capture is 2x this on a Retina backing. */
const COMP_W = 1280
const COMP_H = 720

/** Real-time settle per frame, so async pipeline/GPU work lands before capture.
 *  The virtual clock stands still meanwhile: it costs wall time only.
 *
 *  `MAGERIE_SETTLE_MS` overrides the base (the event settle stays 10x). Not a
 *  tuning knob: the instrument for the wall-clock-leak class (#667, #672, #674,
 *  #675, #676). A take that reads the wall disagrees only with a take run at
 *  another speed, so stretch the per-frame wall cost with the virtual clock
 *  still: frames byte-identical at 8 and 32 read nothing off the wall. #676's
 *  fix was checked this way; rerun it to show the class is still closed.
 *
 *  Wall-clock leaks only: #673 (a random id reaching the glyph atlas) stayed
 *  two-state at 8, 32 and 128. See the README. */
const SETTLE_MS = parseInt(magerie.getenv?.("MAGERIE_SETTLE_MS") || "", 10) || 8
const SETTLE_MS_EVENT = SETTLE_MS * 10

/** The registry the APP builds, not an empty one (gap J). An empty registry
 *  leaves KeybindingsProvider with no keybindings at all, so every command
 *  shortcut - which is every tool letter and app combo - arrives and is
 *  received by nothing. Measured both ways in video-recorder-commands.test.tsx. */
const recorderRegistry = createRecorderRegistry()

/** `brush` = a brush-like tool is in hand, so the APP is drawing the pointer
 *  (BrushCursor's ring, via `softwareBrushCursor`) and the arrow below must
 *  stand down. Two pointers in one frame is worse than either alone. */
interface CursorState { x: number; y: number; down: boolean; brush: boolean }

/** Tools for which NodeGraph draws its own brush ring (`isBrushLikeMode`). */
const BRUSH_LIKE: ReadonlySet<ToolMode> = new Set<ToolMode>(["brush", "eraser", "smudge", "clone", "heal", "spot"])

interface RecorderApi {
    dispatch: (action: NodeGraphAction) => void
    setCaption: (text: string | null) => void
    setCursor: (c: CursorState) => void
    setTool: (t: ToolMode) => void
    setBrush: (b: BrushSettings) => void
    /** The brush a paint tool holding `tool` gets from Brush node `nodeId`,
     *  resolved off the LIVE graph the way the app resolves a `node:<id>`
     *  preset (./video/brushNode.ts). Null when there is no such node. */
    nodeBrush: (nodeId: string, tool: BrushSettings) => ArmedBrush | null
    setCard: (c: { title: string; sub: string; small: string } | null) => void
    setPlaying: (p: boolean) => void
    /** `tex`, when given, is the seed itself (`canvasSeed.texture`) and
     *  replaces the flat `rgba` fill. */
    seedCanvas: (nodeId: string, w: number, h: number, rgba: [number, number, number, number], tex?: string) => boolean
    bridge: () => GraphCommandBridge | null
    connectionCount: () => number
    /** Read a live param, so a UI-driven change can be asserted rather than
     *  assumed: a click that misses closes the menu and changes nothing. */
    paramOf: (nodeId: string, key: string) => unknown
    /** Number of distinct-ish sampled pixels in a node's cached output. A
     *  UNIFORM output downstream of a painted canvas means the pipeline is
     *  serving a stale pre-paint cache: the node's own preview still looks
     *  right (it reads the live native composite), so this is invisible on
     *  screen until you look at a downstream node. Cost 1 to find by eye. */
    outputVariance: (nodeId: string) => number
    /** Bounding box of the INK on a painted canvas, normalized to the
     *  texture, plus the fraction of sampled pixels that differ from the
     *  seed. `outputVariance` only proves the canvas is not uniform, which a
     *  single surviving dab satisfies - so a take whose strokes truncated
     *  passes every other check the recorder makes and ships looking like a
     *  deliberate composition. Measured once, at the end. */
    inkExtent: (nodeId: string) => InkExtent | null
    /** Per-native-LAYER alpha on a painted node's canvas (#672).
     *
     *  The node COMPOSITE is the trap and it is why the last seeding attempt
     *  reported a false green: the composite reads opaque whenever ANY layer
     *  in it is opaque, so a fill that landed on the wrong native layer still
     *  looks seeded there while the layer the strokes paint on is still clear.
     *  `pull` drags the PAINTED layer, so that is the surface that has to be
     *  opaque, and this reads each layer's own texture to say so. */
    layerProbe: (nodeId: string) => string
    /** Mean RGBA of a 13x13 patch of a node's output texture, at normalized
     *  (u, v). 13x13 averages out the grain and wetness jitter that make a
     *  single pixel unrepeatable, while staying small enough to sit inside
     *  one stroke's width. */
    samplePatch: (nodeId: string, u: number, v: number) => string
    /** The pipeline's scheduler state, for the per-frame settle (#669). A take
     *  gets ONE `Pipeline::Tick` per `forceRender`, so capturing straight after
     *  the first one records whatever the wall clock happened to allow. */
    settleTarget: () => SettleTarget
    /** The live board's nodes, for resolving a `CreatedNode` (./video/created.ts). */
    nodes: () => ReadonlyArray<{ id: string; type: string }>
    /** Advance the BOARD CLOCK by `dt` seconds if the title-bar transport is
     *  playing (gap F), and re-execute the time-driven set at the new time.
     *  Returns the seek to await, or null when the transport is not playing.
     *  Shot time, never the wall: see `Shot.titleBar`. */
    advanceBoard: (dt: number) => Promise<void> | null
    /** Transport state, for the take line. */
    board: () => { playing: boolean; time: number }
    /** The paint/select tool the APP holds right now - not the one the shot's
     *  windows asked for. A command can change it mid-window (`J` turns heal
     *  into spot), and it is what decides whether the app draws its ring. */
    appTool: () => ToolMode
}

/** Brush colour <-> the swatch's hex, for the title bar's colour control. */
function rgbHex(c: { r: number; g: number; b: number }): string {
    const h = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")
    return `#${h(c.r)}${h(c.g)}${h(c.b)}`
}
function hexRgb(hex: string): { r: number; g: number; b: number } {
    const n = parseInt(hex.replace("#", "").slice(0, 6), 16)
    return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 }
}

/** Injection options for a pointer step's held modifiers (gap C), or
 *  undefined when it holds none - so a shot that names no modifier injects
 *  exactly the event it always did. */
function mouseOpts(mods?: StepMods): { modifiers: number } | undefined {
    const m = modifierMask(mods)
    return m === 0 ? undefined : { modifiers: m }
}

/** Classic arrow, tip at (4,2) in a 24-unit box. Drawn INTO the frame: the real
 *  OS cursor is not part of the framebuffer, so a capture never contains one. */
const CURSOR_PATH = "M4,2 L4,19.5 L8.6,15.2 L11.3,21.6 L13.9,20.5 L11.3,14.3 L17.5,14.3 Z"
const CURSOR_SIZE = 28
const CURSOR_TIP_X = (4 / 24) * CURSOR_SIZE
const CURSOR_TIP_Y = (2 / 24) * CURSOR_SIZE

/** The shot being recorded. Module-level so resolve()/canvasPoint() can read
 *  its paintInset without threading it through every call site. */
let activeShot: Shot

/** The take's clock, in ms of SHOT time; the frame loop is its only writer.
 *
 *  Painting's time-based behaviour reads it, never the wall (#667): on the
 *  wall, a hitch (a first-run shader compile) looked like a hand holding still,
 *  and QuickShape's dwell swapped a freehand stroke for a snapped polyline
 *  with nothing reporting it.
 *
 *  Monotonic and paced by `shot.fps`: a shot that wants a snap holds a paint
 *  path still for a dwell's worth of frames and gets it on every machine. */
let takeClockMs = 0
const takeClock = () => takeClockMs

/** What the graph -> pipeline mirror carried this take.
 *
 *  A declined action is invisible on camera (a node previews the native paint
 *  session), while every measurement off the cached output then describes
 *  another document: a dropped `layerOp` left the pipeline compositing one
 *  layer under a canvas showing two. Counted, so the take line says so. */
const mirrorStats = { layerOps: 0, declined: new Map<string, number>() }

// Harness — the real production stack: NodeGraph + useGraphActions +
// usePipeline, wired the way index.tsx wires them, plus a caption overlay.

function Stage({ initialGraph, brush, designTool, titleBar, onReady }: {
    initialGraph: Graph
    brush: BrushSettings
    designTool: DesignTool | null
    titleBar: boolean
    onReady: (api: RecorderApi) => void
}) {
    const pipe = usePipeline({ autoExecute: true, debounceMs: 0 })
    const [caption, setCaption] = useState<string | null>(null)
    const [cursor, setCursor] = useState<CursorState | null>(null)
    const [brushNow, setBrushNow] = useState<BrushSettings>(brush)
    const [card, setCard] = useState<{ title: string; sub: string; small: string } | null>(null)
    // `playWindows` (NodeGraph's isPlaying prop only) and the title-bar
    // transport (the board clock) are separate: see Shot.playWindows.
    const [playing, setPlaying] = useState(false)
    const [transportPlaying, setTransportPlaying] = useState(false)
    const transportRef = useRef({ playing: false, time: 0 })
    const actionLog = useRef(new ActionLog())
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    // ActiveTool, not ToolMode: the tool COMMANDS write ActiveTool (lasso, pen,
    // rect...), and ToolMode is only its projection. Holding the projection
    // would silently discard every design tool.
    const [activeTool, setActiveTool] = useState<ActiveTool>("pointer")
    const activeToolRef = useRef<ActiveTool>(activeTool)
    activeToolRef.current = activeTool
    // The lasso Transform sub-mode is the APP's state machine, not a flag of
    // the recorder's own. A bare boolean toggled on Cmd+T could enter the
    // mode but never COMMIT it: NodeGraph's Enter calls
    // `onLassoTransformCommit`, and a Cmd+T re-toggle reads the exit intent,
    // neither of which a bare flag serves - so a take's Enter was a no-op and
    // the gizmo stayed up (measured on `selection`). The mode also
    // gates on `lassoSelectionExists`, which NodeGraph reports through
    // `onLassoSelectionExistsChange` below; without that wired, Cmd+T never enters.
    const lasso = useLassoTransformMode({
        activeTool,
        activeToolRef,
        setActiveTool: t => setActiveTool(t),
    })
    const tool = toolModeFor(activeTool)
    const toolRef = useRef<ToolMode>(tool)
    toolRef.current = tool
    const vectorStyle = React.useMemo(
        () => ({ ...defaultVectorStyle(), stroke: rgbHex(brushNow.color) }),
        [brushNow.color],
    )
    const setTool = useCallback((t: ToolMode) => setActiveTool(activeToolFor(t)), [])

    // Graph -> pipeline mirror, in ./video/pipelineBridge (testable without
    // MAGERIE_RECORD). What it drops never shows on camera, only in the
    // pipeline's cached output, which inkExtent and every measurement read.
    // The authoritative graph of the level on screen, synced from every
    // applied action as App syncs its `graphRef`, NOT from render: a render
    // in the middle of `enterSubgraph` (before the documentKey bump) copied
    // the outer graph back over the interior, and the board stayed on the main
    // level under a "Subgraph" breadcrumb.
    const graphRef = useRef<Graph>(initialGraph)

    const onActionApplied = useCallback((action: NodeGraphAction, finalGraph: Graph) => {
        graphRef.current = finalGraph
        const carried = applyActionToPipeline(action, finalGraph, pipe as unknown as RecorderPipelineSink)
        if (action.type === "layerOp") mirrorStats.layerOps++
        if (!carried) mirrorStats.declined.set(action.type, (mirrorStats.declined.get(action.type) ?? 0) + 1)
    }, [pipe])

    const { graph, handleAction, setGraph, clearHistory } = useGraphActions(initialGraph, { onActionApplied })

    // Subgraph navigation (gap E/F): the app's own hook, fed the Stage's
    // state. Entering swaps `graphRef` to the interior and bumps
    // `documentKey`, which remounts NodeGraph on the new level - exactly the
    // GraphContentArea sequence, `graphForChild` included: on the swap render
    // the managed graph is still the OLD level, so the fresh mount has to be
    // handed the new one directly, and `graphRef` must not be overwritten
    // with the old graph before the post-commit effect catches up.
    const [{ documentKey }, dispatchBoardKeys] = useReducer(boardKeysReducer, INITIAL_BOARD_KEYS)
    const navigateBoard = useCallback(() => dispatchBoardKeys({ type: "navigate" }), [])
    const prevDocumentKeyRef = useRef(documentKey)
    const swapping = documentKey !== prevDocumentKeyRef.current
    const graphForChild = swapping ? graphRef.current : graph
    useEffect(() => {
        if (documentKey === prevDocumentKeyRef.current) return
        prevDocumentKeyRef.current = documentKey
        setGraph(graphRef.current)
        clearHistory()
    }, [documentKey, setGraph, clearHistory])

    const subgraphPathRef = useRef<SubgraphFrame[]>([])
    const actionBarRef = useRef<ActionBarData>(createEmptyActionBar())
    const [, setActionBarSeed] = useState<ActionBarData | undefined>(undefined)
    const transportPlayingRef = useRef(false)
    transportPlayingRef.current = transportPlaying
    const pauseTransportRef = useRef(() => {
        transportRef.current.playing = false
        setTransportPlaying(false)
    })
    const { subgraphPath, enterSubgraph, exitSubgraph } = useSubgraphNavigation({
        graphRef,
        subgraphPathRef,
        graphBridgeRef: bridgeRef,
        currentActionBarRef: actionBarRef,
        setActionBarSeed,
        isPlayingRef: transportPlayingRef,
        pauseRef: pauseTransportRef,
        navigateBoard,
        setPipelineGraph: (nodes, connections) => pipe.setGraph(nodes, connections),
        // No document to dirty and no session to save: a take is not an edit.
        setIsDirty: () => {},
    })
    // Identity-stable, as GraphContentArea keeps it (#503 P0-F): an inline
    // literal would break React.memo(NodeGraph) and re-run its body per flush.
    const nodeGraphConfig = React.useMemo(() => ({
        onNodeDoubleClick: (node: { id: string; type: string; instanceOf?: string }) => {
            if (node.type !== "subgraph") return false
            enterSubgraph(node.instanceOf ?? node.id)
            return true
        },
    }), [enterSubgraph])

    /** The board clock at `time`, the bake pattern (`seekTime`): the Time
     *  nodes sample it with the playing signal up for one execute. */
    const seekBoard = useCallback((time: number) => {
        transportRef.current.time = time
        return pipe.seekTime(time)
    }, [pipe])

    const onTitleBarAction = useCallback((action: TitleBarAction) => {
        switch (action.type) {
            case "togglePlayback": {
                const next = !transportRef.current.playing
                transportRef.current.playing = next
                setTransportPlaying(next)
                break
            }
            case "stopPlayback":
                transportRef.current.playing = false
                setTransportPlaying(false)
                void seekBoard(0)
                break
            case "scrubTime":
                void seekBoard(action.time)
                break
            case "setActiveTool":
                setActiveTool(action.tool)
                break
            // File, settings, grid and library actions need an app shell the
            // recorder does not have; a shot that reaches for one gets nothing,
            // which is what an absent feature should look like.
            default:
                break
        }
    }, [seekBoard])

    useEffect(() => {
        onReady({
            dispatch: handleAction,
            setCaption,
            setCursor,
            setTool,
            setBrush: setBrushNow,
            nodeBrush: (nodeId, tool) => resolveNodeBoundBrush(graphRef.current, nodeId, tool,
                from => pipe.playbackStore.getSnapshot().nodeOutputTextures.get(from)),
            setCard,
            setPlaying,
            // A stroke needs an anchor texture to start from. The FILL comes
            // from the shot (white by default); this only writes it.
            seedCanvas: (nodeId, w, h, [r, g, b, a], texIn) => {
                const node = graphRef.current.nodes.find(n => n.id === nodeId)
                const layers = (node?.params as { layers?: Array<{ id: string }> } | undefined)?.layers
                if (!layers?.length) return false
                const tex = texIn ?? magerie.gpu?.createBlankTexture?.(w, h, r, g, b, a)
                if (!tex) return false
                pipe.setNodeInstanceState(nodeId, `paintCanvasTextureId:${layers[0].id}`, tex)
                return true
            },
            layerProbe: (nodeId) => {
                const session = getPaintSession(nodeId)
                if (!session) return "noSession"
                const handle = magerie.canvas?.get(session.canvasId)
                if (!handle) return `canvas=${session.canvasId} noHandle`
                const active = handle.activeLayer()
                const parts = handle.listLayers().map(lid => {
                    const tex = handle.layerTextureId(lid)
                    if (!tex) return `${lid}${lid === active ? "*" : ""}:noTex`
                    const back = magerie.gpu?.readbackTexture?.(tex)
                    if (!back?.data) return `${lid}${lid === active ? "*" : ""}:noReadback`
                    const d = back.data as unknown as ArrayLike<number>
                    const w = back.width, h = back.height
                    const mean = (x0: number, y0: number, x1: number, y1: number, step: number) => {
                        let r = 0, g = 0, b = 0, a = 0, n = 0
                        for (let y = y0; y < y1; y += step) {
                            for (let x = x0; x < x1; x += step) {
                                const i = (y * w + x) * 4
                                r += d[i]; g += d[i + 1]; b += d[i + 2]; a += d[i + 3]; n++
                            }
                        }
                        return n === 0 ? "n/a" : `${(r / n).toFixed(1)},${(g / n).toFixed(1)},${(b / n).toFixed(1)},${(a / n).toFixed(1)}`
                    }
                    const cx = w >> 1, cy = h >> 1
                    return `${lid}${lid === active ? "*" : ""}:${w}x${h}:all=[${mean(0, 0, w, h, 8)}]:centre=[${mean(cx - 6, cy - 6, cx + 7, cy + 7, 1)}]`
                })
                return `canvas=${session.canvasId} layers[${parts.join(" ")}]`
            },
            samplePatch: (nodeId, u, v) => {
                const out = pipe.getNodeOutput(nodeId, "out-image")
                if (!out || out.type !== "image") return "noOutput"
                const texId = (out.handle as { textureId?: string }).textureId
                if (!texId) return "noTex"
                const back = magerie.gpu?.readbackTexture?.(texId)
                if (!back?.data) return "noReadback"
                const d = back.data as unknown as ArrayLike<number>
                const w = back.width, h = back.height
                const cx = Math.round(u * (w - 1)), cy = Math.round(v * (h - 1))
                let r = 0, g = 0, b = 0, a = 0, n = 0
                for (let y = cy - 6; y <= cy + 6; y++) {
                    for (let x = cx - 6; x <= cx + 6; x++) {
                        if (x < 0 || y < 0 || x >= w || y >= h) continue
                        const i = (y * w + x) * 4
                        r += d[i]; g += d[i + 1]; b += d[i + 2]; a += d[i + 3]; n++
                    }
                }
                if (n === 0) return "offTexture"
                return `${(r / n).toFixed(1)},${(g / n).toFixed(1)},${(b / n).toFixed(1)},${(a / n).toFixed(1)}`
            },
            bridge: () => bridgeRef.current,
            connectionCount: () => graphRef.current.connections.length,
            paramOf: (nodeId, key) =>
                (graphRef.current.nodes.find(n => n.id === nodeId)?.params as Record<string, unknown> | undefined)?.[key],
            settleTarget: () => pipe.engine,
            nodes: () => graphRef.current.nodes,
            advanceBoard: (dt) => {
                if (!transportRef.current.playing) return null
                return seekBoard(transportRef.current.time + dt)
            },
            board: () => ({ ...transportRef.current }),
            appTool: () => toolRef.current,
            inkExtent: (nodeId) => {
                const out = pipe.getNodeOutput(nodeId, "out-image")
                if (!out || out.type !== "image") return null
                const texId = (out.handle as { textureId?: string }).textureId
                if (!texId) return null
                const back = magerie.gpu?.readbackTexture?.(texId)
                if (!back?.data) return null
                const d = back.data as unknown as ArrayLike<number>
                const w = back.width
                const h = back.height
                // The seed fills the corner, so pixel 0 IS the background.
                const br = d[0], bg = d[1], bb = d[2]
                // Every 4th pixel each way: 64k samples on a 1024^2 canvas,
                // which QuickJS walks in well under a frame, and four times
                // finer than the thinnest stroke this series paints.
                const step = 4
                let minX = w, minY = h, maxX = -1, maxY = -1, hit = 0, n = 0
                for (let y = 0; y < h; y += step) {
                    for (let x = 0; x < w; x += step) {
                        const i = (y * w + x) * 4
                        n++
                        // 24 per channel: above readback rounding, below any
                        // ink a clip would consider visible.
                        if (Math.abs(d[i] - br) + Math.abs(d[i + 1] - bg) + Math.abs(d[i + 2] - bb) < 24) continue
                        hit++
                        if (x < minX) minX = x
                        if (x > maxX) maxX = x
                        if (y < minY) minY = y
                        if (y > maxY) maxY = y
                    }
                }
                if (maxX < 0) return { minU: 0, minV: 0, maxU: 0, maxV: 0, frac: 0 }
                return {
                    minU: minX / w, minV: minY / h,
                    maxU: maxX / w, maxV: maxY / h,
                    frac: hit / n,
                }
            },
            outputVariance: (nodeId) => {
                const out = pipe.getNodeOutput(nodeId, "out-image")
                if (!out || out.type !== "image") return -1
                // ImageHandle is a CPU/GPU union; only the GPU arm carries textureId.
                const texId = (out.handle as { textureId?: string }).textureId
                if (!texId) return -1
                const back = magerie.gpu?.readbackTexture?.(texId)
                if (!back?.data) return -1
                const d = back.data as unknown as ArrayLike<number>
                const seen = new Set<number>()
                // Stride-sample; a full 1024^2 scan in QuickJS is needlessly slow.
                for (let i = 0; i < d.length; i += 4 * 997) {
                    seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2])
                }
                return seen.size
            },
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return (
        <CommandProvider
            registry={recorderRegistry}
            getContext={() => recorderCommandContext({
                setActiveTool,
                toggleLassoTransform: lasso.handleLassoTransformToggle,
                bridge: () => bridgeRef.current,
                // `]` / `[` grow the brush the take is holding, by the app's
                // own adaptive rule. A paint step re-arms the brush at its
                // reach, so a shot that wants a key to change the size puts
                // the key AFTER that reach and before the stroke.
                nudgeBrushSize: dir => setBrushNow(b => ({ ...b, size: nextBrushSize(b.size, dir) })),
            })}
        >
            <KeybindingsProvider>
                <SettingsProvider>
                {/* The libraries the app mounts (gap G), so the omni menu's
                    Library tab has something behind it. MAL is bundled and
                    read-only - the same on every machine. The USER library is
                    the operator's own ~/.magerie folder, which is machine
                    state, so a take points it at an empty directory (see
                    NO_USER_LIBRARY) and every take sees the same nothing. */}
                <MalProvider>
                <UserLibraryProvider>
                    <View testID="stage-root" style={{ width: COMP_W, height: COMP_H }}>
                        <View style={{ flex: 1 }}>
                            <NodeGraph
                                key={documentKey}
                                initialGraph={graphForChild}
                                config={nodeGraphConfig}
                                // Below the title bar when there is one, as
                                // GraphContentArea insets it in the app.
                                topInset={titleBar ? TITLEBAR_HEIGHT : 0}
                                actionLog={actionLog.current}
                                toolMode={tool}
                                lassoTransformActive={lasso.lassoTransformActive}
                                onLassoTransformCommit={lasso.handleLassoTransformCommit}
                                onLassoTransformCancel={lasso.handleLassoTransformCancel}
                                getLassoTransformExitIntent={lasso.getLassoTransformExitIntent}
                                onLassoSelectionExistsChange={lasso.setLassoSelectionExists}
                                onRequestFloatingPaste={lasso.handleRequestFloatingPaste}
                                lassoMode={activeShot?.lassoMode ?? "freeform"}
                                onAction={handleAction}
                                playbackStore={pipe.playbackStore}
                                getNodeInstanceState={pipe.getNodeInstanceState}
                                setNodeInstanceState={pipe.setNodeInstanceState}
                                brushSettings={brushNow}
                                // A shot that declares one holds it CONSTANT
                                // for the take: "pointer" is what attaches the
                                // board vector layer's drag handlers, so a
                                // frame clip needs it and `designToolFor`
                                // would hand back null for exactly that value.
                                // Every other shot leaves it unset and falls
                                // through to the command-driven tool, so an
                                // `L` or a `P` in a take still switches it.
                                // See Shot.designTool.
                                activeDesignTool={designTool ?? designToolFor(activeTool)}
                                // The app's own brush ring, drawn INTO the
                                // frame. Without this a capture has no brush
                                // indicator at all: under 128px the ring is an
                                // OS cursor bitmap, which is composited after
                                // read-back. See BrushCursor's `softwareOnly`.
                                softwareBrushCursor
                                paintClock={takeClock}
                                // #670. Undefined here falls the hook back to
                                // Date.now, which is the A/B switch the seam
                                // is proved with: MAGERIE_PREVIEW_WALLCLOCK=1
                                // records the broken behaviour on purpose, the
                                // way MAGERIE_STROKE_MOTION=legacy does for
                                // stroke motion. Sabotage lives HERE and not
                                // in the hook, so production carries no test
                                // switch.
                                previewClock={PREVIEW_WALLCLOCK ? undefined : takeClock}
                                // The app draws new shapes in its current
                                // colour, the same one the brush paints with
                                // (index.tsx: `stroke: currentColor`). Left
                                // unset, NodeGraph's near-white default drew
                                // shapes that vanished on a light artboard.
                                vectorStyle={vectorStyle}
                                // A code node's commit debounce (500ms after the
                                // last keystroke) on the take clock, not the
                                // timer queue, which advances on the wall too:
                                // measured, the shader render updated on frames
                                // 137-139 / 167-169 at settle 8 vs 24.
                                codeEditClock={takeClock}
                                isPlaying={playing || transportPlaying}
                                onBridgeReady={b => { bridgeRef.current = b }}
                                onPaintStroke={(nodeId, paintVersion) => {
                                    // Mirrors App's handlePaintStroke: bump
                                    // paintVersion so the pipeline re-executes
                                    // and downstream nodes see the new paint.
                                    handleAction({
                                        type: "paramChange", nodeId,
                                        paramKey: "paintVersion", value: paintVersion,
                                        interim: false, transient: true,
                                    })
                                }}
                                onRegisterPaintCanvas={(nodeId, textureId, stateKey) => {
                                    pipe.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
                                }}
                            />
                        </View>

                        {/* The app's own title bar (gap F), after the board so
                            it floats over it the way App mounts it. Opt-in per
                            shot: it changes every frame it is on. */}
                        {titleBar && (
                            <TitleBar
                                documentName="Untitled"
                                isDirty={false}
                                onAction={onTitleBarAction}
                                activeTool={activeTool}
                                currentColor={rgbHex(brushNow.color)}
                                onColorChangeEnd={hex => setBrushNow(b => ({ ...b, color: hexRgb(hex) }))}
                                isPlaying={transportPlaying}
                                playbackStore={pipe.playbackStore}
                                gridSnapEnabled={false}
                                gridSize={20}
                                gridMajorEvery={5}
                                showLeftButtons={true}
                                // No window chrome in a capture, so no gap for
                                // the traffic lights to sit in.
                                isFullScreen={true}
                                breadcrumbs={subgraphPath.length > 0 ? [
                                    { label: "Untitled", onClick: () => exitSubgraph(0) },
                                    ...subgraphPath.map((frame, i) => ({
                                        label: frame.label,
                                        // The last crumb opens the rename
                                        // popover in the app; nothing to
                                        // rename in a take.
                                        onClick: i === subgraphPath.length - 1 ? () => {} : () => exitSubgraph(i + 1),
                                    })),
                                ] : undefined}
                            />
                        )}

                        {/* Caption type is ~2x the in-app panel scale on
                            purpose: this is burned into a 720p video that gets
                            watched at a fraction of full width in a docs page,
                            not read at native resolution in the editor. */}
                        {caption !== null && (
                            <View
                                testID="stage-caption"
                                style={{
                                    // Burned into the frame, never in the way:
                                    // a press under a caption hit the caption,
                                    // resolved fine, and changed nothing
                                    // (a timelapse scrub, ink frac 0).
                                    pointerEvents: "none",
                                    position: "absolute",
                                    left: 56,
                                    bottom: 52,
                                    paddingLeft: 30,
                                    paddingRight: 30,
                                    paddingTop: 18,
                                    paddingBottom: 18,
                                    borderRadius: 14,
                                    backgroundColor: "rgba(10,10,14,0.72)",
                                    backdropBlur: 12,
                                }}
                            >
                                <Text style={{ fontSize: 38, color: "#f2f2f4" }}>
                                    {caption}
                                </Text>
                            </View>
                        )}
                        {/* Held end card. Covers the board completely: the
                            video ends on a statement, not on a node graph. */}
                        {card && (
                            <View
                                testID="stage-card"
                                style={{
                                    pointerEvents: "none",
                                    position: "absolute",
                                    left: 0, top: 0, right: 0, bottom: 0,
                                    backgroundColor: "#0b0b0f",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    zIndex: 200,
                                }}
                            >
                                <Text style={{ fontSize: 76, color: "#f5f5f7", fontWeight: "bold" }}>{card.title}</Text>
                                <Text style={{ fontSize: 30, color: "#c9c9cf", marginTop: 18 }}>{card.sub}</Text>
                                <Text style={{ fontSize: 22, color: "#7d7d88", marginTop: 34 }}>{card.small}</Text>
                            </View>
                        )}

                        {cursor && !cursor.brush && (
                            <View
                                testID="stage-cursor"
                                style={{
                                    position: "absolute",
                                    left: cursor.x - CURSOR_TIP_X,
                                    top: cursor.y - CURSOR_TIP_Y,
                                    width: CURSOR_SIZE,
                                    height: CURSOR_SIZE,
                                    pointerEvents: "none",
                                    zIndex: 100,
                                }}
                            >
                                {/* Svg, not Path: the glyph is authored in a
                                    24-unit box and has to SCALE to CURSOR_SIZE.
                                    This was a <Path viewBox="0 0 24 24"> until
                                    #577 - the prop did nothing, so the cursor
                                    drew at 24pt while CURSOR_TIP_X/Y below
                                    computed their offsets against 28, leaving
                                    the glyph 14% small with its tip off by a
                                    fraction of a point. Path is point-units by
                                    contract; Svg is the one that scales. */}
                                <Svg
                                    source={`<svg viewBox="0 0 24 24"><path d="${CURSOR_PATH}" fill="#ffffff" stroke="#101014" stroke-width="1.5"/></svg>`}
                                    width={CURSOR_SIZE}
                                    height={CURSOR_SIZE}
                                />
                            </View>
                        )}
                    </View>
                </UserLibraryProvider>
                </MalProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

// Frame loop

/** Resolve a target to a live screen position. Ports are looked up by element
 *  every call, never cached: the camera moves during the shot, so a port's
 *  screen position at t=17.5 is not the one it had at t=15. */
/** Human-readable id for a target, for reporting what failed to resolve: a
 *  bare count says a take is broken, the name says which step. */
export function targetName(t: Target): string {
    if (t.kind === "xy") return `xy(${t.x},${t.y})`
    if (t.kind === "canvas") return `canvas:${nodeRefName(t.nodeId)}`
    if (t.kind === "node") return `node:${nodeRefName(t.nodeId)}`
    if (t.kind === "testId") return t.node ? `${t.testId}[{id}=${nodeRefName(t.node)}]` : t.testId
    return `port-${nodeRefName(t.nodeId)}-${t.portId}`
}

/** Nodes the app made during the current take. Module-level for the same
 *  reason `activeShot` is: resolve() is called from every step kind. Rebuilt
 *  with a fresh baseline at the start of each take. */
let createdNodes = new CreatedNodes([])

/** A step's node, as the id it has on the board right now. */
function nodeIdOf(ref: NodeRef): string | null {
    return createdNodes.resolve(ref)
}

/** A testId target's testID, with `{id}` filled from its `node` when it names
 *  one. Null while that node has not been made yet. */
function testIdOf(t: Extract<Target, { kind: "testId" }>): string | null {
    if (!t.node) return t.testId
    const id = nodeIdOf(t.node)
    return id ? t.testId.split("{id}").join(id) : null
}

/** Count of frames where a port position came from the node-edge fallback
 *  rather than the port element itself. Reported so the fallback cannot hide a
 *  genuinely wrong target. */
let portFallbacks = 0

/** Drag endpoints that resolved OUTSIDE the composition. A wire dragged to or
 *  from a node off camera resolves fine and drops nowhere; the only symptom is
 *  a short connection count, which names no beat. Counted and reported. */
let offscreenEndpoints = 0

function offscreen(p: { x: number; y: number }): boolean {
    return p.x < 0 || p.y < 0 || p.x > COMP_W || p.y > COMP_H
}

/** Where to aim when a port is not rendered yet.
 *
 *  `capabilities.autoHidePorts` nodes (image, videoTimeline, ...) render ports
 *  only when hovered, selected, connected or a valid drop target, so a drag to
 *  one cannot resolve the port before it starts, and the port only appears
 *  once a drag is live: a deadlock. Aim at the node's edge (left for an input,
 *  right for an output); live resolution snaps onto the port mid-flight. */
function portFallback(t: Target): { x: number; y: number } | null {
    if (t.kind !== "port") return null
    const id = nodeIdOf(t.nodeId)
    if (!id) return null
    const el = magerie.findElementByTestId(`node-${id}`)
    if (!el) return null
    const r = el.getScreenRect()
    const isInput = /(^|-)in-/.test(t.portId)
    portFallbacks++
    return { x: isInput ? r.x + 8 : r.x + r.width - 8, y: r.y + r.height / 2 }
}

function resolve(t: Target): { x: number; y: number } | null {
    if (t.kind === "xy") return { x: t.x, y: t.y }
    if (t.kind === "canvas") {
        const id = nodeIdOf(t.nodeId)
        return id ? canvasPoint(id, t.u, t.v) : null
    }
    if (t.kind === "node") {
        const id = nodeIdOf(t.nodeId)
        const el = id ? magerie.findElementByTestId(`node-${id}`) : null
        return el ? testIdPoint(el.getScreenRect(), t) : null
    }
    if (t.kind === "testId") {
        const testId = testIdOf(t)
        const el = testId ? magerie.findElementByTestId(testId) : null
        if (!el) return null
        // Centre unless the step named a point inside the control; see
        // ./video/target.ts for why a drag WITHIN one control needs this.
        return testIdPoint(el.getScreenRect(), t)
    }
    const portNode = nodeIdOf(t.nodeId)
    if (!portNode) return null
    const el = magerie.findElementByTestId(`port-${portNode}-${t.portId}`)
    if (!el) return portFallback(t)
    const r = el.getScreenRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** Map normalized paint-area coords to a live screen point on a node. */
function canvasPoint(nodeId: string, u: number, v: number): { x: number; y: number } | null {
    const el = magerie.findElementByTestId(`node-${nodeId}`)
    if (!el) return null
    const r = el.getScreenRect()
    const ix = r.width * activeShot.paintInset
    const iy = r.height * activeShot.paintInset
    return {
        x: r.x + ix + (r.width - 2 * ix) * u,
        y: r.y + iy + (r.height - 2 * iy) * v,
    }
}

async function record(shot: Shot, api: RecorderApi): Promise<string> {
    // MAGERIE_RECORD_SECONDS truncates the take for fast iteration. Timings are
    // unchanged, so a short take is a real prefix of the full one.
    const override = parseFloat(magerie.getenv?.("MAGERIE_RECORD_SECONDS") || "")
    const duration = isFinite(override) && override > 0 ? override : shot.duration
    const total = Math.round(duration * shot.fps)
    const ctx: ShotCtx = { dispatch: api.dispatch, setCaption: api.setCaption }
    takeClockMs = 0

    // The seams that stop a take reading machine state (#672, #674, #675,
    // #676, #708). As with `paintClock` (#667), everything a frame depends on
    // comes from the shot, not the box it renders on.
    //
    //  1. NO PHYSICAL POINTER in a take. The live-pointer catch-up (#488)
    //     judges every sample against `livePointerPosition()`, which in a take
    //     is wherever the mouse was left: an injected sample walking away from
    //     it looked like backlog replay and was dropped (the ridge stopped at
    //     the mouse; back-to-back runs agreed only because nobody moved it).
    //  2. The take NAMES ITS OWN STROKES. `generateStrokeId()` seeds every
    //     per-dab random draw (scatter, jitter, random rotation, spacing
    //     jitter) and defaults to Date.now() + Math.random(), so a grain brush
    //     covered different pixels each run while a circle tip was exact.
    //  3. The MARCHING ANTS age on a 20 fps setInterval and count fires (#674):
    //     the fire count was part virtual clock, part render speed. The
    //     interval now runs on the take's clock (7. below).
    //  4. EVERY CSS TRANSITION advances on the wall clock (#676): the native
    //     AnimationController (`magerie.animateTiming`) ticks with real elapsed
    //     time on top of `advanceTime`'s delta, so a hover fade covered a
    //     different share of a frame per machine. The take pushes its own
    //     clock per frame, below.
    //  5. The TEXT CARET blinks on the raw wall clock (#675):
    //     `UpdateCursorBlink` read `std::chrono::high_resolution_clock`
    //     itself, so there was no JS seam and the fix is native. Its clock is
    //     an absolute phase, not a delta, so a frame rendered several times
    //     draws the same caret.
    //  6. A playing VIDEO SESSION free-ran on real time (AVPlayer's host clock,
    //     the Windows engine's steady_clock). `magerie.video.setPlaybackClockMs`
    //     drives every session from the take's clock, and each frame waits for
    //     its decoded frame (`settleVideoClock`: the engine decodes on its own
    //     thread).
    //  7. EVERY JS TIMER ran on virtual plus real time (#708): each App::Update
    //     ticks the queue by its wall delta, so a 200 ms status poll
    //     (useVideoPlaybackSession) moved the Monitor readout and the Timeline
    //     playhead between takes. `magerie.setTimerClockMs` runs the queue on
    //     the take's clock alone, installed here and advanced at step 6, where
    //     `advanceTime` was; rAF timestamps ride the same clock.
    //
    // All seven are restored in `finally` below, so a take cannot leave the
    // app's production behaviour switched off behind it.
    magerie.setTimerClockMs(0)
    // Everything on the board NOW is the shot's own; anything that appears
    // from here on is something the take made (./video/created.ts).
    createdNodes = new CreatedNodes(api.nodes())

    livePointerCatchup.setPointerSource(() => null)
    let strokeSeq = 0
    setStrokeIdSource(() => `take-${activeShot.name}-${++strokeSeq}`)

    const startedAt = Date.now()
    let prevT = -1
    let missed = 0
    let unresolved = 0
    const unresolvedNames = new Set<string>()

    // Tool the shot is holding, and when to load the next brush. Derived from
    // the shot's own steps; see brushWindows/brushArms above.
    const windows = brushWindows(shot)
    const arms = brushArms(shot)
    // Brushes taken off a Brush node at their arm, and any whose node did not
    // hold the category the step expected (./video/brushNode.ts).
    const armedFromNode: string[] = []
    const brushMismatches: string[] = []
    let toolNow: ToolMode = "select"

    // Cursor lives in screen space and persists between steps.
    let cursor = { ...shot.pointerHome }
    let stepStart: { x: number; y: number } | null = null
    let activeIdx = -1
    let isDown = false
    // One driver per paint step, built on first touch. Building it costs an
    // arc-length table over `path`, which must not happen per frame.
    const drivers = new Map<number, StrokeDriver>()
    // Characters already typed, per `type` step index (gap B).
    const typed = new Map<number, number>()
    // Paint steps whose final endpoint sample has already been injected.
    const endEmitted = new Set<number>()
    // Measurement, reported in the take line: what the ENGINE actually saw.
    // Per PAINT STEP, because a take's strokes are deliberately different from
    // each other (a flick must taper, a deliberate stroke must not), so a
    // single take-wide figure would average the thing being judged away.
    const strokeStats = { samples: 0, timed: 0 }
    let captured = 0
    // #669: frames whose pipeline had not converged when the cap ran out, and
    // the total extra App::Update passes the settle cost. Reported on the take
    // line - a take that could not settle must say so rather than ship a frozen
    // preview that looks deliberate.
    let unsettledFrames = 0
    let settleIterations = 0
    // Frames whose board-clock seek had not resolved when capture came.
    let boardSeekStalls = 0
    // Frames captured with a video session still waiting on its frame for the
    // take's clock, and the passes the video settle cost.
    let videoClockPasses = 0
    const videoStallFrames: number[] = []
    // Frames captured with an async view read (a filmstrip, a poster) still
    // out, the passes the read settle cost, and the read count the previous
    // frame's settle left off at.
    let videoReadPasses = 0
    const readStallFrames: number[] = []
    let readsDoneMark = magerie.video.readsDone()
    const perStroke = new Map<number, { peak: number; lift: number; n: number }>()

    for (let f = 0; f < total; f++) {
        const t = f / shot.fps
        // Painting reads THIS, not the wall clock (#667). Set before any
        // injection, so every sample in this frame is stamped at the frame's
        // own time rather than at whatever the machine was doing.
        takeClockMs = t * 1000
        // Every transition on the board ages on THIS too (#676). Pushed BEFORE the
        // frame's renders: App::Update advances animations by the difference
        // between successive pushes, so the settle pump's extra passes below
        // move nothing and the frame is the same however many times it is
        // rendered.
        magerie.setAnimationClockMs(takeClockMs)
        // And the caret in any focused field (#675). Unlike the animation
        // clock this is an ABSOLUTE phase rather than a delta, so the pump's
        // repeated renders of one frame draw the same caret rather than
        // advancing it.
        magerie.setCaretClockMs(takeClockMs)
        // And every video session's playback position. Like the caret this
        // is absolute: re-rendering a frame lands the same video frame.
        magerie.video.setPlaybackClockMs(takeClockMs)
        let isEventFrame = false
        // Pick up any node the previous frame's gestures made, so a step
        // pointing at `{ created: ... }` can resolve it this frame.
        createdNodes.observe(api.nodes())

        // 0. Tool + brush the shot holds at t. FIRST, so a wire drag starts on
        //    `select` before the press, and the ring is sized before the reach
        //    instead of at the first dab. A step whose brush comes from a Brush
        //    node resolves it here, off the live graph: the chip clicked is
        //    what the stroke paints, and a missed click shows as a
        //    BRUSH-MISMATCH, not an authored brush standing in.
        for (const a of arms) {
            if (!(a.at > prevT && a.at <= t)) continue
            if (a.fromBrushNode) {
                const armed = api.nodeBrush(a.fromBrushNode.nodeId, a.brush)
                armedFromNode.push(armedLabel(a.at, armed))
                const miss = armMismatch(a.at, a.fromBrushNode, armed)
                if (miss) brushMismatches.push(miss)
                api.setBrush(toolBrush(a.tool, armed ? armed.brush : a.brush))
            } else {
                api.setBrush(toolBrush(a.tool, a.brush))
            }
            isEventFrame = true
        }
        // The tool the shot has in hand: whichever paint window covers t, or
        // select. A paint step naming `tool` (heal, clone, eraser...) keeps it
        // here - forcing "brush" every frame is what used to yank an `H` back
        // one frame after the key pressed it.
        const openWindow = windows.find(w => t >= w.from && t < w.to)
        const wantTool: ToolMode = openWindow ? openWindow.tool : "select"
        if (wantTool !== toolNow) {
            api.setTool(wantTool)
            toolNow = wantTool
            flushAll()
            isEventFrame = true
        }

        // 1. Discrete events in (prevT, t]
        for (const e of shot.events) {
            if (e.at > prevT && e.at <= t) { e.run(ctx); isEventFrame = true }
        }

        // 2. Continuous tracks
        for (const tr of shot.tracks) {
            if (t >= tr.from && t <= tr.to) {
                const span = tr.to - tr.from
                tr.run(ctx, applyEase(tr.ease, span > 0 ? (t - tr.from) / span : 1))
            }
        }

        // 3. Pointer — resolve targets live, then drive REAL pointer events so
        //    hover, the live wire preview and drop validation are genuine.
        // Clicks are instantaneous, so they are fired by time rather than by
        // the active-step search below (which only matches durations).
        for (const st of shot.pointer) {
            if (st.kind !== "click") continue
            if (!(st.at > prevT && st.at <= t)) continue
            const at = resolve(st.target)
            if (!at) { unresolved++; unresolvedNames.add(targetName(st.target)); continue }
            cursor = at
            // The modifier rides the press AND the release (gap C): a handler
            // that reads `altKey` on pointerUp - a click that only commits on
            // release - would otherwise see a plain click.
            const opts = mouseOpts(st.mods)
            pointerSequence([{ type: "move", x: cursor.x, y: cursor.y, ...opts }])
            pointerSequence([{ type: "down", x: cursor.x, y: cursor.y, ...opts }])
            pointerSequence([{ type: "up", x: cursor.x, y: cursor.y, ...opts }], { flush: "none" })
            isEventFrame = true
        }

        // Double-clicks (gap E): both press-release pairs in this one frame.
        // See the step's doc in ./video/types.ts for why not across two.
        for (const st of shot.pointer) {
            if (st.kind !== "doubleClick") continue
            if (!(st.at > prevT && st.at <= t)) continue
            const at = resolve(st.target)
            if (!at) { unresolved++; unresolvedNames.add(targetName(st.target)); continue }
            cursor = at
            const opts = mouseOpts(st.mods)
            pointerSequence([{ type: "move", x: cursor.x, y: cursor.y, ...opts }])
            for (let k = 0; k < 2; k++) {
                pointerSequence([{ type: "down", x: cursor.x, y: cursor.y, ...opts }])
                pointerSequence([{ type: "up", x: cursor.x, y: cursor.y, ...opts }])
            }
            isEventFrame = true
        }

        // Keystrokes, fired by time like clicks. Down then up, in one frame:
        // every board shortcut acts on keydown, and holding a key across
        // frames would repeat rather than press once.
        for (const st of shot.pointer) {
            if (st.kind !== "key") continue
            if (!(st.at > prevT && st.at <= t)) continue
            if (st.focus) {
                magerie.setFocusByTestId(st.focus)
                flushAll()
            }
            const m = modifierMask(st.mods)
            const code = st.code ?? keyCode(st.key)
            magerie.injectKeyboardEvent("down", st.key, code, m)
            flushAll()
            magerie.injectKeyboardEvent("up", st.key, code, m)
            isEventFrame = true
        }

        // A paint step's span includes its `hold` (gap D): the pen stays down
        // and still until the hold is over, and only THEN does leaving the
        // step release it.
        const idx = shot.pointer.findIndex(p => p.kind !== "click" && p.kind !== "doubleClick" && p.kind !== "key" && t >= p.at && t < p.at + stepSpan(p))
        if (idx !== activeIdx) {
            // Leaving a drag without having released would wedge the drag
            // state, so close it out at the target before moving on.
            if (activeIdx >= 0 && isDown) {
                const prevStep = shot.pointer[activeIdx]
                let upMods: StepMods | undefined
                if (prevStep.kind === "drag") {
                    const end = resolve(prevStep.to)
                    if (end) cursor = end
                    upMods = prevStep.mods
                }
                pointerSequence([{ type: "up", x: cursor.x, y: cursor.y, ...mouseOpts(upMods) }], { flush: "none" })
                isDown = false
                isEventFrame = true
                // The tool is NOT reset here: step 0 owns it for the whole
                // take, so the brush stays in hand between strokes and the
                // ring does not flicker back to an arrow in every gap. It
                // still returns to `select` before the next drag or click,
                // which is what this used to be guarding.
            }
            stepStart = { ...cursor }
            activeIdx = idx
            // A `type` step that names a `focus` target takes it once, on
            // entry (gap B). Most surfaces focus themselves, so this is only
            // for the ones that do not.
            const entering = idx >= 0 ? shot.pointer[idx] : null
            if (entering?.kind === "type" && entering.focus) {
                magerie.setFocusByTestId(entering.focus)
                flushAll()
                isEventFrame = true
            }
        }

        if (idx >= 0 && shot.pointer[idx].kind === "paint") {
            const step = shot.pointer[idx] as Extract<typeof shot.pointer[number], { kind: "paint" }>
            // A paint step emits SEVERAL samples per rendered frame, each with
            // its own virtual timestamp, without advancing the clock. One
            // sample per frame is 60Hz against a real tablet's 120-240Hz, and
            // it starves both the 1-Euro filter and the velocity dynamics.
            // See ./video/human.ts for why this is the whole ballgame.
            let drv = drivers.get(idx)
            if (!drv) {
                drv = step.motion
                    ? strokeDriver(step.path, step.dur, step.motion, step.at)
                    : legacyDriver(step.path, step.dur, step.ease, applyEase)
                drivers.set(idx, drv)
            }
            // Holding (gap D): the path is done and the pen is still down. Emit
            // nothing - a still pen sends no motion - and let QuickShape's
            // per-frame tick measure the dwell on the take clock. The press
            // is not repeated either: `isDown` is already true.
            const holding = t - step.at >= step.dur
            const sub = holding ? 0 : step.motion ? (step.motion.subSamples ?? 4) : 1
            const frameDt = 1 / shot.fps
            const subDt = frameDt / sub
            let dropped = false
            for (let k = 0; k < sub; k++) {
                // Legacy samples exactly where the pre-human recorder did -
                // once per frame at the frame's own time, never at the step
                // end - so an A/B take compares motion models rather than
                // comparing one model against a changed sampling scheme.
                let tLocal = step.motion
                    ? (t - step.at) + (k + 1) * subDt
                    : (t - step.at)
                if (step.motion && tLocal > step.dur) {
                    if (endEmitted.has(idx)) break
                    endEmitted.add(idx)
                    // Land the authored endpoint exactly - but only if it is
                    // far enough from the previous sample to carry real
                    // velocity. A sliver sample (when `dur` is not a whole
                    // number of sub-intervals) injects a near-zero lift speed,
                    // and the engine's end-taper gate reads that as a pen that
                    // stopped dead: measured, it turned a 1.00 taper into 0.27
                    // on one flick and 0.00 on the squiggle.
                    if (step.dur - (tLocal - subDt) < subDt * 0.35) break
                    tLocal = step.dur
                }
                const smp = drv.at(tLocal)
                const paintId = nodeIdOf(step.node)
                const pos = paintId ? canvasPoint(paintId, smp.u, smp.v) : null
                if (!pos) { dropped = true; break }
                // Only pass a timestamp when the driver produced one. The
                // legacy driver deliberately does not, so an A/B take
                // reproduces the old Date.now() fallback exactly.
                const opts: { pressure: number; timestamp?: number } = { pressure: smp.pressure }
                if (isFinite(smp.timestamp)) { opts.timestamp = smp.timestamp; strokeStats.timed++ }
                if (!isDown) {
                    // Brush tool first, then press: pressed before the switch,
                    // it starts a selection drag. Step 0 has done it already
                    // (every paint step sits in a brush window); a no-op belt.
                    //
                    // The BRUSH is not re-armed here: re-applying it at the
                    // first dab would undo a `]` / `[` in between (getting-
                    // started's "`]` twice, one fatter stroke"). Step 0's arm
                    // cannot be missed: its window `a.at > prevT && a.at <= t`
                    // covers every frame boundary.
                    //
                    // The TOOL is the step's own: a heal or clone step pressed
                    // as a brush paints the blemish darker, and the take would
                    // report a stroke either way.
                    const wantPaintTool: ToolMode = step.tool ?? "brush"
                    if (toolNow !== wantPaintTool) { api.setTool(wantPaintTool); toolNow = wantPaintTool }
                    flushAll()
                    cursor = pos
                    pointerSequence([{ type: "down", x: cursor.x, y: cursor.y, ...opts }], { flush: "none" })
                    isDown = true
                    isEventFrame = true
                } else {
                    const dx = pos.x - cursor.x
                    const dy = pos.y - cursor.y
                    const spd = Math.hypot(dx, dy) / (frameDt / sub)
                    let st = perStroke.get(idx)
                    if (!st) { st = { peak: 0, lift: 0, n: 0 }; perStroke.set(idx, st) }
                    if (spd > st.peak) st.peak = spd
                    st.lift = spd
                    st.n++
                    cursor = pos
                    pointerSequence([{ type: "move", x: cursor.x, y: cursor.y, ...opts }], { flush: "none" })
                }
                strokeStats.samples++
            }
            if (dropped) { unresolved++; unresolvedNames.add(`canvas:${nodeRefName(step.node)}`) }
        } else if (idx >= 0 && shot.pointer[idx].kind === "type") {
            // Text entry paced across the step (gap B). `typedCount` is the
            // schedule; this emits whatever the previous frame had not, so a
            // frame spanning several characters still types them in order.
            const step = shot.pointer[idx] as Extract<typeof shot.pointer[number], { kind: "type" }>
            const u = applyEase(step.ease, (t - step.at) / step.dur)
            const want = typedCount(step.text.length, u)
            const sent = typed.get(idx) ?? 0
            if (want > sent) {
                magerie.injectType(step.text.slice(sent, want))
                typed.set(idx, want)
                isEventFrame = true
            }
        } else if (idx >= 0) {
            const step = shot.pointer[idx] as Exclude<typeof shot.pointer[number], { kind: "paint" } | { kind: "click" } | { kind: "doubleClick" } | { kind: "key" } | { kind: "type" }>
            const u = applyEase(step.ease, (t - step.at) / step.dur)
            const from = step.kind === "drag" ? (resolve(step.from) ?? stepStart!) : stepStart!
            const to = resolve(step.to)
            if (!to) { unresolved++; unresolvedNames.add(targetName(step.to)) }
            else {
                if (step.kind === "drag" && (offscreen(from) || offscreen(to))) offscreenEndpoints++
                // Held for the whole gesture (gap C), press through release,
                // because that is what the app sees from a hand on Shift+Alt.
                const opts = step.kind === "drag" ? mouseOpts(step.mods) : undefined
                if (step.kind === "drag" && !isDown) {
                    // Press ON the source port, so the production
                    // connection-drag path starts exactly as it would for a user.
                    cursor = from
                    pointerSequence([{ type: "down", x: cursor.x, y: cursor.y, ...opts }], { flush: "none" })
                    isDown = true
                    isEventFrame = true
                }
                cursor = { x: from.x + (to.x - from.x) * u, y: from.y + (to.y - from.y) * u }
                pointerSequence([{ type: "move", x: cursor.x, y: cursor.y, ...opts }], { flush: "none" })
            }
        }
        // The arrow stands down whenever the APP is drawing its brush ring,
        // which is every brush-like tool (NodeGraph's `isBrushLikeMode`), not
        // just "brush": a heal or spot take used to show the arrow AND the
        // ring. Read off the app's own tool, because a command can change it
        // mid-window (the retouch take: `J` after heal).
        api.setCursor({ x: cursor.x, y: cursor.y, down: isDown, brush: BRUSH_LIKE.has(api.appTool()) })

        // 4. Captions + the held end card
        const cap = shot.captions.find(c => t >= c.at && t < c.until)
        ctx.setCaption(cap ? cap.text : null)
        const cc = shot.closeCard
        api.setCard(cc && t >= cc.at ? { title: cc.title, sub: cc.sub, small: cc.small } : null)
        api.setPlaying((shot.playWindows ?? []).some(w => t >= w.from && t < w.to))

        // 5. Camera — frame the interpolated authored bounds
        const bridge = api.bridge()
        if (bridge) bridge.frameBounds(cameraBoxAt(shot, t))
        else missed++

        prevT = t

        // 5b. Board clock (gap F). One frame of SHOT time per frame while the
        //     title-bar transport is playing, so a Time node reads the same t
        //     at the same frame on every machine. Kicked off here and awaited
        //     after the settle below, because the seek's execute only
        //     progresses on the Pipeline::Tick that a forceRender runs.
        const boardSeek = api.advanceBoard(1 / shot.fps)
        if (boardSeek) isEventFrame = true

        // 6. Settle, advance the virtual clock by exactly one frame, capture.
        //    The timer push fires every JS timer that came due in this frame,
        //    here and only here (#708); real time moves none of them.
        flushAll()
        magerie.setTimerClockMs((f + 1) * 1000 / shot.fps)
        flushAll()
        await wallSleep(isEventFrame ? SETTLE_MS_EVENT : SETTLE_MS)
        magerie.forceRender()
        // The video frame for this frame's clock decodes off-thread and lands
        // on a later App::Update. Wait for it BEFORE the pipeline settle, so a
        // node reading a session texture executes on the landed frame. Zero
        // passes on a board with no sessions.
        const clock = await settleVideoClock(
            engineVideoClock,
            () => { flushAll(); magerie.forceRender() },
            async () => { await wallSleep(1) },
        )
        if (!clock.settled) videoStallFrames.push(f)
        videoClockPasses += clock.iterations
        // A take gets ONE Pipeline::Tick per forceRender, and one tick is one
        // scheduling decision plus at most one budget-bounded slice. Capturing
        // here records whatever that single decision happened to produce, which
        // on the wall clock is a coin toss: a tone-curve drag came out with ONE
        // distinct preview value across a whole second (#669). Pump until the
        // pipeline has nothing dirty and nothing in flight, THEN capture.
        const settle = settlePipeline(api.settleTarget(), () => {
            flushAll()
            magerie.forceRender()
        })
        if (!settle.settled) unsettledFrames++
        settleIterations += settle.iterations
        if (boardSeek) {
            // The seek's `finally` publishes the driven values the title-bar
            // readout and param bars show. Pump until it has run, bounded.
            let done = false
            void boardSeek.then(() => { done = true }, () => { done = true })
            for (let i = 0; i < 50 && !done; i++) {
                await wallSleep(1)
                flushAll()
                magerie.forceRender()
            }
            if (!done) boardSeekStalls++
            else { flushAll(); magerie.forceRender() }
        }
        // A clip pill's filmstrip, a Video node's poster and an audio clip's
        // peaks decode off-thread too and land on whichever App::Update follows
        // (#708: frame 157 showed the strip in one take and not the next).
        // Last before the capture, so a read any pump above issued counts:
        // wait for every read in flight, and give whatever landed one pump to
        // lay out. A read the final pump issues is waited on next frame.
        const reads = await settleVideoReads(
            magerie.video,
            readsDoneMark,
            () => { flushAll(); magerie.forceRender() },
            async () => { await wallSleep(1) },
        )
        readsDoneMark = reads.done
        if (!reads.settled) readStallFrames.push(f)
        videoReadPasses += reads.iterations
        // Previews publish on a 32 ms `setTimeout` (`schedulePlaybackFlush`),
        // due two frames after its execute at 60 fps on the take's clock
        // (#708), as on screen; nothing here waits for it.
        // captureScreenshot returns false rather than throwing when it cannot
        // write, most often because OUT_DIR (relative to the test process's
        // cwd, created by nothing) does not exist. Counted and reported: a take
        // that captured nothing must say so itself.
        if (magerie.captureScreenshot(`${OUT_DIR}/${shot.name}-${String(f).padStart(5, "0")}.png`)) captured++
    }

    // Release if the take ended mid-drag.
    if (isDown) magerie.injectPointerEvent("up", cursor.x, cursor.y)

    const secs = ((Date.now() - startedAt) / 1000).toFixed(1)
    // Stroke measurement. `peak`/`lift` are SCREEN px/sec of the injected
    // pointer; `diam` converts the lift into the brush-diameters/sec the
    // engine's end-taper gate is specified in (TAPER_END_GATE_REFERENCE_DIAM_
    // PER_SEC = 80 for a full taper). Approximate: it assumes the node's paint
    // area maps to the seeded canvas width, which is what `paintInset` is for.
    const seedSpec = shot.canvasSeed
    const canvasEl = seedSpec ? magerie.findElementByTestId(`node-${seedSpec.nodeId}`) : null
    const rectW = canvasEl ? canvasEl.getScreenRect().width * (1 - 2 * shot.paintInset) : 0
    const pxPerCanvasPx = rectW > 0 && seedSpec ? rectW / seedSpec.width : 1
    const diam = (px: number) => px / pxPerCanvasPx / (shot.brush.size * 2)
    // One entry per stroke: peak and lift speed in brush diameters/sec, and the
    // end-taper strength that lift produces (1.00 tapers to a point, 0.00 is
    // blunt; both are right for different strokes).
    //
    // The INTENDED figures, off the virtual frame clock. With `motion` set the
    // engine sees the same (every sample is timestamped: `timed` ==
    // `strokeSamples`); on the legacy path it runs on the wall clock and sees
    // them scaled by how slowly the take rendered.
    const strokeLine = `strokeSamples=${strokeStats.samples} timed=${strokeStats.timed} strokes[`
        + [...perStroke.entries()].map(([i, st]) => {
            const step = shot.pointer[i] as Extract<typeof shot.pointer[number], { kind: "paint" }>
            const feel = step.motion ? step.motion.feel : "legacy"
            return `${feel}@${step.at}s:n=${st.n},peak=${diam(st.peak).toFixed(1)},`
                + `lift=${diam(st.lift).toFixed(1)},taper=${Math.min(1, diam(st.lift) / 80).toFixed(2)}`
        }).join(" ") + `] `
    // What the pipeline mirror carried. A drop is not visible in the frames,
    // only in the numbers taken off the cached output, so it leads.
    const dropped = [...mirrorStats.declined.entries()].map(([t, n]) => `${t}x${n}`).join(",")
    const mirror = (dropped ? `MIRROR-DROPPED(${dropped}) ` : "") + `mirror[layerOps=${mirrorStats.layerOps}] `
    // #669: the settle is what keeps a downstream preview live in the frames.
    // An unsettled frame captured a pipeline that had not caught up, which is
    // exactly the freeze the settle exists to remove, so it leads like a drop.
    const settleLine = (unsettledFrames ? `SETTLE-SHORTFALL(${unsettledFrames} frames) ` : "")
        + `settle[passes=${settleIterations}] `
    // A stroke that took its brush from a node the step did not expect it to
    // hold painted a different brush from the one the clip claims, and every
    // other number stays green when it does, so it leads.
    const brushLine = (brushMismatches.length ? `BRUSH-MISMATCH(${brushMismatches.join("; ")}) ` : "")
        + (armedFromNode.length ? `nodeBrush[${armedFromNode.join(" ")}] ` : "")
    // What the take made, and where the board clock ended. A created-node
    // step that pointed at nothing shows as unresolved; this says what WAS
    // there to point at.
    const made = createdNodes.list()
    const madeLine = made.length ? `created[${made.map(n => `${n.type}:${n.id}`).join(" ")}] ` : ""
    const b = api.board()
    // A frame captured before its video frame landed shows the PREVIOUS one:
    // the clip lags the shot on camera, by an amount that depends on the
    // machine. It leads like a settle shortfall.
    // Named by frame, because the first one found was periodic in clock time
    // (exact 30fps boundaries on Mac), and the frame list is what shows it.
    const videoLine = (videoStallFrames.length
        ? `VIDEO-CLOCK-STALL(${videoStallFrames.length} frames: ${videoStallFrames.join(",")}) ` : "")
        + (videoClockPasses ? `videoClock[passes=${videoClockPasses}] ` : "")
        + (readStallFrames.length
            ? `VIDEO-READ-STALL(${readStallFrames.length} frames: ${readStallFrames.join(",")}) ` : "")
        + (videoReadPasses ? `videoReads[passes=${videoReadPasses}] ` : "")
    const boardLine = (boardSeekStalls ? `BOARD-SEEK-STALL(${boardSeekStalls} frames) ` : "")
        + (shot.titleBar ? `board[t=${b.time.toFixed(3)} playing=${b.playing}] ` : "")
    return brushLine + videoLine + boardLine + madeLine + mirror + settleLine + strokeLine + `frames=${total} captured=${captured}${captured === total ? "" : " CAPTURE-SHORTFALL(does build/video-out exist?)"} wall=${secs}s noBridge=${missed} `
        + `unresolvedTargets=${unresolved}[${[...unresolvedNames].join(",")}] portFallbacks=${portFallbacks} offscreenEndpoints=${offscreenEndpoints} `
        + `connectionsMade=${api.connectionCount()}`
}

// Registered ONLY in record mode. Deliberately not describeIf: this is an
// opt-in tool, not a capability-gated suite, and a skipped describeIf trips the
// #437 under-coverage guard (which exists to catch a whole GPU/FS category
// silently not running). Not registering keeps that signal meaningful.
if (RECORD) describe("video recorder", () => {
    // Two timeouts govern a record run, and both have killed a take mid-render:
    // this per-test one, and test.sh's process budget (MAGERIE_TEST_TIMEOUT).
    // A long render is healthy, not a hang: a 66 s take is ~4000 frames at
    // ~240 ms each, ~16 minutes. Default generously; MAGERIE_RECORD_TIMEOUT_MS
    // overrides.
    const RECORD_TIMEOUT_MS = parseInt(magerie.getenv?.("MAGERIE_RECORD_TIMEOUT_MS") || "", 10) || 3_600_000
    test("records the selected shot", { timeout: RECORD_TIMEOUT_MS }, async () => {
        const shotName = magerie.getenv?.("MAGERIE_SHOT") || DEFAULT_SHOT
        const shot = SHOTS[shotName]
        if (!shot) throw new Error(`Unknown MAGERIE_SHOT "${shotName}". Known: ${Object.keys(SHOTS).join(", ")}`)
        activeShot = shot

        magerie.setWindowSize(COMP_W, COMP_H)
        // The title bar's icons. Idempotent, and registered here rather than
        // relied on from some other file's module scope: a filtered bundle
        // may not carry that file.
        if (shot.titleBar) { registerUiIcons(); registerAppIcons() }

        // The take NAMES ITS OWN LAYERS (#673), and from here rather than in
        // record(): the canvas layer is created when the stage mounts. Its id
        // defaults to Date.now() + Math.random(), and hidden debug-state Text
        // prints it - an offscreen Text still packs its glyphs into the SHARED
        // atlas, so a different random suffix moved the caption's 's' to a
        // different atlas cell, and a glyph does not sample bit-identically at
        // every cell: 42 frames, two AA pixels on "cross flick". Restored in
        // the `finally` below with the other seams (a throw before that ends
        // the record run, which registers nothing else).
        let layerSeq = 0
        setLayerIdSource(() => `layer-take-${++layerSeq}`)

        // No operator's library in a take (gap G). Reset first: another suite
        // in the same bundle may already have loaded the real one.
        setUserLibraryDirOverride(NO_USER_LIBRARY)
        resetUserLibrarySingletons()

        // No operator's settings in a take (#689): every setting is take state
        // (QuickShape enable and dwell, grid, code font size, hide-other-nodes
        // while painting). The framework's per-run scratch store (never
        // ~/.magerie/settings.json) can still hold what an earlier suite in the
        // bundle wrote, so the take gets an empty store of its own. Restored to
        // the suite's scratch path in `finally`, never to "" (the PRODUCTION
        // file).
        const settingsStore = magerie.settings
        if (!settingsStore) throw new Error("magerie.settings not bound")
        settingsStore._setPathForTests(TAKE_SETTINGS)
        settingsStore.replace({})
        expect(Object.keys(settingsStore.getAll())).toEqual([])

        let api: RecorderApi | null = null
        mountTestHarness(
            <Stage
                initialGraph={shot.initialGraph}
                brush={shot.brush}
                designTool={shot.designTool ?? null}
                titleBar={shot.titleBar ?? false}
                onReady={a => { api = a }}
            />
        )
        flushAll()
        expect(api).not.toBe(null)

        // Build the opening state, then let it settle before frame 0.
        shot.setup({ dispatch: api!.dispatch, setCaption: api!.setCaption })
        for (let i = 0; i < 10; i++) { flushAll(); magerie.advanceTime(16); }
        await wallSleep(600)
        flushAll()

        // Seed the canvas: without an anchor texture the native session has
        // nothing to start a stroke from. WHITE unless the shot names a fill
        // (the series default is in ./video/defaults.ts; a glow clip opts into
        // CANVAS_DARK there). A clip that paints nothing declares no seed and
        // skips seeding, instead of reporting `seeded=false` with nothing wrong.
        const seed = shot.canvasSeed
        let seeded: boolean | "n/a" = "n/a"
        if (seed) {
            // A textured seed is built by the shot (`canvasSeed.texture`); a
            // builder that returned nothing seeds nothing and says so.
            const built = seed.texture ? seed.texture(seed.width, seed.height) : undefined
            seeded = built === null
                ? false
                : api!.seedCanvas(seed.nodeId, seed.width, seed.height, seed.rgba ?? CANVAS_WHITE, built)
            // Force a recomposite so the seeded pixels are ON SCREEN at frame 0.
            // Without this the node still displays its blank canvas and only
            // resolves to the seed on the first dab, which reads on camera as the
            // background flipping white to black the instant painting starts.
            api!.dispatch({
                // -1, NOT 1: the first real stroke sets paintVersion to 1, so a
                // seed bump of 1 collides with it. The pipeline then sees no change,
                // keeps its stale pre-paint cached output, and every downstream node
                // (Blur, Blend) renders black while the canvas itself looks correct
                // (the node preview reads the live native composite, not the cache).
                type: "paramChange", nodeId: seed.nodeId, paramKey: "paintVersion",
                value: -1, interim: false, transient: true,
            } as any)
            for (let i = 0; i < 8; i++) { flushAll(); magerie.advanceTime(16); }
            await wallSleep(400)
            flushAll()
        }
        // RED-FIRST probe. Before the fix this reports the painted layer at
        // meanA≈0 even though the node on screen looks white, which is the
        // whole point: the seed is a DISPLAY texture, not layer pixels.
        // A canvas the take has not made yet has nothing to probe.
        const probe = () => paintedRefs(shot).map(ref => {
            const id = createdNodes.resolve(ref)
            return `${nodeRefName(ref)}{${id ? api!.layerProbe(id) : "notCreated"}}`
        }).join(" ")
        const probeSeeded = probe()
        let report: string
        try {
            report = await record(shot, api!)
        } finally {
            // Hand the app's production behaviour back, even on a throw: these
            // are module singletons and a take must not leave the live-pointer
            // catch-up or the stroke-ID source switched off behind it (#672).
            livePointerCatchup.setPointerSource(null)
            setStrokeIdSource(null)
            setLayerIdSource(null)
            setUserLibraryDirOverride(null)
            resetUserLibrarySingletons()
            magerie.setAnimationClockMs(null)
            magerie.setCaretClockMs(null)
            magerie.setTimerClockMs(null)
            magerie.video.setPlaybackClockMs(null)
            settingsStore._setPathForTests(TEST_SETTINGS_PATH)
        }
        const probeFinal = probe()
        const patches = (shot.inspect ?? [])
            .map(p => `${p.name}=[${api!.samplePatch(p.nodeId, p.u, p.v)}]`).join(" ")
        const bOpts = brushSettingsToCanvasStrokeOpts(shot.brush)
        const brushTex = `shapePath=${shot.brush.shapeTexturePath ?? "none"} shapeTex=${bOpts.brushShapeTextureId ?? "UNRESOLVED"}`
            + ` grainPath=${shot.brush.grainTexturePath ?? "none"} grainTex=${bOpts.grainTextureId ?? "UNRESOLVED"}`
            + ` hardness=${bOpts.hardness}`

        // stderr is filtered by test.sh, so surface the report through a
        // deliberate assertion failure (the project idiom).
        // Downstream nodes must carry real image data, not a uniform (stale
        // pre-paint) cache. Reported rather than thrown so a take still lands
        // for inspection; the number makes the failure obvious.
        const variance = shot.verifyOutputs
            .map(id => `${id}=${api!.outputVariance(id)}`).join(" ")
        // Ink, per painted canvas (#667). This is the check that separates a
        // truncated take from a good one: every other number here stays green
        // when the strokes are wrong. A shortfall leads the report string, so
        // it cannot be skimmed past.
        const measured = new Map<string, InkExtent | null>()
        for (const ref of paintedRefs(shot)) {
            const id = createdNodes.resolve(ref)
            measured.set(nodeRefName(ref), id ? api!.inkExtent(id) : null)
        }
        const cut = parseFloat(magerie.getenv?.("MAGERIE_RECORD_SECONDS") || "")
        const partial = isFinite(cut) && cut > 0 && cut < shot.duration
        const verdicts = [...measured.entries()].map(([id, e]) => checkInk(shot, id, e, partial))
        const ink = inkReport(verdicts, measured)
        // Params the beats were supposed to land on. A click that resolved but
        // landed outside the composition changes nothing and says nothing.
        const params = paramReport(checkParams(shot, (n, k) => api!.paramOf(n, k)))
        expect(`seeded=${seeded} ${params}layerAfterSeed[${probeSeeded}] layerAfterTake[${probeFinal}] brush[${brushTex}] patches[${patches}] ${ink} ${report} colors[${variance}] shot=${shot.name}`).toBe("RECORD_REPORT")
    })
})
