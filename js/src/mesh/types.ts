// Public types of the mesh domain (docs/design/3d-mesh.md). The engine's own
// types (ops, info, origin, camera) are declared with the binding,
// magerie-mesh.d.ts; the node's params (MeshNodeParams) in node-types.

import type { MeshLight, MeshOpOutcome, MeshShading, MeshMapProposal, MeshConformReport, MeshControlGroup, MeshControlSpec, MeshJointInfo, MeshShape, MeshSkeletonMap, MeshStockPose, MeshTemplateJoint, MeshTemplateOrient } from "../magerie"

/** What onMeshChange hears with a node's id: `ran` when the node's own run
 *  made the change (a Mesh node fed by its Mesh input), so its output has it;
 *  `gone` when the mesh was released, its node removed for good. */
export interface MeshChange {
    ran?: boolean
    gone?: boolean
}

/** How a Mesh node's views light it (viewLook.ts): the shading, Pixels
 *  (the albedo sampled nearest), and the named light Lit draws with. */
export interface MeshViewLook {
    shading: MeshShading
    pixels: boolean
    light: MeshLightId
}

/** A named light (lights.ts). */
export type MeshLightId = "studio" | "warm-noon"

/** One row of the Light menu: `light` null is the editor's own. */
export interface MeshLightRow {
    id: MeshLightId
    label: string
    light: MeshLight | null
}

/** One row of the primitive dropdown. */
export interface MeshPrimitiveRow {
    shape: MeshShape
    label: string
}

/** What writeMeshGlb writes beside the mesh. */
export interface MeshGlbOptions {
    /** The node, mesh and material name in the file; "Mesh" when empty. */
    name?: string
    /** The material's albedo: its PNG goes in the file when the mesh has UVs. */
    albedoTextureId?: string
    /** Each further material slot's picture by slot (index 0 is albedoTextureId's). */
    slotTextureIds?: Array<string | undefined>
    /** Drops animation keys the keys either side give back to within this. */
    thin?: number
    /** Named vertex numbers written as custom attributes. */
    attributes?: string[]
}

export type MeshGlbResult =
    | { ok: true; filePath: string; bytes: number; vertices: number; triangles: number; textured: boolean; joints: number; clips: number; keys: number; unweighted: number }
    | { ok: false; error: string }

/** A skeleton template: one JSON file in assets/skeleton-templates (`id` its
 *  file name without .json), a file of the person's own anywhere on disk
 *  (`file` its path, `id` "file:" + the path), or the copy a board's
 *  skeleton carries (`embedded`). Its joints go to the skeletonTemplate op. */
export interface SkeletonTemplate {
    id: string
    /** The path a template file of the person's own was read from. */
    file?: string
    /** Read from the copy a skeleton carries, not from a file. */
    embedded?: boolean
    name: string
    description: string
    joints: MeshTemplateJoint[]
    /** The axis rules its joints' frames follow (defaults +Y, +Z, up [0, 0, 1]). */
    orient?: MeshTemplateOrient
    rotateOrder?: MeshJointInfo["rotateOrder"]
    /** The rest pose its places stand in, in words ("A-pose"). */
    rest?: string
    /** Stock poses for the weight check (magerie.mesh.poseCheck). */
    poses: MeshStockPose[]
    /** Its rig controls, by joint name (the Skeleton editor's Animate view). */
    controls?: MeshControlSpec[]
}

/** A skeleton map: one JSON file in assets/skeleton-templates/maps, or a
 *  private file read by path, giving a template's joints their places on a
 *  body by the body's own joint names. `id` its file name without .json. */
export interface SkeletonMap extends MeshSkeletonMap {
    id: string
    name: string
    description: string
    /** The template it maps onto, by id. */
    template: string
}

/** conformToTemplate's answer. */
export type ConformResult =
    | { ok: true; joints: number[]; report: MeshConformReport }
    | { ok: false; error: string }

