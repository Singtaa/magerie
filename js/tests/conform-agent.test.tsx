// Conform as agent work: a map proposed from a body's joint names, chains and
// places; the conform_skeleton tool's dry run that leaves the mesh alone; its
// answer in plain keys (the card, the faults by joint, the checks); a
// proposal written as a map file the agent corrects and passes back; the real
// run as one undo step.

import { describe, test, expect, afterEach, scratchFolder, removeScratchFolder } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"
import { ActionLog } from "../src/actions"
import { createGraphNode, meshStep } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { listSkeletonMaps, listSkeletonTemplates, meshForNode, parseSkeletonMap, releaseAllMeshes } from "../src/mesh"
import type { ConformAnswer } from "../src/mesh"
import type { MeshMapProposal, MeshOp } from "../src/magerie"
import { P, bodyOps } from "./made-body"

const humanoid = () => listSkeletonTemplates().find(t => t.id === "humanoid")!

const made: string[] = []
function body(name?: (mixamo: string) => string, extra: MeshOp[] = []): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    for (const op of [...bodyOps(name), ...extra]) if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
    return id
}

function propose(id: string): MeshMapProposal {
    const p = magerie.mesh!.proposeMap(id, { joints: humanoid().joints })
    if (!p) throw new Error(magerie.mesh!.lastError())
    return p
}

/** The template joints the shipped Mixamo map feeds from a joint this body
 *  has, and that joint (by its Mixamo name). */
function mixamoTruth(id: string): Record<string, string> {
    const map = listSkeletonMaps().find(m => m.id === "mixamo")!
    const names = new Set((magerie.mesh!.info(id)!.skeleton ?? []).map(j => j.name))
    const out: Record<string, string> = {}
    for (const [t, e] of Object.entries(map.joints)) {
        const bodyName = typeof e === "string" ? e : e && "at" in e && typeof e.at === "string" ? e.at : null
        if (bodyName && names.has(P + bodyName)) out[t] = bodyName
    }
    return out
}

/** A proposal's body joint for each template joint, as a name. */
function chosen(p: MeshMapProposal): Record<string, string> {
    return Object.fromEntries(p.matched.map(m => [m.template, m.body]))
}

const UE: Record<string, string> = {
    Hips: "pelvis", Spine: "spine_01", Spine1: "spine_02", Spine2: "spine_03", Neck: "neck_01", Head: "head", HeadTop_End: "head_end",
}
for (const [s, x] of [["Left", "l"], ["Right", "r"]] as const) {
    Object.assign(UE, {
        [`${s}Shoulder`]: `clavicle_${x}`, [`${s}Arm`]: `upperarm_${x}`, [`${s}ForeArm`]: `lowerarm_${x}`, [`${s}Hand`]: `hand_${x}`,
        [`${s}HandMiddle1`]: `middle_01_${x}`, [`${s}UpLeg`]: `thigh_${x}`, [`${s}Leg`]: `calf_${x}`, [`${s}Foot`]: `foot_${x}`, [`${s}ToeBase`]: `ball_${x}`,
    })
}

