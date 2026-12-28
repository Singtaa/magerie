// Bit Depth: a generator's output precision (docs/design/height-precision.md).
//
// "8" writes RGBA8, "32" RGBA32F: the kernel's float32 values without the
// 8-bit rounding, so a gentle height keeps its slope through Auto Levels,
// Ambient Occlusion and Curvature instead of terracing into contour lines.
// The filters keep a float input float (#574), so the choice is made once,
// where the height is born. Half-float (RGBA16F) was measured and is not
// enough after an Auto Levels stretch (the doc's section 2).
//
// The spec default is "8", the legacy behaviour: a saved document has no key
// and renders byte-identically, and the select shows what the node does. The
// native executors (ExecuteNoise, ExecuteGradient in
// src/core/pipeline/ExecutorRegistry.cpp) read the same key.

import type { BitDepth } from "../node-types"
import type { SelectParameterSchema } from "./types"
import { ShaderOutputFormat } from "./shaderOutputFormat"

const BIT_DEPTH_DEFAULT: BitDepth = "8"

/** The `bitDepth` param, the same on every generator that has it. */
export const BIT_DEPTH_PARAM: SelectParameterSchema = {
    type: "select",
    label: "Bit Depth",
    description: "8-bit suits colour and masks. 32-bit float keeps a gentle height smooth, so Auto Levels, Ambient Occlusion and Curvature show no steps; it takes four times the memory",
    default: BIT_DEPTH_DEFAULT,
    options: [
        { label: "8-bit", value: "8" },
        { label: "32-bit float", value: "32" },
    ],
}

/** True for an RGBA32F output. Absent or anything else is 8-bit. */
export function isFloat32(bitDepth: BitDepth | undefined): boolean {
    return bitDepth === "32"
}

/** The format a generator's JS shader writes: RGBA32F or RGBA8. Never
 *  MatchInput, which a generator with no input resolves to RGBA8. */
export function generatorOutputFormat(bitDepth: BitDepth | undefined): number {
    return isFloat32(bitDepth) ? ShaderOutputFormat.RGBA32F : ShaderOutputFormat.RGBA8
}
