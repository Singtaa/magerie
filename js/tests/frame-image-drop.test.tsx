// An image dropped ONTO a Frame becomes a member element, not a board node
// (#541), by both routes: an image file from the OS (useGraphFileDrop) and an
// image node alt-dragged onto the Frame (useInstanceLifecycle, COPY). Both
// ask the Frame port's drops since #926 A10 step 7-2f; the member is fit to
// half the Frame's short side and centred on the drop.

import React from "react"
import { describe, test, expect, beforeEach, skip, missing, mountTestHarness, flushAll, advanceFrames, getElement, gesture, wallSleep } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { DocumentProvider } from "../src/context"
import { createDocument } from "../src/document"
import { createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import type { FrameImageElement, GraphNode } from "../src/graph-model"

const FRAME = { id: "vf1", x: 600, y: 100, w: 300, h: 200 }

function frameNode(): GraphNode {
    return {
        id: FRAME.id, type: "vectorFrame", x: FRAME.x, y: FRAME.y, width: FRAME.w, height: FRAME.h, label: "Frame",
        inputs: [], outputs: [], params: { width: FRAME.w, height: FRAME.h },
    } as unknown as GraphNode
}

type AddFrameImage = Extract<NodeGraphAction, { type: "addFrameImage" }>
const placed = (log: NodeGraphAction[]): FrameImageElement[] =>
    log.filter((a): a is AddFrameImage => a.type === "addFrameImage").map(a => a.element)

function centreOf(testId: string): { x: number; y: number } {
    const r = getElement(testId)!.getScreenRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** Fit to half the 300 x 200 Frame's short side (100), centred on its centre. */
function expectFit(el: FrameImageElement, w: number, h: number) {
    expect(el.frameId).toBe(FRAME.id)
    expect([el.width, el.height]).toEqual([w, h])
    expect(Math.abs(el.x + el.width / 2 - (FRAME.x + FRAME.w / 2)) <= 1.5).toBe(true)
    expect(Math.abs(el.y + el.height / 2 - (FRAME.y + FRAME.h / 2)) <= 1.5).toBe(true)
}

describe("an image dropped onto a Frame", () => {
    let log: NodeGraphAction[] = []
    beforeEach(() => { log = [] })

    test("an image file from the OS lands as a member, not a node", async () => {
        const gpu = magerie.gpu
        if (!gpu) return skip(missing("gpu-png-export"))
        const dir = magerie.fs.join(magerie.fs.tempDir, `frame-image-drop-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const png = magerie.fs.join(dir, "wide.png")
        const tex = gpu.createTextureFromRGBA(new Uint8Array(400 * 200 * 4).fill(200), 400, 200)
        const exported = gpu.exportTexture(tex, png, "png", 100)
        gpu.releaseTexture(tex)
        if (!exported) return skip(missing("gpu-png-export"))
        const created = createDocument(magerie.fs.join(dir, "board.mage"), "board")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const doc = created.value
        try {
            mountTestHarness(
                <DocumentProvider handle={doc}>
                    <NodeGraphWithProviders
                        initialGraph={{ nodes: [frameNode()], connections: [] }}
                        initialViewport={{ x: 0, y: 0, scale: 1 }}
                        onAction={(a: NodeGraphAction) => { log.push(a) }}
                    />
                </DocumentProvider>,
            )
            advanceFrames(3)
            const at = centreOf(`node-${FRAME.id}`)
            expect(magerie.injectFileDrop(null, [png], at)).toBe(true)
            flushAll()
            const start = Date.now()
            while (placed(log).length === 0 && Date.now() - start < 8000) { await wallSleep(5); flushAll() }
            const els = placed(log)
            expect(els.length).toBe(1)
            expectFit(els[0], 100, 50)
            expect(els[0].source.kind).toBe("asset")
            expect(log.some(a => a.type === "addNodes" || a.type === "addNode")).toBe(false)
        } finally {
            doc.close()
        }
    })

    test("an image node alt-dragged onto it is copied in as a member", () => {
        const img = createGraphNode({ type: "image", x: 100, y: 100, id: "img1", label: "Pic" })
        img.params = { ...img.params, canvasWidth: 400, canvasHeight: 200, assetRef: "assets/pic.png" }
        const graph: Graph = { nodes: [img, frameNode()], connections: [] }
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => { log.push(a) }} />)
        advanceFrames(2)
        const src = getElement("node-img1")!.getScreenRect()
        const to = centreOf(`node-${FRAME.id}`)
        gesture({ modifiers: magerie.Modifier.Alt }).down(src.x + src.width / 2, src.y + 4).moveTo(to.x, to.y, { steps: 5 }).up().run()
        const els = placed(log)
        expect(els.length).toBe(1)
        expectFit(els[0], 100, 50)
        expect(els[0].source).toEqual({ kind: "asset", assetRef: "assets/pic.png" })
        // COPY, not an instance.
        expect(log.some(a => a.type === "addNode")).toBe(false)
    })
})
