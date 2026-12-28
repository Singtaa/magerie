// A caster throws a fireball at a target dummy at dusk: the cast test's
// scene as a document, built from any two bodies on disk (a rigged .glb or
// a .mmesh each). The person runs it on their own files; the repo's runs
// use made stand-ins. Nothing of the bodies is in the repo.
//
//   CAST_BODY=<caster> CAST_DUMMY=<dummy> ./make-fixture.sh cast-scene --out <folder>/
//
// The caster plays its Idle, a beat of ReadySpell (CAST_READY names another
// clip; a body without one idles through the beat) with the hand glow
// gathering, then Cast, then Idle again; the dummy Idle,
// then Hit at the impact, then Idle. The release is the Cast clip's
// "release" marker when it has one, else CAST_RELEASE (frames at the clip's
// fps, 4 by default). The hand glow hangs from CAST_SOCKET (socket.cast.L
// by default; any joint of the caster's rig). A clip the body lacks is
// left out and named on stderr. Optional: CAST_BODY_PICTURE and
// CAST_DUMMY_PICTURE, a PNG or JPEG for a .mmesh (a .glb brings its own).
//
// The board: a Mesh node each (Caster, Dummy, Ground) wired into one Scene
// node. A .glb comes in as a drop on the board brings it: the mesh, and each
// material slot's picture an Image node through a Material node into its
// slot (node-graph's glbPictureNodes). The ground's picture is a Noise
// through a Gradient Map. Double-click the Scene node, then play.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph, DocumentHandle } from "../document"
import { embedFileToHandle } from "../document"
import type { MeshOp, SceneOp, SceneWiredRow } from "../magerie"
import type { GraphNode, Connection } from "../graph-model"
import { meshForNode, meshMaterialPort, MESH_MAX_SLOTS } from "../mesh"
import { createGraphNode, readGlbFile, seedMeshFromGlb, glbPictureNodes } from "../node-graph"
import { sceneForNode, sceneObjectPort } from "../scene"
import { NativePipelineEngine } from "../pipeline"
import type { ExecutableNode } from "../pipeline"
import { getNodeRegistry } from "../nodes"
import { meshNodeBaker, sceneNodeBaker } from "../app"

/** The defaults of the cast, our stand-in's numbers. */
export const CAST_DEFAULTS = { socket: "socket.cast.L", release: 4, fps: 30, ready: "ReadySpell" } as const

/** The cast's timing in seconds: idle until `readyAt`, the wind-up for `ready`, then the Cast clip. */
export const CAST_TIMING = { readyAt: 0.4, ready: 0.5 } as const

/** The shot: 3/4 from behind the caster's shoulder, a little above eye height. */
export const CAST_CAMERA = { yaw: 145, pitch: 8, distance: 4.9, target: [0.35, 1.1, 1.8] as [number, number, number], fovY: 40 }

/** What the cast is built from: two bodies on disk. */
export interface CastFiles {
    body: string
    dummy: string
    bodyPicture?: string
    dummyPicture?: string
    socket?: string
    /** Frames after the Cast clip's start, at its fps. */
    release?: number
    /** Each role's clip by name, over the names the fixture looks for (CAST_ROLES). */
    ready?: string
    cast?: string
    idle?: string
    dummyIdle?: string
    dummyHit?: string
    /** A folder for the film: every frame through CAST_CAMERA as frame_NNN.png (960 x 540, 30 fps). */
    film?: string
}

/** What each role looks for when no name is set: these names in order, then
 *  the first clip (or joint) the pattern matches. Game exports name them
 *  this way; the run says on stderr which it took. */
export const CAST_ROLES = {
    cast: { names: ["Cast", "SpellCastDirected", "SpellCast", "CastSpell", "Attack"], match: /cast|spell|attack/i, not: /ready|channel|idle/i },
    idle: { names: ["Idle", "Stand", "IdleStand"], match: /idle|stand/i, not: /ready/i },
    ready: { names: ["ReadySpell", "ReadySpellDirected", "SpellReady"], match: /ready.*spell|spell.*ready/i, not: /^$/ },
    hit: { names: ["Hit", "HitReact", "GetHit", "Hurt"], match: /hit|hurt|damage/i, not: /^$/ },
    socket: { names: ["socket.cast.L", "socket_spell_hand_directed", "socket.spell.L"], match: /socket.*(cast|spell)|(cast|spell).*socket/i, not: /^$/ },
    // The dummy's joint the fireball strikes.
    chest: { names: ["chest", "upperchest", "Chest", "spine2", "spine_03", "spine_02"], match: /chest|spine[._:]?0?[23]$/i, not: /^$/ },
} as const

