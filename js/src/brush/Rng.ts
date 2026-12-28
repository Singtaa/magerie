import { mulberry32 } from "../utils"

/**
 * Per-stroke generator (utils' mulberry32). Every per-dab draw comes from it,
 * so a recorded stroke replays pixel-identically.
 */
export class Rng {
    private readonly draw: () => number

    constructor(seed: number) {
        this.draw = mulberry32(seed)
    }

    /** Uniform random in [0, 1). */
    next(): number {
        return this.draw()
    }
}
