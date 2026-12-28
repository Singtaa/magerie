// Image-node flip / rotate undo across layers.
//
// The bug: "I couldn't undo a Flip Vertical action. It seems only the
// selected layer undoes; the other layers stay flipped." Flip runs once per
// layer, and each layer's `clonePixels` pushes its own native history entry,
// but the ActionLog action walked the native session's undo once per node, so
// one Cmd+Z restored one layer and the rest stayed flipped (and the native
// cursor drifted from the ActionLog's).
//
// Drives the real `usePainting` image-action chain on a two-layer image
// and reads every layer's pixels back after flip, undo and redo.

import { useMemo, useRef, useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import { describe, test, expect, mountTestHarness, click, flushAll } from "./framework"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

const NODE_ID = "flip-image"
const SIZE = 32
const LAYERS = ["L1", "L2", "L3"]

function makeLayer(id: string): Layer {
    return {
        id, name: id, visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

function makeNode(): GraphNode {
    return {
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        params: {
            canvasWidth: SIZE, canvasHeight: SIZE, layers: LAYERS.map(makeLayer),
            // The first layer is the selected one; the bug left the others flipped.
            activeLayerId: LAYERS[0],
        },
    } as unknown as GraphNode
}

let painting: UsePaintingResult | null = null
let actionLog: ActionLog | null = null

function FlipHarness({ op }: { op: "flipV" | "flipH" | "rotate90" }) {
    const latestNodesRef = useRef<GraphNode[]>([makeNode()])
    const latestConnectionsRef = useRef<Connection[]>([])
    const log = useMemo(() => new ActionLog(), [])
    actionLog = log
    painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld: (x: number, y: number) => ({ x, y }),
        handleParamChange: () => {},
        applyLayerSnapshot: () => {},
        actionLog: log,
    })
    const [, setTick] = useState(0)
    const bump = () => setTick(t => t + 1)
    return (
        <View>
            <Pressable testID="act" onPress={() => { painting!.handleImageAction(NODE_ID, { type: op }); bump() }}><Text>a</Text></Pressable>
            <Pressable testID="undo" onPress={() => { log.undo(); bump() }}><Text>u</Text></Pressable>
            <Pressable testID="redo" onPress={() => { log.redo(); bump() }}><Text>r</Text></Pressable>
        </View>
    )
}

// Every layer gets a red block in its top-left quadrant (outside the
// history), so flips and the rotate move it somewhere identifiable.
function seedLayers() {
    for (const id of LAYERS) painting!.getOrCreateBrushEngine(`${NODE_ID}:${id}`, undefined, SIZE, SIZE)
    const entry = painting!.nativeSessionsRef.current.get(NODE_ID)!
    const gpu = magerie.gpu!
    const red = gpu.createBlankTexture(SIZE / 2, SIZE / 2, 1, 0, 0, 1)
    for (const id of LAYERS) {
        const temp = magerie.canvas!.create(SIZE, SIZE)!
        const tempLayer = temp.addLayer()
        gpu.blitTexture(temp.layerTextureId(tempLayer), red, 0, 0, 0, 0, SIZE / 2, SIZE / 2, 0, 1)
        expect(magerie.canvas!.clonePixels(temp.id, tempLayer, entry.session.canvasId, entry.layerMap.get(id)!, false)).toBe(true)
        temp.release()
    }
    gpu.releaseTexture(red)
}

// Which quadrant of each layer holds the red block: "tl", "tr", "bl", "br".
function quadrants(): string[] {
    const entry = painting!.nativeSessionsRef.current.get(NODE_ID)!
    return LAYERS.map(id => {
        const px = magerie.gpu!.readbackTexture(entry.session.layerTextureId(entry.layerMap.get(id)!))!
        const redAt = (x: number, y: number) => px.data[(y * px.width + x) * 4] > 200 && px.data[(y * px.width + x) * 4 + 3] > 200
        const q = SIZE / 4, f = (SIZE * 3) / 4
        return redAt(q, q) ? "tl" : redAt(f, q) ? "tr" : redAt(q, f) ? "bl" : redAt(f, f) ? "br" : "none"
    })
}

function setup(op: "flipV" | "flipH" | "rotate90") {
    saveSettings(getDefaultSettings())
    mountTestHarness(<SettingsProvider><FlipHarness op={op} /></SettingsProvider>)
    seedLayers()
    flushAll()
    expect(quadrants()).toEqual(["tl", "tl", "tl"])
}

describe("image flip / rotate undo restores every layer", () => {
    const cases: Array<["flipV" | "flipH" | "rotate90", string]> = [
        ["flipV", "bl"],
        ["flipH", "tr"],
        ["rotate90", "tr"],
    ]
    for (const [op, moved] of cases) {
        test(`${op}: one undo puts every layer back, one redo flips them all again`, () => {
            setup(op)
            const session = painting!.nativeSessionsRef.current.get(NODE_ID)!.session
            const cursorBefore = session.historyCursor()

            click("act")
            flushAll()
            // Liveness: the op reached every layer, not just the selected one.
            expect(quadrants()).toEqual([moved, moved, moved])
            expect(actionLog!.getActions().length).toBe(1)

            click("undo")
            flushAll()
            expect(quadrants()).toEqual(["tl", "tl", "tl"])
            // The native history is back where it started, so the next
            // undo (a stroke before the flip) walks the right entry.
            expect(session.historyCursor()).toBe(cursorBefore)

            click("redo")
            flushAll()
            expect(quadrants()).toEqual([moved, moved, moved])
        })
    }
})