/** The name a role takes from `have`: the one set (which must exist), else the
 *  role's names in order, else the first its pattern matches; null for none. */
function pickRole(role: keyof typeof CAST_ROLES, have: string[], set: string | undefined): { name: string; how: string; first: boolean } | null {
    if (set) return have.includes(set) ? { name: set, how: "as set", first: false } : null
    const r = CAST_ROLES[role]
    const named = r.names.find(n => have.includes(n))
    if (named) return { name: named, how: "by name", first: named === r.names[0] }
    const matched = have.find(n => r.match.test(n) && !r.not.test(n))
    return matched ? { name: matched, how: "by pattern", first: false } : null
}

/** What a run built: the board to save, and for the log and the tests. */
export interface CastReport {
    graph: DocumentGraph
    notes: string[]
    dump: string
    /** The scene, and the last frame of the cast at its fps. */
    sceneId: string
    frames: number
    fps: number
}

function graphOf(): { graph: DocumentGraph; ids: { body: string; dummy: string; ground: string; scene: string } } {
    const g = new FixtureBuilder()
    const body = g.addNode({ type: "mesh", x: 0, y: 0, label: "Caster" })
    const dummy = g.addNode({ type: "mesh", x: 0, y: 700, label: "Dummy" })
    const ground = g.addNode({ type: "mesh", x: 0, y: 1400, label: "Ground" })
    // Dirt through dry grass, broad (few octaves): fine noise swims at a low camera.
    const noise = g.addNode({ type: "noise", x: -900, y: 1400, label: "Ground noise", params: { type: "perlin", scale: 4, octaves: 3, persistence: 0.45, seed: 11, tile: true, width: 512, height: 512 } as never })
    const ramp = g.addNode({ type: "gradientMap", x: -600, y: 1400, label: "Dirt ramp", params: { colors: [
        { position: 0, color: "#3d3022" },
        { position: 0.4, color: "#52432f" },
        { position: 0.7, color: "#665739" },
        { position: 1, color: "#7a6a47" },
    ] } as never })
    const groundMaterial = g.addNode({ type: "material", x: -300, y: 1400, label: "Ground material" })
    // Its preview framed as the film: from behind the caster's shoulder, both in frame.
    const scene = g.addNode({ type: "scene", x: 420, y: 500, label: "Cast", width: 640, height: 400, params: { objects: 4, camera: CAST_CAMERA } as never })
    g.connect(noise, "out-image", ramp, "in-image")
    g.connect(ramp, "out-image", groundMaterial, "in-albedo")
    g.connect(groundMaterial, "out-material", ground, "in-material")
    g.connect(body, "out-mesh", scene, sceneObjectPort(1))
    g.connect(dummy, "out-mesh", scene, sceneObjectPort(2))
    g.connect(ground, "out-mesh", scene, sceneObjectPort(3))
    return { graph: g.build(), ids: { body: body.id, dummy: dummy.id, ground: ground.id, scene: scene.id } }
}

function buildCastGraph(): DocumentGraph {
    return graphOf().graph
}

function readFile(path: string, what: string): ArrayBuffer {
    const r = magerie.fs.readFileBuffer(path)
    if (!r.ok) throw new Error(`${what}: cannot read ${path} (${r.error.message})`)
    return r.value
}

/** A picture file as an Image node through a Material node into the mesh's
 *  first slot (a .mmesh's picture, which no file carries). */
function pictureNodes(handle: DocumentHandle, meshNode: GraphNode, path: string): { nodes: GraphNode[]; connections: Connection[] } {
    const assetRef = embedFileToHandle(handle, path)
    if (!assetRef) throw new Error(`cannot embed the picture ${path}`)
    const image = createGraphNode({ type: "image", x: meshNode.x - 600, y: meshNode.y, label: `${meshNode.label} picture`, params: { assetRef } as never })
    const material = createGraphNode({ type: "material", x: meshNode.x - 300, y: meshNode.y, label: `${meshNode.label} material` })
    const wire = (from: GraphNode, out: string, to: GraphNode, input: string, n: number): Connection =>
        ({ id: `${meshNode.id}-picture-${n}`, fromNodeId: from.id, fromPortId: `${from.id}-${out}`, toNodeId: to.id, toPortId: `${to.id}-${input}` })
    return { nodes: [image, material], connections: [wire(image, "out-image", material, "in-albedo", 1), wire(material, "out-material", meshNode, "in-material", 2)] }
}

/** Loads a body file into its Mesh node, as a drop on the board does;
 *  the nodes its pictures add, and its slot count. */
