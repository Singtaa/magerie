// picture of a Mesh node (docs/design/3d-mesh.md section 15): the mesh drawn
// by the preview's own pass (magerie.mesh.render) from a named view or a
// camera, as PNG. A read: the node's saved camera and the board do not change.
//
// The named views are the view cube's (src/core/mesh/MeshViewCube.cpp):
// orthographic, +Z towards the viewer for "front". "iso" is the framed
// three-quarter view a new node's preview shows.

import type { MeshCamera, MeshLight } from "../magerie-mesh"
import type { OwnedTexture } from "../magerie-handles"
import { meshForNode, isBuiltMesh } from "../mesh"
import { getNodeRegistry } from "../nodes"
import type { NodeOutput } from "../pipeline"

export const MESH_VIEWS = ["iso", "front", "back", "left", "right", "top", "bottom", "uv"] as const
type MeshViewName = typeof MESH_VIEWS[number]

const NAMED: Record<MeshViewName, Partial<MeshCamera>> = {
    iso: {},
    front: { yaw: 0, pitch: 0, ortho: true },
    back: { yaw: 180, pitch: 0, ortho: true },
    right: { yaw: 90, pitch: 0, ortho: true },
    left: { yaw: -90, pitch: 0, ortho: true },
    top: { yaw: 0, pitch: 90, ortho: true },
    bottom: { yaw: 0, pitch: -90, ortho: true },
    // The UV layout, not a place to look from: the mesh pass frames it.
    uv: {},
}

/** How the mesh is drawn, beside where from. */
export interface MeshPictureLook {
    /** Every edge as a line over the surface. */
    wire?: boolean
    /** The UV checker in place of the material's picture. */
    checker?: boolean
    /** The mesh posed at `time` seconds (default 0) of this clip of its rig. */
    clip?: string
    time?: number
    /** How many times the size it is drawn at before it is averaged down
     *  (2, the default, 4, 8 or 16): a small picture with clean edges. */
    oversample?: number
    /** A named light's values (mesh/lights.ts) in place of the editor's,
     *  as the node's views draw it under that light. */
    light?: MeshLight
}

export const MESH_OVERSAMPLES = [2, 4, 8, 16]
/** The widest a picture is drawn at before it is brought down. */
const MAX_DRAWN = 4096
/** The framed default camera's (OrbitCamera and FrameMesh, MeshDraw.h). */
const DEFAULT_FOV_Y = 35
const FRAMED_YAW = 45
const FRAMED_PITCH = 30
/** Room left around a framed box, as a part of its outline's half width. */
const FRAME_MARGIN = 1.05

const CAMERA_NUMBERS = ["yaw", "pitch", "distance", "fovY"] as const
const CAMERA_KEYS = [...CAMERA_NUMBERS, "ortho", "target", "frame"]

const isPoint = (p: unknown): p is [number, number, number] =>
    Array.isArray(p) && p.length === 3 && p.every(n => typeof n === "number" && Number.isFinite(n))

/** `frame`, a box { min, max } in metres, as the camera that holds it from
 *  where it looks: aimed at its centre, as near as its eight corners, seen
 *  through that view, allow (#1242: a box's diagonal framed a thin box loosely
 *  and a cube seen square-on with room to spare). Straight on (orthographic)
 *  unless the camera says `ortho: false`. */
function frameCamera(frame: unknown, camera: Partial<MeshCamera>): string | null {
    const box = frame as { min?: unknown; max?: unknown } | null
    if (typeof box !== "object" || box === null || !isPoint(box.min) || !isPoint(box.max)) return "camera.frame is a box { min: [x, y, z], max: [x, y, z] } in metres."
    const { min, max } = box
    if (camera.target !== undefined || camera.distance !== undefined) return "camera.frame sets target and distance: leave them out."
    const radius = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2
    if (!(radius > 0) || min.some((n, i) => n > max[i])) return "camera.frame's max is past its min on every axis, and the box has a size."
    if (camera.ortho === undefined) camera.ortho = true
    const centre: [number, number, number] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
    camera.target = centre
    // The view's axes as the mesh pass builds them (CameraMatrices in
    // src/core/mesh/MeshDraw.cpp), with its defaults and clamps.
    const yaw = (camera.yaw ?? FRAMED_YAW) * Math.PI / 180
    const pitch = Math.min(90, Math.max(-90, camera.pitch ?? FRAMED_PITCH)) * Math.PI / 180
    const fovY = Math.min(120, Math.max(5, camera.fovY ?? DEFAULT_FOV_Y))
    const tanHalf = Math.tan(fovY * Math.PI / 360)
    const [sy, cy, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)]
    const back = [cp * sy, sp, cp * cy]
    let up = [0, 1, 0]
    if (Math.abs(cp) < 1e-9) up = [-sy * Math.sign(sp), 0, -cy * Math.sign(sp)]
    const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    const unit = (a: number[]) => { const l = Math.hypot(a[0], a[1], a[2]); return a.map(n => n / l) }
    const forward = back.map(n => -n)
    const side = unit(cross(forward, up))
    const screenUp = cross(side, forward)
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    // Each corner from the centre: across the picture (the larger of its two
    // screen offsets, the picture being square) and towards the eye.
    let distance = 0
    for (let i = 0; i < 8; i++) {
        const p = [(i & 1 ? max[0] : min[0]) - centre[0], (i & 2 ? max[1] : min[1]) - centre[1], (i & 4 ? max[2] : min[2]) - centre[2]]
        const across = Math.max(Math.abs(dot(p, side)), Math.abs(dot(p, screenUp))) * FRAME_MARGIN
        // Orthographic: the half view at the target is distance x tanHalf.
        // Perspective: a corner nearer the eye by `toward` sits at depth
        // distance - toward, so it is in view from toward + across / tanHalf.
        distance = Math.max(distance, camera.ortho ? across / tanHalf : dot(p, back) + across / tanHalf)
    }
    camera.distance = Math.max(distance, 0.01)
    return null
}

