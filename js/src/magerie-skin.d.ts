// Automatic skin weights (src/core/mesh/bind/): plain typed arrays in and out, no mesh ids, so the Skeleton
// node's bind op and a script call the same thing. Weights are four slots a
// vertex, heaviest first, summing to 1 (an unused slot is joint 0, weight 0).
// A failed call returns null and leaves its reason for `lastError()`.

/** Triangles over shared vertices: 3 floats a vertex, 3 indices a triangle
 *  (`magerie.mesh.arrays` gives both). */
export interface SkinMesh {
  positions: Float32Array
  triangles: Uint32Array
}

/** Joints parent first: 3 floats a joint (its rest place), a parent each
 *  (an earlier joint, -1 for a root). Joint j owns its bones to each child. */
export interface SkinSkeleton {
  at: Float32Array
  parents: Int32Array
}

export interface SkinWeights {
  joints: Uint16Array
  weights: Float32Array
}

export interface SkinBindOptions {
  /** "geodesic" (the default: through the voxelised solid) or "heat" (Baran and Popovic). */
  method?: "geodesic" | "heat"
  /** Voxels along the longest side, 16 to 512; default 128. "auto" (or 0)
   *  picks it from the thinnest gap between limbs, within `budgetMs`. */
  resolution?: number | "auto"
  /** With resolution "auto": the most the voxel pass may cost, predicted; default 1000. */
  budgetMs?: number
  /** 0 smooth to 1 stiff; default 0.2. */
  falloff?: number
  /** 1 to 4; default 4. */
  maxInfluences?: number
  /** Smaller weights dropped; default 0.01. */
  minWeight?: number
  /** A byte a vertex, nonzero to rebind; the rest keep `previous`. */
  vertices?: Uint8Array
  /** A byte a joint, nonzero for a joint that may take weight. */
  joints?: Uint8Array
  previous?: SkinWeights
  /** Called as the bind goes (fraction 0 to 1, the phase's name), at most
   *  about 64 times a phase; return false to cancel (bind then returns null
   *  and lastError() says "cancelled"). Never changes the result. */
  onProgress?: (fraction: number, phase: string) => boolean | void
}

export interface SkinResolutionPick {
  resolution: number
  /** What the thinnest gap asked for, before the budget. */
  wanted: number
  voxelSize: number
  /** The gap it resolved; 0 when no gap between limbs matters. */
  thinnestGap: number
  /** Vertices nearer another limb than 3 voxels at `resolution`: they may run together. */
  closeVertices: number
  predictedMs: number
  budgetLimited: boolean
}

export interface SkinMirrorOptions {
  from?: "+x" | "-x"
  tolerance?: number
  /** A joint a slot: its mirror (itself on the centre, -1 to decide by place). Must be mutual. */
  pairs?: Int32Array
  /** A name a joint: one pairs with the joint named its other side by the
   *  one side rule (MeshSides: hand.L, ThighL, L_Eye, EXP_L1_Brow, LeftArm),
   *  or through `side` when given. */
  names?: string[]
  /** Splits a name into its side (-1 right, 0 centre, 1 left) and the rest ("hand.L" to { side: 1, rest: "hand" }). */
  side?: (name: string) => { side: number; rest: string }
}

export interface SkinShellNote {
  shell: number
  vertices: number
  firstVertex: number
  /** How it was bound: "geodesic", "heat", "nearest" (a fallback), or "kept" (not selected). */
  method: string
  /** Why it fell back; "" when it did not. */
  reason: string
}

export interface SkinBindReport {
  vertices: number
  triangles: number
  joints: number
  unweighted: number[]
  shells: SkinShellNote[]
  fellBack: number[]
  jointsWithNoVertices: number[]
  jointsOutside: number[]
  /** Heat only: vertices that see no bone in a straight line. */
  noVisibleBone: number[]
  degenerateTriangles: number
  inwardShells: number
  grid: number[]
  voxelSize: number
  /** The voxel resolution used (geodesic). */
  resolution: number
  wantedResolution: number
  thinnestGap: number
  closeVertices: number
  predictedMs: number
  solidVoxels: number
  milliseconds: number
  voxelMs: number
  distanceMs: number
  weightMs: number
  solveMs: number
  /** Finding the thinnest gap and predicting the cost (geodesic). */
  pickMs: number
  cancelled: boolean
  notices: string[]
}

export interface SkinMirrorResult extends SkinWeights {
  written: number
  /** Of those written, how many copied a twin vertex exactly (the rest took the closest surface point). */
  twins: number
  offSurface: number
  jointMap: number[]
  unpairedJoints: number[]
  /** Joints the pairs list or the names decided; the rest went by place. */
  pairedByName: number
  /** Joints paired by name whose mirror is not near their mirrored place. */
  farPairs: number[]
  notices: string[]
}

export interface SkinTransferResult extends SkinWeights {
  matched: number
  inpainted: number
  fellBack: number[]
  milliseconds: number
  notices: string[]
}

declare module "./magerie" {
  interface MagerieGlobal {
    skin?: {
      /** Weights for every vertex (or `options.vertices`), with a report. */
      bind(mesh: SkinMesh, skeleton: SkinSkeleton, options?: SkinBindOptions): (SkinWeights & { report: SkinBindReport }) | null
      /** A shell id a vertex (pieces joined by triangles), in order of each shell's first vertex. */
      shells(mesh: SkinMesh): { shellOf: Uint32Array; count: number } | null
      /** The selected vertices wholly to `joint`, or to the joint whose bone is nearest their centre. */
      rigid(mesh: SkinMesh, skeleton: SkinSkeleton, weights: SkinWeights | null, vertices: Uint8Array, joint?: number): (SkinWeights & { joint: number; vertices: number }) | null
      /** Edge-neighbour smoothing passes over the selected vertices (all when none given). */
      smooth(mesh: SkinMesh, weights: SkinWeights, options?: { vertices?: Uint8Array; iterations?: number; strength?: number; maxInfluences?: number }): SkinWeights | null
      /** At most `maxInfluences` a vertex, smaller than `minWeight` dropped, rows summing to 1. */
      prune(weights: SkinWeights, maxInfluences: number, minWeight?: number): (SkinWeights & { changed: number }) | null
      /** One side's weights onto the other across x = 0 (a twin vertex, else the closest point on the source side's surface), joints swapped by name when given, else by place. */
      mirror(mesh: SkinMesh, skeleton: SkinSkeleton, weights: SkinWeights, options?: SkinMirrorOptions): SkinMirrorResult | null
      /** The resolution a geodesic bind would use and its predicted cost, without binding. */
      pickResolution(mesh: SkinMesh, skeleton: SkinSkeleton, options?: { resolution?: number | "auto"; budgetMs?: number; joints?: Uint8Array }): SkinResolutionPick | null
      /** Weights from one mesh onto another by nearest surface point, mismatches filled from neighbours. */
      transfer(source: SkinMesh, sourceWeights: SkinWeights, target: SkinMesh, options?: { distance?: number; angle?: number; maxInfluences?: number }): SkinTransferResult | null
      /** Why the last failed call failed ("" if none did). */
      lastError(): string
    }
  }
}

export {}