function loadBody(handle: DocumentHandle, meshNode: GraphNode, path: string, picturePath: string | undefined, what: string, notes: string[]):
    { nodes: GraphNode[]; connections: Connection[]; materialSlots?: number; pictureSlots?: number[] } {
    if (/\.glb$/i.test(path)) {
        const file = readGlbFile(path)
        if (!file.ok) throw new Error(`${what}: cannot read ${path} (${file.error})`)
        const seeded = seedMeshFromGlb(meshNode.id, file.bytes)
        if (!seeded.ok) throw new Error(`${what}: ${path} did not import (${seeded.error})`)
        if (picturePath) return pictureNodes(handle, meshNode, picturePath)
        const made = glbPictureNodes(meshNode, file.bytes, { embedFile: p => embedFileToHandle(handle, p), readAsset: r => handle.readAsset(r) })
        if (!made || made.nodes.length === 0) notes.push(`the ${what.replace(/^the /, "")} has no picture`)
        for (const slot of made?.unreadable ?? []) notes.push(`${what}'s picture for ${slot} is not one the GPU reads`)
        for (const slot of made?.noRoom ?? []) notes.push(`${what}'s glow for ${slot} found no free slot`)
        if (!made) return { nodes: [], connections: [] }
        // The slots a picture reached: those a Material node wires into.
        const pictureSlots = made.connections.filter(c => c.toNodeId === meshNode.id).map(c => slotOfPort(c.toPortId))
        // The drop's action prefixes a wire's ports with their node's id; a saved board holds them so.
        const prefixed = (node: string, port: string) => port.startsWith(`${node}-`) ? port : `${node}-${port}`
        return { ...made, pictureSlots, connections: made.connections.map(c => ({ ...c, fromPortId: prefixed(c.fromNodeId, c.fromPortId), toPortId: prefixed(c.toNodeId, c.toPortId) })) }
    }
    const meshId = meshForNode(meshNode.id)
    if (!meshId || !magerie.mesh!.load(meshId, readFile(path, what))) {
        throw new Error(`${what}: ${path} is not a .glb or a .mmesh Magerie reads (${magerie.mesh!.lastError()})`)
    }
    magerie.mesh!.clearHistory(meshId)
    if (picturePath) return pictureNodes(handle, meshNode, picturePath)
    notes.push(`the ${what.replace(/^the /, "")} has no picture: set CAST_${what === "the caster" ? "BODY" : "DUMMY"}_PICTURE`)
    return { nodes: [], connections: [] }
}

/** Each slot's geometry as counts (shareable: no place is given): its
 *  triangles, how many have no area, how many lie back to back with a twin
 *  (the same corners wound the other way), its vertices with no weight,
 *  those whose faces' normals cancel (a welded vertex shared by faces facing
 *  opposite ways: its normal is nothing), and the
 *  vertices any clip's pose sends somewhere not finite or far off (over
 *  twice the body's height from where they rest), at each clip's middle. */
