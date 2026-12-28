// Wearing on the board (node-graph/mesh/meshHistory.ts): a Skeleton wire
// made or cut wears or unwears its Mesh node in the graph's own step, and
// each Skeleton step wears its wearers again in the same step, so one undo
// walks both. A joint deleted and undone gives the body its weights back;
// an empty Skeleton node first wired to a body rigged elsewhere takes the
// body's rig, clips and all. A wire that leaves a body's own clips behind,
// or is cut, says so on a card.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, withAppProviders, getText, expectElement, elementExists, installMockTimers, uninstallMockTimers } from "./framework"
import { NotificationProvider, NotificationArea, NOTIFICATION_EXIT_MS } from "../src/notifications"
import { SettingsProvider } from "../src/settings"
import { WearNotifier, wearNoticeId } from "../src/app"
import { createGraphNode, useGraphActions, meshStep } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { ActionLog } from "../src/actions"
import { meshForNode, skeletonForNode, releaseAllMeshes, parkMeshBytes, takeWearings } from "../src/mesh"

const RINGS = 9, SIDES = 8, HEIGHT = 1.6, RADIUS = 0.15
const SPINE = [
    { name: "root", at: [0, 0, 0] as [number, number, number] },
    { name: "spine", parent: "root", at: [0, 0.6, 0] as [number, number, number] },
    { name: "chest", parent: "spine", at: [0, 1.1, 0] as [number, number, number] },
    { name: "head", parent: "chest", at: [0, 1.45, 0] as [number, number, number] },
]

/** The body: a closed tube in place of the new node's cube, no step. */
function body(nodeId: string): string {
    const id = meshForNode(nodeId)!
    const rings: Array<Array<[number, number, number]>> = []
    for (let r = 0; r < RINGS; r++) {
        const ring: Array<[number, number, number]> = []
        for (let s = 0; s < SIDES; s++) {
            const a = (2 * Math.PI * s) / SIDES
            ring.push([RADIUS * Math.cos(a), (HEIGHT * r) / (RINGS - 1), RADIUS * Math.sin(a)])
        }
        rings.push(ring)
    }
    expect(magerie.mesh!.apply(id, { op: "clear" })).not.toBe(null)
    expect(magerie.mesh!.apply(id, { op: "loft", rings, caps: "both" })).not.toBe(null)
    magerie.mesh!.clearHistory(id)
    return id
}

function skeleton(nodeId: string, joints = SPINE): string {
    const id = skeletonForNode(nodeId)!
    if (joints.length) {
        magerie.mesh!.apply(id, { op: "skeleton", joints })
        magerie.mesh!.apply(id, { op: "clip", name: "Bend", fps: 30, rotations: { spine: [[0, 0, 0, 1], [0, 0, 0.25, 0.97]] } })
    }
    magerie.mesh!.clearHistory(id)
    return id
}

function heaviest(id: string): string[] {
    const names = (magerie.mesh!.info(id)!.skeleton ?? []).map(j => j.name)
    const a = magerie.mesh!.arrays(id)!
    if (!a.weights) return []
    const out: string[] = []
    for (let v = 0; v * 4 < a.weights.length; v++) {
        let best = -1, bestW = 0
        for (let k = 0; k < 4; k++) if (a.weights[v * 4 + k] > bestW) { bestW = a.weights[v * 4 + k]; best = a.joints![v * 4 + k] }
        out.push(best < 0 ? "" : names[best])
    }
    return out
}

const joints = (id: string) => (magerie.mesh!.info(id)!.skeleton ?? []).map(j => j.name)
const clips = (id: string) => (magerie.mesh!.info(id)!.clips ?? []).map(c => c.name)

interface Board { dispatch: (a: NodeGraphAction) => void; log: ActionLog }

function mountBoard(cards = false): Board {
    const graph: Graph = {
        nodes: [
            createGraphNode({ type: "mesh", id: "body", x: 0, y: 0, label: "Body" }),
            createGraphNode({ type: "skeleton", id: "skel", x: 300, y: 0, label: "Skeleton" }),
        ],
        connections: [],
    } as unknown as Graph
    const board: Partial<Board> = {}
    function Harness() {
        const { handleAction, actionLog } = useGraphActions(graph)
        board.dispatch = handleAction
        board.log = actionLog
        if (!cards) return null
        return (
            <View testID="harness-root" style={{ width: 1200, height: 760 }}>
                <NotificationArea />
                <WearNotifier />
            </View>
        )
    }
    mountTestHarness(cards ? withAppProviders(<SettingsProvider><NotificationProvider><Harness /></NotificationProvider></SettingsProvider>) : <Harness />)
    flushAll()
    return board as Board
}

