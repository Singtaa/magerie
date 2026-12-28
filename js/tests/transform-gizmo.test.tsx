// Transform gizmo (#508): direct manipulation over the Transform node's
// output preview.
//
// Pins:
//   1. The gizmo math (hit zones, rotation wrap, frame unrotation).
//   2. The overlay renders over the preview for transformGizmo-capable
//      nodes (chrome: box outline, corner handles, rotate knob).
//   3. Body/corner/knob drags write the mapped params through the normal
//      onChange (interim stream + final; translate writes both axes).
//   4. Wired (non-curve) translate params make the body drag inert.

import React from "react"
import {
    describe, test, expect, mountTestHarness, elementExists, getElement,
    pointerSequence, settle,
} from "./framework"
import { actionLog, type ActionLog, createMockContext } from "./test-helpers"
import { gizmoHitTest, wrapRotation, unrotate } from "../src/node-graph/controls"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"

// 1. Math

describe("transform gizmo math (#508)", () => {
    test("hit zones: knob above the box, corners, body (rectangular extents)", () => {
        // Non-square: the box is the image's contain rect, not a square.
        const halfX = 80
        const halfY = 40
        expect(gizmoHitTest(0, -halfY - 16, halfX, halfY)).toBe("rotate")
        expect(gizmoHitTest(halfX, halfY, halfX, halfY)).toBe("scale")
        expect(gizmoHitTest(-halfX + 2, -halfY - 3, halfX, halfY)).toBe("scale")
        // A square-box corner position is BODY on a wide box.
        expect(gizmoHitTest(halfY, halfY, halfX, halfY)).toBe("translate")
        expect(gizmoHitTest(0, 0, halfX, halfY)).toBe("translate")
        expect(gizmoHitTest(20, -20, halfX, halfY)).toBe("translate")
    })

    test("wrapRotation keeps the param range with 180 preferred over -180", () => {
        expect(wrapRotation(190)).toBe(-170)
        expect(wrapRotation(-190)).toBe(170)
        expect(wrapRotation(180)).toBe(180)
        expect(wrapRotation(-180)).toBe(180)
        expect(wrapRotation(45)).toBe(45)
    })

    test("unrotate inverts a rotated frame", () => {
        const p = unrotate(0, -10, 90)  // point above center, frame rotated 90deg
        expect(Math.abs(p.x - -10) < 1e-9).toBe(true)
        expect(Math.abs(p.y - 0) < 1e-9).toBe(true)
    })
})

// 2-4. Overlay in the node body

function mountTransform(connections: Graph["connections"] = [], extraNodes: Graph["nodes"] = []) {
    const node = createGraphNode({ type: "transform", x: 200, y: 100, id: "t1" })
    const graph: Graph = { nodes: [node, ...extraNodes], connections }
    const actions = actionLog<NodeGraphAction>()
    mountTestHarness(
        <NodeGraphWithProviders
            initialGraph={graph}
            onAction={actions.push}
        />,
    )
    return actions
}

function finals(actions: ActionLog<NodeGraphAction>, key: string) {
    return actions.ofType("paramChange").filter(a => a.paramKey === key && !a.interim)
}

