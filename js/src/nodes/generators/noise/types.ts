// nodes/generators/noise: the module's public types (#926 A8).

export interface NoiseGPUOpts {
    type?: string
    scale?: number
    /** Defaults to `scale` (isotropic) when unset. */
    scaleY?: number
    voronoiMode?: string
    seed?: number
    octaves?: number
    persistence?: number
    offsetX?: number
    offsetY?: number
    /** Per octave; default 2. */
    lacunarity?: number
    /** 0 (default) skips the warp. */
    warp?: number
    /** "standard" (default) / "ridged" / "billow". */
    fractal?: string
    /** Seamless. */
    tile?: boolean
    /** RGBA32F output (Bit Depth 32). */
    float32?: boolean
}