describe("conform: a proposed map", () => {
    afterEach(() => { for (const id of made.splice(0)) magerie.mesh!.release(id) })

    test("on Mixamo's names it proposes what the shipped Mixamo map says, every joint the body has", () => {
        const id = body()
        const p = propose(id)
        expect(p.prefix).toBe(P)
        expect(p.left).toBe("+x")
        const truth = mixamoTruth(id)
        expect(Object.keys(truth).length).toBe(14)
        const got = chosen(p)
        for (const [t, b] of Object.entries(truth)) expect(`${t}: ${got[t]}`).toBe(`${t}: ${P}${b}`)
        // The spine's middle joint is left out (its weight folds into spine), the tip joint too.
        expect(p.unused.map(u => u.joint).filter(j => !j.includes("Right"))).toEqual([`${P}Spine1`, `${P}HeadTop_End`])
        expect(p.matched.find(m => m.template === "chest.L")).toBe(undefined)
        expect(p.matched.find(m => m.template === "chest")!.by).toBe("chain")
        // Every name match lies near the template's place.
        for (const m of p.matched) expect(`${m.template} ${m.distance < 0.1}`).toBe(`${m.template} true`)
    })

    test("on Unreal's names (pelvis, spine_01, clavicle_l, upperarm_l, calf_l, ball_l) the same joints are found", () => {
        const id = body(n => UE[n] ?? n)
        const p = propose(id)
        expect(p.prefix).toBe("")
        const got = chosen(p)
        const truth = mixamoTruth(body())
        for (const [t, b] of Object.entries(truth)) expect(`${t}: ${got[t]}`).toBe(`${t}: ${UE[b]}`)
    })

    test("an arm of Bone.### names is found by place, its right twin by the mirrored place", () => {
        const bones: Record<string, string> = { LeftArm: "Bone.010", LeftForeArm: "Bone.011", LeftHand: "Bone.012", RightArm: "Bone.020", RightForeArm: "Bone.021", RightHand: "Bone.022" }
        const id = body(n => bones[n] ?? P + n)
        const p = propose(id)
        const got = chosen(p)
        expect([got["arm.L"], got["forearm.L"], got["hand.L"]]).toEqual(["Bone.010", "Bone.011", "Bone.012"])
        expect(p.matched.find(m => m.template === "arm.L")!.by).toBe("position")
        expect([got["arm.R"], got["forearm.R"], got["hand.R"]]).toEqual(["Bone.020", "Bone.021", "Bone.022"])
        expect(p.matched.find(m => m.template === "hand.R")!.by).toBe("mirror")
        expect(p.joints["arm.R"]).toBe("Bone.020")
    })

    test("a game's limb twists by number: Arm1Twist the arm's, Arm2Twist the forearm's, Leg1Twist the thigh's", () => {
        const ops = bodyOps()
        const skeleton = ops[0] as { op: "skeleton"; joints: Array<{ name: string; parent?: string; at: [number, number, number] }> }
        skeleton.joints.push(
            { name: `${P}Arm1TwistL`, parent: `${P}LeftArm`, at: [0.19, 1.34, 0] },
            { name: `${P}Arm2TwistL`, parent: `${P}LeftForeArm`, at: [0.29, 0.98, 0] },
            { name: `${P}Leg1TwistL`, parent: `${P}LeftUpLeg`, at: [0.1, 0.8, 0] },
        )
        const id = magerie.mesh!.create()!
        made.push(id)
        for (const op of ops) if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
        const got = chosen(propose(id))
        expect([got["arm.twist.L"], got["forearm.twist.L"], got["thigh.twist.L"]]).toEqual([`${P}Arm1TwistL`, `${P}Arm2TwistL`, `${P}Leg1TwistL`])
    })

    test("a socket goes by its own name: socket_hand_l to socket.hand.L, never by place", () => {
        const ops = bodyOps()
        const skeleton = ops[0] as { op: "skeleton"; joints: Array<{ name: string; parent?: string; at: [number, number, number] }> }
        skeleton.joints.push({ name: `${P}socket_hand_l`, parent: `${P}LeftHand`, at: [0.32, 0.88, 0.02] }, { name: `${P}socket_back`, parent: `${P}Spine2`, at: [0, 1.3, -0.15] },
            // A socket whose name holds a body part's word: still no chest.
            { name: `${P}socket_chest`, parent: `${P}Spine2`, at: [0, 1.32, 0.1] },
            // A helper chain off the chest, deeper than it: no chest either.
            { name: `${P}Spine2.01`, parent: `${P}Spine2`, at: [0, 1.32, 0.12] }, { name: `${P}Spine2.02`, parent: `${P}Spine2.01`, at: [0, 1.32, 0.16] })
        const id = magerie.mesh!.create()!
        made.push(id)
        for (const op of ops) if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
        const p = propose(id)
        const got = chosen(p)
        expect([got["socket.hand.L"], got["socket.back"]]).toEqual([`${P}socket_hand_l`, `${P}socket_back`])
        expect("socket.head" in got).toBe(false)
        expect(p.matched.find(m => m.template === "socket.hand.L")!.by).toBe("name")
        expect(got.chest).toBe(`${P}Spine2`)
        expect(p.joints["socket.hand.L"]).toEqual({ at: `${P}socket_hand_l`, weights: null })
    })

    test("a mesh with no skeleton is refused in words", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        expect(magerie.mesh!.proposeMap(id, { joints: humanoid().joints })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("proposeMap: the mesh has no skeleton")
    })
})

interface World {
    log: ActionLog
    conform: (args: Record<string, unknown>) => { isError?: boolean; text: string; data: ConformAnswer }
}

