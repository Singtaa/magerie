
/** Uncorrelated per integer cell, yet deterministic in (x, y, seed); [0, 1]. */
export function white2D(x: number, y: number, seed: number): number {
    let h = seed
    h ^= Math.floor(x) * 374761393
    h ^= Math.floor(y) * 668265263
    h = (h * 1103515245 + 12345) >>> 0
    return (h >>> 0) / 4294967296
}

/** A [-1, 1] (signed) or [0, 1] value as a 0..255 byte. */
export function noiseToGray(value: number, signed: boolean = true): number {
    if (signed) {
        return Math.floor(((value + 1) / 2) * 255)
    } else {
        return Math.floor(value * 255)
    }
}
