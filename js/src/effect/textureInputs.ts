// The Effect node's Texture inputs (docs/design/effect-node.md, E3): a
// picture an artist already makes on the board (a Noise, a painted Canvas)
// that a part draws its particles with. in-texture-1 to in-texture-N, shown
// one spare past the highest wired, as the Scene's Objects grow. Its Frames
// inputs (in-frames-1 to 4) grow the same way: a Flipbook's frames, which a
// part plays over each particle's life.

import { growingInputsChange } from "../graph-model"
import type { GrowingInputs } from "../graph-model"

/** The most Texture inputs an Effect node takes (native kMaxTextureInputs). */
export const EFFECT_MAX_TEXTURES = 8
/** The most Frames inputs an Effect node takes (native kMaxFramesInputs). */
export const EFFECT_MAX_FRAMES = 4

/** The Effect node's two growing families (its `capabilities.growingInputs`),
 *  each counted in its own hidden param. */
export const EFFECT_GROWING_INPUTS: readonly GrowingInputs[] = [
    { param: "textures", prefix: "in-texture-", max: EFFECT_MAX_TEXTURES },
    { param: "frames", prefix: "in-frames-", max: EFFECT_MAX_FRAMES },
]

/** Texture input n's port (1-based). */
export function effectTexturePort(n: number): string {
    return `in-texture-${n}`
}

/** The Effect node's `textures` param for its wires: one past the highest
 *  wired input (the spare), undefined for the lone first. Null when the
 *  param already says so. */
export function effectTexturesChange(
    params: { textures?: number } | undefined,
    connections: ReadonlyArray<{ toNodeId: string; toPortId: string }>,
    nodeId: string,
): { value: number | undefined } | null {
    return growingInputsChange(params?.textures, connections, nodeId, EFFECT_GROWING_INPUTS[0]!)
}

/** Frames input n's port (1-based). */
export function effectFramesPort(n: number): string {
    return `in-frames-${n}`
}

/** The Effect node's `frames` param for its wires, as `effectTexturesChange`. */
export function effectFramesChange(
    params: { frames?: number } | undefined,
    connections: ReadonlyArray<{ toNodeId: string; toPortId: string }>,
    nodeId: string,
): { value: number | undefined } | null {
    return growingInputsChange(params?.frames, connections, nodeId, EFFECT_GROWING_INPUTS[1]!)
}
