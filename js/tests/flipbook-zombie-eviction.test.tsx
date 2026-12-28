// Undo past the delete depth, with flipbooks in it (#820 item 3, item 6 P3).
//
// A deleted flipbook node parks its whole frame store for the undo. Since
// #820 item 6 P3 it is a paint-session directory entry, kept at the depth
// every deleted node shares (DELETED_NODE_UNDO_DEPTH, the pipeline's
// tombstone depth): before, flipbooks had a cap of their own (4), counted
// apart from Image nodes. Past the depth the oldest zombie goes, whatever its
// kind; a flipbook's goes as encoded frame bytes, so undoing that delete
// still brings each frame back, as an Image node's layers come back past the
// depth (#804).
//
// The frames encode off the main thread (#843): the delete that evicts runs
// no encode of its own, the store stays (evicting) until every frame's bytes
// land, and an undo in that window takes it back live. Both undos are
// pinned: during the encode, and once it has landed.
//
// Drives the real board (usePipeline + useGraphActions + NodeGraph, the App's
// setGraph follow): two flipbooks and enough Image nodes to fill the depth,
// each painted, deleted one by one (the older flipbook first, the newer
// last), every delete undone, each flipbook's frame compared with what it
// was.

import React, { useCallback, useEffect, useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, beforeEach, afterEach, wallSleep, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { paintStrokeOnNode } from "./node-graph-utils"
import { NodeGraph, useGraphActions, createGraphNode } from "../src/node-graph"
import type { Graph, ToolMode, GraphCommandBridge } from "../src/node-graph"
import { usePipeline, syncInstanceSharedState } from "../src/pipeline"
import { _setDeletedNodeUndoDepthForTests } from "../src/pipeline/testing"
import type { ExecutableNode } from "../src/pipeline/types"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { getFlipbookSessions, getFlipbookFrame, getFlipbookEntry, releaseAllFlipbookSessions } from "../src/canvas"

const emptyRegistry = new CommandRegistry<Record<string, never>>()
const board: {
    undo: (() => boolean) | null
    bridge: GraphCommandBridge | null
    setTool: ((t: ToolMode) => void) | null
} = { undo: null, bridge: null, setTool: null }

function GraphHarness({ initialGraph }: { initialGraph: Graph }) {
    const [tool, setTool] = React.useState<ToolMode>("brush")
    const pipe = usePipeline({ autoExecute: true, debounceMs: 0, sliceBudgetMs: 0 })
    const { graph, handleAction, undo, actionLog } = useGraphActions(useMemo(() => initialGraph, [initialGraph]))
    const readyRef = useRef(false)
    if (!readyRef.current) {
        readyRef.current = true
        const nodes = initialGraph.nodes as unknown as ExecutableNode[]
        pipe.setGraph(nodes, initialGraph.connections)
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
    }
    // The App's handleActionApplied: the pipeline follows the board's graph.
    useEffect(() => {
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }, [graph, pipe])
    board.undo = undo
    board.setTool = setTool
    const onRegisterPaintCanvas = useCallback((nodeId: string, textureId: string, stateKey?: string) => {
        pipe.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
    }, [pipe])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <NodeGraph
                            initialGraph={graph}
                            actionLog={actionLog}
                            toolMode={tool}
                            onAction={handleAction}
                            playbackStore={pipe.playbackStore}
                            getNodeInstanceState={pipe.getNodeInstanceState}
                            setNodeInstanceState={pipe.setNodeInstanceState}
                            onRegisterPaintCanvas={onRegisterPaintCanvas}
                            onBridgeReady={(b) => { board.bridge = b }}
                            initialViewport={{ x: 0, y: 0, scale: SCALE }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

/** The depth, lowered: paint-zombie-eviction passes the real one. */
const DEPTH = 3
/** One past it: the last delete evicts the first. */
const COUNT = DEPTH + 1
/** Deleted first and last; Image nodes in between. */
const OLD_FB = "fb-old"
const NEW_FB = "fb-new"
const id = (i: number) => i === 0 ? OLD_FB : i === COUNT - 1 ? NEW_FB : `img-z${i}`
const SCALE = 0.5

/** Seven to a row at half scale: default flipbooks (280 x 368) and Image
 *  nodes, all on screen. */
function grid(): Graph {
    const nodes = Array.from({ length: COUNT }, (_, i) =>
        createGraphNode({
            type: i === 0 || i === COUNT - 1 ? "flipbook" : "image",
            id: id(i), x: 20 + (i % 7) * 300, y: 20 + Math.floor(i / 7) * 420,
        }))
    return { nodes, connections: [], annotations: { strokes: [] } } as unknown as Graph
}

/** A node's active frame: its id, and its layer read back, with the digest
 *  (hashed natively) to compare by. */
interface Frame { frameId: string; digest: string; bytes: Uint8Array }

function activeFrame(nodeId: string): Frame {
    const frameId = getFlipbookSessions(nodeId)?.activeFrameId
    if (!frameId) return { frameId: "", digest: "none", bytes: new Uint8Array(0) }
    const entry = getFlipbookFrame(nodeId, frameId)
    const tex = entry?.session.layerTextureId(entry.layerId)
    const back = tex && magerie.gpu!.hasTexture(tex) ? magerie.gpu!.readbackTexture(tex) : null
    const digest = tex ? magerie._textureDigestForTests(tex)?.digest : undefined
    return back && digest ? { frameId, digest, bytes: back.data } : { frameId, digest: "none", bytes: new Uint8Array(0) }
}

/** Whether a stroke is on it: every seventh pixel, finer than the brush. */
function inked(bytes: Uint8Array): boolean {
    for (let k = 3; k < bytes.length; k += 28) if (bytes[k] !== 0) return true
    return false
}

/** "same", or how two readbacks differ: sizes, bytes off, the first. The
 *  digests decide; the bytes are walked only to say how they differ. */
function compareFrames(gotFrame: Frame, wantFrame: Frame): string {
    const got = gotFrame.bytes, want = wantFrame.bytes
    if (got.length !== want.length) return `differs: ${got.length} bytes, was ${want.length}`
    if (gotFrame.digest === wantFrame.digest) return "same"
    let off = 0
    let first = -1
    for (let k = 0; k < want.length; k++) {
        if (got[k] === want[k]) continue
        off++
        if (first < 0) first = k
    }
    if (off === 0) return "same"
    const px = first - (first % 4)
    return `differs: ${off} of ${want.length} bytes, first at ${first}: ` +
        `${got.slice(px, px + 4).join(",")} was ${want.slice(px, px + 4).join(",")}`
}

/** Every node painted, then deleted one by one, the older flipbook first.
 *  Returns what each flipbook's frame was, and the main-thread PNG encodes
 *  the evicting delete ran. */
function paintAndDeleteAll(): { before: Map<string, Frame>; oldestCanvas: string; syncEncodes: number } {
    mountTestHarness(<GraphHarness initialGraph={grid()} />)
    flushAll(); advanceFrames(3)
    // Every node painted: an Image node has a session to park only once
    // it has been painted.
    for (let i = 0; i < COUNT; i++) {
        paintStrokeOnNode(id(i), 40, 0, { steps: 6 })
        flushAll(); advanceFrames(2)
    }
    const flipbooks = [OLD_FB, NEW_FB]
    const before = new Map(flipbooks.map(n => [n, activeFrame(n)]))
    // The older flipbook's frame canvas, to see the eviction release it.
    const oldestCanvas = getFlipbookFrame(OLD_FB, before.get(OLD_FB)!.frameId)!.session.canvasId
    // Liveness: each flipbook has an active frame, and the stroke is on it.
    for (const n of flipbooks) {
        expect(`${n} ${before.get(n)!.frameId !== ""}`).toBe(`${n} true`)
        expect(`${n} inked ${inked(before.get(n)!.bytes)}`).toBe(`${n} inked true`)
    }

    board.setTool!("select")
    flushAll()
    const gpu = magerie.gpu!
    const encode = gpu.encodeTextureToPng
    let syncEncodes = 0
    for (let i = 0; i < COUNT; i++) {
        const r = magerie.findElementByTestId(`node-${id(i)}`)!.getScreenRect()
        pointerSequence([{ type: "down", x: r.x + 20, y: r.y + 6 }])
        pointerSequence([{ type: "up", x: r.x + 20, y: r.y + 6 }])
        if (i === COUNT - 1) gpu.encodeTextureToPng = (tex: string) => { syncEncodes++; return encode.call(gpu, tex) }
        try {
            board.bridge!.deleteSelected()
            flushAll()
        } finally {
            gpu.encodeTextureToPng = encode
        }
        expect(magerie.findElementByTestId(`node-${id(i)}`) == null).toBe(true)
        // Liveness: the depth is what this exercises. Parked through
        // delete DEPTH; the next evicts it.
        expect(`after delete ${i + 1}: ${getFlipbookEntry(OLD_FB)?.state}`)
            .toBe(`after delete ${i + 1}: ${i + 1 < COUNT ? "zombie" : "evicting"}`)
    }
    return { before, oldestCanvas, syncEncodes }
}

/** Undo every delete, then compare each flipbook's frame with what it was:
 *  within the depth first (the newer flipbook), then the evicted one. */
function undoAllAndCompare(before: Map<string, Frame>): void {
    for (let i = 0; i < COUNT; i++) {
        expect(board.undo!()).toBe(true)
        flushAll()
    }
    flushAll(); advanceFrames(3)
    for (const n of [NEW_FB, OLD_FB]) {
        expect(magerie.findElementByTestId(`node-${n}`) != null).toBe(true)
        const after = activeFrame(n)
        const was = before.get(n)!
        expect(`${n} frame ${after.frameId}`).toBe(`${n} frame ${was.frameId}`)
        expect(`${n} ${compareFrames(after, was)}`).toBe(`${n} same`)
    }
}

describe("undo past the delete depth, with flipbooks in it (#820 item 3, item 6 P3, #843)", () => {
    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        _setDeletedNodeUndoDepthForTests(DEPTH)
    })
    afterEach(() => _setDeletedNodeUndoDepthForTests(null))

    test("the evicting delete encodes nothing on the main thread; an undo during the encode brings each frame back", () => {
        const { before, oldestCanvas, syncEncodes } = paintAndDeleteAll()
        expect(syncEncodes).toBe(0)
        // Still evicting, its canvas alive, when the undos start: the race.
        expect(getFlipbookEntry(OLD_FB)?.state).toBe("evicting")
        expect(magerie.canvas!.list()).toContain(oldestCanvas)
        undoAllAndCompare(before)
    })

    test("an undo once the evicted flipbook's frames have landed brings each frame back", async () => {
        const { before, oldestCanvas } = paintAndDeleteAll()
        for (let i = 0; i < 500 && getFlipbookEntry(OLD_FB)?.state === "evicting"; i++) await wallSleep(10)
        // Landed: the store and its canvas are gone; only the bytes remain.
        expect(getFlipbookEntry(OLD_FB)).toBe(undefined)
        expect(magerie.canvas!.list()).not.toContain(oldestCanvas)
        undoAllAndCompare(before)
    })
})