function world(): World {
    const graph: Graph = { nodes: [createGraphNode({ type: "mesh", x: 0, y: 0, id: "body", label: "Body" })], connections: [] }
    const log = new ActionLog()
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => { log.undo() },
        redo: () => { log.redo() },
        getCanUndo: () => log.getState().canUndo,
        getCanRedo: () => log.getState().canRedo,
        meshOps: (nodeId, ops) => meshStep(log, nodeId, ops),
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let n = 1
    return {
        log,
        conform: (args) => {
            const r = (server.handleMessage({ jsonrpc: "2.0", id: n++, method: "tools/call", params: { name: "conform_skeleton", arguments: args } } as JSONRPCRequest) as JSONRPCResponse).result as {
                isError?: boolean; content: Array<{ text: string }>; structuredContent?: ConformAnswer
            }
            return { isError: r.isError, text: r.content[0]?.text ?? "", data: r.structuredContent as ConformAnswer }
        },
    }
}

/** The node's mesh made the Mixamo body with a clip on the left arm. */
function loadBody(): string {
    const meshId = meshForNode("body")!
    const scratch = magerie.mesh!.create()!
    const s = Math.sin(Math.PI / 8), c = Math.cos(Math.PI / 8)
    for (const op of [...bodyOps(), { op: "clip", name: "Cast", fps: 2, markers: { release: 0.25 }, rotations: { [`${P}LeftArm`]: [[0, 0, 0, 1], [0, 0, s, c]] } } as MeshOp])
        if (!magerie.mesh!.apply(scratch, op)) throw new Error(magerie.mesh!.lastError())
    magerie.mesh!.load(meshId, magerie.mesh!.toBytes(scratch)!)
    magerie.mesh!.release(scratch)
    return meshId
}

