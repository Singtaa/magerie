// Where a script's number is refused (#1191 ruling C). A slider's range is
// the panel's, not the kernel's: a script draws what the node draws at any
// value, except where the executor would fail or the maths has no answer.
// Each limit says which. A cost cap keeps the slider's top until a
// measurement says more is safe on the GPU. An entryMax is the node's own
// cap for a typed value and holds for every param that has one (params.ts).

import type { ScriptLimit } from "./types"

const SIZE: Record<string, ScriptLimit> = {
    width: { min: 1, max: 8192, why: "the output texture" },
    height: { min: 1, max: 8192, why: "the output texture" },
}
const DIVIDES: ScriptLimit = { above: 0, why: "it divides" }

/** Per node type, per param. */
export const SCRIPT_LIMITS: Readonly<Record<string, Readonly<Record<string, ScriptLimit>>>> = {
    noise: {
        ...SIZE,
        scale: DIVIDES,
        scaleY: DIVIDES,
        octaves: { max: 8, why: "each octave is a loop per pixel; more is unmeasured on the GPU" },
        persistence: { min: 0, why: "a negative one can sum the octaves to zero, which divides" },
    },
    gradient: SIZE,
    solidColor: SIZE,
    pattern: SIZE,
    tileGrid: SIZE,
    sdfShape: {
        ...SIZE,
        size: DIVIDES,
        shapeWidth: { min: 0, why: "the ellipse has no shape below 0" },
        shapeHeight: DIVIDES,
        eggHeight: DIVIDES,
        eggBulge: DIVIDES,
        vesicaHeight: DIVIDES,
    },
    scatter: {
        ...SIZE,
        count: { max: 65536, why: "every tile walks every copy" },
        gridX: { max: 64, why: "a grid is a count of gridX by gridY copies" },
        gridY: { max: 64, why: "a grid is a count of gridX by gridY copies" },
    },
    levels: { gamma: { above: 0, why: "the kernel raises to 1 / gamma" } },
    // Any other scale draws: a negative one is the picture turned 180 degrees
    // (#1199), so only 0 is refused.
    transform: { scale: { not: 0, why: "it divides" } },
    tile: {
        repeatX: { min: 1, why: "the kernel draws no tile below one" },
        repeatY: { min: 1, why: "the kernel draws no tile below one" },
    },
    pixelate: { blockSize: DIVIDES },
    normalMap: { smoothRadius: { max: 10, why: "each step of radius is two taps per pass; more is unmeasured on the GPU" } },
    ambientOcclusion: {
        radius: { above: 0, max: 64, why: "its angle is undefined at 0, and each step is a loop per sample" },
        samples: { min: 1, max: 64, why: "it divides by the count, and each is a loop per pixel" },
    },
    materialPreview: {
        lightStrength: { min: 0, why: "a negative light overflows the shoulder into NaN" },
        ambient: { min: 0, why: "a negative light overflows the shoulder into NaN" },
    },
}