export type MeshPicture =
    | { ok: true; base64: string; mime: string; width: number; height: number; camera: MeshCamera }
    | { ok: false; error: string }

type Encode = (textureId: string, width: number, height: number, maxSize: number, format?: "jpeg" | "png") => { base64: string; mime: string } | undefined

/** `view` as the camera members to set; the rest stay the framed default. */
function meshViewCamera(view: unknown): { camera: Partial<MeshCamera> } | { error: string } {
    if (view === undefined || view === null) return { camera: NAMED.iso }
    if (typeof view === "string") {
        const named = NAMED[view.toLowerCase() as MeshViewName]
        if (named) return { camera: named }
        return { error: `Unknown view "${view}". Views: ${MESH_VIEWS.join(", ")}, or a camera { yaw, pitch, distance, fovY, ortho, target, frame } (degrees, metres; any left out is framed).` }
    }
    if (typeof view !== "object" || Array.isArray(view)) {
        return { error: `view is a name (${MESH_VIEWS.join(", ")}) or a camera object.` }
    }
    const raw = view as Record<string, unknown>
    const unknown = Object.keys(raw).find(k => !CAMERA_KEYS.includes(k))
    if (unknown !== undefined) return { error: `Unknown camera member "${unknown}". Members: ${CAMERA_KEYS.join(", ")}.` }
    const camera: Partial<MeshCamera> = {}
    for (const key of CAMERA_NUMBERS) {
        const v = raw[key]
        if (v === undefined) continue
        if (typeof v !== "number" || !Number.isFinite(v)) return { error: `camera.${key} is a number.` }
        camera[key] = v
    }
    if (raw.ortho !== undefined) {
        if (typeof raw.ortho !== "boolean") return { error: "camera.ortho is true or false." }
        camera.ortho = raw.ortho
    }
    if (raw.target !== undefined) {
        const t = raw.target
        if (!Array.isArray(t) || t.length !== 3 || t.some(n => typeof n !== "number" || !Number.isFinite(n))) {
            return { error: "camera.target is [x, y, z] in metres." }
        }
        camera.target = [t[0], t[1], t[2]]
    }
    if (raw.frame !== undefined) {
        const error = frameCamera(raw.frame, camera)
        if (error) return { error }
    }
    return { camera }
}

export type MeshDrawn =
    | { ok: true; textureId: OwnedTexture; camera: MeshCamera }
    | { ok: false; error: string }

export interface MeshPictureTextures {
    albedo?: string
    /** Further material pictures by slot index. Index 0 uses albedo. */
    slotAlbedos?: Array<string | undefined>
    /** The light each slot gives off, by slot, slot 0's first. */
    slotGlows?: Array<string | undefined>
}

/** The node's mesh as a square texture, `size` pixels a side, transparent
 *  behind, with each slot's material picture on its surface. The view "uv"
 *  is the mesh's UV layout over the base picture.
 *  @owns magerie.gpu.releaseTexture */
