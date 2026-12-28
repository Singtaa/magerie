// The Bake node's public types.

/** What runBakeGPU answers. */
export interface BakeResult {
    /** Textures the caller owns. */
    position: string
    normal: string
    occlusion: string
    island: string
    part: string
    curvature: string
    height: string
    size: number
    triangles: number
    islands: number
    /** Rays cast a texel (the samples asked for, rounded up to whole runs). */
    rays: number
    /** The High's triangles; 0 with none wired. */
    highTriangles: number
}