function slotGeometry(meshId: string): string {
    const engine = magerie.mesh!
    const info = engine.info(meshId), arrays = engine.arrays(meshId)
    if (!info || !arrays) return "unreadable"
    const slots = info.slots ?? []
    const slotOfPart = new Map((info.parts ?? []).map(p => [p.part, p.slot ?? 0]))
    const p = arrays.positions
    const height = info.bounds ? info.bounds.max[1] - info.bounds.min[1] : 2
    const facts = slots.map(() => ({ triangles: 0, flat: 0, twins: 0, verts: new Set<number>() }))
    // Each vertex's summed unit face normals and face count (a welded vertex
    // whose faces face opposite ways sums to nothing), and each triangle's
    // corners as a key, to find a twin wound the other way.
    const normalSum = new Float64Array(p.length), faceCount = new Uint32Array(p.length / 3)
    const wound = new Map<string, number>()
    for (let t = 0; t < arrays.triangleParts.length; t++) {
        const slot = slotOfPart.get(arrays.triangleParts[t]) ?? 0
        const fact = facts[slot] ?? facts[0]
        if (!fact) continue
        fact.triangles++
        const [a, b, c] = [arrays.triangles[3 * t], arrays.triangles[3 * t + 1], arrays.triangles[3 * t + 2]]
        fact.verts.add(a).add(b).add(c)
        const u = [0, 1, 2].map(k => p[3 * b + k] - p[3 * a + k]), v = [0, 1, 2].map(k => p[3 * c + k] - p[3 * a + k])
        const cross = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
        if (!(cross > 1e-12)) { fact.flat++; continue }
        const n = [(u[1] * v[2] - u[2] * v[1]) / cross, (u[2] * v[0] - u[0] * v[2]) / cross, (u[0] * v[1] - u[1] * v[0]) / cross]
        for (const k of [a, b, c]) { for (let j = 0; j < 3; j++) normalSum[3 * k + j] += n[j]; faceCount[k]++ }
        const lo = Math.min(a, b, c)
        const turn = lo === a ? [a, b, c] : lo === b ? [b, c, a] : [c, a, b]
        const back = `${turn[0]} ${turn[2]} ${turn[1]}`
        if (wound.has(back)) { fact.twins++; const was = wound.get(back)!; if (was > 1) wound.set(back, was - 1); else wound.delete(back) }
        else { const key = turn.join(" "); wound.set(key, (wound.get(key) ?? 0) + 1) }
    }
    const w = arrays.weights
    const posed = (info.clips ?? []).map(clip => ({ clip: clip.name, at: engine.posed(meshId, clip.name, clip.length / 2)?.positions ?? null }))
    return slots.map((slot, i) => {
        const fact = facts[i]
        let unweighted = 0, cancelled = 0
        const off = new Map<string, number>()
        for (const v of fact.verts) {
            if (faceCount[v] > 0 && Math.hypot(normalSum[3 * v], normalSum[3 * v + 1], normalSum[3 * v + 2]) < 0.1 * faceCount[v]) cancelled++
            if (w && w[4 * v] + w[4 * v + 1] + w[4 * v + 2] + w[4 * v + 3] <= 0) unweighted++
            for (const { clip, at } of posed) {
                if (!at) continue
                const d = Math.hypot(at[3 * v] - p[3 * v], at[3 * v + 1] - p[3 * v + 1], at[3 * v + 2] - p[3 * v + 2])
                if (!Number.isFinite(d) || d > 2 * height) off.set(clip, (off.get(clip) ?? 0) + 1)
            }
        }
        const posedText = off.size ? `, off in ${[...off].map(([c, n]) => `${c} ${n}`).join(" ")}` : ""
        return `${slot.name} ${fact.triangles} triangles, ${fact.flat} without area, ${fact.twins} back to back, ${fact.verts.size} vertices, ${unweighted} unweighted, ${cancelled} whose faces cancel${posedText}`
    }).join("; ")
}

/** A Mesh node's material port's slot (in-material is slot 0, in-material-N slot N-1). */
function slotOfPort(port: string): number {
    for (let slot = 0; slot < MESH_MAX_SLOTS; slot++) if (port.endsWith(meshMaterialPort(slot))) return slot
    return -1
}

/** The ground: 90 m across, flat where the two stand (within 4 m of the
 *  middle between them), rolling gently past it, and rising to low hills
 *  from 20 m out so the sky meets a silhouette. UVs every 12 m. */
function groundOps(middle: [number, number]): MeshOp {
    const SIZE = 90, N = 120, TILE = 12
    const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
    const verts: Array<[number, number, number]> = []
    const uvAt: Array<[number, number]> = []
    for (let j = 0; j <= N; j++) {
        for (let i = 0; i <= N; i++) {
            const x = -SIZE / 2 + (SIZE * i) / N, z = -SIZE / 2 + (SIZE * j) / N
            const d = Math.hypot(x - middle[0], z - middle[1])
            const roll = 0.22 * Math.sin(0.31 * x + 1.3) * Math.cos(0.27 * z) + 0.1 * Math.sin(0.83 * x + 0.6 * z) + 0.04 * Math.sin(2.1 * x - 1.7 * z)
            const a = Math.atan2(z - middle[1], x - middle[0])
            const hills = smooth(20, 42, d) * (1.4 + 1.1 * Math.sin(3 * a + 0.7) + 0.6 * Math.sin(7 * a + 2.1))
            verts.push([x, smooth(4, 9, d) * roll + hills, z])
            uvAt.push([x / TILE, z / TILE])
        }
    }
    const faces: number[][] = [], uvs: Array<Array<[number, number]>> = []
    for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
            const a = j * (N + 1) + i, b = a + 1, c = a + N + 2, d = a + N + 1
            faces.push([a, d, c, b])   // wound to face up (+y)
            uvs.push([uvAt[a]!, uvAt[d]!, uvAt[c]!, uvAt[b]!])
        }
    }
    return { op: "build", verts, faces, uvs, smooth: true }
}

/** Builds the cast into the document behind `handle`: the bodies into their
 *  Mesh nodes, the pictures as assets, the scene's objects, clips, keys,
 *  events, effects and light, then writes the meshes and the scene as a
 *  save does. The graph is the spec's (`build`), set on the handle after. */
