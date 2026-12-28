// The Bind row (docs/design/3d-rigging-plan.md step 3): right-click > Bind
// in the Skeleton editor gives every wearer weights against its joints, one
// undo step, and a card where the menu opened: what was bound, then its
// faults by name or that there are none. The 3D editor's rig rows bind the
// one mesh. A body rigged elsewhere wired to an empty Skeleton node lends
// it its rig as the board opens, so binding it starts from its own joints.
// The body shows behind the joints in a readable grey.

import React from "react"
import { describeIf, test, expect, afterEach, getText, elementExists, expectElement, auditLayout, pressKey, pixelAt, flushAll, mountTestHarness, doubleClick, primaryModifier } from "./framework"
import { registerUiIcons } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { meshForNode, releaseAllMeshes, skeletonForNode } from "../src/mesh"
import { MESH_VIEW, Host, host, settle, finishMotion, centre, openMenu, pickRow } from "./mesh-editor-harness"
import { buildDummy } from "./test-helpers/madeDummy"

function undoSteps(): number {
    return host.log!.getState().undoCount
}

/** The made dummy as Mesh node m1, wired to an empty Skeleton node s1. */
function mountDummy(): { body: string; skeleton: string } {
    const body = meshForNode("m1")!
    const scratch = magerie.mesh!.create()!
    buildDummy(scratch)
    magerie.mesh!.load(body, magerie.mesh!.toBytes(scratch)!)
    magerie.mesh!.release(scratch)
    const skeleton = skeletonForNode("s1")!
    const nodes = [
        createGraphNode({ type: "skeleton", x: 80, y: 80, id: "s1", label: "Rig" }),
        createGraphNode({ type: "mesh", x: 420, y: 80, id: "m1", label: "Dummy" }),
    ]
    const connections = [{ id: "c1", fromNodeId: "m1", fromPortId: "m1-out-mesh", toNodeId: "s1", toPortId: "s1-in-mesh-1" }]
    registerUiIcons()
    mountTestHarness(<Host initial={{ nodes, connections }} withBoard />)
    flushAll()
    return { body, skeleton }
}

const heaviestOf = (id: string, v: number): number => {
    const a = magerie.mesh!.arrays(id)!
    let best = -1, bestW = 0
    for (let k = 0; k < 4; k++) if (a.weights![v * 4 + k] > bestW) { bestW = a.weights![v * 4 + k]; best = a.joints![v * 4 + k] }
    return best
}

describeIf(MESH_VIEW, "the Bind row", () => {
    afterEach(() => {
        host.left = null
        releaseAllMeshes()
    })

    test("the board opens: the empty Skeleton node takes the dummy's own rig, no step", () => {
        const { body, skeleton } = mountDummy()
        expect((magerie.mesh!.info(skeleton)!.skeleton ?? []).map(j => j.name)).toEqual(["root", "spine", "chest", "head"])
        expect((magerie.mesh!.info(skeleton)!.clips ?? []).map(c => c.name)).toEqual(["Idle", "Hit"])
        expect(magerie.mesh!.wornFrom(body)).toBe("s1")
        expect(undoSteps()).toBe(0)
    })

    test("Skeleton editor > Bind: every wearer bound in one step, the card says what and names no fault; one undo takes it back", () => {
        const { body } = mountDummy()
        const before = magerie.mesh!.arrays(body)!.weights!.slice()
        doubleClick("node-s1")
        settle()
        finishMotion()
        const steps = undoSteps()
        const rows = openMenu(centre())
        expect(rows).toContain("Bind")
        pickRow("Bind")
        settle()
        // The body behind the joints reads as a light grey, not near black
        // (the dummy's base, below the card).
        const base = pixelAt(608, 640)
        expect((base.r + base.g + base.b) / 3).toBeGreaterThan(80)
        expect(undoSteps()).toBe(steps + 1)
        const vertices = magerie.mesh!.info(body)!.vertices
        expect(getText("mesh-editor-conform-title")).toBe("Bound Dummy")
        expect(getText("mesh-editor-conform-line-0")).toBe(`${String(vertices).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} vertices on 4 joints.`)
        expect(getText("mesh-editor-conform-line-1")).toBe("Every vertex has a joint and every joint has skin.")
        expectElement("mesh-editor-conform-report").toBeVisible()
        expectElement("mesh-editor-conform-line-1").toMeetWCAG("AA", "mesh-editor-conform-report")
        expectElement("mesh-editor-conform-line-1").toBeInsideOf("mesh-editor-conform-report")
        expect(auditLayout("mesh-editor-conform-report").filter(i => i.severity === "error")).toHaveLength(0)
        // New weights: the head's top on the chest or head, the base on root.
        const after = magerie.mesh!.arrays(body)!.weights!
        expect(Array.from(after).some((w, i) => Math.abs(w - before[i]) > 1e-4)).toBe(true)
        const positions = magerie.mesh!.arrays(body)!.positions
        let low = -1, high = -1
        for (let v = 0; v * 3 < positions.length; v++) {
            if (low < 0 || positions[v * 3 + 1] < positions[low * 3 + 1]) low = v
            if (high < 0 || positions[v * 3 + 1] > positions[high * 3 + 1]) high = v
        }
        expect(heaviestOf(body, low)).toBe(0)
        expect([2, 3]).toContain(heaviestOf(body, high))
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(Array.from(magerie.mesh!.arrays(body)!.weights!)).toEqual(Array.from(before))
    })

    test("the 3D editor's rig rows: Bind binds the one mesh, one step, the card titled by its name", () => {
        const { body } = mountDummy()
        doubleClick("node-m1")
        settle()
        finishMotion()
        const steps = undoSteps()
        const rows = openMenu(centre())
        expect(rows).toContain("Bind")
        pickRow("Bind")
        settle()
        expect(undoSteps()).toBe(steps + 1)
        expect(getText("mesh-editor-conform-title")).toBe("Bound Dummy")
        expect(elementExists("mesh-editor-conform-line-1")).toBe(true)
        expect(magerie.mesh!.history(body)!.undoLabel).toBe("Bind skin")
    })
})