describe("transform gizmo overlay (#508)", () => {
    test("renders over the preview with box, corner handles, rotate knob", async () => {
        mountTransform()
        await settle("elementExists('transform-gizmo-t1')", () => elementExists("transform-gizmo-t1"))
        expect(elementExists("transform-gizmo-box-t1")).toBe(true)
        expect(elementExists("transform-gizmo-corner-t1")).toBe(true)
        expect(elementExists("transform-gizmo-rotate-t1")).toBe(true)
    })

    test("body drag writes both translate params (interim + final)", async () => {
        const actions = mountTransform()
        await settle("elementExists('transform-gizmo-t1')", () => elementExists("transform-gizmo-t1"))
        const r = getElement("transform-gizmo-t1")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + r.width * 0.1, y: cy + r.height * 0.05 },
            { type: "move", x: cx + r.width * 0.2, y: cy + r.height * 0.1 },
            { type: "up", x: cx + r.width * 0.2, y: cy + r.height * 0.1 },
        ])
        const fx = finals(actions, "translateX")
        const fy = finals(actions, "translateY")
        expect(fx.length).toBe(1)
        expect(fy.length).toBe(1)
        expect((fx[0].value as number) > 0).toBe(true)
        expect((fy[0].value as number) > 0).toBe(true)
        expect(actions.ofType("paramChange").some(a => a.paramKey === "translateX" && a.interim)).toBe(true)
    })

    test("rotate-knob drag writes rotation", async () => {
        const actions = mountTransform()
        await settle("elementExists('transform-gizmo-rotate-t1')", () => elementExists("transform-gizmo-rotate-t1"))
        const knob = getElement("transform-gizmo-rotate-t1")!.getScreenRect()
        const overlay = getElement("transform-gizmo-t1")!.getScreenRect()
        const cx = overlay.x + overlay.width / 2
        const cy = overlay.y + overlay.height / 2
        const kx = knob.x + knob.width / 2
        const ky = knob.y + knob.height / 2
        // Swing the knob a quarter turn clockwise around the center.
        pointerSequence([
            { type: "down", x: kx, y: ky },
            { type: "move", x: cx + (cy - ky) * 0.7, y: cy - (cy - ky) * 0.7 },
            { type: "move", x: cx + (cy - ky), y: cy },
            { type: "up", x: cx + (cy - ky), y: cy },
        ])
        const f = finals(actions, "rotation")
        expect(f.length).toBe(1)
        expect(Math.abs((f[0].value as number) - 90) <= 12).toBe(true)
    })

    test("corner drag writes scale", async () => {
        const actions = mountTransform()
        await settle("elementExists('transform-gizmo-corner-t1')", () => elementExists("transform-gizmo-corner-t1"))
        const corner = getElement("transform-gizmo-corner-t1")!.getScreenRect()
        const overlay = getElement("transform-gizmo-t1")!.getScreenRect()
        const cx = overlay.x + overlay.width / 2
        const cy = overlay.y + overlay.height / 2
        const kx = corner.x + corner.width / 2
        const ky = corner.y + corner.height / 2
        // Pull the corner halfway toward the center: scale ~0.5.
        pointerSequence([
            { type: "down", x: kx, y: ky },
            { type: "move", x: (kx + cx) / 2, y: (ky + cy) / 2 },
            { type: "up", x: (kx + cx) / 2, y: (ky + cy) / 2 },
        ])
        const f = finals(actions, "scale")
        expect(f.length).toBe(1)
        expect(Math.abs((f[0].value as number) - 0.5) <= 0.12).toBe(true)
    })

    test("wired translate params make the body drag inert", async () => {
        const math = createGraphNode({ type: "math", x: 20, y: 100, id: "m1" })
        const actions = mountTransform(
            [{
                id: "w1",
                fromNodeId: "m1", fromPortId: "m1-out-result",
                toNodeId: "t1", toPortId: "t1-in-param-translateX",
            }],
            [math],
        )
        await settle("elementExists('transform-gizmo-t1')", () => elementExists("transform-gizmo-t1"))
        const r = getElement("transform-gizmo-t1")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 20, y: cy + 10 },
            { type: "up", x: cx + 20, y: cy + 10 },
        ])
        expect(finals(actions, "translateX").length).toBe(0)
        expect(finals(actions, "translateY").length).toBe(0)
    })
})

// 5. Non-square rotation is RIGID (#508 follow-up: user report "rotating a
// non-square image squishes it"). The kernel rotated in normalized UV space,
// which is anisotropic off-square; rotation now runs in aspect-corrected
// space on Metal + HLSL + the CPU fallback. A red column ~2.5px right of
// center on a 16x8 image must land ~2.5px from center after a 90-degree
// rotation - the old math landed it at ~1.25px (squished by the 2:1
// aspect). (A larger offset would rotate clean off the 8px-tall canvas.)