describe("conform: the conform_skeleton tool", () => {
    afterEach(() => releaseAllMeshes())

    test("a dry run with no map proposes one, writes it as a map file, answers in plain keys and leaves the mesh as it was", () => {
        const dir = scratchFolder("conform-agent")
        try {
            const w = world()
            const meshId = loadBody()
            const hash = magerie.mesh!.info(meshId)!.hash
            const mapFile = magerie.fs.join(dir, "proposed.json")
            const r = w.conform({ nodeId: "body", dryRun: true, writeMap: mapFile })
            expect(r.isError).toBe(undefined)
            const a = r.data
            console.log(`dry run: ${JSON.stringify({ card: { ...a.card, lines: a.card!.lines.length }, faults: a.faults, checks: a.checks })}`)
            expect(a.dryRun).toBe(true)
            expect(a.undoSteps).toBe(0)
            expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
            expect(w.log.getState().undoCount).toBe(0)
            expect(a.proposal!.mapFile).toBe(mapFile)
            expect(a.proposal!.entries).toBeGreaterThan(13)
            // The file is a map file: it parses back.
            const read = parseSkeletonMap("proposed", magerie.fs.readFile(mapFile).ok ? (magerie.fs.readFile(mapFile) as { value: string }).value : "")
            expect("map" in read).toBe(true)
            expect(a.card!.jointsMapped).toBeGreaterThan(20)
            expect(a.card!.clipsCarried).toBe(1)
            expect(a.checks!.clipDrift.ok).toBe(true)
            expect(a.checks!.skinDrift.ok).toBe(true)
            expect(a.checks!.mirror.ok).toBe(true)
            expect(a.checks!.poseCheck!.poses.length).toBeGreaterThan(0)
            expect(a.from!["arm.L"]).toBe(`${P}LeftArm`)
            for (const f of a.faults!) expect(Array.isArray(f.joints) && typeof f.detail === "string").toBe(true)
        } finally {
            removeScratchFolder(dir)
        }
    })

    test("the map file, corrected and passed back, runs for real as one undo step; undo brings the body back", () => {
        const dir = scratchFolder("conform-agent")
        try {
            const w = world()
            const meshId = loadBody()
            const mapFile = magerie.fs.join(dir, "proposed.json")
            expect(w.conform({ nodeId: "body", dryRun: true, writeMap: mapFile }).isError).toBe(undefined)
            // The agent's correction: chest from Spine1, not Spine2.
            const text = (magerie.fs.readFile(mapFile) as { ok: true; value: string }).value
            const file = JSON.parse(text) as { joints: Record<string, unknown> }
            file.joints.chest = `${P}Spine1`
            expect(magerie.fs.writeFile(mapFile, JSON.stringify(file)).ok).toBe(true)
            const r = w.conform({ nodeId: "body", mapFile })
            expect(r.isError).toBe(undefined)
            expect(r.data.dryRun).toBe(false)
            expect(r.data.undoSteps).toBe(1)
            expect(r.data.from!.chest).toBe(`${P}Spine1`)
            expect(magerie.mesh!.info(meshId)!.skeleton!.length).toBe(78)
            expect(w.log.getState().undoCount).toBe(1)
            w.log.undo()
            expect(magerie.mesh!.info(meshId)!.skeleton!.length).toBe(25)
        } finally {
            removeScratchFolder(dir)
        }
    })

    test("writeMap replaces its own proposal on a second dry run, and refuses a JSON file of another kind", () => {
        const dir = scratchFolder("conform-agent")
        try {
            const w = world()
            loadBody()
            const mapFile = magerie.fs.join(dir, "proposed.json")
            expect(w.conform({ nodeId: "body", dryRun: true, writeMap: mapFile }).isError).toBe(undefined)
            const again = w.conform({ nodeId: "body", dryRun: true, writeMap: mapFile })
            expect(again.isError).toBe(undefined)
            expect(again.data.proposal!.mapFile).toBe(mapFile)
            const other = magerie.fs.join(dir, "other.json")
            expect(magerie.fs.writeFile(other, JSON.stringify({ settings: true })).ok).toBe(true)
            expect(w.conform({ nodeId: "body", dryRun: true, writeMap: other }).text).toBe("writeMap: A file with that name exists and is not a skeleton map. Choose a new name.")
        } finally {
            removeScratchFolder(dir)
        }
    })

    test("a socket that a parent's clip moves stays when keep names it outright, moved by the clip; a pattern alone drops it", () => {
        // The shape of a game's casting hand: an unweighted joint under the hand that
        // only clips move (translated), a socket under it with no weight or track.
        const w = world()
        const meshId = meshForNode("body")!
        const conformWith = (keep: string[]) => {
            const scratch = magerie.mesh!.create()!
            const ops = bodyOps()
            const skeleton = ops[0] as { op: "skeleton"; joints: Array<{ name: string; parent?: string; at: [number, number, number] }> }
            skeleton.joints.push({ name: `${P}CastHandL`, parent: `${P}LeftHand`, at: [0.31, 0.92, 0] }, { name: `${P}socket_cast`, parent: `${P}CastHandL`, at: [0.31, 0.92, 0] })
            const clip: MeshOp = { op: "clip", name: "Cast", fps: 2, translations: { [`${P}CastHandL`]: [[0, 0, 0], [0, 0, 0.1]] } }
            for (const op of [...ops, clip]) if (!magerie.mesh!.apply(scratch, op)) throw new Error(magerie.mesh!.lastError())
            magerie.mesh!.load(meshId, magerie.mesh!.toBytes(scratch)!)
            magerie.mesh!.release(scratch)
            const map = listSkeletonMaps().find(m => m.id === "mixamo")!
            const r = w.conform({ nodeId: "body", map: { joints: map.joints, prefix: map.prefix, keep } })
            expect(r.isError).toBe(undefined)
            const skeleton2 = magerie.mesh!.info(meshId)!.skeleton!
            const byId = new Map(skeleton2.map(j => [j.id, j.name]))
            return Object.fromEntries(skeleton2.map(j => [j.name, j.parentId != null ? byId.get(j.parentId) : null]))
        }
        const exact = conformWith(["CastHandL", "socket_cast"])
        expect([exact.CastHandL, exact.socket_cast]).toEqual(["hand.L", "CastHandL"])
        expect(magerie.mesh!.info(meshId)!.clips![0].translations).toContain("CastHandL")
        const pattern = conformWith(["Cast*"])
        expect([pattern.CastHandL, pattern.socket_cast]).toEqual(["hand.L", undefined])
    })

    test("a shipped map by id, a missing map and a node with no skeleton answer in words", () => {
        const w = world()
        loadBody()
        const shipped = w.conform({ nodeId: "body", map: "mixamo", dryRun: true })
        expect(shipped.isError).toBe(undefined)
        expect(shipped.data.proposal).toBe(undefined)
        expect(shipped.data.card!.jointsMapped).toBe(23)
        expect(w.conform({ nodeId: "body", map: "nope", dryRun: true }).text).toBe("No skeleton map nope: mixamo")
        releaseAllMeshes()
        expect(w.conform({ nodeId: "body", dryRun: true }).text).toBe("proposeMap: the mesh has no skeleton")
    })
})