export function drawMesh(nodeId: string, size: number, view: unknown, textures: MeshPictureTextures = {}, look: MeshPictureLook = {}, snapshot?: string): MeshDrawn {
    const resolved = meshViewCamera(view)
    if ("error" in resolved) return { ok: false, error: resolved.error }
    const mesh = magerie.mesh
    if (!mesh) return { ok: false, error: "A picture of a mesh is unavailable here." }
    // A Modifier's mesh is its output's snapshot; a Mesh node's, its own.
    const id = snapshot ?? meshForNode(nodeId)
    if (id === null) return { ok: false, error: mesh.lastError() || `Node ${nodeId} has no mesh.` }
    const info = mesh.info(id)
    if (info && info.faces === 0) {
        return { ok: false, error: `Node ${nodeId}'s mesh is empty: there is nothing to picture. A mesh op such as {op:"primitive", shape:"cube"} gives it one.` }
    }
    const uv = typeof view === "string" && view.toLowerCase() === "uv"
    // The pass itself averages a 2x render; past that, the picture is drawn
    // larger and halved, each halving the mean of four pixels.
    const oversample = look.oversample ?? 2
    if (!MESH_OVERSAMPLES.includes(oversample)) return { ok: false, error: `oversample is one of ${MESH_OVERSAMPLES.join(", ")}.` }
    const scale = oversample / 2
    if (size * scale > MAX_DRAWN) return { ok: false, error: `oversample ${oversample} draws a ${size} px picture ${size * scale} px wide; the most is ${MAX_DRAWN}. Ask for a smaller size or less oversample.` }
    const drawn = mesh.render(id, {
        width: size * scale, height: size * scale, supersample: 2, camera: resolved.camera, selection: false,
        albedo: textures.albedo,
        slots: textures.slotAlbedos && Array.from(textures.slotAlbedos, texture => texture ?? null),
        glows: textures.slotGlows && Array.from(textures.slotGlows, texture => texture ?? null),
        ...(look.wire ? { lines: true } : {}),
        ...(look.checker ? { checker: true } : {}),
        ...(look.clip !== undefined ? { clip: look.clip, time: look.time ?? 0 } : {}),
        ...(look.light ? { light: look.light } : {}),
        ...(uv ? { uv: true } : {}),
    })
    if (!drawn) return { ok: false, error: mesh.lastError() || "The mesh could not be drawn." }
    let textureId = drawn.textureId
    for (let width = drawn.width; width > size; width /= 2) {
        const half = magerie.gpu?.resizeTexture(textureId, width / 2, width / 2)
        magerie.gpu?.releaseTexture(textureId)
        if (!half) return { ok: false, error: "The picture could not be brought down." }
        textureId = half
    }
    return { ok: true, textureId, camera: drawn.camera }
}

/** What a picture of node `nodeId` of `type` draws: undefined for a Mesh
 *  node or a node that builds its own mesh from params (a body part such as
 *  the Torso: its own mesh, posed as it shows), the output's snapshot for any
 *  other node whose output is a mesh (a Modifier; "" before it has one), null
 *  for a node that gives no mesh. */
export function meshToDraw(nodeId: string, type: string | undefined, output: () => unknown): string | undefined | null {
    if (type === "mesh") return undefined
    if (!type || getNodeRegistry().get(type)?.ports.outputs?.[0]?.type !== "mesh") return null
    if (isBuiltMesh(nodeId)) return undefined
    const out = output() as NodeOutput | null
    return out && out.type === "mesh" ? out.handle : ""
}

/** The node the mcp picture tool names, as createContext reads it. */
interface MeshPictureNode {
    type: string | undefined
    output: () => unknown
    /** Why the node could not run up to date, or null. */
    bringUpToDate: (nodeId: string) => string | null
    textures: () => MeshPictureTextures
    encode: Encode | undefined
}

/** A picture of a Mesh node, or of a Modifier's output; null for a node that
 *  draws no mesh. */
export function pictureMeshNode(nodeId: string, size: number, view: unknown, look: MeshPictureLook | undefined, node: MeshPictureNode): MeshPicture | null {
    if (meshToDraw(nodeId, node.type, node.output) === null) return null
    const late = node.bringUpToDate(nodeId)
    if (late) return { ok: false, error: late }
    const snapshot = meshToDraw(nodeId, node.type, node.output)
    if (snapshot === "") return { ok: false, error: `Node ${nodeId} gives no mesh yet: wire a mesh into it.` }
    return pictureMesh(nodeId, size, view, node.encode, node.textures(), look, snapshot ?? undefined)
}

/** drawMesh as a PNG. */
function pictureMesh(nodeId: string, size: number, view: unknown, encode: Encode | undefined, textures: MeshPictureTextures, look: MeshPictureLook = {}, snapshot?: string): MeshPicture {
    // What was asked wrongly is said first, encoder or none.
    const asked = meshViewCamera(view)
    if ("error" in asked) return { ok: false, error: asked.error }
    if (!encode) return { ok: false, error: "A picture of a mesh is unavailable here." }
    const drawn = drawMesh(nodeId, size, view, textures, look, snapshot)
    if (!drawn.ok) return drawn
    try {
        const png = encode(drawn.textureId, size, size, size, "png")
        if (!png) return { ok: false, error: "The picture could not be encoded." }
        return { ok: true, base64: png.base64, mime: png.mime, width: size, height: size, camera: drawn.camera }
    } finally {
        magerie.gpu?.releaseTexture(drawn.textureId)
    }
}