import { transformNode } from "../src/nodes/filters/transform"
import { createCPUImageHandle } from "../src/nodes/imageHandles"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { describeIf } from "./framework"
import type { ExecutionContext, GPUContext, NodeOutput, ImageHandle } from "../src/pipeline"

const W = 16
const H = 8

function wideRedColumnBytes(): Uint8Array {
    const bytes = new Uint8Array(W * H * 4)
    for (let i = 3; i < bytes.length; i += 4) bytes[i] = 255  // opaque black
    for (let y = 0; y < H; y++) {
        const x = W / 2 + 2  // pixel index 10: center offset 2.5px
        const i = (y * W + x) * 4
        bytes[i] = 255
    }
    return bytes
}

function redRowsOf(data: Uint8Array | Uint8ClampedArray): number[] {
    // Rows containing red along the CENTER COLUMN region after a 90-degree
    // rotation (the column becomes a row; probe the two center columns to
    // dodge half-pixel bilinear placement).
    const rows: number[] = []
    for (let y = 0; y < H; y++) {
        for (const x of [W / 2 - 1, W / 2]) {
            const i = (y * W + x) * 4
            if (data[i] > 120) { rows.push(y); break }
        }
    }
    return rows
}

function rigidCtx(inputs: Record<string, NodeOutput>, gpu?: GPUContext): ExecutionContext {
    return createMockContext({
        nodeId: "t1",
        getInput: (id: string) => inputs[id] ?? null,
        outputSize: { width: W, height: H },
        getState: () => undefined,
        setState: () => undefined,
        gpu,
    })
}

const ROTATE_90 = { translateX: 0, translateY: 0, scale: 1, rotation: 90, flipX: false, flipY: false }

describe("transform: non-square rotation is rigid (#508)", () => {
    test("CPU fallback: a 2.5px offset stays 2.5px after 90 degrees (not aspect-squished)", async () => {
        const handle = createCPUImageHandle("src", W, H)
        handle.data.set(wideRedColumnBytes())
        const outputs = await transformNode.execute(ROTATE_90, rigidCtx({ "in-image": { type: "image", handle } }))
        const out = outputs.find(o => o.portId === "out-image")
        expect(out?.output.type).toBe("image")
        if (out?.output.type !== "image" || out.output.handle.isGPU) throw new Error("transform produced no CPU image")
        const rows = redRowsOf(out.output.handle.data)
        expect(rows.length > 0).toBe(true)
        // Rigid: the red lands 4px from the center row (y ~0 or ~7), never at
        // the squished 2px (y 1-2 / 5-6 band).
        const distances = rows.map(y => Math.abs(y + 0.5 - H / 2))
        // Rigid: ~2.5px from center. Squished (old math): ~1.25px.
        expect(distances.some(d => d >= 2.2)).toBe(true)
        expect(distances.every(d => d >= 1.8)).toBe(true)
    })
})

describeIf(isGPUAvailable(), "transform kernel: non-square rotation is rigid (real GPU, #508)", () => {
    test("Metal kernel matches the rigid contract", () => {
        const gpu = createGPUContext()!
        const inputId = gpu.createTextureFromRGBA(wideRedColumnBytes(), W, H)
        const outId = gpu.applyTransform(inputId, 0, 0, 1, 90, false, false)
        expect(outId.length > 0).toBe(true)
        const rb = gpu.readbackTexture(outId)
        expect(rb).toBeTruthy()
        if (rb) {
            const rows = redRowsOf(rb.data)
            expect(rows.length > 0).toBe(true)
            const distances = rows.map(y => Math.abs(y + 0.5 - H / 2))
            expect(distances.some(d => d >= 2.2)).toBe(true)
            expect(distances.every(d => d >= 1.8)).toBe(true)
        }
        gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
    })
})
