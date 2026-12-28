// Edges: what a filter that reads its neighbours does at the image edge.
//
// An image can say it tiles (ImageHandle.tiles: a Noise with Tileable on, a
// Pattern that repeats whole). A neighbour filter on Auto then reads round the
// edge, so a seamless input stays seamless, and its output says it tiles too,
// so the filters after it follow. Clamp and Wrap override that per node.
//
// The native Blur executor resolves the same rule (ResolveWrap in
// src/core/pipeline/ExecutorRegistry.cpp); keep the two in step.

import type { ImageHandle } from "../pipeline"
import type { EdgesMode } from "../node-types"
import type { SelectParameterSchema } from "./types"

export const EDGES_DEFAULT: EdgesMode = "auto"

/** The `edges` param, the same on every node that has it. */
export const EDGES_PARAM: SelectParameterSchema = {
    type: "select",
    label: "Edges",
    description: "What happens at the image's edge. Auto wraps round when the image repeats seamlessly (a Noise with Tileable on), so the result does too. Clamp repeats the edge pixels. Wrap always reads round to the other side",
    default: EDGES_DEFAULT,
    options: [
        { label: "Auto", value: "auto" },
        { label: "Clamp", value: "clamp" },
        { label: "Wrap", value: "wrap" },
    ],
}

/** True to read round the edge. Auto follows the input's `tiles`. */
export function resolveEdges(mode: EdgesMode | undefined, input: Pick<ImageHandle, "tiles"> | null | undefined): boolean {
    if (mode === "wrap") return true
    if (mode === "clamp") return false
    return input?.tiles === true
}

/** Marks a handle the executor just built: `tiles` only when true, so an
 *  image that does not tile carries no key. Returns the same handle. */
export function markTiles<H extends ImageHandle>(handle: H, tiles: boolean): H {
    if (tiles) handle.tiles = true
    else delete handle.tiles
    return handle
}

/**
 * Does a pointwise mix of these inputs tile? Yes when every image with a size
 * of its own tiles (a 1x1 is a constant, the same on both sides of any seam),
 * and there is at least one. The engine applies it to a `keepsTiles` node
 * (applyKeepsTiles, pipeline/nativePipelineHelpers.ts); twin of FitInputs'
 * `tiles` in src/core/pipeline/ExecutorRegistry.cpp.
 */
export function mixTiles(inputs: ReadonlyArray<Pick<ImageHandle, "width" | "height" | "tiles"> | null | undefined>): boolean {
    let anySized = false
    for (const h of inputs) {
        if (!h || h.width * h.height <= 1) continue
        anySized = true
        if (h.tiles !== true) return false
    }
    return anySized
}

/** Integer coordinate inside [0, n): wrapped or clamped (the CPU paths). */
export function edgeIndex(p: number, n: number, wrap: boolean): number {
    if (wrap) return ((p % n) + n) % n
    return p < 0 ? 0 : p > n - 1 ? n - 1 : p
}
