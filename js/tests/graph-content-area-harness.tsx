// GraphContentArea as App mounts it, for tests that need the app's wiring
// around the board rather than a bare NodeGraph: the tool settings, the
// design tool a paint tool switches off, and the brush-size and image-history
// commands under the app's command registry (#912).

import React, { useCallback, useMemo, useRef, useState } from "react"
import { View } from "magerie-react"
import { expect, flushAll, mountTestHarness } from "./framework"
import { GraphContentArea, boardCommandContext } from "../src/app/testing"
import type { GraphContentAreaProps } from "../src/app/testing"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { ContextMenuProvider } from "../src/components"
import { PlaybackStore } from "../src/pipeline"
import { selectedDesignToolFor } from "../src/app"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import { isBrushToolMode } from "../src/document"

const ref = <T,>(v: T): React.MutableRefObject<T> => ({ current: v })

type ActiveTool = GraphContentAreaProps["activeTool"]
type Bridge = Parameters<GraphContentAreaProps["onBridgeReady"]>[0]

export function GraphContentAreaBoard({ graph, activeTool = "brush", toolRef, onAction, playbackStore, initialActionBar, dispatchRef, appliedRef, undoRef, redoRef, toolDefaults, paintDoorRef, onActivateTool, onColorChange, onGraphReset, size, pipeline, onApplied, colorRef, secondBOpensPicker, uiHidden = false, boardBridgeRef }: {
    /** The board's graph at mount: a later one is a document switch's, not
     *  an edit. Edit through `dispatchRef`. */
    graph: Graph
    activeTool?: ActiveTool
    /** Set here to switch the tool, as the toolbar does. */
    toolRef?: React.MutableRefObject<((tool: ActiveTool) => void) | null>
    onAction?: (action: NodeGraphAction) => void
    playbackStore?: PlaybackStore
    /** The bar shows only with a filled slot. */
    initialActionBar?: GraphContentAreaProps["initialActionBar"]
    /** Set by the board: its own action dispatch, as the app's menus call it. */
    dispatchRef?: React.MutableRefObject<((action: NodeGraphAction) => void) | null>
    /** The board's graph after each action it applied. */
    appliedRef?: React.MutableRefObject<Graph | null>
    /** Set by the board: Cmd+Z / Shift+Cmd+Z as the app calls them. */
    undoRef?: React.MutableRefObject<(() => void) | null>
    redoRef?: React.MutableRefObject<(() => void) | null>
    /** The next shape's style and text defaults, held as App holds them. */
    toolDefaults?: Pick<GraphContentAreaProps, "vectorStyle" | "onVectorStyleChange" | "textToolDefaults" | "onTextToolDefaultsChange">
    /** Set by the board: Record Mode's door to what paints. */
    paintDoorRef?: GraphContentAreaProps["paintDoorRef"]
    /** The board's own tool and colour asks, as App's setters take them. */
    onActivateTool?: GraphContentAreaProps["onActivateTool"]
    onColorChange?: GraphContentAreaProps["onColorChange"]
    /** The graph the app resets to after an undo walk (App's: its graph
     *  mirror and the pipeline). */
    onGraphReset?: GraphContentAreaProps["onGraphReset"]
    /** The board's size, points: the test window's (1280 x 800) unless a
     *  test sizes the window otherwise. */
    size?: { w: number; h: number }
    /** The pipeline's side of the board, as App passes it (pipeline-board-
     *  harness.tsx): its instance state, tick and errors in place of the
     *  harness's own map. */
    pipeline?: Pick<GraphContentAreaProps, "getNodeInstanceState" | "setNodeInstanceState" | "suspendTick" | "resumeTick" | "nodeErrors">
    /** Each action the board applied with the graph after it, as App's
     *  handleActionApplied takes them. */
    onApplied?: (action: NodeGraphAction, graph: Graph) => void
    /** Set by the board: picks the current colour, as App's colour well
     *  does (App owns it; the board starts on red). */
    colorRef?: React.MutableRefObject<((hex: string) => void) | null>
    /** A second B toggles the Brushes picker, as App maps it; off, the
     *  brush stays. */
    secondBOpensPicker?: boolean
    /** Hide UI, as App holds it. */
    uiHidden?: boolean
    /** Set by the board: what an agent paints through (App's graphBridgeRef). */
    boardBridgeRef?: React.MutableRefObject<Bridge>
}) {
    const [tool, setTool] = useState(activeTool)
    if (toolRef) toolRef.current = setTool
    const toolNowRef = useRef(tool)
    toolNowRef.current = tool
    const [color, setColor] = useState("#ff0000") // eslint-disable-line magerie/no-raw-hex-colors -- the brush colour a test reads back: red
    if (colorRef) colorRef.current = setColor
    const toggleBrushPanelRef = useRef<(() => void) | null>(null)
    const secondBRef = useRef(secondBOpensPicker === true)
    secondBRef.current = secondBOpensPicker === true
    const ownBridgeRef = useRef<Bridge>(null)
    const bridgeRef = boardBridgeRef ?? ownBridgeRef
    const [registry] = useState(() => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        return r
    })
    const sizeUpRef = useRef<(() => void) | null>(null)
    const sizeDownRef = useRef<(() => void) | null>(null)
    const pickedColorRef = useRef<((hex: string) => void) | null>(null)
    // As App maps them: the commands call GraphContentArea's nudgeSize
    // through these refs, the board's commands its bridge.
    const getContext = useCallback((): AppCommandContext => ({
        ...boardCommandContext(bridgeRef.current),
        graphUndo: historyRefs.graphUndoRef.current ?? undefined,
        graphRedo: historyRefs.graphRedoRef.current ?? undefined,
        graphUndoState: historyRefs.graphUndoStateRef.current ?? undefined,
        hasAnyBrushPreset: true,
        brushSizeUp: () => sizeUpRef.current?.(),
        brushSizeDown: () => sizeDownRef.current?.(),
        // The tool keys, as App maps them. A second B toggles the Brushes
        // picker with secondBOpensPicker, else it keeps the brush.
        setToolSelect: () => setTool("pointer"),
        setToolBrush: () => {
            if (secondBRef.current && toolNowRef.current === "brush") toggleBrushPanelRef.current?.()
            else setTool("brush")
        },
        setToolErase: () => setTool("eraser"),
        setToolSmudge: () => setTool("smudge"),
        setToolClone: () => setTool("clone"),
        setToolHeal: () => setTool("heal"),
        setToolSpot: () => setTool("spot"),
        setToolPen: () => setTool("pen"),
        setToolLaser: () => setTool("laser"),
        setToolLasso: () => setTool("lasso"),
        setToolPath: () => setTool("path"),
        setToolRect: () => setTool("rect"),
        setToolEllipse: () => setTool("ellipse"),
        setToolPolygon: () => setTool("polygon"),
        setToolStar: () => setTool("star"),
        setToolPenPath: () => setTool("pen-path"),
        setToolLine: () => setTool("line"),
        setToolArrow: () => setTool("arrow"),
        setToolText: () => setTool("text"),
    }) as AppCommandContext, [])
    const instanceState = useMemo(() => new Map<string, unknown>(), [])
    // Stable, as App's are: GraphContentArea's cleanup clears them on a change.
    const [historyRefs] = useState((): Pick<GraphContentAreaProps, "graphUndoRef" | "graphRedoRef" | "graphUndoStateRef" | "markGraphSavedRef" | "historyLogRef" | "dispatchGraphActionRef"> => ({
        graphUndoRef: undoRef ?? ref(null), graphRedoRef: redoRef ?? ref(null), graphUndoStateRef: ref(null),
        markGraphSavedRef: ref(null), historyLogRef: ref(null), dispatchGraphActionRef: dispatchRef ?? ref(null),
    }))
    const onActionRef = useRef(onAction)
    onActionRef.current = onAction
    const asksRef = useRef({ onActivateTool, onColorChange, onGraphReset, onApplied })
    asksRef.current = { onActivateTool, onColorChange, onGraphReset, onApplied }
    const props = useMemo((): GraphContentAreaProps => ({
        documentKey: 1, documentSwitchKey: 1, graph, playbackStore: playbackStore ?? new PlaybackStore(), isPlaying: false,
        showBrushPanel: true, activeTool: tool, onActivateTool: (t) => asksRef.current.onActivateTool?.(t),
        currentColor: color, onColorChange: (c) => asksRef.current.onColorChange?.(c), penSize: 4,
        vectorStyle: { fill: "none", stroke: "#f5f5f5", strokeWidth: 2 }, // eslint-disable-line magerie/no-raw-hex-colors -- the app's vector ink default
        onVectorStyleChange: () => {},
        textToolDefaults: {} as GraphContentAreaProps["textToolDefaults"], onTextToolDefaultsChange: () => {},
        laserColor: "#ef4444", laserSize: 5, // eslint-disable-line magerie/no-raw-hex-colors -- the app's laser default
        uiHidden, onToggleUIHidden: () => {},
        selectedDesignTool: selectedDesignToolFor(tool), onDesignToolChange: () => {},
        onAction: (a) => onActionRef.current?.(a), onGraphReset: (g) => asksRef.current.onGraphReset?.(g),
        onActionApplied: (a, g) => {
            if (appliedRef) appliedRef.current = g
            asksRef.current.onApplied?.(a, g)
        },
        ...historyRefs,
        getHistoryLevel: () => [], goToHistoryLevel: () => true,
        onUndoRedoDirtySync: () => {},
        onBridgeReady: (b) => { bridgeRef.current = b },
        setNodeInstanceState: (nodeId, key, value) => { instanceState.set(`${nodeId}:${key}`, value) },
        getNodeInstanceState: <T,>(nodeId: string, key: string) => instanceState.get(`${nodeId}:${key}`) as T | undefined,
        suspendTick: () => {}, resumeTick: () => {}, isPlayingRef: ref(false),
        setToolModeRef: ref(null), toolModeReadRef: ref(isBrushToolMode(tool) ? tool : "select"), toggleBrushPanelRef,
        brushSizeUpRef: sizeUpRef, brushSizeDownRef: sizeDownRef, pickedColorRef, eyedropperRef: ref(null), colorDropApiRef: ref(null),
        onRequestExport: () => {}, onRequestCopyImage: () => {},
        lassoTransformActive: false, onLassoTransformToggle: () => {}, onLassoTransformCancel: () => {},
        onLassoTransformCommit: () => {}, getLassoTransformExitIntent: () => "cancel",
        onRequestFloatingPaste: () => {}, onLassoSelectionExistsChange: () => {}, lassoSelectionExists: false,
        initialActionBar, paintDoorRef,
        ...toolDefaults,
        ...pipeline,
    }), [paintDoorRef, graph, tool, color, playbackStore, instanceState, initialActionBar, appliedRef, historyRefs, toolDefaults, pipeline])
    return (
        <CommandProvider getContext={getContext} registry={registry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View style={{ width: size?.w ?? 1280, height: size?.h ?? 800 }}>
                            <GraphContentArea {...props} />
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true
const WM_MOUSEMOVE = 0x0200

/** The pointer over the board as the mouse moves it: on Windows a real
 *  WM_MOUSEMOVE, so the window's cursor resolution runs as it does for a
 *  person. */
export function hoverBoard(x: number, y: number): void {
    if (canSend) {
        const dpr = magerie.getDevicePixelRatio()
        expect(magerie._sendNativeMessageForTests(WM_MOUSEMOVE, 0, ((Math.round(y * dpr) & 0xFFFF) << 16) | (Math.round(x * dpr) & 0xFFFF))).toBe(true)
    } else {
        magerie.injectPointerEvent("move", x, y)
    }
    flushAll()
}

/** Unmount the board, then release the native graphs it filled (the suites
 *  that own them reset them, the runner does not). A later suite's NodeGraph
 *  checks wires against the root graph whenever it holds the drag's source
 *  node: an "img1" left by a board made mcp-ui-agent-gesture's port drop
 *  find no target. Suites mounting the board call it before and after each
 *  test. */
export function releaseBoard(): void {
    mountTestHarness(<View />)
    _resetRootGraphHandleForTests()
    _resetChildGraphsForTests()
}
