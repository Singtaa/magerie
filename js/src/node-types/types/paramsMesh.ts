// The Modifiers' params (nodes/3d/modify, docs/design/painted-textures.md): the
// 3D nodes that take a mesh and give a mesh. Metres and degrees.

export interface MeshBevelParams {
    /** How far each edge is cut back, metres. */
    width: number
    /** Edges whose faces bend more than this many degrees are bevelled. */
    angle: number
    /** How far a corner's width wanders from width, a part of it (0 to 0.9). */
    vary: number
    seed: number
}

export interface MeshSubdivideParams {
    levels: number
    /** Catmull-Clark (rounds), else the shape is kept. */
    smooth: boolean
}

export interface MeshDisplaceParams {
    amount: number
    size: number
    detail: number
    seed: number
}

export interface MeshDamageParams {
    corners: number
    depth: number
    dents: number
    dentSize: number
    dentDepth: number
    softness: number
    /** How far a face tilts off true at its edge, metres. */
    lean: number
    seed: number
}

export interface MeshDecimateParams {
    triangles: number
}

export interface MeshUVProjectParams {
    projection: "box" | "cylinder"
}

export interface MeshNormalsParams {
    mode: "radiate" | "lean" | "angle" | "clear"
    /** Radiate: metres above (over 0) or below the mesh's middle. */
    from: number
    direction: "up" | "down" | "front" | "back" | "left" | "right"
    blend: number
    lift: number
    angle: number
}

/** Set Material has no dials: a Mesh and a Material in. */
export type MeshSetMaterialParams = Record<string, never>

export interface MeshModifierParamsMap {
    meshBevel: MeshBevelParams
    meshSubdivide: MeshSubdivideParams
    meshDisplace: MeshDisplaceParams
    meshDamage: MeshDamageParams
    meshDecimate: MeshDecimateParams
    meshUVProject: MeshUVProjectParams
    meshNormals: MeshNormalsParams
    meshSetMaterial: MeshSetMaterialParams
}

/** The Terrain node (nodes/3d/terrain): a grid raised by a height picture.
 *  Metres. */
export interface TerrainParams {
    /** Cells a side at Full working size; a smaller working size scales it. */
    grid: number
    /** The grid's width and depth. */
    size: number
    /** How high white stands; black stays at 0. */
    height: number
}

/** The 3D nodes that build a mesh from pictures. */
export interface MeshBuilderParamsMap {
    terrain: TerrainParams
}
