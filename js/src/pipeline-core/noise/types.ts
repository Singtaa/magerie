// pipeline-core/noise: the module's public types (#926 A8).

export type NoiseType = "perlin" | "simplex" | "voronoi" | "white"

/** Per-octave shaping. Order matches the shader's `fractal` int (FRACTAL_MAP). */
export type FractalMode = "standard" | "ridged" | "billow"

/** Voronoi sub-mode, including the #588 flat-facet `cell`. */
export type VoronoiMode = "f1" | "f2" | "f2-f1" | "cell"

export interface NoiseShapingOpts {
    /** Default 1. */
    octaves?: number
    /** Amplitude per octave. Default 0.5. */
    persistence?: number
    /** Frequency per octave. Default 2. */
    lacunarity?: number
    /** Domain-warp strength in noise-space units. 0 (default) skips the warp. */
    warp?: number
    /** Default "standard". */
    fractal?: FractalMode
    /** Voronoi sub-mode; ignored for other bases. Default "f1". */
    voronoiMode?: VoronoiMode
    /** Seamless output. The sample position is in noise units (uv * scale),
     *  so tiling needs the base scale to snap each octave's period to whole
     *  cells and wrap the lattice there - the CPU twin of the kernel's
     *  `tilePeriod` + `wrapCell`. Undefined = untiled. */
    tile?: { scaleX: number; scaleY: number }
}
