// The Modifiers' op records (src/core/mesh/MeshModify.h,
// docs/design/painted-textures.md): what the 3D nodes that take a mesh and give
// a mesh run through magerie.mesh.modify. Members of MeshOp
// (magerie-mesh.d.ts); each builds a new mesh, one undo step in an editor.

/** Every face into quads, `levels` (0..5) times; smooth (default true) is
 *  Catmull-Clark (a crease of 0.5 or more and an open border keep their
 *  line), else the shape is kept. UVs, parts, materials, hard edges carried. */
export type MeshSubdivideSurfaceOp = { op: "subdivideSurface"; levels?: number; smooth?: boolean }
/** Every vertex along its normal by 3D value noise, -amount..amount metres,
 *  one feature every `size` metres, `detail` (1..8) octaves. */
export type MeshDisplaceOp = { op: "displace"; amount?: number; size?: number; detail?: number; seed?: number }
/** One-Click-Damage's idea as a field over the mesh's box (Y up): `corners`
 *  (0..8) knocked off by a jittered plane about `depth` m in (a top corner
 *  three times as likely), `dents` (0..8) spheres about `dentSize` m across
 *  pressed `dentDepth` m into the top or front (+Z), blended by `softness`
 *  m. Every vertex moves onto the new surface. */
export type MeshDamageOp = { op: "damage"; corners?: number; depth?: number; dents?: number; dentSize?: number; dentDepth?: number; softness?: number; seed?: number; lean?: number }
/** Edge collapses by quadric error until `triangles` (4 or more) are left or
 *  none can go without turning a face over: triangles, smooth, no UVs.
 *  Answers decimated: { triangles }. */
export type MeshDecimateOp = { op: "decimate"; triangles: number }

export type MeshModifyOp = MeshSubdivideSurfaceOp | MeshDisplaceOp | MeshDamageOp | MeshDecimateOp

/** What magerie.mesh.modify made. */
export interface MeshModified {
  /** The new snapshot, refcount 1.
   *  @owns magerie.mesh.releaseSnapshot */
  snapshot: string
  vertices: number
  faces: number
  triangles: number
  /** What it encloses, cubic metres (faces wound outward; an open mesh's means little). */
  volume: number
  /** The box round its vertices, metres. */
  lo: [number, number, number]
  hi: [number, number, number]
}

/** One mesh for magerie.mesh.merge: a snapshot, the folder its submeshes
 *  go under ("Body"), and each slot's picture (a texture id, "" for none),
 *  so two slots alike but for their picture stay two. */
export interface MeshMergePiece {
  snapshot: string
  name: string
  pictures?: string[]
}

/** What magerie.mesh.merge made: slotOf[i][s] is piece i's slot s in it. */
export interface MeshMerged extends MeshModified {
  slotOf: number[][]
}

/** What bakeData keeps (src/core/mesh/MeshBake.h): one material slot's
 *  faces in the UV tree (0-based), and a High mesh whose detail the maps
 *  carry onto this one (a snapshot id; it needs faces, not UVs). */
export interface MeshBakeOptions {
  slot?: number
  high?: string
}

/** Where a High's sections start in the bake data (texel numbers), its
 *  triangle count and its box. Present only when `high` was given. */
export interface MeshBakeHigh {
  highTriangles: number
  highNodes: number
  highTris: number
  highShading: number
  highLo: [number, number, number]
  highHi: [number, number, number]
}