export function buildCast(handle: DocumentHandle, files: CastFiles): CastReport {
    const { graph, ids } = graphOf()
    const notes: string[] = []
    const mesh = magerie.mesh!
    const node = (id: string) => graph.nodes.find(n => n.id === id)! as unknown as GraphNode
    const extra = [
        loadBody(handle, node(ids.body), files.body, files.bodyPicture, "the caster", notes),
        loadBody(handle, node(ids.dummy), files.dummy, files.dummyPicture, "the dummy", notes),
    ]
    const meshIds = { body: meshForNode(ids.body), dummy: meshForNode(ids.dummy), ground: meshForNode(ids.ground) }
    if (!meshIds.body || !meshIds.dummy || !meshIds.ground) throw new Error("no mesh engine")
    // Each body's slots as the file gave them: names, modes and colours, no geometry or picture (shareable).
    extra.forEach((e, i) => {
        const who = i === 0 ? "the caster" : "the dummy"
        const slots = mesh.info(i === 0 ? meshIds.body! : meshIds.dummy!)?.slots ?? []
        const pictured = new Set(e.pictureSlots ?? [])
        const round = (c: number) => Math.round(c * 100) / 100
        notes.push(`${who}'s slots: ${slots.map(s => `${s.name} (${[s.mode, pictured.has(s.slot) ? "picture" : `colour ${s.color.map(round).join(" ")}`, ...(s.mode === "alphaTest" ? [`cut ${round(s.cutoff)}`] : []), ...(s.twoSided ? ["two-sided"] : []), ...(s.unlit ? ["unlit"] : [])].join(", ")})`).join(", ")}`)
        notes.push(`${who}'s slot geometry: ${slotGeometry(i === 0 ? meshIds.body! : meshIds.dummy!)}`)
    })
    // A body of several slots shows a Material input each.
    extra.forEach((e, i) => {
        if (e.materialSlots) (node(i === 0 ? ids.body : ids.dummy).params as { materialSlots?: number }).materialSlots = e.materialSlots
    })
    const board: DocumentGraph = {
        nodes: [...graph.nodes, ...extra.flatMap(e => e.nodes as never[])],
        connections: [...graph.connections, ...extra.flatMap(e => e.connections)],
    }

    // The ground, made around the middle between the two.
    const target: [number, number, number] = [0, 0, 4]
    // A Mesh node starts as a cube; the build adds to what is there.
    if (!mesh.apply(meshIds.ground, { op: "clear" }) || !mesh.apply(meshIds.ground, groundOps([0, 2]))) throw new Error(`the ground: ${mesh.lastError()}`)

    const sceneId = sceneForNode(ids.scene)
    if (!sceneId) throw new Error("no scene engine")
    const rows: SceneWiredRow[] = [
        { port: sceneObjectPort(1), name: "Caster", mesh: mesh.snapshot(meshIds.body)!, albedos: [] },
        { port: sceneObjectPort(2), name: "Dummy", mesh: mesh.snapshot(meshIds.dummy)!, albedos: [] },
        { port: sceneObjectPort(3), name: "Ground", mesh: mesh.snapshot(meshIds.ground)!, albedos: [] },
    ]
    if (!magerie.scene!.setWired(sceneId, rows)) throw new Error(`the scene's objects: ${magerie.scene!.lastError()}`)
    for (const r of rows) mesh.release(r.mesh!)
    const apply = (op: SceneOp) => {
        const r = magerie.scene!.apply(sceneId, op)
        if (!r) throw new Error(`${JSON.stringify(op)}: ${magerie.scene!.lastError()}`)
        return r
    }

    // Times in frames at 30.
    const FPS = 30
    apply({ op: "time", fps: FPS })
    const f = (seconds: number) => Math.round(seconds * FPS * 1000) / 1000
    const clipsOf = (id: string) => mesh.info(id)?.clips ?? []
    const bodyClips = clipsOf(meshIds.body), dummyClips = clipsOf(meshIds.dummy)
    const bodyNames = bodyClips.map(c => c.name), dummyNames = dummyClips.map(c => c.name)
    // Said when it is not the role's first name (a body named our way stays quiet).
    const took = (who: string, role: string, p: { name: string; how: string; first: boolean } | null, setting: string) => {
        if (p && p.how !== "as set" && !p.first) notes.push(`${who}'s ${role}: ${p.name} (${p.how}; ${setting} names another)`)
        return p?.name
    }
    const unknown = (who: string, setting: string, value: string | undefined, have: string[]) => {
        if (value && !have.includes(value)) throw new Error(`${setting}=${value}: ${who} has no such clip (it has ${have.join(", ") || "none"})`)
    }
    unknown("the caster", "CAST_CLIP", files.cast, bodyNames)
    unknown("the caster", "CAST_IDLE", files.idle, bodyNames)
    unknown("the caster", "CAST_READY", files.ready, bodyNames)
    unknown("the dummy", "CAST_DUMMY_IDLE", files.dummyIdle, dummyNames)
    unknown("the dummy", "CAST_DUMMY_HIT", files.dummyHit, dummyNames)
    const castName = took("the caster", "cast", pickRole("cast", bodyNames, files.cast), "CAST_CLIP")
    const cast = bodyClips.find(c => c.name === castName)
    if (!cast) throw new Error(`the caster has no cast clip: set CAST_CLIP to one of ${bodyNames.join(", ") || "its clips (it has none)"}`)
    const idleName = took("the caster", "idle", pickRole("idle", bodyNames, files.idle), "CAST_IDLE")
    const idle = bodyClips.find(c => c.name === idleName)
    if (!idle) notes.push("the caster has no idle clip: it stands still before and after the cast (CAST_IDLE names one)")
    const readyName = took("the caster", "wind-up", pickRole("ready", bodyNames, files.ready), "CAST_READY")
    const ready = bodyClips.find(c => c.name === readyName)
    if (!ready) notes.push("the caster has no wind-up clip: it idles through the wind-up, the hand glow gathering (CAST_READY names one)")
    const releaseFrames = cast.markers.release ?? files.release ?? CAST_DEFAULTS.release
    const readyAt = CAST_TIMING.readyAt
    const castAt = readyAt + CAST_TIMING.ready
    const release = castAt + releaseFrames / cast.fps
    const travel = 0.26
    const hit = release + travel
    const end = Math.max(2.4, castAt + cast.length + 0.6)

    // The dummy stands on the ground facing the caster (turned about, its +z
    // toward the caster). The fireball strikes its chest joint when the rig
    // has one, else 60% of its height, on the front of its body (so the
    // body cannot hide the burst).
    const dummyInfo = mesh.info(meshIds.dummy)
    const dummyBounds = dummyInfo?.bounds
    const height = dummyBounds ? dummyBounds.max[1] - dummyBounds.min[1] : 1.8
    const front = target[2] - (dummyBounds ? Math.max(0, dummyBounds.max[2]) : 0.15) - 0.05
    const chestJoint = dummyInfo?.skeleton?.find(j => j.name === pickRole("chest", (dummyInfo.skeleton ?? []).map(k => k.name), undefined)?.name)
    const chest: [number, number, number] = chestJoint
        ? [target[0] - chestJoint.at[0], chestJoint.at[1], front]
        : [target[0], (dummyBounds ? dummyBounds.min[1] : 0) + 0.6 * height, front]
    if (!chestJoint) notes.push("the dummy has no chest joint: the fireball strikes 60% up its height")
    apply({ op: "set", field: "preset", value: "dusk" })
    // The key on the side the camera sees (CAST_CAMERA looks from behind the caster's left):
    // the sun from the caster's left, a little behind, so a raised arm faces it.
    apply({ op: "set", field: "sun.heading", value: 110 })
    // A little higher than dusk's 12 degrees: at 12 the ground took a fifth of
    // the sun, and a textured body's shaded side sat near black.
    apply({ op: "set", field: "sun.elevation", value: 20 })
    apply({ op: "set", object: "Caster", field: "position", value: [0, 0, 0] })
    apply({ op: "set", object: "Ground", field: "position", value: [0, 0, 0] })
    apply({ op: "set", object: "Dummy", field: "position", value: target })
    apply({ op: "set", object: "Dummy", field: "turn", value: 180 })

    // Clips and events.
    if (idle) apply({ op: "play", object: "Caster", clip: idle.name, at: 0, length: f(ready ? readyAt : castAt) })
    if (ready) apply({ op: "play", object: "Caster", clip: ready.name, at: f(readyAt), length: f(CAST_TIMING.ready), blendIn: 4 })
    const castBlock = apply({ op: "play", object: "Caster", clip: cast.name, at: f(castAt), blendIn: 3 })
    const castFrames = f(castBlock.length ?? cast.length)
    if (idle) apply({ op: "play", object: "Caster", clip: idle.name, at: f(castAt) + castFrames, length: Math.max(1, f(end) - f(castAt) - castFrames), blendIn: 6 })
    const dummyIdle = took("the dummy", "idle", pickRole("idle", dummyNames, files.dummyIdle), "CAST_DUMMY_IDLE")
    const dummyHit = dummyClips.find(c => c.name === took("the dummy", "hit", pickRole("hit", dummyNames, files.dummyHit), "CAST_DUMMY_HIT"))
    if (dummyIdle) apply({ op: "play", object: "Dummy", clip: dummyIdle, at: 0, length: f(hit) })
    else notes.push("the dummy has no idle clip (CAST_DUMMY_IDLE names one)")
    if (dummyHit) {
        const hitFrames = f(dummyHit.length)
        apply({ op: "play", object: "Dummy", clip: dummyHit.name, at: f(hit), length: hitFrames })
        if (dummyIdle) apply({ op: "play", object: "Dummy", clip: dummyIdle, at: f(hit) + hitFrames, length: Math.max(1, f(end) - f(hit) - hitFrames), blendIn: 4 })
    } else {
        // A made reaction: rocked back about its feet on the hit, then settled.
        notes.push("the dummy has no hit clip: it rocks back on the hit, made by turn keys (CAST_DUMMY_HIT names a clip)")
        const rock: Array<[number, number, "smooth" | "linear"]> = [[0, 0, "linear"], [3, -18, "smooth"], [11, 6, "smooth"], [18, -2, "smooth"], [24, 0, "linear"]]
        for (const [after, back, ease] of rock) apply({ op: "key", object: "Dummy", field: "turn", at: f(hit) + after, value: [back, 180, 0], ease })
    }
    apply({ op: "mark", name: "release", at: f(release) })
    apply({ op: "mark", name: "hit", at: f(hit) })

    // The hand glow on the cast socket: gathers through the wind-up, swells to the release, gone just after.
    const joints = mesh.info(meshIds.body)?.skeleton ?? []
    const socket = took("the caster", "hand socket", pickRole("socket", joints.map(j => j.name), files.socket), "CAST_SOCKET")
    if (!socket) {
        const near = joints.filter(j => /hand|socket|wrist/i.test(j.name)).map(j => j.name)
        throw new Error(`the caster has no joint ${files.socket ?? "for the hand socket"}: set CAST_SOCKET to one of ${near.join(", ") || "its joints"}`)
    }
    apply({ op: "add", type: "Effect", name: "Hand glow", effect: { kind: "glow", size: 0.3, core: [1, 0.9, 0.6], edge: [1, 0.42, 0.08, 0.8], light: 1.2, lightReach: 3 } })
    apply({ op: "parent", object: "Hand glow", hangsFrom: `Caster:${socket}` })
    apply({ op: "key", object: "Hand glow", field: "shown", at: 0, value: false })
    apply({ op: "key", object: "Hand glow", field: "shown", at: f(readyAt), value: true })
    apply({ op: "key", object: "Hand glow", field: "shown", at: f(release) + 2, value: false })
    apply({ op: "key", object: "Hand glow", field: "size", at: f(readyAt), value: 0.6, ease: "smooth" })
    apply({ op: "key", object: "Hand glow", field: "size", at: f(castAt), value: 1.1, ease: "smooth" })
    apply({ op: "key", object: "Hand glow", field: "size", at: "release", value: 1.6 })
    apply({ op: "key", object: "Hand glow", field: "size", at: f(release) + 2, value: 0.6 })

    // The fireball from the socket's place at the release to the chest.
    apply({ op: "time", at: "release" })
    const from = magerie.scene!.objects(sceneId)!.find(o => o.name === "Hand glow")!.world
    apply({ op: "add", type: "Effect", name: "Fireball", effect: { kind: "fireball", size: 0.34, trail: 0.16, core: [1, 0.9, 0.62], edge: [1, 0.4, 0.07, 0.9], light: 2.5, lightReach: 4 } })
    apply({ op: "key", object: "Fireball", field: "position", at: "release", value: from, ease: "smooth" })
    apply({ op: "key", object: "Fireball", field: "position", at: "hit", value: chest })
    apply({ op: "key", object: "Fireball", field: "shown", at: 0, value: false })
    apply({ op: "key", object: "Fireball", field: "shown", at: "release", value: true })
    apply({ op: "key", object: "Fireball", field: "shown", at: "hit", value: false })

    // The burst on the chest.
    apply({ op: "add", type: "Effect", name: "Hit burst", effect: { kind: "burst", size: 0.45, core: [1, 0.88, 0.55], edge: [1, 0.36, 0.05, 0.85], light: 3, lightReach: 5 }, at: chest })
    apply({ op: "key", object: "Hit burst", field: "shown", at: 0, value: false })
    apply({ op: "key", object: "Hit burst", field: "shown", at: "hit", value: true })
    apply({ op: "time", at: 0 })

    // Written as a save writes them.
    const bakeMesh = meshNodeBaker(handle)
    for (const id of [ids.body, ids.dummy, ids.ground]) bakeMesh(id)
    sceneNodeBaker(handle)(ids.scene)
    return { graph: board, notes, dump: magerie.scene!.dump(sceneId) ?? "", sceneId, frames: Math.round(f(end)), fps: FPS }
}

