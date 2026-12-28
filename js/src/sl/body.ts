// The body of a program as Magerie's kernel runs it: the package's `emitBody`
// against Magerie's target (docs/archive/design/sl-node-design.md section 3).
//
// The target names macros, not code: the kernel that wraps the body
// (nodes/generators/sl/kernel.ts) defines each of them. The names are the
// contract between the two files.

import { SLError } from "onejs-sl"
import { inputsUsed, readsOf } from "onejs-sl/core"
import type { TextureFilter, TextureWrap } from "onejs-sl/core"
import { emitBody, emitLibrary } from "onejs-sl/emit/hlsl-body"
import type { BodyTarget } from "onejs-sl/emit/hlsl-body"
import type { SLBodyResult, SLProgram } from "./types"

/** The local the body assigns its straight-alpha, linear result to. */
export const SL_RESULT_LOCAL = "slResult"

const MAGERIE_TARGET: Omit<BodyTarget, "sampleLevel" | "sampleWith"> = {
    inputs: {
        uv: "SL_UV",
        fragCoord: "SL_FRAGCOORD",
        resolution: "SL_RES",
        time: "SL_TIME",
        aspect: "SL_ASPECT",
        // Stepped programs (onejs-sl 0.7.0, SL_NEXT 4): the executor hands
        // these over only to a program that reads them (execute.ts).
        frame: "SL_FRAME",
        deltaTime: "SL_DT",
    },
    uniform: (slot) => `SL_U(${slot})`,
    sample: (slot, uv) => `SL_SAMPLE(${slot}, ${uv})`,
    // What the program returned last frame, raw (kernel.ts SL_PREVIOUS).
    previous: (uv) => `SL_PREVIOUS(${uv})`,
    size: (slot) => `SL_SIZE(${slot})`,
    fetch: (slot, pixel) => `SL_FETCH(${slot}, ${pixel})`,
    // HLSL takes `[loop]` so a loop capped only by a counter is not unrolled;
    // Metal has no such attribute. The kernel defines it per dialect.
    loopAttribute: "SL_LOOP",
    // Match the game: the maths runs in linear light.
    colour: "linear",
    result: SL_RESULT_LOCAL,
}

/** A texture's own sampler (onejs-sl IR 6), as the kernel's constants name it. */
const WRAP: Readonly<Record<TextureWrap, string>> = { clamp: "SL_WRAP_CLAMP", repeat: "SL_WRAP_REPEAT", mirror: "SL_WRAP_MIRROR" }
const FILTER: Readonly<Record<TextureFilter, string>> = { linear: "SL_FILTER_LINEAR", point: "SL_FILTER_POINT" }

/** The package's words for what a target lacks (`emitBody`'s refusals).
 *  Magerie's target has every part 0.9.1 asks for; a later package can ask
 *  for more, and the node then says so instead of throwing. */
const TARGET_LACKS = "[onejs sl] this target "

/** The program's body in the HLSL/Metal shared subset, and the library
 *  functions it calls (only those, in dependency order, in Magerie's colour).
 *  A program that needs what the target lacks is refused with the reason. */
export function emitSLBody(program: SLProgram): SLBodyResult {
    // A read at a mip level needs the input's chain (kernel.ts SL_SAMPLE_LOD),
    // which the executor builds only for the slots listed here. The package
    // turns a plain sample inside branching flow into level "0.0" (there are
    // no neighbours to take a level from); level 0 is the texture itself, so
    // that one stays a plain sample and costs no chain. A texture whose
    // program sets its sampler reads the same way, through the _WITH macros.
    const lodSlots = new Set<number>()
    const target: BodyTarget = {
        ...MAGERIE_TARGET,
        sampleLevel: (slot, uv, lod) => {
            if (lod === "0.0") return `SL_SAMPLE(${slot}, ${uv})`
            lodSlots.add(slot)
            return `SL_SAMPLE_LOD(${slot}, ${uv}, ${lod})`
        },
        sampleWith: (slot, uv, lod, sampling) => {
            const modes = `${WRAP[sampling.wrap]}, ${FILTER[sampling.filter]}`
            if (lod === null || lod === "0.0") return `SL_SAMPLE_WITH(${slot}, ${uv}, ${modes})`
            lodSlots.add(slot)
            return `SL_SAMPLE_LOD_WITH(${slot}, ${uv}, ${lod}, ${modes})`
        },
    }
    let emitted: ReturnType<typeof emitBody>
    try {
        emitted = emitBody(program, target)
    } catch (e) {
        if (e instanceof SLError && e.message.startsWith(TARGET_LACKS)) {
            return { ok: false, error: `Not in Magerie's Shader node yet: it ${e.message.slice(TARGET_LACKS.length)}` }
        }
        throw e
    }
    return {
        ok: true,
        body: {
            text: emitted.body,
            helpers: emitted.uses.helpers,
            library: emitLibrary(emitted.uses.helpers, MAGERIE_TARGET.colour),
            lodSlots: [...lodSlots].sort((a, b) => a - b),
            reads: readsOf(program),
        },
    }
}

/** True when the program reads `time`, or is stepped frame by frame
 *  (`previous`, `frame`, `deltaTime`): the node re-runs on a playback
 *  tick only then. */
export function slReadsTime(program: SLProgram): boolean {
    if (inputsUsed(program).includes("time")) return true
    const reads = readsOf(program)
    return reads.previous || reads.frame || reads.deltaTime
}