/** A Check Body profile read from a file: `folder` is where its templateFile is looked for. */
export interface CheckBodyProfileFile {
    path: string
    folder: string
    profile: import("../magerie").MeshCheckBodyProfile
}

/** What the caller asks for. `map` given: that map; none: a proposal. */
export interface ConformRequest {
    template: SkeletonTemplate
    map?: Pick<SkeletonMap, "joints" | "prefix" | "keep">
    /** Where the proposal is written as a map file (no map given). */
    writeMap?: string
    dryRun?: boolean
    symmetric?: boolean
    matchRest?: boolean
    dropClips?: boolean
}

/** One fault, by joint. */
export interface ConformFault {
    kind: "emptyFed" | "clipMotionLost" | "clipDrift" | "skinDrift" | "centreFromPair" | "lostWeight" | "missingBodyJoint"
    joints: string[]
    detail: string
}

export interface ConformAnswer {
    success: boolean
    error?: string
    dryRun: boolean
    template: string
    /** The proposal, when no map was given; `mapFile` where it was written. */
    proposal?: Omit<MeshMapProposal, "joints" | "keep"> & { mapFile?: string; entries: number }
    card?: {
        jointsMapped: number
        placedByProportion: number
        weightsMoved: number
        lostWeight: number
        leftUnweighted: number
        underWeightedBefore: number
        folded: number
        keptExtraJoints: number
        clipsCarried: number
        clipsDropped: number
        lines: string[]
    }
    faults?: ConformFault[]
    checks?: {
        mirror: { plane: "mesh" | "joints"; mirrored: number; shown: number; ok: boolean }
        clipDrift: { worstMm: number; joint: string | null; clip: string | null; frame: number; ok: boolean }
        skinDrift: { worstMm: number; joint: string | null; part: string | null; clip: string | null; frame: number; frames: number; ok: boolean }
        emptyFed: string[]
        /** The template's stock poses: each pose's faults before (the body
         *  as it was, posed through the map) and after, and the vertices the
         *  conform put at fault. */
        poseCheck: { floor: number; poses: Array<{ name: string; faultsBefore: number; faultsAfter: number; verticesAdded: number }>; skipped: string[] } | null
    }
    /** report.from: each template joint and the body joint it came from. */
    from?: Record<string, string>
    undoSteps: number
}

/** A Bind's card (bindReport.ts bindCard): what was bound, its faults by
 *  name, and the rest under Details. */
export interface BindCard {
    title: string
    lines: [string, string]
    details: string[]
}

/** A wear the board made after a step or a wire: the wearer and what the
 *  engine said (a joint gone with its weights, clips the skeleton lacks). */
export interface MeshWearing {
    nodeId: string
    /** The Skeleton node it wears now; null: its wire was cut. */
    skeletonNodeId: string | null
    outcome: MeshOpOutcome
    /** The two nodes' names, for a card, when a wire made it ("" unknown). */
    names?: { body: string; skeleton: string }
}

/** Which side a joint or limb is on. */
export type LimbSide = "left" | "right" | "centre"

/** A rig's limb (limbs.ts): a control group on a side, "Left Arm". */
export interface Limb {
    group: MeshControlGroup
    side: LimbSide
}

/** What a limb is found for: a joint by id or a control by name. */
export type LimbTarget = { joint: number } | { control: string }

/** A wired Skeleton, as the node reads it: its rig snapshot and each mesh's
 *  snapshot with what each slot shows, as a merge compares it ("" for nothing). */
export interface FedSkeleton {
    rig: string
    meshes: ReadonlyArray<{ snapshot: string; pictures: readonly string[] }>
}

/** What the node took: where each fed mesh's slots went in the one it now
 *  follows (`slotOf[i][s]`; one mesh keeps its slots), or why it could not. */
export type SkeletonFedAnswer = { slotOf: number[][] } | { error: string }