/** Runs `work` with the board's pipeline run, as the app runs it: each Image
 *  node's picture read from the document, through its Material node into its
 *  Mesh node's slot, the Scene node's objects then drawn in them. A fixture
 *  run executes no pipeline of its own, so without this the scene draws the
 *  plain surface. The pictures last until `work` is done. */
export async function withCastPictures<T>(handle: DocumentHandle, graph: DocumentGraph, work: () => T | Promise<T>): Promise<T> {
    const registry = getNodeRegistry()
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, { getDefinition: type => registry.get(type) })
    try {
        engine.setAssetReader(ref => handle.readAsset(ref))
        engine.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
        // A picture decodes off the main thread: a pass returns with its Image
        // node still at work and what it feeds dirty. Passes until all is clean,
        // as the app's pipeline runs one when each decode lands.
        const settled = () => {
            const state = engine.getState()
            return state.executingNodes.size === 0 && [...state.nodeStates.values()].every(n => n !== "dirty")
        }
        const deadline = Date.now() + 30000
        await engine.execute()
        while (!settled()) {
            if (Date.now() > deadline) throw new Error("the board's pictures did not load in 30 s")
            await new Promise<void>(done => setTimeout(done, 15))
            if (engine.getState().executingNodes.size === 0) await engine.execute()
        }
        const errors = [...engine.getState().errors]
        if (errors.length) throw new Error(`the board: ${errors.map(([id, msg]) => `${graph.nodes.find(n => n.id === id)?.label ?? id}: ${msg}`).join("; ")}`)
        return await work()
    } finally {
        engine.dispose()
    }
}