function wire(b: Board): void {
    b.dispatch({ type: "addConnection", connection: { id: "wire-1", fromNodeId: "body", fromPortId: "out-mesh", toNodeId: "skel", toPortId: "in-mesh-1" } })
    flushAll()
}

describe("Wearing on the board", () => {
    afterEach(() => {
        takeWearings()
        releaseAllMeshes()
        uninstallMockTimers()
    })

    test("a body with clips of its own wired to a Skeleton without them: the card names each one left behind; undo brings them back", () => {
        const timers = installMockTimers()
        const settle = () => {
            flushAll()
            timers.fireUpTo(NOTIFICATION_EXIT_MS)
            flushAll()
            magerie.advanceTime(NOTIFICATION_EXIT_MS + 60)
            flushAll()
        }
        const b = mountBoard(true)
        const bodyId = body("body")
        magerie.mesh!.apply(bodyId, { op: "skeleton", joints: SPINE })
        for (const name of ["Wave", "Sit", "Dance"]) magerie.mesh!.apply(bodyId, { op: "clip", name, fps: 30, rotations: { chest: [[0, 0, 0, 1], [0, 0.2, 0, 0.98]] } })
        magerie.mesh!.clearHistory(bodyId)
        skeleton("skel")
        wire(b)
        settle()
        expect(clips(bodyId)).toEqual(["Bend"])
        const card = `notification-${wearNoticeId("body")}`
        expectElement(card).toBeVisible()
        expect(getText(`${card}-title`)).toBe("Body wears Skeleton")
        expect(getText(`${card}-body`)).toBe("3 clips are not on this Skeleton and were left behind: Wave, Sit, Dance. Undo brings them back.")
        expectElement(`${card}-body`).toMeetWCAG("AA")
        expectElement(`${card}-body`).toNotBeTruncated()
        expectElement(card).toBeInsideOf("harness-root")
        b.log.undo()
        flushAll()
        expect(clips(bodyId)).toEqual(["Wave", "Sit", "Dance"])
    })

    test("cutting the wire says the body keeps its rig and weights, the clips stay with the Skeleton; a wear with nothing lost says nothing", () => {
        const timers = installMockTimers()
        const settle = () => {
            flushAll()
            timers.fireUpTo(NOTIFICATION_EXIT_MS)
            flushAll()
            magerie.advanceTime(NOTIFICATION_EXIT_MS + 60)
            flushAll()
        }
        const b = mountBoard(true)
        const bodyId = body("body")
        skeleton("skel")
        wire(b)
        settle()
        const card = `notification-${wearNoticeId("body")}`
        // Liveness: the wear happened, and made no card.
        expect(magerie.mesh!.wornFrom(bodyId)).toBe("skel")
        expect(elementExists(card)).toBe(false)
        b.dispatch({ type: "removeConnections", connectionIds: ["wire-1"] })
        settle()
        expect(getText(`${card}-title`)).toBe("Unwired Body")
        expect(getText(`${card}-body`)).toBe("Unwired: keeps its joints and weights; clips stay with the Skeleton.")
    })

    test("a wire wears the body in the graph's step; one undo takes both back", () => {
        const b = mountBoard()
        const bodyId = body("body")
        skeleton("skel")
        expect(joints(bodyId)).toEqual([])
        wire(b)
        expect(magerie.mesh!.wornFrom(bodyId)).toBe("skel")
        expect(joints(bodyId)).toEqual(["root", "spine", "chest", "head"])
        expect(clips(bodyId)).toEqual(["Bend"])
        b.log.undo()
        flushAll()
        expect(magerie.mesh!.wornFrom(bodyId)).toBe("")
        expect(joints(bodyId)).toEqual([])
        b.log.redo()
        flushAll()
        expect(magerie.mesh!.wornFrom(bodyId)).toBe("skel")
    })

    test("a joint deleted on the skeleton moves the body's weights, names it; undo gives them back", () => {
        const b = mountBoard()
        const bodyId = body("body")
        const skelId = skeleton("skel")
        wire(b)
        const bound = meshStep(b.log, "body", [{ op: "bind" }])
        expect(bound.error).toBe(undefined)
        const had = heaviest(bodyId).filter(n => n === "chest").length
        expect(had > 0).toBe(true)
        takeWearings()
        const chestId = magerie.mesh!.info(skelId)!.skeleton!.find(j => j.name === "chest")!.id
        const cut = meshStep(b.log, "skel", [{ op: "removeJoints", joints: [chestId] }])
        expect(cut.error).toBe(undefined)
        // The body followed in the same step.
        expect(joints(bodyId)).toEqual(["root", "spine", "head"])
        expect(heaviest(bodyId)).not.toContain("chest")
        const worn = takeWearings()
        expect(worn.map(w => w.nodeId)).toEqual(["body"])
        expect(worn[0].outcome.lost!.find(l => l.joint === "chest")!.to).toBe("spine")
        // One undo: the skeleton and the body together.
        b.log.undo()
        flushAll()
        expect(joints(skelId)).toEqual(["root", "spine", "chest", "head"])
        expect(joints(bodyId)).toEqual(["root", "spine", "chest", "head"])
        expect(heaviest(bodyId).filter(n => n === "chest").length).toBe(had)
        // Redo walks both forward again.
        b.log.redo()
        flushAll()
        expect(joints(bodyId)).toEqual(["root", "spine", "head"])
    })

    test("a joint the Skeleton editor moved natively (made) wears the body again in that step", () => {
        const b = mountBoard()
        const bodyId = body("body")
        const skelId = skeleton("skel")
        wire(b)
        const headId = magerie.mesh!.info(skelId)!.skeleton!.find(j => j.name === "head")!.id
        const moved = magerie.mesh!.apply(skelId, { op: "moveJoints", joints: [headId], by: [0, 0.05, 0] })!
        meshStep(b.log, "skel", { made: moved.label })
        const head = (id: string) => magerie.mesh!.info(id)!.skeleton!.find(j => j.name === "head")!.at[1]
        expect(Math.abs(head(bodyId) - 1.5) < 1e-5).toBe(true)
        b.log.undo()
        flushAll()
        expect(Math.abs(head(skelId) - 1.45) < 1e-5).toBe(true)
        expect(Math.abs(head(bodyId) - 1.45) < 1e-5).toBe(true)
    })

    test("cutting the wire keeps the body's joints and weights; the clips stay on the skeleton", () => {
        const b = mountBoard()
        const bodyId = body("body")
        skeleton("skel")
        wire(b)
        meshStep(b.log, "body", [{ op: "bind" }])
        const before = heaviest(bodyId)
        b.dispatch({ type: "removeConnections", connectionIds: ["wire-1"] })
        flushAll()
        expect(magerie.mesh!.wornFrom(bodyId)).toBe("")
        expect(joints(bodyId)).toEqual(["root", "spine", "chest", "head"])
        expect(clips(bodyId)).toEqual([])
        expect(heaviest(bodyId)).toEqual(before)
        b.log.undo()
        flushAll()
        expect(magerie.mesh!.wornFrom(bodyId)).toBe("skel")
        expect(clips(bodyId)).toEqual(["Bend"])
    })

    test("a worn body opens with no clips of its own and wears its Skeleton node as it loads, with no step", () => {
        const b = mountBoard()
        const bodyId = body("body")
        const skelId = skeleton("skel")
        wire(b)
        meshStep(b.log, "body", [{ op: "bind" }])
        const bytes = magerie.mesh!.toBytes(bodyId)!
        const skelBytes = magerie.mesh!.toBytes(skelId)!
        const weights = heaviest(bodyId)
        releaseAllMeshes()
        parkMeshBytes("skel", () => skelBytes, "the Skeleton node")
        parkMeshBytes("body", () => bytes, "the Body node")
        const opened = meshForNode("body")!
        expect(magerie.mesh!.wornFrom(opened)).toBe("skel")
        expect(clips(opened)).toEqual(["Bend"])
        expect(heaviest(opened)).toEqual(weights)
        expect(magerie.mesh!.history(opened)!.undo).toBe(0)
    })

    test("an empty Skeleton node wired to a body rigged elsewhere takes its rig, clips and all", () => {
        const b = mountBoard()
        const bodyId = body("body")
        magerie.mesh!.apply(bodyId, { op: "skeleton", joints: SPINE })
        magerie.mesh!.apply(bodyId, { op: "bind" })
        magerie.mesh!.apply(bodyId, { op: "clip", name: "Wave", fps: 30, rotations: { chest: [[0, 0, 0, 1], [0, 0.2, 0, 0.98]] } })
        magerie.mesh!.clearHistory(bodyId)
        const own = heaviest(bodyId)
        const skelId = skeleton("skel", [])
        wire(b)
        expect(joints(skelId)).toEqual(["root", "spine", "chest", "head"])
        expect(clips(skelId)).toEqual(["Wave"])
        expect(magerie.mesh!.wornFrom(bodyId)).toBe("skel")
        expect(heaviest(bodyId)).toEqual(own)
        const worn = takeWearings()
        expect(worn[0].outcome.lost).toEqual([])
        expect(worn[0].outcome.droppedClips).toEqual([])
        // One undo: the skeleton empty again, the body its own.
        b.log.undo()
        flushAll()
        expect(joints(skelId)).toEqual([])
        expect(magerie.mesh!.wornFrom(bodyId)).toBe("")
        expect(clips(bodyId)).toEqual(["Wave"])
    })
})