/** Every frame of the cast through the film's camera into `folder`, in its pictures. */
export async function filmCast(handle: DocumentHandle, report: CastReport, folder: string): Promise<void> {
    await withCastPictures(handle, report.graph, () => shoot(report.sceneId, folder, report.frames, report.fps))
}

function shoot(sceneId: string, folder: string, frames: number, fps: number): void {
    const made = magerie.fs.mkdir(folder, true)
    if (!made.ok) throw new Error(`CAST_FILM: ${made.error.message}`)
    for (let i = 0; i <= frames; i++) {
        magerie.scene!.setTime(sceneId, i / fps)
        const r = magerie.scene!.render(sceneId, { width: 960, height: 540, supersample: 2, camera: CAST_CAMERA })
        if (!r) throw new Error(`CAST_FILM frame ${i}: ${magerie.scene!.lastError()}`)
        const png = magerie.gpu!.encodeTextureToPng(r.textureId)
        magerie.gpu!.releaseTexture(r.textureId)
        if (!png) throw new Error(`CAST_FILM frame ${i}: cannot encode`)
        const w = magerie.fs.writeFileBuffer(magerie.fs.join(folder, `frame_${String(i).padStart(3, "0")}.png`), png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer)
        if (!w.ok) throw new Error(`CAST_FILM frame ${i}: ${w.error.message}`)
    }
    console.log(`[fixture cast-scene] film: ${frames + 1} frames at ${fps} fps in ${folder}`)
}

function filesFromEnv(): CastFiles {
    const env = (k: string) => magerie.getenv?.(k) || undefined
    const body = env("CAST_BODY"), dummy = env("CAST_DUMMY")
    if (!body || !dummy) throw new Error("set CAST_BODY and CAST_DUMMY to the two body files (.glb or .mmesh)")
    const release = env("CAST_RELEASE")
    return { body, dummy, bodyPicture: env("CAST_BODY_PICTURE"), dummyPicture: env("CAST_DUMMY_PICTURE"), socket: env("CAST_SOCKET"), release: release ? Number(release) : undefined,
        ready: env("CAST_READY"), cast: env("CAST_CLIP"), idle: env("CAST_IDLE"), dummyIdle: env("CAST_DUMMY_IDLE"), dummyHit: env("CAST_DUMMY_HIT"), film: env("CAST_FILM") }
}

export const castSceneSpec: FixtureSpec = {
    name: "Cast",
    description: "A caster throws a fireball at a target dummy at dusk, from CAST_BODY and CAST_DUMMY.",
    outputPath: "fixtures/cast-scene.mage",
    build: buildCastGraph,
    async embedAssets(handle: DocumentHandle): Promise<DocumentGraph> {
        const files = filesFromEnv()
        const report = buildCast(handle, files)
        for (const n of report.notes) console.log(`[fixture cast-scene] note: ${n}`)
        console.log(`[fixture cast-scene] the scene:\n${report.dump}`)
        if (files.film) await filmCast(handle, report, files.film)
        return report.graph
    },
}
